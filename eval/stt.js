// Speech-to-text evaluation. Streams every clip of the test set through the
// same live adapters the calls use (src/gateway), then reports word error rate
// by engine, line condition and accent, key-term recall and delay.
//
//   node eval/stt.js --providers deepgram,whisper,transcribe --concurrency 4
//
// --speed 1 streams in real time, so delays are what a caller would see. A
//   higher speed finishes sooner but delay figures are then not reported.
// --limit N tests only the first N clips per condition (a quick check).
// --keyterms FILE one term per line (default: the app's UK slang list).
// --rescore DIR  re-score a finished run (after changing the normaliser or the
//   key terms) without transcribing again.

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { gateway } from '../src/gateway/index.js';
import { decodeWav } from '../src/dsp.js';
import { sttKeyterms } from '../src/uk-slang.js';
import { wordErrors, keytermHits, corpusWer, percentile } from './lib/wer.js';
import { args, pool, stamp, writeCsv } from './lib/util.js';
import { writeSttReport } from './lib/report.js';

const opts = args({ set: 'eval/work/set.json', providers: 'deepgram', conditions: '', concurrency: '4', speed: '1', out: '' });
const previous = opts.rescore ? JSON.parse(fs.readFileSync(path.join(opts.rescore, 'results.json'), 'utf8')) : null;
const set = JSON.parse(fs.readFileSync(previous?.set ?? opts.set, 'utf8'));
const providers = previous?.providers ?? opts.providers.split(',').map((s) => s.trim());
const conditions = previous?.conditions ?? (opts.conditions ? opts.conditions.split(',') : set.conditions);
const speed = previous?.speed ?? Number(opts.speed);
const keyterms = opts.keyterms
  ? fs.readFileSync(opts.keyterms, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  : previous?.keyterms ?? sttKeyterms(null);
const outDir = opts.rescore || opts.out || path.join('eval', 'results', `stt-${stamp()}`);
fs.mkdirSync(outDir, { recursive: true });

let items = set.items.filter((i) => conditions.includes(i.condition));
if (opts.limit) {
  const per = Number(opts.limit);
  const seen = {};
  items = items.filter((i) => (seen[i.condition] = (seen[i.condition] ?? 0) + 1) <= per);
}

const CHUNK_MS = 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Where speech ends in the clip (last 20 ms frame within 35 dB of the peak).
function speechEndSeconds(pcm, rate) {
  const frame = Math.round(rate * 0.02);
  const energies = [];
  for (let i = 0; i + frame * 2 <= pcm.length; i += frame * 2) {
    let s = 0;
    for (let j = i; j < i + frame * 2; j += 2) s += pcm.readInt16LE(j) ** 2;
    energies.push(Math.sqrt(s / frame));
  }
  const peak = Math.max(...energies, 1);
  let last = energies.length - 1;
  while (last > 0 && 20 * Math.log10((energies[last] + 1e-9) / peak) < -35) last--;
  return ((last + 1) * frame) / rate;
}

async function runOne(provider, item) {
  const { pcm, sampleRate } = decodeWav(fs.readFileSync(item.path));
  // Speech timing is the same in every condition; measure it on the clean copy,
  // because added noise hides where speech really ends.
  const clean = set.items.find((i) => i.id === item.id && i.condition === 'clean');
  const ref = clean && clean !== item ? decodeWav(fs.readFileSync(clean.path)) : { pcm, sampleRate };
  const speechEnd = speechEndSeconds(ref.pcm, ref.sampleRate);
  const finals = [];
  let lastFinalAt = null;
  let firstPartialAt = null;
  let error = null;
  let opened;
  const ready = new Promise((r) => (opened = r));

  const stream = gateway.stt.open(provider, {
    keyterms,
    onOpen: () => opened(),
    onError: (err) => {
      error ??= err.message;
      opened();
    },
    onEvent: (e) => {
      if (e.type !== 'LiveTranscript' || !e.text?.trim()) return;
      if (!e.isFinal) firstPartialAt ??= performance.now();
      else {
        finals.push(e.text.trim());
        lastFinalAt = performance.now();
      }
    },
  }, { callId: `eval-${item.id}`, scenario: 'eval' });

  await Promise.race([ready, sleep(15000)]);
  if (error) {
    stream.close();
    return { error };
  }
  const bytesPerChunk = Math.round((sampleRate * CHUNK_MS) / 1000) * 2;
  const start = performance.now();
  for (let off = 0, n = 0; off < pcm.length; off += bytesPerChunk, n++) {
    stream.send(pcm.subarray(off, off + bytesPerChunk));
    const due = start + ((n + 1) * CHUNK_MS) / speed;
    const wait = due - performance.now();
    if (wait > 0) await sleep(wait);
  }
  // A short tail of silence, as on a real line, lets endpointing fire naturally.
  const silence = Buffer.alloc(bytesPerChunk);
  for (let n = 0; n < 5; n++) {
    stream.send(silence);
    await sleep(CHUNK_MS / speed);
  }
  await stream.finish();
  const speechEndWall = start + (speechEnd * 1000) / speed;
  return {
    hypothesis: finals.join(' '),
    error,
    finalDelay: speed === 1 && lastFinalAt ? (lastFinalAt - speechEndWall) / 1000 : null,
    firstWordsDelay: speed === 1 && firstPartialAt ? (firstPartialAt - start) / 1000 : null,
  };
}

const score = (r) => {
  const scored = r.error && !r.hypothesis ? null : wordErrors(r.reference, r.hypothesis ?? '');
  const kt = scored ? keytermHits(r.reference, r.hypothesis ?? '', keyterms) : null;
  return {
    ...r, words: scored?.n ?? 0, errors: scored?.errors ?? null, sub: scored?.sub, del: scored?.del, ins: scored?.ins,
    keytermsPresent: kt?.present ?? 0, keytermsFound: kt?.found ?? 0,
  };
};

const results = previous ? previous.results.map(score) : [];
// Each result is appended to partial.jsonl as it finishes, so a run that is cut off
// keeps its work: run again with the same --out and finished items are skipped.
const partialFile = path.join(outDir, 'partial.jsonl');
const finished = new Map();
if (!previous && fs.existsSync(partialFile)) {
  for (const line of fs.readFileSync(partialFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (!r.error) finished.set(`${r.provider}|${r.condition}|${r.id}`, r);
  }
  if (finished.size) console.log(`Resuming: ${finished.size} results already in ${partialFile}`);
}
const total = items.length * providers.length;
let done = 0;
if (!previous) console.log(`STT evaluation: ${providers.join(', ')} x ${items.length} files (${conditions.join(', ')}), speed ${speed}x, ${opts.concurrency} at a time`);
for (const provider of previous ? [] : providers) {
  const rows = await pool(items, Number(opts.concurrency), async (item) => {
    const kept = finished.get(`${provider}|${item.condition}|${item.id}`);
    if (kept) { done++; return score(kept); }
    const t0 = Date.now();
    let r;
    try {
      r = await runOne(provider, item);
    } catch (err) {
      r = { error: err.message };
    }
    done++;
    if (done % 20 === 0 || done === total) console.log(`  ${done}/${total}`);
    const row = {
      provider, id: item.id, condition: item.condition, accent: item.accent ?? 'unknown', speaker: item.speaker ?? '',
      seconds: item.seconds, reference: item.text, hypothesis: r.hypothesis ?? '', error: r.error ?? null,
      finalDelay: r.finalDelay, firstWordsDelay: r.firstWordsDelay, wallSeconds: (Date.now() - t0) / 1000,
    };
    fs.appendFileSync(partialFile, JSON.stringify(row) + '\n');
    return score(row);
  });
  results.push(...rows);
}

// ---- summarise ---------------------------------------------------------------------
function summarise(rows) {
  const ok = rows.filter((r) => r.errors !== null);
  const w = corpusWer(ok.map((r) => ({ errors: r.errors, n: r.words })));
  const kp = ok.reduce((a, r) => a + r.keytermsPresent, 0);
  const kf = ok.reduce((a, r) => a + r.keytermsFound, 0);
  const delays = ok.map((r) => r.finalDelay).filter((x) => x !== null);
  return {
    files: rows.length, failed: rows.length - ok.length, ...w,
    keytermRecall: kp ? kf / kp : null, keytermsPresent: kp,
    delayMedian: percentile(delays, 0.5), delayP95: percentile(delays, 0.95),
  };
}

const groups = new Map();
const add = (key, row) => (groups.has(key) ? groups.get(key).push(row) : groups.set(key, [row]));
for (const r of results) {
  add(JSON.stringify([r.provider, r.condition, 'All accents']), r);
  add(JSON.stringify([r.provider, r.condition, r.accent]), r);
}
const summary = [...groups].map(([k, rows]) => {
  const [provider, condition, accent] = JSON.parse(k);
  return { provider, condition, accent, ...summarise(rows) };
});

fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ created: previous?.created ?? new Date().toISOString(), rescored: previous ? new Date().toISOString() : undefined, set: previous?.set ?? opts.set, speed, providers, conditions, keyterms, results, summary }, null, 2));
writeCsv(path.join(outDir, 'results.csv'), results);
writeCsv(path.join(outDir, 'summary.csv'), summary);
const providerLabels = Object.fromEntries(providers.map((p) => [p, gateway.stt.label(p)]));
writeSttReport(outDir, { summary, results, speed, providerLabels, set });
console.log(`\nReport: ${path.join(outDir, 'report.html')}`);
for (const s of summary.filter((x) => x.accent === 'All accents')) {
  console.log(`  ${providerLabels[s.provider].padEnd(32)} ${s.condition.padEnd(7)} WER ${(s.wer * 100).toFixed(1)}% [${(s.low * 100).toFixed(1)}-${(s.high * 100).toFixed(1)}]  failed ${s.failed}/${s.files}`);
}
process.exit(0);
