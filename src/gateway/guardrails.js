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

// ---- Personal data masking ----------------------------------------------------
//
// Whoever says it (trainee or AI caller), personal data is replaced before it is
// shown on screen, stored, scored or sent to the LLM. The default style swaps in
// a standard dummy value in the same format, so the conversation still reads
// naturally ("my NI number is QQ 12 34 56 C"); PII_MASK_STYLE=label gives
// "[NI number]" instead. The dummies are reserved values that are never real:
//   QQ 12 34 56 C   HMRC's example NI number (QQ is never issued)
//   07700 900000    Ofcom's drama range (never allocated)
//   01/01/1900      placeholder date of birth
// Every dummy matches its own pattern, so masking twice changes nothing.

export const DUMMY = {
  ni: 'QQ 12 34 56 C',
  dob: '01/01/1900',
  email: 'name@example.com',
  card: '0000 0000 0000 0000',
  phone: '07700 900000',
  sortCode: '00-00-00',
  account: '00000000',
  postcode: 'AA1 1AA',
};
const LABEL = {
  ni: '[NI number]', dob: '[date of birth]', email: '[email]', card: '[card number]',
  phone: '[phone number]', sortCode: '[sort code]', account: '[account number]', postcode: '[postcode]',
};

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY = '(?:[0-3]?\\d)(?:st|nd|rd|th)?';
const YEAR = '(?:(?:19|20)\\d{2})';
const NUMERIC_DATE = '\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2})';
// "12th of March", "the 12th of March", "March 12th", "the March 12" (as live STT sometimes writes it).
const WRITTEN_DATE = `(?:(?:the\\s+)?(?:${DAY}\\s+(?:of\\s+)?${MONTH}|${MONTH}\\s+(?:the\\s+)?${DAY}))`;
// Speech recognition may put a full stop between the date and the year.
const YEAR_SEP = '[,.]?\\s+';
// A date after "born", "date of birth", "DOB" or "birthday" is a date of birth, year or not.
const DOB_CONTEXT = new RegExp(
  `\\b((?:born(?:\\s+on)?|date\\s+of\\s+birth|d\\.?o\\.?b\\.?|birthday)(?:\\s+is)?[:,]?\\s+)((?:the\\s+)?${NUMERIC_DATE}|${WRITTEN_DATE}(?:${YEAR_SEP}${YEAR})?)`,
  'gi',
);
// Without those words, a full date whose year is 10+ years ago is treated as one too.
const FULL_DATE = new RegExp(`\\b(?:\\d{1,2}[/.-]\\d{1,2}[/.-](${YEAR})|${WRITTEN_DATE}${YEAR_SEP}(${YEAR}))\\b`, 'gi');
const oldEnough = (year) => Number(year) <= new Date().getFullYear() - 10;

// [kind, pattern, replace(match, value)]. Order matters: dates before sort codes
// (12-03-84), cards before phone numbers.
const PII = [
  ['dob', DOB_CONTEXT, (m, value, prefix) => `${prefix}${value}`],
  ['dob', FULL_DATE, (m, value, y1, y2) => (oldEnough(y1 ?? y2) ? value : m)],
  // Any two-letter prefix: masking a little too much is the safe side.
  ['ni', /\b[A-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/gi],
  ['email', /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g],
  // Card layouts only (4-4-4-4, Amex 4-6-5, or one unbroken run), so a date next to a phone number isn't caught.
  ['card', /\b(?:(?:\d{4}[ -]?){3}\d{4}|\d{4}[ -]?\d{6}[ -]?\d{5}|\d{13,19})\b/g],
  ['phone', /(?:\+44\s?|\b0)(?:\d[\s-]?){9,10}\b/g],
  ['account', /\b(account(?:\s+number)?(?:\s+is)?[:,]?\s*)\d{8}\b/gi, (m, value, prefix) => `${prefix}${value}`],
  ['sortCode', /\b\d{2}-\d{2}-\d{2}\b/g],
  ['postcode', /\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/gi],
];

// ---- Spoken numbers -------------------------------------------------------------
// Voice agents and the LLM often write numbers as words ("a b one two three four
// five six c", "nineteen eighty four"). These are turned into digits first, but
// only where they look like data: runs of 2+ digit words, years, and ordinals
// next to a month. "One of my kids" or "wait a second" are left alone.

const DIGIT_WORD = { zero: 0, oh: 0, nought: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const UNIT = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEEN = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ORD_UNIT = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9 };
const ORD = {
  ...ORD_UNIT, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16,
  seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30,
};
const alt = (o) => Object.keys(o).join('|');
const suffix = (n) => (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');

const SPOKEN_DIGITS = new RegExp(`\\b(?:(?:double|triple)\\s+)?(?:${alt(DIGIT_WORD)})(?:[\\s,-]+(?:(?:double|triple)\\s+)?(?:${alt(DIGIT_WORD)})\\b)+`, 'gi');
const TWO_DIGIT = `(?:(?:${alt(TENS)})(?:[\\s-]+(?:${alt(UNIT)}))?|${alt(TEEN)}|oh\\s+(?:${alt(UNIT)}))`;
const SPOKEN_YEAR = new RegExp(`\\b(?:(nineteen|twenty)\\s+(${TWO_DIGIT})|two\\s+thousand(?:\\s+and)?(?:\\s+(${TWO_DIGIT}|${alt(UNIT)}))?)\\b`, 'gi');
const ORD_WORD = `(?:(?:twenty|thirty)[\\s-]+(?:${alt(ORD_UNIT)})|${alt(ORD)})`;
const ORD_BEFORE_MONTH = new RegExp(`\\b(${ORD_WORD})(?=\\s+(?:of\\s+)?${MONTH}\\b)`, 'gi');
const ORD_AFTER_MONTH = new RegExp(`\\b(${MONTH}\\s+(?:the\\s+)?)(${ORD_WORD})\\b`, 'gi');

function twoDigit(words) {
  const w = words.toLowerCase().split(/[\s-]+/);
  if (w[0] === 'oh') return UNIT[w[1]];
  if (TEEN[w[0]] !== undefined) return TEEN[w[0]];
  return TENS[w[0]] + (UNIT[w[1]] ?? 0);
}
function ordinal(words) {
  const w = words.toLowerCase().split(/[\s-]+/);
  const n = w.length === 2 ? TENS[w[0]] + ORD_UNIT[w[1]] : ORD[w[0]];
  return `${n}${suffix(n)}`;
}

export function spokenNumbers(text) {
  return text
    .replace(SPOKEN_YEAR, (m, century, rest, after2000) => {
      if (century) return String((century.toLowerCase() === 'nineteen' ? 1900 : 2000) + twoDigit(rest));
      if (!after2000) return '2000';
      return String(2000 + (UNIT[after2000.toLowerCase()] ?? twoDigit(after2000)));
    })
    .replace(ORD_BEFORE_MONTH, (m, o) => ordinal(o))
    .replace(ORD_AFTER_MONTH, (m, month, o) => `${month}${ordinal(o)}`)
    .replace(SPOKEN_DIGITS, (m) =>
      m.toLowerCase().split(/[\s,-]+/).reduce((acc, w, i, all) => {
        if (w === 'double' || w === 'triple') return acc;
        const times = all[i - 1] === 'double' ? 2 : all[i - 1] === 'triple' ? 3 : 1;
        return acc + String(DIGIT_WORD[w]).repeat(times);
      }, ''),
    )
    // Spelt-out letters before a number ("a b 123456 c") become one block: "AB 123456 C".
    .replace(/\b([a-z])\s+([a-z])\s+(\d{6})\s*([a-d])\b/gi, (m, a, b, d, c) => `${a}${b} ${d} ${c}`.toUpperCase());
}

// Returns the masked text. `found` (optional array) collects the kinds replaced.
function applyPatterns(text, style, found) {
  let out = text;
  for (const [kind, re, build] of PII) {
    const value = style === 'label' ? LABEL[kind] : DUMMY[kind];
    out = out.replace(re, (m, ...groups) => {
      const next = build ? build(m, value, ...groups) : value;
      if (next !== m && found && !found.includes(kind)) found.push(kind);
      return next;
    });
  }
  return out;
}

export function maskPii(text, { style = config.guardrails.piiStyle, found } = {}) {
  if (!text) return text;
  // Spoken numbers are rewritten only if that reveals something to mask, so other text reads as said.
  const digits = spokenNumbers(text);
  const source = digits !== text && applyPatterns(digits, 'dummy') !== digits ? digits : text;
  return applyPatterns(source, style, found);
}

// What the screen, the score and the LLM see during a call.
export const forDisplay = (text) => (config.guardrails.maskLiveTranscripts ? maskPii(text) : text);

// Live speech recognition sends a turn in pieces ("AB123456" | "C."), so a piece on
// its own may not match. While someone is still speaking, runs of 3+ digits are
// hidden as well; the finished turn then shows the proper dummy values.
const DIGIT_RUN = /(?<![\d/-])\d(?:\s?\d){2,}(?![\d/-])/g;
export const forLiveDisplay = (text) =>
  config.guardrails.maskLiveTranscripts
    ? maskPii(text).replace(DIGIT_RUN, (m) => (Object.values(DUMMY).some((d) => d.includes(m)) ? m : '•••'))
    : text;

// forDisplay for one finished turn, with a metric and an audit line (kinds only, never values).
export function maskTurn(text, { callId, role } = {}) {
  if (!config.guardrails.maskLiveTranscripts) return text;
  const found = [];
  const out = maskPii(text, { found });
  for (const kind of found) count('voice_pii_masked_total', { kind, role: role ?? 'unknown' });
  if (found.length) audit('pii_masked', { callId, role, kinds: found });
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
