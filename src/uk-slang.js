// British English colloquialisms. Used three ways:
//  1. in the AI caller's prompt, so it talks like a real British caller;
//  2. as Deepgram keyterms, so speech-to-text recognises slang from either side;
//  3. as a glossary the UI uses to highlight slang in transcripts.

import { REGIONS, getRegion } from './regions.js';

export const COMMON_SLANG = [
  ['skint', 'having no money'],
  ['quid', 'pound(s) sterling'],
  ['a tenner', 'ten pounds'],
  ['a fiver', 'five pounds'],
  ['gutted', 'very disappointed'],
  ['knackered', 'exhausted'],
  ['fuming', 'very angry'],
  ['cheesed off', 'annoyed'],
  ['taking the mick', 'being unreasonable'],
  ['bang out of order', 'completely unacceptable'],
  ['at the end of my tether', 'out of patience'],
  ["can't be doing with", "can't tolerate"],
  ['kicking off', 'getting angry / causing trouble'],
  ['faff', 'hassle'],
  ['bits and bobs', 'odds and ends'],
  ['cheers', 'thanks / goodbye'],
  ['ta', 'thanks'],
  ['ring', 'phone (verb)'],
  ['proper', 'very / really'],
  ['mate', 'friend / term of address'],
  ['love', 'term of address'],
  ['zero-hours contract', 'job with no guaranteed hours'],
  ['Universal Credit', 'UK benefit'],
  ['me ex', 'my former partner'],
  ['innit', "isn't it / tag question"],
];

// Everyday words that speech-to-text already handles well. Boosting them causes
// false matches in normal speech, so they're never sent as keyterms.
const NOT_KEYTERMS = new Set([
  'dead', 'love', 'ring', 'ta', 'mate', 'proper', 'cheers', 'yow', 'cob', 'aye', 'sound', 'long', 'bare', 'peak', 'pure',
  'wee', 'ken', 'boss', 'pet', 'tidy', 'canny', 'while', 'brew', 'island', 'la', 'gan', 'messages', 'butt', 'where to', 'by there', 'mint',
]);

export function slangGuidance(regionId) {
  const r = getRegion(regionId);
  const common = COMMON_SLANG.map(([w, m]) => `"${w}" (${m})`).join(', ');
  return [
    'Speak like a real person from the UK on the phone, not like a textbook.',
    'Use British spelling, vocabulary and everyday slang naturally: roughly one colloquialism every two or three replies, never forced or stacked.',
    `Common British words you can draw on: ${common}.`,
    r ? `You are from ${r.place} and speak ${r.name} English. Use local words naturally, such as: ${r.slang.map(([w, m]) => `"${w}" (${m})`).join(', ')}. Use local grammar too where it fits.` : '',
    'Use British money and dates ("forty quid", "the 3rd of November"); say "mobile" not "cell", "postcode" not "zip code".',
    'If the call handler uses slang you understand, carry on naturally; if they use jargon you would not know, ask what they mean.',
  ].filter(Boolean).join('\n');
}

export function sttKeyterms(regionId, extra = []) {
  const regional = (getRegion(regionId)?.slang ?? []).map(([w]) => w);
  const terms = [...extra, ...regional, ...COMMON_SLANG.map(([w]) => w)].filter((t) => !NOT_KEYTERMS.has(t));
  return [...new Set(terms)].slice(0, 60);
}

// Glossary for highlighting in the UI: [{ term, meaning, region }]
export function lexicon() {
  const out = COMMON_SLANG.map(([term, meaning]) => ({ term, meaning, region: 'UK-wide' }));
  for (const r of REGIONS) for (const [term, meaning] of r.slang) out.push({ term, meaning, region: r.name });
  return out;
}
