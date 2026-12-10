// Guardrail hook points of the Core AI Gateway.
//
// Every transcript, every LLM request and every sentence the caller is about to
// speak passes through check(). Today the built-in policy allows everything,
// counts it, and masks personal data before transcripts are stored. When the
// organisation's guardrail service exists, set GUARDRAILS_URL: each check is then
// POSTed there and its decision applied, with no change to the app.
//
// Guardrail service contract (POST GUARDRAILS_URL):
//   request : { stage: 'transcript' | 'llm_input' | 'llm_output', text, callId, scenario }
//   response: { action: 'allow' | 'mask' | 'block', text?: string, reason?: string }

import { config } from '../config.js';
import { count } from './telemetry.js';
import { audit } from './audit.js';

const STAGES = ['transcript', 'llm_input', 'llm_output'];

// UK-focused personal data patterns, for stored transcripts and logs.
const PII = [
  // Any two-letter prefix: masking a little too much is the safe side.
  [/\b[A-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/gi, '[NI number]'],
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '[email]'],
  [/\b(?:\d[ -]?){13,19}\b/g, '[card number]'],
  [/(?:\+44\s?|\b0)(?:\d[\s-]?){9,10}\b/g, '[phone number]'],
  [/\b\d{2}-\d{2}-\d{2}\b/g, '[sort code]'],
  [/\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/gi, '[postcode]'],
];

export function maskPii(text) {
  let out = text;
  for (const [re, label] of PII) out = out.replace(re, label);
  return out;
}

// Returns { action, text, reason }. Never throws.
export async function check(stage, text, { callId, scenario } = {}) {
  if (!STAGES.includes(stage)) throw new Error(`Unknown guardrail stage ${stage}`);
  const { url, token, timeoutMs, onError } = config.guardrails;
  if (!url || !text) {
    count('voice_guardrail_events_total', { stage, action: 'allow', source: 'builtin' });
    return { action: 'allow', text };
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify({ stage, text, callId, scenario }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    const action = ['allow', 'mask', 'block'].includes(d.action) ? d.action : 'allow';
    count('voice_guardrail_events_total', { stage, action, source: 'service' });
    if (action !== 'allow') audit('guardrail', { stage, action, reason: d.reason ?? null, callId });
    return { action, text: action === 'mask' && typeof d.text === 'string' ? d.text : text, reason: d.reason };
  } catch (err) {
    const action = onError === 'closed' ? 'block' : 'allow';
    count('voice_guardrail_events_total', { stage, action, source: 'error' });
    audit('guardrail_unavailable', { stage, action, error: err.message, callId });
    return { action, text, reason: action === 'block' ? 'Guardrail service unavailable' : undefined };
  }
}

// What gets written to disk: masked unless switched off.
export const forStorage = (text) => (config.guardrails.maskStoredTranscripts ? maskPii(text) : text);
