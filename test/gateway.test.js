import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskPii, check } from '../src/gateway/guardrails.js';
import { observe, count, metricsText } from '../src/gateway/telemetry.js';
import { PcmUpsampler } from '../src/dsp.js';
import { normalise, wordErrors, keytermHits, corpusWer } from '../eval/lib/wer.js';
import { parseCsv } from '../eval/lib/util.js';

test('maskPii hides UK personal data', () => {
  const out = maskPii('My NI is QQ 12 34 56 C, email jo@example.co.uk, phone 07700 900123, postcode L4 7AB, sort code 20-00-00.');
  assert.doesNotMatch(out, /QQ|example|07700|L4 7AB|20-00-00/);
  assert.match(out, /\[NI number\].*\[email\].*\[phone number\].*\[postcode\].*\[sort code\]/);
});

test('built-in guardrail allows and never throws', async () => {
  const r = await check('llm_output', 'Hello there', { callId: 't' });
  assert.equal(r.action, 'allow');
  assert.equal(r.text, 'Hello there');
});

test('metrics render in Prometheus format', () => {
  observe('voice_stage_seconds', { stage: 'test', provider: 'x' }, 0.25);
  count('voice_provider_requests_total', { kind: 'stt', provider: 'x', outcome: 'ok' });
  const text = metricsText();
  assert.match(text, /voice_stage_seconds_bucket\{stage="test",provider="x",le="0.3"\} 1/);
  assert.match(text, /voice_provider_requests_total\{kind="stt",provider="x",outcome="ok"\} 1/);
});

test('PcmUpsampler converts 16 kHz to 24 kHz across chunk boundaries', () => {
  const up = new PcmUpsampler(16000, 24000);
  const src = Buffer.alloc(1600 * 2);
  for (let i = 0; i < 1600; i++) src.writeInt16LE(Math.round(8000 * Math.sin(i / 10)), i * 2);
  // Odd-sized chunks, to test the byte carry.
  const parts = [];
  for (let off = 0; off < src.length; off += 333) parts.push(up.push(src.subarray(off, off + 333)));
  const out = Buffer.concat(parts);
  const samples = out.length / 2;
  assert.ok(Math.abs(samples - 2400) <= 2, `expected ~2400 samples, got ${samples}`);
  // Smooth: no jumps bigger than the sine's slope allows.
  let maxJump = 0;
  for (let i = 1; i < samples; i++) maxJump = Math.max(maxJump, Math.abs(out.readInt16LE(i * 2) - out.readInt16LE((i - 1) * 2)));
  assert.ok(maxJump < 700, `max jump ${maxJump}`);
});

test('normaliser makes engines comparable', () => {
  assert.equal(normalise('It cost £620, okay? Colour!'), 'it cost 6 2 0 pounds ok colour');
  assert.equal(normalise('six hundred and twenty pounds'), normalise('£620'));
  assert.equal(normalise('four seven two, nine one eight'), normalise('472 918'));
  assert.equal(normalise('two thousand and five'), '2 0 0 5');
  assert.equal(normalise("I can't, it's twenty-five past"), 'i can not its 2 5 past');
  assert.equal(normalise('On the 14th of March'), 'on the 1 4 of march');
  assert.equal(normalise('the one I want'), 'the 1 i want');
});

test('wordErrors counts substitutions, deletions and insertions', () => {
  const r = wordErrors('the cat sat on the mat', 'the cat sit on mat today');
  assert.equal(r.n, 6);
  assert.equal(r.errors, 3);
  assert.equal(r.sub + r.del + r.ins, 3);
  const d = wordErrors('one two three four', 'one three four');
  assert.deepEqual({ sub: d.sub, del: d.del, ins: d.ins }, { sub: 0, del: 1, ins: 0 });
  assert.equal(wordErrors('Hello there.', 'hello there').errors, 0);
});

test('keytermHits and corpus WER interval', () => {
  const k = keytermHits('I am proper skint mate', 'i am proper skin mate', ['skint', 'proper', 'gutted']);
  assert.deepEqual({ present: k.present, found: k.found, missed: k.missed }, { present: 2, found: 1, missed: ['skint'] });
  const w = corpusWer([{ errors: 1, n: 10 }, { errors: 3, n: 10 }, { errors: 0, n: 10 }]);
  assert.equal(w.wer.toFixed(4), (4 / 30).toFixed(4));
  assert.ok(w.low <= w.wer && w.wer <= w.high);
});

test('parseCsv handles quotes and commas', () => {
  const rows = parseCsv('id,text\na,"hello, ""you"""\nb,plain\n');
  assert.deepEqual(rows, [{ id: 'a', text: 'hello, "you"' }, { id: 'b', text: 'plain' }]);
});
