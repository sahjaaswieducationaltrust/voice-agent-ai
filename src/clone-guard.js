// Voice cloning guardrails. A cloned voice is created, and later used, only if:
//   1. the voice owner consented: they read the consent statement aloud in one of
//      the samples, and speech recognition confirms it (plus a named collector);
//   2. the voice belongs to this tenant (TENANT_ID): voices from another tenant are
//      never listed or used;
//   3. a signed consent record is stored: consent.json beside the samples, with a
//      SHA-256 of every sample and an HMAC-SHA256 signature. If the record is
//      missing or has been edited, the voice is blocked.
//
// Next step (needs the GPU audio service): speaker verification, i.e. check the
// consent recording and the samples are the same person (ECAPA-TDNN voiceprints).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { count } from './gateway/telemetry.js';

export const SAMPLES_DIR = path.resolve(config.dataDir, 'voice-samples');
const KEY_FILE = path.resolve(config.dataDir, 'consent-signing.key');
export const STATEMENT_VERSION = 1;

export const tenantId = () => config.cloneGuard.tenantId;

// What the speaker reads aloud.
export const consentStatement = (speaker) =>
  `I, ${speaker || '[full name]'}, agree to my voice being cloned for caseworker training.`;

let key;
function signingKey() {
  if (key) return key;
  if (config.cloneGuard.consentKey) return (key = config.cloneGuard.consentKey);
  try {
    key = fs.readFileSync(KEY_FILE, 'utf8').trim();
  } catch {
    key = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
    fs.writeFileSync(KEY_FILE, key, { mode: 0o600 });
  }
  return key;
}

// Stable JSON (sorted keys), so the same record always gives the same signature.
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const hmac = (body) => crypto.createHmac('sha256', signingKey()).update(canonical(body)).digest('hex');
export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---- Rule 1: the voice owner consented ---------------------------------------------

const words = (s) => s.toLowerCase().replace(/[^a-z ]+/g, ' ').split(/\s+/).filter(Boolean);

// Does a transcript contain the consent statement? Speech recognition may spell the
// name differently, so the four key words are required and the name is recorded.
export function heardConsent(transcript, speaker) {
  const w = words(transcript ?? '');
  const has = (re) => w.some((x) => re.test(x));
  const keyWords = {
    agree: has(/^(agree|agreed|consent|consented)$/),
    voice: has(/^voices?$/),
    cloned: has(/^(clone|cloned|cloning)$/),
    training: has(/^training$/),
  };
  const first = words(speaker ?? '')[0];
  return {
    ok: Object.values(keyWords).every(Boolean),
    missing: Object.keys(keyWords).filter((k) => !keyWords[k]),
    nameHeard: Boolean(first && w.includes(first)),
  };
}

// ---- Rule 3: signed consent record ---------------------------------------------------

export function signConsent(fields) {
  const body = { version: STATEMENT_VERSION, tenantId: tenantId(), ...fields };
  return { ...body, signature: hmac(body) };
}

export function writeConsent(groupId, record) {
  const file = path.join(SAMPLES_DIR, groupId, 'consent.json');
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
  try {
    fs.chmodSync(file, 0o444); // read-only: the record is evidence, not a working file
  } catch {
    /* not supported on every file system */
  }
  return sha256(fs.readFileSync(file));
}

export function readConsent(groupId) {
  if (!groupId || !/^[\w-]+$/.test(groupId)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(SAMPLES_DIR, groupId, 'consent.json'), 'utf8'));
  } catch {
    return null;
  }
}

function verifyRecord(record, groupId) {
  if (!record?.signature) return 'no signed consent record';
  const { signature, ...body } = record;
  const expected = hmac(body);
  if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    return 'consent record has been changed since it was signed';
  }
  for (const s of record.samples ?? []) {
    try {
      if (sha256(fs.readFileSync(path.join(SAMPLES_DIR, groupId, s.file))) !== s.sha256) return `sample ${s.file} has been changed`;
    } catch {
      return `sample ${s.file} is missing`;
    }
  }
  if (record.tenantId !== tenantId()) return 'consent was given to another tenant';
  return null;
}

// ---- Use-time check, applied to every voice ----------------------------------------

const cache = new Map(); // voice id -> { at, result }

// { ok, rule?, reason? }. Stock voices always pass. Results are cached for a minute.
export function guardVoice(voice) {
  if (!voice || voice.provider !== 'clone') return { ok: true };
  const hit = cache.get(voice.id);
  if (hit && Date.now() - hit.at < 60000) return hit.result;
  let result = { ok: true };
  if ((voice.tenantId ?? 'default') !== tenantId()) result = { ok: false, rule: 'tenant', reason: 'Voice belongs to another tenant' };
  else {
    const groupId = voice.meta?.samples;
    const problem = verifyRecord(readConsent(groupId), groupId);
    if (problem) result = { ok: false, rule: 'consent', reason: `Blocked: ${problem}. Re-clone the voice with consent.` };
  }
  if (!hit || hit.result.ok !== result.ok) count('voice_clone_guard_total', { rule: result.rule ?? 'all', outcome: result.ok ? 'pass' : 'block' });
  cache.set(voice.id, { at: Date.now(), result });
  return result;
}

export const forgetVoice = (id) => cache.delete(id);
