// Downloads accent groups from the UK and Ireland English Dialect corpus
// (OpenSLR 83, CC BY-SA 4.0, Demirsahin et al., LREC 2020) and writes a test
// manifest with a balanced selection of speakers.
//
//   node eval/fetch-openslr83.js --groups scf,nof,mif,wef,irm --per-group 120
//
// Groups (download size): irm Irish male (164 MB), mif Midlands female (103 MB),
// mim Midlands male (166 MB), nof Northern female (314 MB), nom Northern male (817 MB),
// scf Scottish female (351 MB), scm Scottish male (620 MB), sof Southern female (1.6 GB),
// som Southern male (1.7 GB), wef Welsh female (595 MB), wem Welsh male (757 MB).

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { args, writeCsv } from './lib/util.js';

const BASE = 'https://openslr.elda.org/resources/83';
export const GROUPS = {
  irm: ['irish_english_male', 'Irish', 'male'],
  mif: ['midlands_english_female', 'Midlands', 'female'],
  mim: ['midlands_english_male', 'Midlands', 'male'],
  nof: ['northern_english_female', 'Northern English', 'female'],
  nom: ['northern_english_male', 'Northern English', 'male'],
  scf: ['scottish_english_female', 'Scottish', 'female'],
  scm: ['scottish_english_male', 'Scottish', 'male'],
  sof: ['southern_english_female', 'Southern English', 'female'],
  som: ['southern_english_male', 'Southern English', 'male'],
  wef: ['welsh_english_female', 'Welsh', 'female'],
  wem: ['welsh_english_male', 'Welsh', 'male'],
};

const opts = args({ groups: 'scf,nof,mif,wef,irm', 'per-group': '120', out: 'eval/data/openslr83', manifest: 'eval/data/manifests/openslr83.csv' });
const root = path.resolve(opts.out);
const zips = path.join(root, 'zips');
fs.mkdirSync(zips, { recursive: true });

async function download(url, file) {
  if (fs.existsSync(file)) return;
  console.log(`Downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(`${file}.part`));
  fs.renameSync(`${file}.part`, file);
}

// unzip where available (Linux, Git Bash); otherwise Windows' built-in bsdtar.
function extract(zip, dir) {
  fs.mkdirSync(dir, { recursive: true });
  try {
    execFileSync('unzip', ['-q', '-o', zip, '-d', dir], { stdio: ['ignore', 'ignore', 'inherit'] });
  } catch {
    execFileSync('tar', ['-xf', zip, '-C', dir], { stdio: 'inherit' });
  }
}

function findWavs(dir) {
  const out = new Map();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.wav')) out.set(e.name.slice(0, -4), p);
    }
  };
  walk(dir);
  return out;
}

// Round-robin over speakers so no single speaker dominates a group.
function balanced(rows, n) {
  const bySpeaker = new Map();
  for (const r of rows) {
    if (!bySpeaker.has(r.speaker)) bySpeaker.set(r.speaker, []);
    bySpeaker.get(r.speaker).push(r);
  }
  const lists = [...bySpeaker.values()];
  const picked = [];
  for (let i = 0; picked.length < n && lists.some((l) => i < l.length); i++) {
    for (const l of lists) if (i < l.length && picked.length < n) picked.push(l[i]);
  }
  return picked;
}

const indexFile = path.join(root, 'line_index_all.csv');
await download(`${BASE}/line_index_all.csv`, indexFile);
const index = fs
  .readFileSync(indexFile, 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => {
    const [lineId, fileId, ...text] = line.split(',');
    return { lineId: lineId.trim(), fileId: fileId.trim(), text: text.join(',').trim() };
  });

const rows = [];
for (const code of opts.groups.split(',').map((s) => s.trim())) {
  const g = GROUPS[code];
  if (!g) throw new Error(`Unknown group "${code}". Use: ${Object.keys(GROUPS).join(', ')}`);
  const [name, accent, gender] = g;
  const zip = path.join(zips, `${name}.zip`);
  const dir = path.join(root, name);
  await download(`${BASE}/${name}.zip`, zip);
  if (!fs.existsSync(dir)) extract(zip, dir);
  const wavs = findWavs(dir);
  const items = index
    .filter((r) => r.fileId.startsWith(`${code}_`) && wavs.has(r.fileId))
    .map((r) => ({ ...r, speaker: r.fileId.split('_')[1], path: wavs.get(r.fileId) }));
  const chosen = balanced(items, Number(opts['per-group']));
  console.log(`${accent} ${gender}: ${chosen.length} clips from ${new Set(chosen.map((c) => c.speaker)).size} speakers`);
  for (const c of chosen) {
    rows.push({ id: c.fileId, audio: path.relative(process.cwd(), c.path).replaceAll('\\', '/'), text: c.text, accent, gender, speaker: `${code}_${c.speaker}`, source: 'OpenSLR 83 (CC BY-SA 4.0)' });
  }
}
writeCsv(opts.manifest, rows);
console.log(`Wrote ${rows.length} rows to ${opts.manifest}`);
