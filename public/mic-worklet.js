// AudioWorklet: takes mic audio at the context's native rate, resamples to 16 kHz
// mono, converts to 16-bit PCM and posts ~80 ms chunks to the main thread.
// Optional "narrowband" mode makes the trainee sound like they are on a phone
// line (300-3400 Hz band, 8-bit mu-law companding), to test speech-to-text on
// real call-centre audio.
const TARGET_RATE = 16000;
const CHUNK = 1280; // samples at 16 kHz = 80 ms

function biquad(type, f0, fs, q = 0.707) {
  const w = (2 * Math.PI * f0) / fs;
  const a = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  const b = type === 'low' ? [(1 - c) / 2, 1 - c, (1 - c) / 2] : [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  const a0 = 1 + a;
  return { b0: b[0] / a0, b1: b[1] / a0, b2: b[2] / a0, a1: (-2 * c) / a0, a2: (1 - a) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
}
function run(f, x) {
  const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1;
  f.x1 = x;
  f.y2 = f.y1;
  f.y1 = y;
  return y;
}
const MU = 255;
function muLaw(x) {
  const y = (Math.sign(x) * Math.log1p(MU * Math.abs(x))) / Math.log1p(MU);
  const q = Math.round(y * 127) / 127; // 8 bits
  return (Math.sign(q) * ((1 + MU) ** Math.abs(q) - 1)) / MU;
}

class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_RATE;
    this.pos = 0; // fractional read position into incoming stream
    this.prev = 0;
    this.out = new Int16Array(CHUNK);
    this.outLen = 0;
    this.muted = false;
    this.narrow = false;
    this.filters = [biquad('high', 300, sampleRate), biquad('low', 3400, sampleRate), biquad('low', 3400, sampleRate)];
    this.port.onmessage = (e) => {
      if (e.data?.type === 'mute') this.muted = e.data.value;
      if (e.data?.type === 'narrowband') this.narrow = e.data.value;
    };
  }

  process(inputs) {
    let input = inputs[0]?.[0];
    if (!input) return true;
    if (this.narrow) {
      const x = new Float32Array(input.length);
      for (let i = 0; i < input.length; i++) {
        let v = input[i];
        for (const f of this.filters) v = run(f, v);
        x[i] = v;
      }
      input = x;
    }
    // Linear-interpolation resampler.
    while (this.pos < input.length) {
      const i = Math.floor(this.pos);
      const frac = this.pos - i;
      const a = i === 0 ? this.prev : input[i - 1];
      const b = input[i];
      let s = this.muted ? 0 : a + (b - a) * frac;
      s = Math.max(-1, Math.min(1, s));
      if (this.narrow) s = muLaw(s);
      this.out[this.outLen++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.outLen === CHUNK) {
        this.port.postMessage(this.out.buffer.slice(0));
        this.outLen = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= input.length;
    this.prev = input[input.length - 1];
    return true;
  }
}

registerProcessor('mic-processor', MicProcessor);
