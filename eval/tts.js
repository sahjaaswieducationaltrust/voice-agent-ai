// Caller voice evaluation. Generates every test sentence with each voice through
// the gateway (the same path a call uses), measures time to first audio and
// real-time factor, transcribes each clip back to catch skipped or garbled
// words, and builds a blind listening page for human scoring.
//
//   node eval/tts.js --voices dg-draco,polly-amy,v-1234abcd --stt deepgram
//
// Voice ids are those in the app's voice library (Voices page or data/voices.json).
// --line phone|mobile also writes phone-line versions for the listening test.

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { gateway } from '../src/gateway/index.js';
import { findVoice, listVoices } from '../src/voices.js';
import { transcribeAudio } from '../src/deepgram.js';
import { whisperTranscribe } from '../src/audio-service.js';
import { encodeWav, applyLine, pcm16ToFloat, floatToPcm16 } from '../src/dsp.js';
import { wordErrors, corpusWer, percentile } from './lib/wer.js';
import { args, stamp, writeCsv, esc } from './lib/util.js';
import { writeTtsReport } from './lib/report.js';

const RATE = 24000;
const opts = args({ voices: '', sentences: 'eval/data/sentences.txt', stt: 'deepgram', out: '', limit: '' });
if (!opts.voices) {
  console.log('Pass --voices with ids from the library:');
  for (const v of listVoices().voices) console.log(`  ${v.id.padEnd(14)} ${v.label}`);
  process.exit(1);
}
const voices = opts.voices.split(',').map((id) => {
  const v = findVoice(id.trim());
  if (!v) throw new Error(`Unknown voice id "${id}"`);
  return v;
});
let sentences = fs.readFileSync(opts.sentences, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
if (opts.limit) sentences = sentences.slice(0, Number(opts.limit));
const outDir = opts.out || path.join('eval', 'results', `tts-${stamp()}`);
fs.mkdirSync(path.join(outDir, 'audio'), { recursive: true });

async function heardBack(wav) {
  if (opts.stt === 'whisper') return (await whisperTranscribe(wav, 'audio/wav')).text;
  return (await transcribeAudio(wav, 'audio/wav', { diarize: false })).transcript;
}

const results = [];
console.log(`Voice evaluation: ${voices.length} voices x ${sentences.length} sentences, heard back by ${opts.stt}`);
for (const voice of voices) {
  const engine = gateway.tts.providerName(voice);
  for (const [i, text] of sentences.entries()) {
    const row = { voice: voice.id, engine, n: i + 1, text, heard: '', firstAudio: null, genSeconds: null, audioSeconds: null, error: null };
    try {
      const t0 = performance.now();
      const parts = [];
      // No fallback voice: a failure must count against this voice.
      for await (const pcm of gateway.tts.stream(voice, text, { sampleRate: RATE })) {
        row.firstAudio ??= (performance.now() - t0) / 1000;
        parts.push(pcm);
      }
      row.genSeconds = (performance.now() - t0) / 1000;
      const pcm = Buffer.concat(parts);
      row.audioSeconds = pcm.length / 2 / RATE;
      const wav = encodeWav(pcm, RATE);
      row.file = `audio/${voice.id}-${String(i + 1).padStart(2, '0')}.wav`;
      fs.writeFileSync(path.join(outDir, row.file), wav);
      if (opts.line) {
        const line = floatToPcm16(applyLine(pcm16ToFloat(pcm), RATE, opts.line));
        fs.writeFileSync(path.join(outDir, row.file.replace('.wav', `-${opts.line}.wav`)), encodeWav(line, RATE));
      }
      row.heard = await heardBack(wav);
      Object.assign(row, wordErrors(text, row.heard));
      row.words = row.n;
      row.n = i + 1;
    } catch (err) {
      row.error = err.message;
    }
    results.push(row);
    process.stdout.write(row.error ? 'x' : '.');
  }
  console.log(` ${voice.label}`);
}

const voiceLabels = Object.fromEntries(voices.map((v) => [v.id, v.label]));
const summary = voices.map((v) => {
  const rows = results.filter((r) => r.voice === v.id);
  const ok = rows.filter((r) => !r.error);
  const gen = ok.reduce((a, r) => a + r.genSeconds, 0);
  const aud = ok.reduce((a, r) => a + r.audioSeconds, 0);
  return {
    voice: v.id, engine: gateway.tts.providerName(v), sentences: rows.length, failed: rows.length - ok.length,
    firstAudioMedian: percentile(ok.map((r) => r.firstAudio), 0.5), firstAudioP95: percentile(ok.map((r) => r.firstAudio), 0.95),
    rtf: aud ? gen / aud : null, ...corpusWer(ok.map((r) => ({ errors: r.errors, n: r.words }))),
  };
});

fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ created: new Date().toISOString(), stt: opts.stt, voices: voiceLabels, results, summary }, null, 2));
writeCsv(path.join(outDir, 'results.csv'), results);
writeTtsReport(outDir, { summary, results, voiceLabels, sttLabel: gateway.stt.label(opts.stt) });
writeListeningTest(outDir, results.filter((r) => !r.error), voices);
console.log(`\nReport: ${path.join(outDir, 'report.html')}\nListening test: ${path.join(outDir, 'listening.html')}`);
for (const s of summary) console.log(`  ${voiceLabels[s.voice].padEnd(48)} first audio ${s.firstAudioMedian?.toFixed(2)} s, RTF ${s.rtf?.toFixed(2)}, round-trip WER ${(s.wer * 100).toFixed(1)}%`);
process.exit(0);

// Blind listening test: clips in random order under codes, rated 1-5 for
// naturalness and for sounding like a real local caller. Ratings stay in the
// listener's browser until exported as CSV; voice names are only in key.csv.
function writeListeningTest(dir, rows, voiceList) {
  const codes = new Map(voiceList.map((v, i) => [v.id, `Voice ${String.fromCharCode(65 + i)}`]));
  writeCsv(path.join(dir, 'key.csv'), voiceList.map((v) => ({ code: codes.get(v.id), voice: v.id, label: v.label })));
  let seed = 7;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const clips = rows.map((r) => ({ src: r.file, code: codes.get(r.voice), text: r.text }));
  for (let i = clips.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [clips[i], clips[j]] = [clips[j], clips[i]];
  }
  // Neutral file names, so the voice can't be guessed from the link.
  fs.mkdirSync(path.join(dir, 'listen'), { recursive: true });
  clips.forEach((c, i) => {
    c.id = `c${i + 1}`;
    c.file = `listen/${c.id}.wav`;
    fs.copyFileSync(path.join(dir, c.src), path.join(dir, c.file));
  });
  writeCsv(path.join(dir, 'clips.csv'), clips.map((c) => ({ clip: c.id, voice_code: c.code, text: c.text })));
  const items = clips.map((c, k) => `<tr data-id="${c.id}"><td>${k + 1}</td><td><audio controls preload="none" src="${esc(c.file)}"></audio><div class="t">${esc(c.text)}</div></td>
<td>${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="${c.id}-nat" value="${n}">${n}</label>`).join(' ')}</td>
<td>${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="${c.id}-loc" value="${n}">${n}</label>`).join(' ')}</td></tr>`).join('');
  fs.writeFileSync(path.join(dir, 'listening.html'), `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Blind listening test</title>
<style>body{font:14px system-ui,Arial,sans-serif;max-width:1000px;margin:24px auto;padding:0 16px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:6px;text-align:left;vertical-align:top}.t{color:#555;font-size:13px;margin-top:4px}label{margin-right:6px}audio{width:280px}</style></head><body>
<h1>Blind listening test</h1>
<p>Your name or initials: <input id="who"> &nbsp; Where you're from: <input id="from"></p>
<p>Play each clip and score it 1 (poor) to 5 (excellent). <b>Natural:</b> does it sound like a real person? <b>Local:</b> does it sound like a real caller from where it's meant to be? Voice names are hidden. Your scores are saved in this browser; press <b>Export</b> when done and send the file back.</p>
<table><tr><th>#</th><th>Clip</th><th>Natural</th><th>Local</th></tr>${items}</table>
<p><button id="export">Export my scores (CSV)</button></p>
<script>
const KEY='listening-'+location.pathname;const saved=JSON.parse(localStorage.getItem(KEY)||'{}');
for(const [k,v] of Object.entries(saved)){const el=document.querySelector('input[name="'+k+'"][value="'+v+'"]');if(el)el.checked=true;}
for(const id of ['who','from']){const el=document.getElementById(id);el.value=saved[id]||'';el.oninput=()=>{saved[id]=el.value;localStorage.setItem(KEY,JSON.stringify(saved));};}
document.addEventListener('change',e=>{if(e.target.type==='radio'){saved[e.target.name]=e.target.value;localStorage.setItem(KEY,JSON.stringify(saved));}});
document.getElementById('export').onclick=()=>{const rows=[['listener','from','clip','natural','local']];
for(const tr of document.querySelectorAll('tr[data-id]')){const id=tr.dataset.id;rows.push([saved.who||'',saved.from||'',id,saved[id+'-nat']||'',saved[id+'-loc']||'']);}
const csv=rows.map(r=>r.map(x=>'"'+String(x).replace(/"/g,'""')+'"').join(',')).join('\\n');
const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='listening-'+(saved.who||'scores')+'.csv';a.click();};
</script></body></html>`);
}
