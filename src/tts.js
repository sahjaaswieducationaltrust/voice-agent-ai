// One-off text-to-speech in any library voice, for sample lines and voice checks.
// Live calls don't use this: there, the Deepgram Voice Agent streams the voice.

import { speakDeepgram } from './deepgram.js';

export async function synthesize(voice, text, fallbackVoice) {
  const started = Date.now();
  let out;

  if (voice.provider === 'eleven_labs') {
    const key = process.env.ELEVENLABS_API_KEY;
    if (!key) throw new Error('This voice needs ELEVENLABS_API_KEY in .env');
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice.voiceId)}?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model_id: process.env.ELEVENLABS_MODEL || 'eleven_turbo_v2_5' }),
      },
    );
    if (!res.ok) throw new Error(`ElevenLabs TTS failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    out = { audio: Buffer.from(await res.arrayBuffer()), contentType: 'audio/mpeg' };
  } else if (voice.provider === 'cartesia') {
    const key = process.env.CARTESIA_API_KEY;
    if (!key) throw new Error('This voice needs CARTESIA_API_KEY in .env');
    const res = await fetch('https://api.cartesia.ai/tts/bytes', {
      method: 'POST',
      headers: {
        'X-API-Key': key,
        'Cartesia-Version': process.env.CARTESIA_VERSION || '2024-06-10',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model_id: process.env.CARTESIA_MODEL || 'sonic-2',
        transcript: text,
        voice: { mode: 'id', id: voice.voiceId },
        language: 'en',
        output_format: { container: 'mp3', sample_rate: 44100, bit_rate: 128000 },
      }),
    });
    if (!res.ok) throw new Error(`Cartesia TTS failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    out = { audio: Buffer.from(await res.arrayBuffer()), contentType: 'audio/mpeg' };
  } else {
    out = await speakDeepgram(voice.provider === 'deepgram' ? voice.voiceId : fallbackVoice.voiceId, text);
  }

  return { ...out, ms: Date.now() - started, provider: voice.provider, voiceLabel: voice.label };
}
