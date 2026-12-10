// Totals the blind listening test. Put the CSV files listeners exported in one
// folder, then:
//
//   node eval/listening-summary.js --run eval/results/tts-2026-12-09-10-00 --scores path/to/exports
//
// Reads clips.csv and key.csv from the run folder (never share those two with
// listeners) and prints mean scores per voice with a 95% interval.

import fs from 'node:fs';
import path from 'node:path';
import { args, parseCsv, writeCsv } from './lib/util.js';
import { PASS } from './lib/report.js';

const opts = args({ run: '', scores: '' });
if (!opts.run || !opts.scores) {
  console.log('Usage: node eval/listening-summary.js --run <tts results folder> --scores <folder of exported CSVs>');
  process.exit(1);
}
const clips = new Map(parseCsv(fs.readFileSync(path.join(opts.run, 'clips.csv'), 'utf8')).map((c) => [c.clip, c.voice_code]));
const key = new Map(parseCsv(fs.readFileSync(path.join(opts.run, 'key.csv'), 'utf8')).map((k) => [k.code, k.label]));

const byVoice = new Map();
const listeners = new Set();
for (const f of fs.readdirSync(opts.scores).filter((f) => f.endsWith('.csv'))) {
  for (const r of parseCsv(fs.readFileSync(path.join(opts.scores, f), 'utf8'))) {
    const code = clips.get(r.clip);
    if (!code) continue;
    listeners.add(r.listener || f);
    if (!byVoice.has(code)) byVoice.set(code, { natural: [], local: [] });
    if (r.natural) byVoice.get(code).natural.push(Number(r.natural));
    if (r.local) byVoice.get(code).local.push(Number(r.local));
  }
}

const stat = (xs) => {
  if (!xs.length) return { mean: NaN, ci: NaN, n: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1));
  return { mean, ci: (1.96 * sd) / Math.sqrt(xs.length), n: xs.length };
};

const rows = [...byVoice].map(([code, v]) => {
  const nat = stat(v.natural);
  const loc = stat(v.local);
  return { voice: key.get(code) ?? code, code, natural: nat.mean.toFixed(2), natural_ci: nat.ci.toFixed(2), local: loc.mean.toFixed(2), local_ci: loc.ci.toFixed(2), ratings: nat.n, meets_local_pass: loc.mean >= PASS.listeningLocal ? 'yes' : 'no' };
}).sort((a, b) => b.local - a.local);

console.log(`${listeners.size} listeners. Pass mark for "sounds local": ${PASS.listeningLocal} or more.\n`);
for (const r of rows) console.log(`${r.voice.padEnd(50)} natural ${r.natural} ±${r.natural_ci}   local ${r.local} ±${r.local_ci}   (${r.ratings} ratings)`);
writeCsv(path.join(opts.run, 'listening-summary.csv'), rows);
