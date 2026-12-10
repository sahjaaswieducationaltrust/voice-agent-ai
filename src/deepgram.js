// Deepgram helpers outside the Voice Agent: live streaming STT, pre-recorded STT
// and TTS. Every URL comes from config, so the same code talks to Deepgram cloud
// or to a self-hosted Deepgram API container (set DEEPGRAM_URL).

import WebSocket from 'ws';
import { config, deepgramHeaders } from './config.js';

function sttParams(keyterms, extra) {
  const p = new URLSearchParams({
    model: config.stt.model,
    language: config.stt.language,
    smart_format: 'true',
    punctuate: 'true',
    ...extra,
  });
  for (const k of keyterms ?? []) p.append('keyterm', k);
  return p;
}

// Live streaming STT. Feed 16 kHz linear16 mono chunks with send().
// onEvent receives:
//   { type: 'LiveTranscript', text, isFinal, speechFinal }
//   { type: 'LiveUtteranceEnd' }   { type: 'LiveSpeechStarted' }
export function openLiveStt({ keyterms, onEvent, onError, onOpen }) {
  const params = sttParams(keyterms, {
    encoding: 'linear16',
    sample_rate: '16000',
    channels: '1',
    interim_results: 'true',
    endpointing: '300',
    utterance_end_ms: '1000',
    vad_events: 'true',
  });
  const ws = new WebSocket(`${config.deepgram.wsUrl}/v1/listen?${params}`, { headers: deepgramHeaders() });
  const pending = [];
  let closed = false;

  ws.on('open', () => {
    while (pending.length) ws.send(pending.shift());
    onOpen?.();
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
  ws.on('close', (code) => !closed && code !== 1000 && onError?.(new Error(`Live transcription closed (${code})`)));

  const keepAlive = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'KeepAlive' }));
  }, 8000);

  return {
    send(chunk) {
      if (ws.readyState === WebSocket.OPEN) ws.send(chunk);
      else if (ws.readyState === WebSocket.CONNECTING && pending.length < 50) pending.push(chunk);
    },
    // End of audio: Deepgram flushes the last results, then closes. Resolves when done.
    finish(timeoutMs = 10000) {
      return new Promise((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        const done = () => {
          closed = true;
          clearInterval(keepAlive);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          ws.terminate();
          done();
        }, timeoutMs);
        ws.once('close', done);
        const send = () => ws.send(JSON.stringify({ type: 'CloseStream' }));
        if (ws.readyState === WebSocket.OPEN) send();
        else ws.once('open', send);
      });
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
  const res = await fetch(`${config.deepgram.httpUrl}/v1/listen?${params}`, {
    method: 'POST',
    headers: { ...deepgramHeaders(), 'Content-Type': contentType || 'audio/wav' },
    body: buffer,
    signal: AbortSignal.timeout(120000),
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

async function speak(model, text, query, signal) {
  const params = new URLSearchParams({ model, ...query });
  const res = await fetch(`${config.deepgram.httpUrl}/v1/speak?${params}`, {
    method: 'POST',
    headers: { ...deepgramHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Deepgram TTS failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  return res;
}

// Text-to-speech with a Deepgram voice. Returns MP3 bytes.
export async function speakDeepgram(model, text) {
  const res = await speak(model, text, {});
  return { audio: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') || 'audio/mpeg' };
}

const pcmQuery = (sampleRate) => ({ encoding: 'linear16', sample_rate: String(sampleRate), container: 'none' });

// Raw 16-bit mono PCM, for the line simulator.
export async function speakDeepgramPcm(model, text, { sampleRate = 24000, signal } = {}) {
  const res = await speak(model, text, pcmQuery(sampleRate), signal);
  return Buffer.from(await res.arrayBuffer());
}

// The same, streamed: yields PCM chunks as Deepgram generates them, so a call
// can start playing a sentence before all of it has been synthesised. Chunks are
// kept to whole 16-bit samples.
export async function* streamDeepgramPcm(model, text, { sampleRate = 24000, signal } = {}) {
  const res = await speak(model, text, pcmQuery(sampleRate), signal);
  let carry = null;
  for await (const part of res.body) {
    let buf = Buffer.from(part);
    if (carry) {
      buf = Buffer.concat([carry, buf]);
      carry = null;
    }
    if (buf.length % 2) {
      carry = buf.subarray(buf.length - 1);
      buf = buf.subarray(0, buf.length - 1);
    }
    if (buf.length) yield buf;
  }
}

// Is Deepgram reachable (and, on cloud, is the key accepted)?
export async function checkDeepgram() {
  const { mode, httpUrl, apiKey } = config.deepgram;
  if (mode === 'cloud') {
    if (!apiKey) return { ok: false, mode, detail: 'DEEPGRAM_API_KEY not set' };
    try {
      const res = await fetch(`${httpUrl}/v1/projects`, { headers: deepgramHeaders(), signal: AbortSignal.timeout(6000) });
      if (res.status === 401) return { ok: false, mode, detail: 'Key rejected (401)' };
      return { ok: true, mode, detail: 'Deepgram cloud connected' };
    } catch (err) {
      return { ok: false, mode, detail: err.message };
    }
  }
  // Self-hosted: the API container answers HTTP; any response means it is up.
  try {
    const res = await fetch(`${httpUrl}/v1/status`, { headers: deepgramHeaders(), signal: AbortSignal.timeout(4000) });
    return { ok: res.status < 500, mode, detail: `Self-hosted at ${httpUrl} (HTTP ${res.status})` };
  } catch (err) {
    return { ok: false, mode, detail: `Self-hosted at ${httpUrl} not reachable: ${err.cause?.code ?? err.message}` };
  }
}
