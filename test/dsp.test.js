import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pcm16ToFloat, floatToPcm16, resample, applyLine, encodeWav, decodeWav, muLawRoundTrip, addNoise } from '../src/dsp.js';

const tone = (freq, rate, seconds = 0.5) => Float32Array.from({ length: rate * seconds }, (_, i) => 0.5 * Math.sin((2 * Math.PI * freq * i) / rate));
const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

test('PCM16 <-> float round trip', () => {
  const x = Float32Array.from([0, 0.5, -0.5, 0.999, -1]);
  const y = pcm16ToFloat(floatToPcm16(x));
  x.forEach((v, i) => assert.ok(Math.abs(v - y[i]) < 1e-3));
});

test('resample keeps duration', () => {
  const x = tone(440, 24000);
  assert.equal(resample(x, 24000, 16000).length, 8000);
  assert.equal(resample(x, 24000, 24000), x);
});

test('phone line removes content above 3.4 kHz and keeps speech band', () => {
  const rate = 16000;
  const high = applyLine(tone(6000, rate), rate, 'phone');
  const mid = applyLine(tone(1000, rate), rate, 'phone');
  assert.ok(rms(high) < 0.1 * rms(tone(6000, rate)), `6 kHz should be filtered out (rms ${rms(high)})`);
  assert.ok(rms(mid) > 0.25, `1 kHz should pass (rms ${rms(mid)})`);
  assert.equal(applyLine(tone(6000, rate), rate, 'clear').length, rate / 2);
});

test('mobile preset is noisier than the phone preset', () => {
  const rate = 16000;
  const x = tone(800, rate, 1);
  const errPhone = rms(applyLine(x, rate, 'phone').map((v, i) => v - x[i]));
  const errMobile = rms(applyLine(x, rate, 'mobile').map((v, i) => v - x[i]));
  assert.ok(errMobile > errPhone);
});

test('mu-law keeps sign and rough magnitude', () => {
  const y = muLawRoundTrip(Float32Array.from([0.3, -0.3, 0.01]));
  assert.ok(Math.abs(y[0] - 0.3) < 0.02 && Math.abs(y[1] + 0.3) < 0.02 && y[2] > 0);
});

test('addNoise is deterministic for a seed and hits the target SNR', () => {
  const x = tone(500, 16000);
  const a = addNoise(x, 20, 1);
  assert.deepEqual(a, addNoise(x, 20, 1));
  const noise = a.map((v, i) => v - x[i]);
  const snr = 20 * Math.log10(rms(x) / rms(noise));
  assert.ok(Math.abs(snr - 20) < 1.5, `snr ${snr}`);
});

test('WAV encode/decode round trip', () => {
  const pcm = floatToPcm16(tone(300, 8000, 0.1));
  const { pcm: back, sampleRate } = decodeWav(encodeWav(pcm, 8000));
  assert.equal(sampleRate, 8000);
  assert.deepEqual(back, pcm);
  assert.throws(() => decodeWav(Buffer.from('nope')));
});
