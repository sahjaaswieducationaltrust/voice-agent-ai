// Evidence reports: a self-contained HTML page (open in any browser, attach to
// an email) plus a Markdown copy for the repository.

import fs from 'node:fs';
import path from 'node:path';
import { esc, pct, secs } from './util.js';

// Pass marks from the proposal; change them here if the panel changes them.
export const PASS = {
  wer: { clean: 0.10, phone: 0.15, mobile: 0.15 },
  sttDelayMedian: 0.5,
  keytermRecall: 0.9,
  ttsFirstAudio: 0.3,
  ttsRoundTripWer: 0.05,
  listeningLocal: 3.5,
};

const COLOURS = ['#2a6fdb', '#e07b39', '#3a9e6f', '#9b59b6', '#c0392b', '#7f8c8d'];

const css = `
body{font:14px/1.45 system-ui,Segoe UI,Arial,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#1d1d1f}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px}p.meta{color:#666;margin:0 0 16px}
table{border-collapse:collapse;width:100%;margin:8px 0 4px}th,td{border:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f4f5f7}td.num{text-align:right;white-space:nowrap}.pass{background:#e5f4e4}.fail{background:#fbebeb}
.note{color:#555;font-size:13px}.ref{color:#555}.hyp{color:#000}svg text{font:12px system-ui,Arial,sans-serif}
code{background:#f4f5f7;padding:1px 4px;border-radius:3px}`;

const cls = (ok) => (ok === null || ok === undefined ? '' : ok ? 'pass' : 'fail');

// Grouped bar chart: one group per category, one bar per series.
function barChart({ title, categories, series, value, max, format }) {
  const W = 1000;
  const left = 160;
  const rowH = 18;
  const groupGap = 12;
  const groupH = series.length * rowH + groupGap;
  const H = 40 + categories.length * groupH + 30;
  const top = Math.max(max, ...categories.flatMap((c) => series.map((s) => value(c, s) ?? 0))) || 1;
  const X = (v) => left + (v / top) * (W - left - 120);
  let y = 36;
  const parts = [`<text x="0" y="18" font-weight="600">${esc(title)}</text>`];
  series.forEach((s, i) => parts.push(`<rect x="${left + i * 190}" y="${H - 18}" width="12" height="12" fill="${COLOURS[i % COLOURS.length]}"/><text x="${left + 18 + i * 190}" y="${H - 8}">${esc(s.label)}</text>`));
  for (const c of categories) {
    parts.push(`<text x="0" y="${y + (series.length * rowH) / 2 + 4}">${esc(c)}</text>`);
    series.forEach((s, i) => {
      const v = value(c, s);
      if (v === null || v === undefined || !Number.isFinite(v)) return;
      parts.push(`<rect x="${left}" y="${y + i * rowH}" width="${Math.max(1, X(v) - left)}" height="${rowH - 4}" fill="${COLOURS[i % COLOURS.length]}"/>`);
      parts.push(`<text x="${X(v) + 6}" y="${y + i * rowH + 11}">${esc(format(v))}</text>`);
    });
    y += groupH;
  }
  if (max) parts.push(`<line x1="${X(max)}" x2="${X(max)}" y1="30" y2="${H - 26}" stroke="#c0392b" stroke-dasharray="4 3"/><text x="${X(max) + 4}" y="30" fill="#c0392b">pass mark</text>`);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(title)}">${parts.join('')}</svg>`;
}

export function writeSttReport(outDir, { summary, results, speed, providerLabels, set }) {
  const providers = Object.keys(providerLabels);
  const conditions = [...new Set(summary.map((s) => s.condition))];
  const accents = [...new Set(summary.map((s) => s.accent))].filter((a) => a !== 'All accents').sort();
  const get = (p, c, a) => summary.find((s) => s.provider === p && s.condition === c && s.accent === a);
  const werPass = (s) => (s && Number.isFinite(s.wer) ? s.wer <= (PASS.wer[s.condition] ?? 0.15) : null);
  const minutes = (results.reduce((a, r) => a + (r.seconds ?? 0), 0) / 60 / Math.max(1, providers.length)).toFixed(1);

  // Scorecard
  const head = '<tr><th>Engine</th><th>Line</th><th>WER (95% CI)</th><th>Worst accent</th><th>Key terms caught</th><th>Delay to final words (median / p95)</th><th>Failed files</th></tr>';
  const rows = [];
  const md = [`# Speech-to-text evaluation`, '', `Test set: ${set.items.length} files, ${minutes} min of audio per engine. Streamed at ${speed}x real time.`, '', '| Engine | Line | WER (95% CI) | Worst accent | Key terms | Delay median / p95 | Failed |', '| --- | --- | --- | --- | --- | --- | --- |'];
  for (const p of providers) {
    for (const c of conditions) {
      const s = get(p, c, 'All accents');
      if (!s) continue;
      const worst = accents.map((a) => get(p, c, a)).filter(Boolean).sort((a, b) => b.wer - a.wer)[0];
      const delayOk = Number.isFinite(s.delayMedian) ? s.delayMedian <= PASS.sttDelayMedian : null;
      const ktOk = s.keytermRecall === null ? null : s.keytermRecall >= PASS.keytermRecall;
      rows.push(`<tr><td>${esc(providerLabels[p])}</td><td>${esc(c)}</td><td class="num ${cls(werPass(s))}">${pct(s.wer)} (${pct(s.low)}–${pct(s.high)})</td><td class="${cls(werPass(worst))}">${worst ? `${esc(worst.accent)}: ${pct(worst.wer)}` : ''}</td><td class="num ${cls(ktOk)}">${s.keytermRecall === null ? 'none in test set' : `${pct(s.keytermRecall, 0)} of ${s.keytermsPresent}`}</td><td class="num ${cls(delayOk)}">${secs(s.delayMedian)} / ${secs(s.delayP95)}</td><td class="num">${s.failed} of ${s.files}</td></tr>`);
      md.push(`| ${providerLabels[p]} | ${c} | ${pct(s.wer)} (${pct(s.low)}–${pct(s.high)}) | ${worst ? `${worst.accent}: ${pct(worst.wer)}` : ''} | ${s.keytermRecall === null ? 'n/a' : pct(s.keytermRecall, 0)} | ${secs(s.delayMedian)} / ${secs(s.delayP95)} | ${s.failed}/${s.files} |`);
    }
  }

  // Charts: WER by accent, one per condition
  const series = providers.map((p) => ({ id: p, label: providerLabels[p] }));
  const charts = conditions.map((c) =>
    barChart({
      title: `Word error rate by accent: ${c} line`,
      categories: accents,
      series,
      value: (a, s) => get(s.id, c, a)?.wer,
      max: PASS.wer[c] ?? 0.15,
      format: (v) => pct(v),
    }),
  );

  // Accent table
  const accHead = `<tr><th>Accent</th><th>Line</th>${providers.map((p) => `<th>${esc(providerLabels[p])}</th>`).join('')}</tr>`;
  const accRows = accents.flatMap((a) =>
    conditions.map((c) => `<tr><td>${esc(a)}</td><td>${esc(c)}</td>${providers.map((p) => {
      const s = get(p, c, a);
      return `<td class="num ${cls(werPass(s))}">${s ? `${pct(s.wer)} <span class="note">(${s.utterances})</span>` : ''}</td>`;
    }).join('')}</tr>`),
  );

  // Examples: the clips each engine got most wrong
  const examples = providers.map((p) => {
    const worst = results.filter((r) => r.provider === p && r.errors !== null && r.words).sort((a, b) => b.errors / b.words - a.errors / a.words).slice(0, 8);
    return `<h3>${esc(providerLabels[p])}</h3><table><tr><th>Clip</th><th>Reference / heard</th><th>Errors</th></tr>${worst.map((r) => `<tr><td>${esc(r.accent)}, ${esc(r.condition)}<br><span class="note">${esc(r.id)}</span></td><td><div class="ref">${esc(r.reference)}</div><div class="hyp">${esc(r.hypothesis || '(nothing)')}</div></td><td class="num">${r.errors}/${r.words}</td></tr>`).join('')}</table>`;
  });

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Speech-to-text evaluation</title><style>${css}</style></head><body>
<h1>Speech-to-text evaluation</h1>
<p class="meta">${esc(new Date().toLocaleString('en-GB'))} · ${set.items.length} files · ${minutes} min of audio per engine · streamed at ${speed}x real time through the live call adapters</p>
<h2>Scorecard</h2><table>${head}${rows.join('')}</table>
<p class="note">Green meets the pass mark, red misses it: WER ${Object.entries(PASS.wer).map(([k, v]) => `${k} ≤ ${pct(v, 0)}`).join(', ')}; key terms ≥ ${pct(PASS.keytermRecall, 0)}; delay median ≤ ${PASS.sttDelayMedian} s. WER is corpus-level (total errors ÷ reference words) after the same text normalisation for every engine; the interval is a 95% bootstrap over clips. Differences inside overlapping intervals are not meaningful. ${speed === 1 ? 'Delay = end of speech to the last final words.' : 'Delays are not reported because the audio was sent faster than real time.'}</p>
<h2>Word error rate by accent</h2>
${charts.map((c) => `<div style="margin:16px 0">${c}</div>`).join('')}
<h2>By accent</h2><table>${accHead}${accRows.join('')}</table><p class="note">Number of clips in brackets.</p>
<h2>Worst clips per engine</h2><p class="note">Reference transcript in grey, what the engine heard in black.</p>${examples.join('')}
</body></html>`;
  fs.writeFileSync(path.join(outDir, 'report.html'), html);
  fs.writeFileSync(path.join(outDir, 'report.md'), `${md.join('\n')}\n`);
}

export function writeTtsReport(outDir, { summary, results, voiceLabels, sttLabel }) {
  const head = '<tr><th>Voice</th><th>Engine</th><th>Time to first audio (median / p95)</th><th>Real-time factor</th><th>Round-trip WER</th><th>Failed</th></tr>';
  const md = ['# Caller voice evaluation', '', `Round-trip WER transcribed with ${sttLabel}.`, '', '| Voice | Engine | First audio median / p95 | RTF | Round-trip WER | Failed |', '| --- | --- | --- | --- | --- | --- |'];
  const rows = summary.map((s) => {
    const fa = Number.isFinite(s.firstAudioMedian) ? s.firstAudioMedian <= PASS.ttsFirstAudio : null;
    const rt = Number.isFinite(s.wer) ? s.wer <= PASS.ttsRoundTripWer : null;
    md.push(`| ${voiceLabels[s.voice]} | ${s.engine} | ${secs(s.firstAudioMedian)} / ${secs(s.firstAudioP95)} | ${s.rtf?.toFixed(2) ?? 'n/a'} | ${pct(s.wer)} | ${s.failed}/${s.sentences} |`);
    return `<tr><td>${esc(voiceLabels[s.voice])}</td><td>${esc(s.engine)}</td><td class="num ${cls(fa)}">${secs(s.firstAudioMedian)} / ${secs(s.firstAudioP95)}</td><td class="num ${cls(Number.isFinite(s.rtf) ? s.rtf < 0.5 : null)}">${s.rtf?.toFixed(2) ?? 'n/a'}</td><td class="num ${cls(rt)}">${pct(s.wer)}</td><td class="num">${s.failed} of ${s.sentences}</td></tr>`;
  });
  const worst = results.filter((r) => r.errors).sort((a, b) => b.errors / b.words - a.errors / a.words).slice(0, 12);
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Caller voice evaluation</title><style>${css}</style></head><body>
<h1>Caller voice evaluation</h1>
<p class="meta">${esc(new Date().toLocaleString('en-GB'))} · ${results.length} sentences generated · round-trip transcription by ${esc(sttLabel)}</p>
<h2>Scorecard</h2><table>${head}${rows.join('')}</table>
<p class="note">Time to first audio and real-time factor (generation time ÷ audio length) are only meaningful on the hardware that will run production: CPU numbers show feasibility, not production speed. Round-trip WER: each generated sentence is transcribed again and compared with the text it was asked to say; it catches skipped, repeated or garbled words. Naturalness and accent realism are judged by people: see <a href="listening.html">the blind listening test</a>.</p>
<h2>Sentences with the most round-trip errors</h2><table><tr><th>Voice</th><th>Asked to say / heard back</th><th>Errors</th></tr>${worst.map((r) => `<tr><td>${esc(voiceLabels[r.voice])}</td><td><div class="ref">${esc(r.text)}</div><div class="hyp">${esc(r.heard)}</div></td><td class="num">${r.errors}/${r.words}</td></tr>`).join('')}</table>
</body></html>`;
  fs.writeFileSync(path.join(outDir, 'report.html'), html);
  fs.writeFileSync(path.join(outDir, 'report.md'), `${md.join('\n')}\n`);
}
