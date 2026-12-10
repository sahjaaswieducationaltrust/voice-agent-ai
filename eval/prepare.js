// Builds the test set: every clip in the manifest(s), in each line condition,
// as 16 kHz mono WAV (what the call pipeline sends to speech recognition).
//
//   node eval/prepare.js --manifests eval/data/manifests/openslr83.csv,eval/data/manifests/staff.csv
//
// Manifest columns: id, audio (path to a 16-bit WAV), text (checked transcript),
// accent, speaker, source. Extra columns are kept.
// Conditions: clean | phone (8 kHz G.711) | mobile (8 kHz, noise at 15 dB, dropouts).
// --noise-dir adds real background noise (e.g. MUSAN WAVs) at --snr dB to the
// mobile condition instead of the synthetic hiss.

import fs from 'node:fs';
import path from 'node:path';
import { decodeWav, encodeWav, pcm16ToFloat, floatToPcm16, resample, applyLine } from '../src/dsp.js';
import { args, parseCsv } from './lib/util.js';

const RATE = 16000;
const opts = args({ manifests: 'eval/data/manifests/openslr83.csv', conditions: 'clean,phone,mobile', out: 'eval/work', snr: '10' });
const conditions = opts.conditions.split(',').map((s) => s.trim());

function loadNoise(dir) {
  if (!dir) return [];
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.toLowerCase().endsWith('.wav')) files.push(p);
    }
  };
  walk(dir);
  return files.slice(0, 200).map((f) => {
    const { pcm, sampleRate } = decodeWav(fs.readFileSync(f));
    return resample(pcm16ToFloat(pcm), sampleRate, RATE);
  });
}

const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length));

function mixNoise(x, noise, snrDb, k) {
  const n = noise[k % noise.length];
  const gain = rms(x) / (rms(n) * 10 ** (snrDb / 20) || 1);
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] + n[(i + k * 997) % n.length] * gain;
  return out;
}

const noise = loadNoise(opts['noise-dir']);
const items = [];
let k = 0;
for (const manifest of opts.manifests.split(',').map((s) => s.trim()).filter(Boolean)) {
  for (const row of parseCsv(fs.readFileSync(manifest, 'utf8'))) {
    if (!row.id || !row.audio || !row.text) continue;
    let audio;
    try {
      const { pcm, sampleRate } = decodeWav(fs.readFileSync(row.audio));
      audio = resample(pcm16ToFloat(pcm), sampleRate, RATE);
    } catch (err) {
      console.warn(`skip ${row.id}: ${err.message}`);
      continue;
    }
    for (const condition of conditions) {
      let y = audio;
      if (condition === 'mobile' && noise.length) y = applyLine(mixNoise(audio, noise, Number(opts.snr), k), RATE, 'phone');
      else y = applyLine(audio, RATE, condition === 'clean' ? 'clear' : condition);
      const file = path.join(opts.out, 'audio', condition, `${row.id}.wav`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, encodeWav(floatToPcm16(y), RATE));
      const { audio: _a, ...meta } = row;
      items.push({ ...meta, condition, path: file.replaceAll('\\', '/'), seconds: +(y.length / RATE).toFixed(2) });
    }
    k++;
  }
}
fs.mkdirSync(opts.out, { recursive: true });
fs.writeFileSync(path.join(opts.out, 'set.json'), JSON.stringify({ created: new Date().toISOString(), rate: RATE, conditions, noise: noise.length ? `${noise.length} files at ${opts.snr} dB` : 'synthetic', items }, null, 2));
const minutes = items.reduce((a, i) => a + i.seconds, 0) / 60;
console.log(`Prepared ${k} clips x ${conditions.length} conditions = ${items.length} files (${minutes.toFixed(1)} min of audio) in ${opts.out}`);
