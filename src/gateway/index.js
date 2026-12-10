// Core AI Gateway (in-process). The only place in the app that calls a model.
//
//   gateway.stt   live speech-to-text: Deepgram | Amazon Transcribe | Whisper
//   gateway.tts   caller voice: Deepgram Aura | Amazon Polly | cloned (Chatterbox, CosyVoice)
//   gateway.llm   the caller's replies and post-call scoring: Claude API | Bedrock | OpenAI-compatible
//   gateway.check guardrail hook points (transcript, llm_input, llm_output)
//
// Every call is timed (telemetry.js, /metrics) and governed events are audited
// (audit.js). Providers are chosen by configuration; swapping one, or handing
// this role to the organisation's central gateway, does not touch the app.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { openLiveStt, streamDeepgramPcm, speakDeepgram, checkDeepgram } from '../deepgram.js';
import { openTranscribeStt } from './providers/transcribe.js';
import { openWhisperStt } from './providers/whisper.js';
import { streamPollyPcm } from './providers/polly.js';
import { streamClonePcm, cloneWav, cloneEngineEnabled, audioHealth, engineLabel } from '../audio-service.js';
import { streamReply, completeJson } from '../llm.js';
import { encodeWav } from '../dsp.js';
import { check } from './guardrails.js';
import { count, timer } from './telemetry.js';

// ---- availability ----------------------------------------------------------------

// AWS credentials can come from many places (env, profile, container or instance
// role). We can only see some of them; AWS_ENABLED=true forces the AWS options on.
export function awsLikelyConfigured() {
  const e = process.env;
  if (['1', 'true', 'yes'].includes((e.AWS_ENABLED ?? '').toLowerCase())) return true;
  if (e.AWS_ACCESS_KEY_ID || e.AWS_PROFILE || e.AWS_WEB_IDENTITY_TOKEN_FILE || e.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || e.AWS_CONTAINER_CREDENTIALS_FULL_URI) return true;
  return fs.existsSync(path.join(os.homedir(), '.aws', 'credentials'));
}

const STT_LABELS = {
  deepgram: () => `Deepgram ${config.stt.model.replace(/^nova/, 'Nova')}${config.deepgram.mode === 'self-hosted' ? ' (self-hosted)' : ''}`,
  transcribe: () => `Amazon Transcribe (${config.aws.region})`,
  whisper: () => 'Whisper large-v3-turbo (self-hosted)',
};

// What the browser may offer. `available` is a best guess: a provider can still
// fail at call time (e.g. expired credentials), and the call then says why.
export function sttOptions() {
  const reasons = {
    deepgram: config.deepgram.mode === 'cloud' && !config.deepgram.apiKey ? 'DEEPGRAM_API_KEY not set' : null,
    transcribe: awsLikelyConfigured() ? null : 'No AWS credentials found',
    whisper: config.audioService.url ? null : 'Audio service not configured',
  };
  return config.stt.enabled.map((id) => ({ id, label: STT_LABELS[id](), available: !reasons[id], reason: reasons[id], default: id === config.stt.provider }));
}

export function ttsProviderAvailable(voice) {
  if (voice.provider === 'deepgram') return !(config.deepgram.mode === 'cloud' && !config.deepgram.apiKey);
  if (voice.provider === 'polly') return awsLikelyConfigured();
  if (voice.provider === 'clone') return cloneEngineEnabled(voice.engine ?? 'chatterbox');
  return false;
}

// ---- speech-to-text ----------------------------------------------------------------

const STT_OPENERS = { deepgram: openLiveStt, transcribe: openTranscribeStt, whisper: openWhisperStt };

// Live STT session. ctx: { callId, scenario }. Finals pass the transcript guardrail.
function openStt(provider, { keyterms, onEvent, onError, onOpen }, ctx = {}) {
  const open = STT_OPENERS[provider];
  if (!open) throw new Error(`Unknown speech recognition provider "${provider}"`);
  count('voice_provider_requests_total', { kind: 'stt', provider, outcome: 'opened' });
  return open({
    keyterms,
    onOpen,
    onError: (err) => {
      count('voice_provider_requests_total', { kind: 'stt', provider, outcome: 'error' });
      onError?.(err);
    },
    onEvent: (e) => {
      if (e.type === 'LiveTranscript' && e.isFinal && e.text?.trim()) {
        // Guardrails on transcripts are observe-only during a call: a block can't
        // un-say words, so it is audited and the scenario carries on.
        check('transcript', e.text, ctx);
      }
      onEvent(e);
    },
  });
}

// ---- text-to-speech ----------------------------------------------------------------

async function* providerPcm(voice, text, opts) {
  if (voice.provider === 'clone') yield* streamClonePcm(voice.engine ?? 'chatterbox', voice.voiceId, text, opts);
  else if (voice.provider === 'polly') yield* streamPollyPcm(voice, text, opts);
  else yield* streamDeepgramPcm(voice.voiceId, text, opts);
}

const ttsProviderName = (voice) => (voice.provider === 'clone' ? voice.engine ?? 'chatterbox' : voice.provider);

// Streams 16-bit mono PCM for one sentence. If the voice's provider fails before
// any audio, falls back to `fallbackVoice` (a Deepgram voice) so a demo call
// keeps going; the failure is counted and logged.
async function* streamTts(voice, text, { sampleRate = 24000, signal, fallbackVoice, log } = {}) {
  const provider = ttsProviderName(voice);
  const done = timer('voice_stage_seconds', { stage: 'tts_first_audio', provider });
  let first = true;
  try {
    for await (const pcm of providerPcm(voice, text, { sampleRate, signal })) {
      if (first) {
        first = false;
        done();
      }
      yield pcm;
    }
    count('voice_provider_requests_total', { kind: 'tts', provider, outcome: 'ok' });
  } catch (err) {
    if (signal?.aborted) return;
    count('voice_provider_requests_total', { kind: 'tts', provider, outcome: 'error' });
    if (!first || !fallbackVoice || fallbackVoice.id === voice.id) throw err;
    log?.(`tts ${provider} failed (${err.message}); using ${fallbackVoice.label}`);
    yield* streamTts(fallbackVoice, text, { sampleRate, signal, log });
  }
}

// Whole sentence as 16-bit PCM in one buffer.
async function ttsPcm(voice, text, opts = {}) {
  const parts = [];
  for await (const p of streamTts(voice, text, opts)) parts.push(p);
  return Buffer.concat(parts);
}

// A playable clip for the browser: { audio, contentType, ms, provider, voiceLabel }.
async function ttsClip(voice, text, { fallbackVoice } = {}) {
  const started = Date.now();
  let out;
  if (voice.provider === 'deepgram') out = await speakDeepgram(voice.voiceId, text);
  else if (voice.provider === 'clone') out = { audio: await cloneWav(voice.engine ?? 'chatterbox', voice.voiceId, text), contentType: 'audio/wav' };
  else out = { audio: encodeWav(await ttsPcm(voice, text, { sampleRate: 24000, fallbackVoice }), 24000), contentType: 'audio/wav' };
  return { ...out, ms: Date.now() - started, provider: voice.provider, voiceLabel: voice.label };
}

// ---- LLM ---------------------------------------------------------------------------

async function* llmStream({ system, messages, signal }, ctx = {}) {
  const provider = config.llm.provider;
  const last = messages.at(-1);
  if (last?.role === 'user') {
    const g = await check('llm_input', last.content, ctx);
    if (g.action === 'block') throw Object.assign(new Error('Blocked by guardrail'), { guardrail: true });
    if (g.action === 'mask') messages = [...messages.slice(0, -1), { ...last, content: g.text }];
  }
  const done = timer('voice_stage_seconds', { stage: 'llm_first_token', provider });
  let first = true;
  try {
    for await (const delta of streamReply({ system, messages, signal })) {
      if (first) {
        first = false;
        done();
      }
      yield delta;
    }
    count('voice_provider_requests_total', { kind: 'llm', provider, outcome: 'ok' });
  } catch (err) {
    if (!signal?.aborted) count('voice_provider_requests_total', { kind: 'llm', provider, outcome: 'error' });
    throw err;
  }
}

async function llmJson(args) {
  const provider = config.llm.provider;
  const done = timer('voice_stage_seconds', { stage: 'assess', provider });
  try {
    const out = await completeJson(args);
    count('voice_provider_requests_total', { kind: 'assess', provider, outcome: 'ok' });
    return out;
  } catch (err) {
    count('voice_provider_requests_total', { kind: 'assess', provider, outcome: 'error' });
    throw err;
  } finally {
    done();
  }
}

export const gateway = {
  stt: { open: openStt, options: sttOptions, label: (id) => STT_LABELS[id]?.() ?? id },
  tts: { stream: streamTts, pcm: ttsPcm, clip: ttsClip, available: ttsProviderAvailable, providerName: ttsProviderName },
  llm: { stream: llmStream, json: llmJson },
  check,
  health: { deepgram: checkDeepgram, audio: audioHealth },
  engineLabel,
};
