// Builds the Deepgram Voice Agent `Settings` message for a persona.
// Docs: https://developers.deepgram.com/docs/configure-voice-agent

import { slangGuidance, sttKeyterms } from './uk-slang.js';
import { voiceForPersona, speakConfig, findVoice, BUILT_IN_VOICES } from './voices.js';
import { config } from './config.js';

export const INPUT_SAMPLE_RATE = 16000; // browser mic -> Deepgram
export const OUTPUT_SAMPLE_RATE = 24000; // Deepgram -> browser speaker

export function callerPrompt(p) {
  return `
You are role-playing a CALLER phoning ${p.setting || 'a UK customer service line'}. The person you are talking to is a trainee call handler practising their skills. Never break character, never mention that you are an AI, a simulation or a role-play, and never act as the call handler.

${p.brief}

British speech:
${slangGuidance(p.region)}

Spoken-conversation rules (your words are converted to speech):
- Reply in 1 to 3 short sentences, like real phone talk. Use contractions, the odd "um", "erm" or "right" when natural.
- No lists, markdown, emojis, stage directions or text in brackets. Write numbers the way you'd say them.
- Answer only what you are asked. Let the handler lead the call; do not rush to the end.
- If you are interrupted, stop and respond to what the handler just said.
- If the handler says something you didn't catch or that makes no sense, ask them to repeat it.
- When the handler wraps up and nothing is left, say a natural British goodbye and then stay quiet.
`.trim();
}

function thinkConfig(p) {
  const { provider, model, baseUrl, apiKey } = config.llm;
  if (provider === 'openai_compatible') {
    const think = { provider: { type: 'open_ai', model, temperature: 0.8 }, prompt: callerPrompt(p) };
    // Your OpenAI key (or your own server: vLLM, Ollama...). With neither,
    // Deepgram uses its managed OpenAI access.
    if (baseUrl || apiKey) {
      think.endpoint = { url: `${baseUrl || 'https://api.openai.com/v1'}/chat/completions`, headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {} };
    }
    return think;
  }
  const think = { provider: { type: 'anthropic', model }, prompt: callerPrompt(p) };
  // Bring-your-own Anthropic key: Deepgram calls Claude with your key.
  if (process.env.ANTHROPIC_API_KEY) {
    think.endpoint = {
      url: 'https://api.anthropic.com/v1/messages',
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY },
    };
  }
  return think;
}

export function sttKeytermsFor(p) {
  return sttKeyterms(p.region, p.keyterms);
}

export function buildAgentSettings(p) {
  const voice = voiceForPersona(p);
  const fallback = findVoice(p.defaultVoice) ?? BUILT_IN_VOICES[0];
  const agent = {
    listen: {
      provider: {
        type: 'deepgram',
        version: 'v1',
        model: config.stt.model,
        language: config.stt.language,
        keyterms: sttKeytermsFor(p),
      },
    },
    think: thinkConfig(p),
    speak: speakConfig(voice, fallback),
  };
  if (p.opening) agent.greeting = p.opening;
  return {
    type: 'Settings',
    tags: ['voice-trainer', p.kind, p.id],
    audio: {
      input: { encoding: 'linear16', sample_rate: INPUT_SAMPLE_RATE },
      output: { encoding: 'linear16', sample_rate: OUTPUT_SAMPLE_RATE, container: 'none' },
    },
    agent,
  };
}
