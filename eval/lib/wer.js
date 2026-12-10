// Word error rate, with one text normaliser applied to every engine so the
// comparison is fair: lower case, no punctuation, numbers as digits, common UK/US
// spelling and contraction variants unified.

const ONES = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { hundred: 100, thousand: 1000, million: 1e6 };

const SPELLING = {
  color: 'colour', favor: 'favour', favorite: 'favourite', center: 'centre', organize: 'organise', organized: 'organised',
  realize: 'realise', realized: 'realised', apologize: 'apologise', recognize: 'recognise', program: 'programme',
  okay: 'ok', mister: 'mr', missus: 'mrs', mum: 'mum', mom: 'mum', gonna: 'going to', wanna: 'want to', gotta: 'got to',
  percent: 'percent', 'per cent': 'percent', cannot: 'can not', "can't": 'can not', "won't": 'will not', "n't": ' not',
};

// Turns runs of number words into digits: "six hundred and twenty" -> "620",
// "four seven two" -> "4 7 2" (a spoken digit string stays separate digits).
function wordsToDigits(tokens) {
  const isNum = (w) => w in ONES || w in TENS;
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (!isNum(t) || (t === 'oh' && !(tokens[i + 1] in ONES))) {
      out.push(t);
      i++;
      continue;
    }
    let total = 0;
    let current = 0;
    let last = null; // kind of the previous word: unit | teen | tens | hundred | scale | and
    let j = i;
    for (; j < tokens.length; j++) {
      const w = tokens[j];
      const v = ONES[w];
      if (v !== undefined && v < 10) {
        if (last === 'unit' || last === 'teen') break;
        current += v;
        last = 'unit';
      } else if (v !== undefined) {
        if (last && last !== 'hundred' && last !== 'scale' && last !== 'and') break;
        current += v;
        last = 'teen';
      } else if (w in TENS) {
        if (last && last !== 'hundred' && last !== 'scale' && last !== 'and') break;
        current += TENS[w];
        last = 'tens';
      } else if (w === 'hundred' && (last === 'unit' || last === 'teen')) {
        current *= 100;
        last = 'hundred';
      } else if ((w === 'thousand' || w === 'million') && last && last !== 'and') {
        total += current * SCALES[w];
        current = 0;
        last = 'scale';
      } else if (w === 'and' && (last === 'hundred' || last === 'scale') && isNum(tokens[j + 1] ?? '')) {
        last = 'and';
      } else break;
    }
    out.push(String(total + current));
    i = j;
  }
  return out;
}

export function normalise(text) {
  let s = ` ${String(text).toLowerCase()} `
    .replace(/[‘’ʼ]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/%/g, ' percent ')
    .replace(/£\s?(\d[\d,.]*)/g, '$1 pounds ')
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  for (const [a, b] of Object.entries(SPELLING)) {
    if (a === "n't") s = s.replace(/n't\b/g, b);
    else s = s.replace(new RegExp(`\\b${a.replace(/'/g, "'")}\\b`, 'g'), b);
  }
  s = s
    .replace(/[-–—/]/g, ' ')
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/(^|\s)'+|'+(?=\s|$)/g, ' ')
    .replace(/'s\b/g, 's')
    .replace(/'/g, '');
  // Digits one by one, so "472" and "four seven two" compare equal, and an
  // error in a number counts per digit.
  return wordsToDigits(s.split(/\s+/).filter(Boolean))
    .flatMap((w) => (/^\d+$/.test(w) ? w.split('') : [w]))
    .join(' ');
}

// Edit distance on words. Returns { n, sub, del, ins, errors }.
export function wordErrors(reference, hypothesis) {
  const r = normalise(reference).split(' ').filter(Boolean);
  const h = normalise(hypothesis).split(' ').filter(Boolean);
  const rows = r.length + 1;
  const cols = h.length + 1;
  const d = new Uint32Array(rows * cols);
  for (let i = 0; i < rows; i++) d[i * cols] = i;
  for (let j = 0; j < cols; j++) d[j] = j;
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = r[i - 1] === h[j - 1] ? 0 : 1;
      d[i * cols + j] = Math.min(d[(i - 1) * cols + j] + 1, d[i * cols + j - 1] + 1, d[(i - 1) * cols + j - 1] + cost);
    }
  }
  // Walk back to split the errors by kind.
  let i = r.length;
  let j = h.length;
  let sub = 0;
  let del = 0;
  let ins = 0;
  while (i > 0 || j > 0) {
    const here = d[i * cols + j];
    if (i > 0 && j > 0 && here === d[(i - 1) * cols + j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1)) {
      if (r[i - 1] !== h[j - 1]) sub++;
      i--;
      j--;
    } else if (i > 0 && here === d[(i - 1) * cols + j] + 1) {
      del++;
      i--;
    } else {
      ins++;
      j--;
    }
  }
  return { n: r.length, sub, del, ins, errors: sub + del + ins };
}

// Which key terms that occur in the reference were also recognised.
export function keytermHits(reference, hypothesis, terms) {
  const ref = ` ${normalise(reference)} `;
  const hyp = ` ${normalise(hypothesis)} `;
  const out = { present: 0, found: 0, missed: [] };
  for (const t of terms) {
    const n = normalise(t);
    if (!n || !ref.includes(` ${n} `)) continue;
    out.present++;
    if (hyp.includes(` ${n} `)) out.found++;
    else out.missed.push(t);
  }
  return out;
}

// Corpus WER over items [{ errors, n }] and a 95% bootstrap interval
// (resampling utterances), seeded so reruns give the same interval.
export function corpusWer(items, { iterations = 1000, seed = 42 } = {}) {
  const sum = (arr) => arr.reduce((a, x) => [a[0] + x.errors, a[1] + x.n], [0, 0]);
  const [e, n] = sum(items);
  const wer = n ? e / n : NaN;
  if (items.length < 2) return { wer, low: wer, high: wer, words: n, utterances: items.length };
  let s = seed >>> 0;
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const samples = [];
  for (let k = 0; k < iterations; k++) {
    let be = 0;
    let bn = 0;
    for (let i = 0; i < items.length; i++) {
      const x = items[Math.floor(rand() * items.length)];
      be += x.errors;
      bn += x.n;
    }
    samples.push(bn ? be / bn : 0);
  }
  samples.sort((a, b) => a - b);
  return { wer, low: samples[Math.floor(0.025 * iterations)], high: samples[Math.floor(0.975 * iterations)], words: n, utterances: items.length };
}

export function percentile(values, p) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const idx = (v.length - 1) * p;
  const lo = Math.floor(idx);
  return v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (idx - lo);
}
