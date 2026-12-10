// Small, dependency-free audio DSP for 16-bit mono PCM.
// Used to simulate phone-line conditions on the server (Accent Lab checks) and
// to move audio between the sample rates the services use.

export function pcm16ToFloat(buf) {
  const n = Math.floor(buf.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

export function floatToPcm16(f32) {
  const out = Buffer.alloc(f32.length * 2);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    out.writeInt16LE(Math.round(s < 0 ? s * 32768 : s * 32767), i * 2);
  }
  return out;
}

// Windowed-sinc low-pass FIR, applied in place of naive decimation so that
// downsampling doesn't alias.
function lowpass(x, cutoffNorm, taps = 63) {
  const h = new Float32Array(taps);
  const m = (taps - 1) / 2;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const t = i - m;
    const sinc = t === 0 ? 2 * cutoffNorm : Math.sin(2 * Math.PI * cutoffNorm * t) / (Math.PI * t);
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)); // Hamming
    h[i] = sinc * w;
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  const y = new Float32Array(x.length);
  for (let n = 0; n < x.length; n++) {
    let acc = 0;
    for (let k = 0; k < taps; k++) {
      const j = n - k + m;
      if (j >= 0 && j < x.length) acc += h[k] * x[j];
    }
    y[n] = acc;
  }
  return y;
}

export function resample(x, fromRate, toRate) {
  if (fromRate === toRate) return x;
  const src = toRate < fromRate ? lowpass(x, (0.45 * toRate) / fromRate) : x;
  const outLen = Math.max(1, Math.round((x.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const j = Math.floor(pos);
    const frac = pos - j;
    const a = src[j] ?? 0;
    const b = src[j + 1] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

// Upsampler for streamed 16-bit PCM (linear interpolation). Keeps the position
// and last sample between chunks, so chunk boundaries don't click. Upsampling
// only: no anti-alias filter is needed going up.
export class PcmUpsampler {
  constructor(fromRate, toRate) {
    if (toRate < fromRate) throw new Error('PcmUpsampler only goes up in rate');
    this.step = fromRate / toRate;
    this.pos = 0; // position of the next output sample, relative to the chunk start (may be < 0)
    this.prev = 0; // last input sample of the previous chunk (index -1)
    this.carry = null; // odd trailing byte
  }

  push(chunk) {
    let buf = this.carry ? Buffer.concat([this.carry, chunk]) : chunk;
    this.carry = null;
    if (buf.length % 2) {
      this.carry = buf.subarray(buf.length - 1);
      buf = buf.subarray(0, buf.length - 1);
    }
    const n = buf.length / 2;
    if (!n) return Buffer.alloc(0);
    const at = (i) => (i < 0 ? this.prev : buf.readInt16LE(i * 2));
    const out = [];
    while (this.pos <= n - 1) {
      const j = Math.floor(this.pos);
      const frac = this.pos - j;
      const a = at(j);
      const b = at(Math.min(j + 1, n - 1));
      out.push(Math.round(a + (b - a) * frac));
      this.pos += this.step;
    }
    this.prev = at(n - 1);
    this.pos -= n;
    const o = Buffer.alloc(out.length * 2);
    out.forEach((s, i) => o.writeInt16LE(s, i * 2));
    return o;
  }
}

// G.711 mu-law (what most phone networks carry).
const MU = 255;
export function muLawRoundTrip(x) {
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const s = Math.max(-1, Math.min(1, x[i]));
    const enc = (Math.sign(s) * Math.log1p(MU * Math.abs(s))) / Math.log1p(MU);
    const q = Math.round(enc * 127) / 127; // 8-bit quantisation
    out[i] = (Math.sign(q) * Math.expm1(Math.abs(q) * Math.log1p(MU))) / MU;
  }
  return out;
}

function highpass(x, rate, cutoff) {
  const rc = 1 / (2 * Math.PI * cutoff);
  const a = rc / (rc + 1 / rate);
  const y = new Float32Array(x.length);
  let prevX = 0;
  let prevY = 0;
  for (let i = 0; i < x.length; i++) {
    prevY = a * (prevY + x[i] - prevX);
    prevX = x[i];
    y[i] = prevY;
  }
  return y;
}

// Deterministic PRNG so checks are reproducible.
function rng(seed = 12345) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function rms(x) {
  let s = 0;
  for (const v of x) s += v * v;
  return Math.sqrt(s / Math.max(1, x.length));
}

export function addNoise(x, snrDb, seed) {
  const rand = rng(seed);
  const target = rms(x) / 10 ** (snrDb / 20);
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    // Sum of uniforms ~ Gaussian-ish noise
    const g = (rand() + rand() + rand() + rand() - 2) * 1.73;
    out[i] = x[i] + g * target;
  }
  return out;
}

// Short silences, like packet loss on a mobile call.
export function addDropouts(x, rate, { perSecond = 0.6, minMs = 40, maxMs = 140, seed = 99 } = {}) {
  const rand = rng(seed);
  const out = Float32Array.from(x);
  const seconds = x.length / rate;
  const count = Math.round(seconds * perSecond);
  for (let k = 0; k < count; k++) {
    const start = Math.floor(rand() * x.length);
    const len = Math.floor(((minMs + rand() * (maxMs - minMs)) / 1000) * rate);
    for (let i = start; i < Math.min(x.length, start + len); i++) out[i] = 0;
  }
  return out;
}

export const LINE_PRESETS = {
  clear: { label: 'Clear (wideband)' },
  phone: { label: 'Phone line (8 kHz G.711)', narrowband: true, snrDb: 35 },
  mobile: { label: 'Poor mobile (8 kHz, noise, dropouts)', narrowband: true, snrDb: 15, dropouts: true },
};

// Apply a line preset to mono float audio at `rate`; returns audio at the same rate.
export function applyLine(x, rate, presetName) {
  const p = LINE_PRESETS[presetName];
  if (!p || presetName === 'clear') return x;
  let y = x;
  if (p.narrowband) {
    y = resample(y, rate, 8000);
    y = highpass(y, 8000, 300);
    y = muLawRoundTrip(y);
    if (p.snrDb) y = addNoise(y, p.snrDb, 7);
    if (p.dropouts) y = addDropouts(y, 8000);
    y = resample(y, 8000, rate);
  }
  return y;
}

// ---- WAV (PCM16 mono) --------------------------------------------------------
export function encodeWav(pcm, sampleRate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// Returns { pcm, sampleRate } for PCM16 WAV files; mixes stereo down to mono.
export function decodeWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAV file');
  let off = 12;
  let fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16) throw new Error('Only 16-bit PCM WAV is supported');
      const data = buf.subarray(body, Math.min(buf.length, body + size));
      if (fmt.channels === 1) return { pcm: Buffer.from(data), sampleRate: fmt.rate };
      const frames = Math.floor(data.length / (2 * fmt.channels));
      const mono = Buffer.alloc(frames * 2);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < fmt.channels; c++) s += data.readInt16LE((i * fmt.channels + c) * 2);
        mono.writeInt16LE(Math.round(s / fmt.channels), i * 2);
      }
      return { pcm: mono, sampleRate: fmt.rate };
    }
    off = body + size + (size % 2);
  }
  throw new Error('WAV has no data chunk');
}
