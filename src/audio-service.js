// Clients for the self-hosted audio services. Both clone engines expose the same
// HTTP API, so the app treats them alike:
//   chatterbox -> services/audio     (also: DeepFilterNet noise removal, Whisper STT)
//   cosyvoice  -> services/cosyvoice (streams audio while it generates)

import { config } from './config.js';

export const CLONE_ENGINES = ['chatterbox', 'cosyvoice'];
const ENGINE_LABEL = { chatterbox: 'Chatterbox', cosyvoice: 'CosyVoice' };
export const engineLabel = (e) => ENGINE_LABEL[e] ?? e;

const services = {
  chatterbox: () => config.audioService,
  cosyvoice: () => config.cosyvoice,
};
const svc = (engine) => services[engine]?.() ?? { url: '' };

export const audioServiceEnabled = () => Boolean(config.audioService.url);
export const cloneEngineEnabled = (engine) => Boolean(svc(engine).url);
export const enabledCloneEngines = () => CLONE_ENGINES.filter(cloneEngineEnabled);

async function call(engine, path, { method = 'GET', body, json, timeoutMs = 120000, signal } = {}) {
  const { url, token } = svc(engine);
  if (!url) {
    const name = engine === 'cosyvoice' ? 'CosyVoice service (set COSYVOICE_URL)' : 'audio service (set AUDIO_SERVICE_URL)';
    throw Object.assign(new Error(`The ${name} is not configured.`), { status: 503 });
  }
  const headers = { ...(token && { Authorization: `Bearer ${token}` }), ...(json && { 'Content-Type': 'application/json' }) };
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetch(`${url}${path}`, {
    method,
    headers,
    body: json ? JSON.stringify(json) : body,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) {
    let detail = await res.text();
    try {
      detail = JSON.parse(detail).detail ?? detail;
    } catch { /* plain text */ }
    throw Object.assign(new Error(`${engineLabel(engine)}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`), {
      status: res.status === 503 ? 503 : res.status >= 500 ? 502 : 400,
    });
  }
  return res;
}

async function health(engine) {
  if (!cloneEngineEnabled(engine)) return { ok: false, configured: false, detail: 'Not configured (optional)' };
  try {
    const h = await (await call(engine, '/health', { timeoutMs: 4000 })).json();
    const parts = Object.entries(h.services).map(([k, v]) => `${k}: ${v.state}`).join(', ');
    return { ok: h.status === 'ok', configured: true, status: h.status, device: h.device, services: h.services, detail: `${h.status} on ${h.device} (${parts})` };
  } catch (err) {
    return { ok: false, configured: true, detail: err.name === 'TimeoutError' ? 'Not reachable' : err.message };
  }
}

export const audioHealth = () => health('chatterbox');
export const cosyvoiceHealth = () => health('cosyvoice');

// files: [{ buffer, originalname, mimetype }]. promptText = what the reference clip says
// (CosyVoice needs it; Chatterbox ignores it).
export async function cloneVoice({ engine = 'chatterbox', name, consentSpeaker, files, denoise = true, promptText }) {
  const form = new FormData();
  form.append('name', name);
  form.append('consent_speaker', consentSpeaker);
  form.append('denoise', String(denoise));
  if (promptText) form.append('prompt_text', promptText);
  for (const f of files) form.append('files', new Blob([f.buffer], { type: f.mimetype }), f.originalname);
  return (await call(engine, '/voices', { method: 'POST', body: form, timeoutMs: 600000 })).json();
}

export async function deleteClone(engine, voiceId) {
  await call(engine, `/voices/${encodeURIComponent(voiceId)}`, { method: 'DELETE' });
}

// Raw 16-bit mono PCM chunks as the engine produces them (CosyVoice streams;
// Chatterbox sends the sentence whole). Chunks are kept to whole samples.
export async function* streamClonePcm(engine, voiceId, text, { sampleRate = 24000, exaggeration, signal } = {}) {
  const res = await call(engine, '/tts', {
    method: 'POST',
    json: { voice_id: voiceId, text, format: 'pcm', sample_rate: sampleRate, exaggeration, stream: true },
    signal,
  });
  let carry = null;
  for await (const part of res.body) {
    let buf = carry ? Buffer.concat([carry, Buffer.from(part)]) : Buffer.from(part);
    carry = null;
    if (buf.length % 2) {
      carry = buf.subarray(buf.length - 1);
      buf = buf.subarray(0, buf.length - 1);
    }
    if (buf.length) yield buf;
  }
}

export async function cloneWav(engine, voiceId, text, { exaggeration } = {}) {
  const res = await call(engine, '/tts', { method: 'POST', json: { voice_id: voiceId, text, format: 'wav', sample_rate: 24000, exaggeration } });
  return Buffer.from(await res.arrayBuffer());
}

// Returns a cleaned WAV (16-bit) at sampleRate.
export async function denoiseAudio(buffer, mimetype, filename = 'audio.wav', sampleRate = 48000) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimetype }), filename);
  form.append('sample_rate', String(sampleRate));
  return Buffer.from(await (await call('chatterbox', '/denoise', { method: 'POST', body: form, timeoutMs: 300000 })).arrayBuffer());
}

// Whole-file Whisper transcription (pre-recorded audio, clone reference transcripts).
export async function whisperTranscribe(buffer, mimetype, { hotwords = [], filename = 'audio.wav' } = {}) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimetype || 'audio/wav' }), filename);
  if (hotwords.length) form.append('hotwords', hotwords.slice(0, 50).join(', '));
  return (await call('chatterbox', '/stt', { method: 'POST', body: form, timeoutMs: 600000 })).json();
}
