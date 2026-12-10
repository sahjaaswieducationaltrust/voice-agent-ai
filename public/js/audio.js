// Microphone capture (16 kHz PCM chunks), audio playback with phone-line
// simulation, and level meters.

const NS = '/vendor/noise-suppressor';

// Mic -> [RNNoise | bypass] -> resampling worklet (16 kHz PCM chunks).
// RNNoise (WebAssembly, runs in the browser) removes background noise from the
// trainee's mic before it reaches speech-to-text. It needs a 48 kHz context.
export class Mic {
  async start(onChunk) {
    this.onChunk = onChunk;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.ctx = new AudioContext({ sampleRate: 48000 });
    await this.ctx.audioWorklet.addModule('/mic-worklet.js');
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.node = new AudioWorkletNode(this.ctx, 'mic-processor');
    this.direct = this.ctx.createGain();
    this.cleaned = this.ctx.createGain();
    this.cleaned.gain.value = 0;
    src.connect(this.direct).connect(this.node);
    this.direct.connect(this.analyser);
    try {
      const { loadRnnoise, RnnoiseWorkletNode } = await import(`${NS}/index.js`);
      const wasmBinary = await loadRnnoise({ url: `${NS}/rnnoise.wasm`, simdUrl: `${NS}/rnnoise_simd.wasm` });
      await this.ctx.audioWorklet.addModule(`${NS}/rnnoise/workletProcessor.js`);
      this.rnnoise = new RnnoiseWorkletNode(this.ctx, { wasmBinary, maxChannels: 1 });
      src.connect(this.rnnoise).connect(this.cleaned).connect(this.node);
      this.cleaned.connect(this.analyser);
    } catch (err) {
      console.warn('RNNoise unavailable', err);
    }
    // Keep the worklet in the render graph without making any sound.
    const sink = this.ctx.createGain();
    sink.gain.value = 0;
    this.node.connect(sink).connect(this.ctx.destination);
    this.node.port.onmessage = (e) => this.onChunk?.(e.data);
  }
  get denoiseAvailable() {
    return Boolean(this.rnnoise);
  }
  setDenoise(on) {
    if (!this.rnnoise) return;
    const t = this.ctx.currentTime;
    this.cleaned.gain.setTargetAtTime(on ? 1 : 0, t, 0.02);
    this.direct.gain.setTargetAtTime(on ? 0 : 1, t, 0.02);
  }
  // Band-limit and companding like a G.711 phone line, to test STT on phone audio.
  setNarrowband(on) {
    this.node?.port.postMessage({ type: 'narrowband', value: on });
  }
  setMuted(muted) {
    this.node?.port.postMessage({ type: 'mute', value: muted });
  }
  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
  }
}

// What the caller's audio goes through before your speaker.
export const LINE_PRESETS = {
  clear: { label: 'Clear line' },
  phone: { label: 'Phone line (8 kHz)', band: [300, 3400], drive: 2 },
  mobile: { label: 'Poor mobile', band: [350, 3000], drive: 5, dropouts: true, hiss: 0.012 },
};
export const NOISE_TYPES = {
  none: 'No background',
  street: 'Street / traffic',
  babble: 'Busy office',
  wind: 'Wind (outdoors)',
  hum: 'Mains hum',
};

function noiseBuffer(ctx, kind, seconds = 6) {
  const n = ctx.sampleRate * seconds;
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  const sr = ctx.sampleRate;
  let b0 = 0, b1 = 0, b2 = 0, last = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    const t = i / sr;
    if (kind === 'hum') {
      d[i] = 0.5 * Math.sin(2 * Math.PI * 50 * t) + 0.25 * Math.sin(2 * Math.PI * 150 * t) + 0.1 * Math.sin(2 * Math.PI * 250 * t) + 0.02 * w;
    } else if (kind === 'street' || kind === 'wind') {
      last = (last + 0.02 * w) / 1.02; // brown noise: rumble
      const gust = kind === 'wind' ? 0.4 + 0.6 * Math.abs(Math.sin(2 * Math.PI * 0.23 * t) * Math.sin(2 * Math.PI * 0.07 * t + 1)) : 1;
      const car = kind === 'street' ? 1 + 0.8 * Math.max(0, Math.sin(2 * Math.PI * (t / seconds))) : 1;
      d[i] = last * 3.5 * gust * car;
    } else {
      // babble: pink-ish noise with syllable-rate amplitude modulation
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      const mod = 0.45 + 0.3 * Math.sin(2 * Math.PI * 4.1 * t) * Math.sin(2 * Math.PI * 0.9 * t + 2) + 0.25 * Math.sin(2 * Math.PI * 6.3 * t + 1);
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2 * mod;
    }
  }
  // fade the loop point
  const f = Math.floor(sr * 0.05);
  for (let i = 0; i < f; i++) {
    d[i] *= i / f;
    d[n - 1 - i] *= i / f;
  }
  return buf;
}

export class Player {
  constructor(sampleRate) {
    this.ctx = sampleRate ? new AudioContext({ sampleRate }) : new AudioContext();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.connect(this.ctx.destination);
    // voice + background -> input -> [line] -> analyser -> speaker
    this.input = this.ctx.createGain();
    this.voiceBus = this.ctx.createGain();
    this.voiceBus.connect(this.input);
    this.line = [];
    this.setLine('clear');
    this.head = 0;
    this.sources = new Set();
  }
  now() {
    return this.ctx.currentTime;
  }
  get playing() {
    return this.head > this.ctx.currentTime + 0.02;
  }
  setLine(name) {
    const p = LINE_PRESETS[name] ?? LINE_PRESETS.clear;
    this.input.disconnect();
    [...this.line, ...(this.lineExtras ?? [])].forEach((n) => n.disconnect());
    clearInterval(this.dropTimer);
    this.hissSrc?.stop();
    this.hissSrc = null;
    this.line = []; // nodes in series
    this.lineExtras = []; // line hiss, fed into the first filter
    if (p.band) {
      const hp = new BiquadFilterNode(this.ctx, { type: 'highpass', frequency: p.band[0], Q: 0.7 });
      const lp1 = new BiquadFilterNode(this.ctx, { type: 'lowpass', frequency: p.band[1], Q: 0.7 });
      const lp2 = new BiquadFilterNode(this.ctx, { type: 'lowpass', frequency: p.band[1], Q: 0.7 });
      const shaper = new WaveShaperNode(this.ctx, { curve: this.#curve(p.drive), oversample: '2x' });
      const gate = this.ctx.createGain(); // dropouts
      this.line = [hp, lp1, lp2, shaper, gate];
      if (p.dropouts) {
        this.dropTimer = setInterval(() => {
          if (Math.random() < 0.35) {
            const t = this.ctx.currentTime;
            const len = 0.04 + Math.random() * 0.12;
            gate.gain.setValueAtTime(1, t);
            gate.gain.linearRampToValueAtTime(0.02, t + 0.01);
            gate.gain.setValueAtTime(0.02, t + len);
            gate.gain.linearRampToValueAtTime(1, t + len + 0.01);
          }
        }, 700);
      }
      if (p.hiss) {
        const g = new GainNode(this.ctx, { gain: p.hiss });
        this.hissSrc = new AudioBufferSourceNode(this.ctx, { buffer: noiseBuffer(this.ctx, 'babble', 2), loop: true });
        this.hissSrc.connect(g).connect(hp);
        this.hissSrc.start();
        this.lineExtras.push(this.hissSrc, g);
      }
    }
    let node = this.input;
    for (const n of this.line) node = node.connect(n);
    node.connect(this.analyser);
  }
  #curve(drive) {
    // mu-law-like companding + soft clipping
    const n = 1024;
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      c[i] = Math.tanh(drive * x) / Math.tanh(drive);
    }
    return c;
  }
  // Background noise on the caller's side, mixed in before the line.
  setNoise(kind, level = 0.3) {
    this.noiseSrc?.stop();
    this.noiseSrc = null;
    if (!kind || kind === 'none') return;
    this.noiseGain = new GainNode(this.ctx, { gain: level * 0.5 });
    this.noiseSrc = new AudioBufferSourceNode(this.ctx, { buffer: noiseBuffer(this.ctx, kind), loop: true });
    this.noiseSrc.connect(this.noiseGain).connect(this.input);
    this.noiseSrc.start();
  }
  setNoiseLevel(level) {
    this.noiseGain?.gain.setTargetAtTime(level * 0.5, this.ctx.currentTime, 0.05);
  }
  #schedule(buffer, offset = 0, duration) {
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.voiceBus);
    const start = Math.max(this.head, this.ctx.currentTime + 0.04);
    const len = duration ?? buffer.duration - offset;
    node.start(start, offset, len);
    this.head = start + len;
    this.sources.add(node);
    node.onended = () => this.sources.delete(node);
    return { start, duration: len };
  }
  // Raw 16-bit little-endian mono PCM at the context's sample rate.
  playPcm(arrayBuffer) {
    const pcm = new Int16Array(arrayBuffer);
    if (!pcm.length) return null;
    const buf = this.ctx.createBuffer(1, pcm.length, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    return this.#schedule(buf);
  }
  playBuffer(audioBuffer, offset = 0, duration) {
    return this.#schedule(audioBuffer, offset, duration);
  }
  decode(arrayBuffer) {
    return this.ctx.decodeAudioData(arrayBuffer);
  }
  stop() {
    for (const n of this.sources) {
      try { n.stop(); } catch { /* already stopped */ }
    }
    this.sources.clear();
    this.head = 0;
  }
  close() {
    this.stop();
    clearInterval(this.dropTimer);
    this.ctx.close().catch(() => {});
  }
}

// Scrolling level meter drawn on a canvas.
export class Meter {
  constructor(canvas, color) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.color = color;
    this.hist = new Array(52).fill(0);
    this.analyser = null;
  }
  attach(analyser) {
    this.analyser = analyser;
    this.data = analyser ? new Float32Array(analyser.fftSize) : null;
  }
  start() {
    const tick = () => {
      this.#draw();
      this.raf = requestAnimationFrame(tick);
    };
    cancelAnimationFrame(this.raf);
    tick();
  }
  stop() {
    cancelAnimationFrame(this.raf);
    this.hist.fill(0);
    this.#paint();
  }
  #draw() {
    let level = 0;
    if (this.analyser) {
      this.analyser.getFloatTimeDomainData(this.data);
      let sum = 0;
      for (const v of this.data) sum += v * v;
      level = Math.min(1, Math.sqrt(sum / this.data.length) * 5);
    }
    this.hist.push(level);
    this.hist.shift();
    this.#paint();
  }
  #paint() {
    const { width: w, height: h } = this.canvas;
    const g = this.g;
    g.clearRect(0, 0, w, h);
    const step = w / this.hist.length;
    g.fillStyle = this.color;
    this.hist.forEach((v, i) => {
      const bh = Math.max(2, v * (h - 4));
      g.globalAlpha = 0.25 + 0.75 * (i / this.hist.length);
      g.fillRect(i * step + 1, (h - bh) / 2, Math.max(2, step - 2), bh);
    });
    g.globalAlpha = 1;
  }
}
