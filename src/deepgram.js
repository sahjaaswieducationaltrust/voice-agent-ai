// Deepgram helpers outside the Voice Agent: live streaming STT (for word-by-word
// transcripts on screen), pre-recorded STT (uploaded recordings) and TTS (samples).

import WebSocket from 'ws';

const KEY = () => process.env.DEEPGRAM_API_KEY;
const auth = () => ({ Authorization: `Token ${KEY()}` });
const STT_MODEL = () => process.env.STT_MODEL || 'nova-3';
const STT_LANG = () => process.env.STT_LANGUAGE || 'en-GB';

function sttParams(keyterms, extra) {
  const p = new URLSearchParams({
    model: STT_MODEL(),
    language: STT_LANG(),
    smart_format: 'true',
    punctuate: 'true',
    ...extra,
  });
  for (const k of keyterms ?? []) p.append('keyterm', k);
  return p;
}

// Live streaming STT. Feed 16 kHz linear16 mono chunks with send().
// onEvent receives { type: 'LiveTranscript', text, isFinal, speechFinal } and { type: 'LiveUtteranceEnd' }.
export function openLiveStt({ keyterms, onEvent, onError }) {
  const params = sttParams(keyterms, {
    encoding: 'linear16',
    sample_rate: '16000',
    channels: '1',
    interim_results: 'true',
    endpointing: '300',
    utterance_end_ms: '1000',
    vad_events: 'true',
  });
  const ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, { headers: auth() });
  const pending = [];
  let closed = false;

  ws.on('open', () => {
    while (pending.length) ws.send(pending.shift());
  });
  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.type === 'Results') {
      const text = msg.channel?.alternatives?.[0]?.transcript ?? '';
      onEvent({ type: 'LiveTranscript', text, isFinal: !!msg.is_final, speechFinal: !!msg.speech_final });
    } else if (msg.type === 'UtteranceEnd') {
      onEvent({ type: 'LiveUtteranceEnd' });
    } else if (msg.type === 'SpeechStarted') {
      onEvent({ type: 'LiveSpeechStarted' });
    }
  });
  ws.on('unexpected-response', (_req, res) => onError?.(new Error(`Live transcription rejected (HTTP ${res.statusCode})`)));
  ws.on('error', (err) => !closed && onError?.(err));

  const keepAlive = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'KeepAlive' }));
  }, 8000);

  return {
    send(chunk) {
      if (ws.readyState === WebSocket.OPEN) ws.send(chunk);
      else if (ws.readyState === WebSocket.CONNECTING && pending.length < 50) pending.push(chunk);
    },
    close() {
      closed = true;
      clearInterval(keepAlive);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'CloseStream' }));
        setTimeout(() => ws.terminate(), 1500);
      } else ws.terminate();
    },
  };
}

// Pre-recorded STT with speaker separation and word timings.
export async function transcribeAudio(buffer, contentType, { keyterms, diarize = true } = {}) {
  const params = sttParams(keyterms, { utterances: 'true', diarize: String(diarize), utt_split: '1.0' });
  const started = Date.now();
  const res = await fetch(`https://api.deepgram.com/v1/listen?${params}`, {
    method: 'POST',
    headers: { ...auth(), 'Content-Type': contentType || 'audio/wav' },
    body: buffer,
  });
  if (!res.ok) throw new Error(`Deepgram transcription failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const alt = data.results?.channels?.[0]?.alternatives?.[0] ?? {};
  const utterances = (data.results?.utterances ?? []).map((u) => ({
    speaker: u.speaker ?? 0,
    start: u.start,
    end: u.end,
    text: u.transcript,
    words: (u.words ?? []).map((w) => ({ w: w.punctuated_word ?? w.word, start: w.start, end: w.end })),
  }));
  return {
    ms: Date.now() - started,
    duration: data.metadata?.duration ?? null,
    transcript: alt.transcript ?? '',
    utterances,
  };
}

// Text-to-speech with a Deepgram voice. Returns MP3 bytes.
export async function speakDeepgram(model, text) {
  const res = await fetch(`https://api.deepgram.com/v1/speak?model=${encodeURIComponent(model)}`, {
    method: 'POST',
    headers: { ...auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`Deepgram TTS failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  return { audio: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') || 'audio/mpeg' };
}

// Is the key present and accepted?
export async function checkDeepgram() {
  if (!KEY()) return { ok: false, detail: 'DEEPGRAM_API_KEY not set' };
  try {
    const res = await fetch('https://api.deepgram.com/v1/projects', { headers: auth(), signal: AbortSignal.timeout(6000) });
    if (res.status === 401) return { ok: false, detail: 'Key rejected (401)' };
    return { ok: true, detail: 'Connected' };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
}
