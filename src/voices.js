// Voice library: stock voices (Deepgram Aura, Amazon Polly) plus voices cloned on
// your own servers (Chatterbox or CosyVoice). Stored in <DATA_DIR>/voices.json
// with consent records.
//
// provider 'deepgram' -> voiceId is an Aura model, works with both call engines
// provider 'polly'    -> voiceId is a Polly voice name; pipeline engine only
// provider 'clone'    -> voiceId is the clone service's voice id, `engine` says
//                        which service (chatterbox | cosyvoice); pipeline only

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { guardVoice, tenantId } from './clone-guard.js';

const DATA_FILE = path.resolve(config.dataDir, 'voices.json');
const PROVIDERS = ['deepgram', 'polly', 'clone'];

export const BUILT_IN_VOICES = [
  { id: 'dg-draco', label: 'Draco — British male (Deepgram Aura-2)', provider: 'deepgram', voiceId: 'aura-2-draco-en', builtIn: true },
  { id: 'dg-pandora', label: 'Pandora — British female (Deepgram Aura-2)', provider: 'deepgram', voiceId: 'aura-2-pandora-en', builtIn: true },
  { id: 'dg-helios', label: 'Helios — British male (Deepgram Aura)', provider: 'deepgram', voiceId: 'aura-helios-en', builtIn: true },
  { id: 'dg-athena', label: 'Athena — British female (Deepgram Aura)', provider: 'deepgram', voiceId: 'aura-athena-en', builtIn: true },
  // Amazon Polly neural voices (AWS London). No regional English or Scottish accents.
  { id: 'polly-amy', label: 'Amy — British female (Amazon Polly)', provider: 'polly', voiceId: 'Amy', meta: { languageCode: 'en-GB' }, builtIn: true },
  { id: 'polly-arthur', label: 'Arthur — British male (Amazon Polly)', provider: 'polly', voiceId: 'Arthur', meta: { languageCode: 'en-GB' }, builtIn: true },
  { id: 'polly-brian', label: 'Brian — British male (Amazon Polly)', provider: 'polly', voiceId: 'Brian', meta: { languageCode: 'en-GB' }, builtIn: true },
  { id: 'polly-emma', label: 'Emma — British female (Amazon Polly)', provider: 'polly', voiceId: 'Emma', meta: { languageCode: 'en-GB' }, builtIn: true },
  { id: 'polly-niamh', label: 'Niamh — Irish female (Amazon Polly)', provider: 'polly', voiceId: 'Niamh', meta: { languageCode: 'en-IE' }, builtIn: true },
  { id: 'polly-kajal', label: 'Kajal — Indian English female (Amazon Polly)', provider: 'polly', voiceId: 'Kajal', meta: { languageCode: 'en-IN' }, builtIn: true },
];

function load() {
  try {
    const store = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    // Voices from retired providers (ElevenLabs, Cartesia) are hidden, not deleted.
    return { voices: store.voices ?? [], assignments: store.assignments ?? {} };
  } catch {
    return { voices: [], assignments: {} };
  }
}

function save(store) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, DATA_FILE); // atomic replace: no half-written file on crash
}

export function listVoices() {
  const store = load();
  // Only this tenant's voices exist here (voices from before tenants count as 'default').
  const usable = store.voices.filter((v) => PROVIDERS.includes(v.provider) && (v.tenantId ?? 'default') === tenantId());
  return { voices: [...BUILT_IN_VOICES, ...usable], assignments: store.assignments };
}

// A voice that can be used: cloned voices must pass the cloning guardrails (clone-guard.js).
export function findVoice(id) {
  const voice = listVoices().voices.find((v) => v.id === id);
  return voice && guardVoice(voice).ok ? voice : undefined;
}

export function addVoice({ label, provider, engine, voiceId, consent, source, region, meta }) {
  if (!PROVIDERS.includes(provider)) throw new Error('Unknown provider');
  if (!label?.trim() || !voiceId?.trim()) throw new Error('Label and voice ID are required');
  const store = load();
  const voice = {
    id: `v-${crypto.randomUUID().slice(0, 8)}`,
    tenantId: tenantId(),
    label: label.trim(),
    provider,
    ...(provider === 'clone' && { engine: engine ?? 'chatterbox' }),
    voiceId: voiceId.trim(),
    source: source ?? 'manual',
    region: region || null,
    consent: consent ?? null,
    meta: meta ?? null,
    createdAt: new Date().toISOString(),
  };
  store.voices.push(voice);
  save(store);
  return voice;
}

export function removeVoice(id) {
  const store = load();
  const voice = store.voices.find((v) => v.id === id);
  store.voices = store.voices.filter((v) => v.id !== id);
  for (const [key, voiceId] of Object.entries(store.assignments)) {
    if (voiceId === id) delete store.assignments[key];
  }
  save(store);
  return voice;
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

// The Deepgram Voice Agent `agent.speak` block. Only Deepgram voices go here;
// clones run on the pipeline engine instead.
export function speakConfig(voice, fallbackVoice) {
  const dg = voice.provider === 'deepgram' ? voice : fallbackVoice;
  return { provider: { type: 'deepgram', model: dg.voiceId } };
}
