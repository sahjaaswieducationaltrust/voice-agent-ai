// Whisper STT on the self-hosted audio service (faster-whisper + Silero VAD).
// Whisper is not a streaming model: the service cuts speech at pauses with VAD
// and transcribes each segment, so finals arrive about a pause after speech ends.
// Same contract as the other live STT adapters.

import WebSocket from 'ws';
import { config } from '../../config.js';

export function openWhisperStt({ keyterms, onEvent, onError, onOpen }) {
  const { url, token } = config.audioService;
  if (!url) {
    setImmediate(() => onError?.(new Error('Whisper needs the audio service (set AUDIO_SERVICE_URL).')));
    return { send() {}, finish: async () => {}, close() {} };
  }
  const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/stt/stream`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const pending = [];
  let closed = false;

  ws.on('open', () => {
    ws.send(JSON.stringify({ type: 'config', language: config.stt.language, hotwords: (keyterms ?? []).slice(0, 50) }));
    while (pending.length) ws.send(pending.shift());
  });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m;
    try {
      m = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (m.type === 'ready') onOpen?.();
    else if (m.type === 'speech_started') onEvent({ type: 'LiveSpeechStarted' });
    else if (m.type === 'partial') onEvent({ type: 'LiveTranscript', text: m.text, isFinal: false, speechFinal: false });
    else if (m.type === 'final') onEvent({ type: 'LiveTranscript', text: m.text, isFinal: true, speechFinal: true });
    else if (m.type === 'error') onError?.(new Error(`Whisper: ${m.detail}`));
  });
  ws.on('unexpected-response', (_req, res) => onError?.(new Error(`Whisper service rejected the stream (HTTP ${res.statusCode})`)));
  ws.on('error', (err) => !closed && onError?.(new Error(`Whisper service: ${err.message}`)));
  ws.on('close', (code) => !closed && code !== 1000 && onError?.(new Error(`Whisper stream closed (${code})`)));

  return {
    send(chunk) {
      if (ws.readyState === WebSocket.OPEN) ws.send(chunk);
      else if (ws.readyState === WebSocket.CONNECTING && pending.length < 200) pending.push(chunk);
    },
    // End of audio: the service transcribes what is left, then closes.
    finish(timeoutMs = 60000) {
      return new Promise((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        const timer = setTimeout(() => {
          // Report it: an unfinished transcription must not look like "nothing was said".
          closed = true;
          onError?.(new Error(`Whisper did not finish within ${Math.round(timeoutMs / 1000)} s (service busy or too slow)`));
          ws.terminate();
          resolve();
        }, timeoutMs);
        ws.once('close', () => {
          closed = true;
          clearTimeout(timer);
          resolve();
        });
        const send = () => ws.send(JSON.stringify({ type: 'end' }));
        if (ws.readyState === WebSocket.OPEN) send();
        else ws.once('open', send);
      });
    },
    close() {
      closed = true;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.terminate();
    },
  };
}
