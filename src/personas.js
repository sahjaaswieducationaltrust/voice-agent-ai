// A "persona" is everything the AI caller and the scorer need for one call.
// Three sources: a training scenario, a region accent test, or an uploaded
// customer recording that the AI continues live.

import crypto from 'node:crypto';
import { getScenario } from './scenarios.js';
import { getRegion } from './regions.js';

export const GENERIC_RUBRIC = [
  'Opening: professional greeting, introduces self, invites the caller to explain',
  'Understanding the caller: follows regional accent and slang correctly; checks meaning politely instead of guessing or ignoring it',
  'Identity & data protection: verifies identity before discussing account details',
  'Empathy: acknowledges feelings and inconvenience, takes ownership',
  'Fact-finding: gathers the key facts needed to resolve the issue',
  'Resolution: clear, accurate next steps and timescales, no false promises; spots any vulnerability',
  'Close: summarises, checks understanding, offers further help',
];

export function scenarioPersona(id) {
  const s = getScenario(id);
  if (!s) return null;
  return { ...s, kind: 'scenario', assignKeys: [s.id, `region:${s.region}`] };
}

export function regionPersona(id) {
  const r = getRegion(id);
  if (!r) return null;
  return {
    id: `region-${r.id}`,
    kind: 'region',
    level: 'Accent test',
    title: `${r.name} caller: ${r.place}`,
    summary: r.persona.situation,
    caller: { name: r.persona.name, role: 'customer' },
    setting: r.persona.setting,
    region: r.id,
    defaultVoice: r.defaultVoice,
    opening: r.persona.opening,
    keyterms: [],
    brief: r.persona.brief,
    rubric: GENERIC_RUBRIC,
    assignKeys: [`region:${r.id}`],
  };
}

// ---- Uploaded recordings continued live by the AI ---------------------------
const replays = new Map();

export function createReplayPersona({ region, turns }) {
  const r = getRegion(region);
  const history = turns
    .filter((t) => t.text?.trim())
    .slice(-60)
    .map((t) => `${t.role === 'agent' ? 'CALL HANDLER' : 'YOU (customer)'}: ${t.text.trim()}`)
    .join('\n');
  const id = crypto.randomUUID();
  const persona = {
    id: `replay-${id.slice(0, 8)}`,
    kind: 'replay',
    level: 'From recording',
    title: 'Continue an uploaded call',
    summary: 'The AI plays the customer from your uploaded recording and continues the conversation with you.',
    caller: { name: 'Customer', role: 'from your recording' },
    setting: 'a UK customer service line',
    region: r?.id ?? null,
    defaultVoice: r?.defaultVoice ?? 'dg-pandora',
    opening: null, // the trainee speaks first
    keyterms: [],
    brief: `You are the CUSTOMER in the phone call transcribed below. Keep their situation, personality, mood, facts and way of speaking exactly.
Invent small consistent details only if asked for something the transcript doesn't cover.
The call has been passed to a new call handler, who will speak first. Pick up from where the conversation left off.

<previous_call>
${history || '(no transcript)'}
</previous_call>`,
    rubric: GENERIC_RUBRIC,
    assignKeys: r ? [`region:${r.id}`] : [],
  };
  replays.set(id, { persona, createdAt: Date.now() });
  for (const [k, v] of replays) if (Date.now() - v.createdAt > 6 * 3600e3) replays.delete(k);
  return id;
}

export function replayPersona(id) {
  return replays.get(id)?.persona ?? null;
}

export function resolvePersona(params) {
  if (params.get('scenario')) return scenarioPersona(params.get('scenario'));
  if (params.get('region')) return regionPersona(params.get('region'));
  if (params.get('replay')) return replayPersona(params.get('replay'));
  return null;
}

export function publicPersona(p) {
  const { brief, rubric, keyterms, opening, assignKeys, ...card } = p;
  return card;
}
