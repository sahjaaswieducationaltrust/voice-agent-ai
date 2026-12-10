// Amazon Polly TTS (managed, AWS_REGION; London by default). Streams 16 kHz PCM
// from Polly and upsamples to the call's output rate as it arrives.
// Polly has RP, Welsh, Irish and Indian English voices, but no regional English
// or Scottish accents: use cloned voices for those.

import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { config } from '../../config.js';
import { PcmUpsampler } from '../../dsp.js';

let client;
const POLLY_RATE = 16000; // Polly PCM is 8 or 16 kHz only

// voice: { voiceId: 'Amy', meta?: { engine, languageCode } }
export async function* streamPollyPcm(voice, text, { sampleRate = 24000, signal } = {}) {
  client ??= new PollyClient({ region: config.aws.region });
  const res = await client.send(
    new SynthesizeSpeechCommand({
      Engine: voice.meta?.engine ?? config.tts.pollyEngine,
      LanguageCode: voice.meta?.languageCode ?? 'en-GB',
      OutputFormat: 'pcm',
      SampleRate: String(POLLY_RATE),
      Text: text,
      TextType: 'text',
      VoiceId: voice.voiceId,
    }),
    { abortSignal: signal },
  );
  const up = sampleRate === POLLY_RATE ? null : new PcmUpsampler(POLLY_RATE, sampleRate);
  for await (const part of res.AudioStream) {
    if (signal?.aborted) return;
    const out = up ? up.push(Buffer.from(part)) : Buffer.from(part);
    if (out.length) yield out;
  }
}
