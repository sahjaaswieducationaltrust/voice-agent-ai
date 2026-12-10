// LLM adapters behind one interface (LLM_PROVIDER):
//   anthropic          -> Claude API (Anthropic SDK)
//   bedrock            -> Claude in Amazon Bedrock (AWS_REGION, IAM credentials);
//                         same Messages API, model IDs prefixed "anthropic."
//   openai_compatible  -> any /chat/completions server (vLLM, Ollama, TGI...)
// Used by the gateway for the live caller (streamReply) and for scoring (completeJson).

import Anthropic from '@anthropic-ai/sdk';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import { config } from './config.js';

let anthropic;
let bedrock;

function claudeClient() {
  if (config.llm.provider === 'bedrock') {
    bedrock ??= new AnthropicBedrockMantle({ awsRegion: config.aws.region });
    return bedrock;
  }
  anthropic ??= new Anthropic();
  return anthropic;
}

// Consecutive messages from the same role are merged, and the conversation must
// start with a user message (both APIs prefer strict alternation).
export function normaliseHistory(messages) {
  const out = [];
  for (const m of messages) {
    const content = m.content.trim();
    if (!content) continue;
    const last = out.at(-1);
    if (last?.role === m.role) last.content += `\n${content}`;
    else out.push({ role: m.role, content });
  }
  if (out[0]?.role === 'assistant') out.unshift({ role: 'user', content: '[Call connected]' });
  return out;
}

// Yields text deltas. Abort with `signal`.
export async function* streamReply({ system, messages, signal, maxTokens = 400 }) {
  const history = normaliseHistory(messages);
  if (config.llm.provider === 'openai_compatible') yield* openAiStream(system, history, signal, maxTokens);
  else yield* claudeStream(system, history, signal, maxTokens);
}

async function* claudeStream(system, messages, signal, maxTokens) {
  const stream = claudeClient().messages.stream(
    {
      model: config.llm.model,
      max_tokens: maxTokens,
      // The caller's persona is the same all call: cache it, so each turn only
      // pays for (and waits on) the new part of the conversation.
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages,
      // Spoken replies are short; skipping thinking keeps time-to-first-word low.
      thinking: { type: 'disabled' },
    },
    { signal },
  );
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield event.delta.text;
  }
}

// api.openai.com: newer models (gpt-5, o-series) need max_completion_tokens and
// accept only the default temperature. Other servers (vLLM, Ollama) get the classic fields.
const isOpenAi = () => !config.llm.baseUrl || /api\.openai\.com/.test(config.llm.baseUrl);
const reasoningModel = (m) => /^(o\d|gpt-5)/i.test(m);
function openAiParams(model, maxTokens, temperature) {
  const out = isOpenAi() ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens };
  if (temperature != null && !reasoningModel(model)) out.temperature = temperature;
  return out;
}

async function* openAiStream(system, messages, signal, maxTokens) {
  const base = config.llm.baseUrl || 'https://api.openai.com/v1';
  const res = await openAiFetch(`${base}/chat/completions`, {
    model: config.llm.model,
    stream: true,
    ...openAiParams(config.llm.model, maxTokens, 0.8),
    messages: [{ role: 'system', content: system }, ...messages],
  }, signal);

  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        const text = JSON.parse(data).choices?.[0]?.delta?.content;
        if (text) yield text;
      } catch { /* keep-alive or partial line */ }
    }
  }
}

async function openAiFetch(url, body, signal) {
  const headers = { 'Content-Type': 'application/json' };
  if (config.llm.apiKey) headers.Authorization = `Bearer ${config.llm.apiKey}`;
  const res = await fetch(url, { method: 'POST', headers, signal, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res;
}

// One structured (JSON) answer, used for post-call scoring.
export async function completeJson({ prompt, schema, maxTokens = 16000 }) {
  const model = config.llm.assessModel;
  if (config.llm.provider === 'openai_compatible') {
    const base = config.llm.baseUrl || 'https://api.openai.com/v1';
    const res = await openAiFetch(`${base}/chat/completions`, {
      model,
      ...openAiParams(model, maxTokens),
      messages: [{ role: 'user', content: prompt }],
      response_format: { type: 'json_schema', json_schema: { name: 'assessment', strict: true, schema } },
    });
    return JSON.parse((await res.json()).choices[0].message.content);
  }

  const params = {
    model,
    max_tokens: maxTokens,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content: prompt }],
  };
  // Server-side fallback (retry on another model after a refusal) exists on the
  // Claude API only, not on Bedrock.
  const response =
    config.llm.provider === 'anthropic'
      ? await claudeClient().beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await claudeClient().messages.create(params);

  if (response.stop_reason === 'refusal') throw new Error('The assessment request was declined by the model.');
  if (response.stop_reason === 'max_tokens') throw new Error('The assessment was cut off; try again.');
  return JSON.parse(response.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
}

// Can we reach the configured LLM? (cheap: lists models where the platform allows it)
export async function checkLlm() {
  const { provider, model } = config.llm;
  try {
    if (provider === 'openai_compatible') {
      const base = config.llm.baseUrl || 'https://api.openai.com/v1';
      const res = await fetch(`${base}/models`, {
        headers: config.llm.apiKey ? { Authorization: `Bearer ${config.llm.apiKey}` } : {},
        signal: AbortSignal.timeout(5000),
      });
      return { ok: res.ok, provider, detail: res.ok ? `Connected (${model})` : res.status === 401 ? 'Key rejected: check OPENAI_API_KEY' : `HTTP ${res.status}` };
    }
    if (provider === 'bedrock') {
      // The Models endpoint isn't offered on Bedrock: send a 1-token request instead.
      await claudeClient().messages.create({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }, { timeout: 8000 });
      return { ok: true, provider, detail: `Bedrock ${config.aws.region} (${model})` };
    }
    await claudeClient().models.list({ limit: 1 });
    return { ok: true, provider, detail: `Connected (${model})` };
  } catch (err) {
    const auth = err.status === 401 || err.status === 403 || /credential|auth/i.test(err.message);
    const hint = provider === 'bedrock' ? 'AWS credentials with Bedrock access' : provider === 'anthropic' ? 'ANTHROPIC_API_KEY (or ant auth login)' : 'OPENAI_API_KEY (or LLM_API_KEY)';
    return { ok: false, provider, detail: auth ? `Credentials rejected or missing: set ${hint}` : `Not reachable: ${err.message.slice(0, 120)}` };
  }
}

// Splits streamed text into speakable chunks: whole sentences, or a clause at a
// comma once a chunk gets long, so the first audio starts as early as possible.
export class SentenceSplitter {
  constructor({ minChars = 12, maxChars = 160 } = {}) {
    this.buf = '';
    this.minChars = minChars;
    this.maxChars = maxChars;
  }

  push(text) {
    this.buf += text;
    const out = [];
    for (;;) {
      const re = /[.!?…]+["'”’)\]]*\s+/g;
      let cut = -1;
      let m;
      while ((m = re.exec(this.buf))) {
        if (m.index + m[0].length >= this.minChars) {
          cut = m.index + m[0].length;
          break;
        }
      }
      if (cut < 0 && this.buf.length > this.maxChars) {
        const comma = this.buf.lastIndexOf(', ', this.maxChars);
        const space = this.buf.lastIndexOf(' ', this.maxChars);
        cut = comma > this.minChars ? comma + 2 : space > this.minChars ? space + 1 : -1;
      }
      if (cut < 0) break;
      const piece = this.buf.slice(0, cut).trim();
      this.buf = this.buf.slice(cut);
      if (piece) out.push(piece);
    }
    return out;
  }

  flush() {
    const piece = this.buf.trim();
    this.buf = '';
    return piece ? [piece] : [];
  }
}
