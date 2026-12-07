// AudioWorklet: takes mic audio at the context's native rate, resamples to 16 kHz
// mono, converts to 16-bit PCM and posts ~80 ms chunks to the main thread.
const TARGET_RATE = 16000;
const CHUNK = 1280; // samples at 16 kHz = 80 ms

class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_RATE;
    this.pos = 0; // fractional read position into incoming stream
    this.prev = 0;
    this.out = new Int16Array(CHUNK);
    this.outLen = 0;
    this.muted = false;
    this.port.onmessage = (e) => {
      if (e.data?.type === 'mute') this.muted = e.data.value;
    };
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    // Linear-interpolation resampler.
    while (this.pos < input.length) {
      const i = Math.floor(this.pos);
      const frac = this.pos - i;
      const a = i === 0 ? this.prev : input[i - 1];
      const b = input[i];
      let s = this.muted ? 0 : a + (b - a) * frac;
      s = Math.max(-1, Math.min(1, s));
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
