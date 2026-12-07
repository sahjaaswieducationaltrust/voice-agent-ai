// Voice library: Deepgram's British voices plus any voices you clone or add.
// Stored in data/voices.json. Deepgram does not clone voices itself; cloned
// voices come from ElevenLabs (cloned here from an uploaded sample) or Cartesia
// (paste the voice ID), and the Deepgram Voice Agent streams them via BYO TTS.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_FILE = path.resolve('data', 'voices.json');

export const BUILT_IN_VOICES = [
  { id: 'dg-draco', label: 'Draco — British male (Deepgram Aura-2)', provider: 'deepgram', voiceId: 'aura-2-draco-en', builtIn: true },
  { id: 'dg-pandora', label: 'Pandora — British female (Deepgram Aura-2)', provider: 'deepgram', voiceId: 'aura-2-pandora-en', builtIn: true },
  { id: 'dg-helios', label: 'Helios — British male (Deepgram Aura)', provider: 'deepgram', voiceId: 'aura-helios-en', builtIn: true },
  { id: 'dg-athena', label: 'Athena — British female (Deepgram Aura)', provider: 'deepgram', voiceId: 'aura-athena-en', builtIn: true },
];

function load() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return { voices: [], assignments: {} };
  }
}

function save(store) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
}

export function listVoices() {
  const store = load();
  return { voices: [...BUILT_IN_VOICES, ...store.voices], assignments: store.assignments };
}

export function findVoice(id) {
  return listVoices().voices.find((v) => v.id === id);
}

export function addVoice({ label, provider, voiceId, consent, source, region }) {
  if (!['eleven_labs', 'cartesia', 'deepgram'].includes(provider)) throw new Error('Unknown provider');
  if (!label?.trim() || !voiceId?.trim()) throw new Error('Label and voice ID are required');
  const store = load();
  const voice = {
    id: `v-${crypto.randomUUID().slice(0, 8)}`,
    label: label.trim(),
    provider,
    voiceId: voiceId.trim(),
    source: source ?? 'manual',
    region: region || null,
    consent: consent ?? null,
    createdAt: new Date().toISOString(),
  };
  store.voices.push(voice);
  save(store);
  return voice;
}

export function removeVoice(id) {
  const store = load();
  store.voices = store.voices.filter((v) => v.id !== id);
  for (const [scenarioId, voiceId] of Object.entries(store.assignments)) {
    if (voiceId === id) delete store.assignments[scenarioId];
  }
  save(store);
}

export function assignVoice(key, voiceId) {
  if (voiceId && !findVoice(voiceId)) throw new Error('Unknown voice');
  const store = load();
  if (voiceId) store.assignments[key] = voiceId;
  else delete store.assignments[key];
  save(store);
}

// Assignment keys are a scenario id or `region:<id>`. A persona tries its keys in
// order (e.g. the scenario first, then its region), then its default voice.
export function voiceForPersona(persona) {
  const { assignments } = listVoices();
  for (const key of persona.assignKeys ?? []) {
    const v = findVoice(assignments[key]);
    if (v) return v;
  }
  return findVoice(persona.defaultVoice) ?? BUILT_IN_VOICES[0];
}

// Instant voice clone via ElevenLabs. `files` are multer file objects.
export async function cloneWithElevenLabs({ name, description, files }) {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error('ELEVENLABS_API_KEY is not set in .env');
  const form = new FormData();
  form.append('name', name);
  if (description) form.append('description', description);
  form.append('remove_background_noise', 'true');
  for (const f of files) {
    form.append('files', new Blob([f.buffer], { type: f.mimetype }), f.originalname);
  }
  const res = await fetch('https://api.elevenlabs.io/v1/voices/add', {
    method: 'POST',
    headers: { 'xi-api-key': key },
    body: form,
  });
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${await res.text()}`);
  const { voice_id } = await res.json();
  return voice_id;
}

// Build the Deepgram Voice Agent `agent.speak` block for a voice.
// Falls back to the scenario's Deepgram voice if the provider key is missing.
export function speakConfig(voice, fallbackVoice) {
  if (voice.provider === 'eleven_labs') {
    const key = process.env.ELEVENLABS_API_KEY;
    if (key) {
      return {
        provider: { type: 'eleven_labs', model_id: process.env.ELEVENLABS_MODEL || 'eleven_turbo_v2_5', language_code: 'en' },
        endpoint: {
          url: `wss://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice.voiceId)}/multi-stream-input`,
          headers: { 'xi-api-key': key },
        },
      };
    }
    console.warn(`[voices] ${voice.label}: ELEVENLABS_API_KEY missing, using Deepgram voice instead`);
  }
  if (voice.provider === 'cartesia') {
    const key = process.env.CARTESIA_API_KEY;
    if (key) {
      return {
        provider: {
          type: 'cartesia',
          model_id: process.env.CARTESIA_MODEL || 'sonic-2',
          voice: { mode: 'id', id: voice.voiceId },
          language: 'en',
        },
        endpoint: { url: 'https://api.cartesia.ai/tts/bytes', headers: { 'x-api-key': key } },
      };
    }
    console.warn(`[voices] ${voice.label}: CARTESIA_API_KEY missing, using Deepgram voice instead`);
  }
  const dg = voice.provider === 'deepgram' ? voice : fallbackVoice;
  return { provider: { type: 'deepgram', model: dg.voiceId } };
}
