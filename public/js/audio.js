// Microphone capture (16 kHz PCM chunks), audio playback and level meters.

export class Mic {
  async start(onChunk) {
    this.onChunk = onChunk;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule('/mic-worklet.js');
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    src.connect(this.analyser);
    this.node = new AudioWorkletNode(this.ctx, 'mic-processor');
    src.connect(this.node);
    // Keep the worklet in the render graph without making any sound.
    const sink = this.ctx.createGain();
    sink.gain.value = 0;
    this.node.connect(sink).connect(this.ctx.destination);
    this.node.port.onmessage = (e) => this.onChunk?.(e.data);
  }
  setMuted(muted) {
    this.node?.port.postMessage({ type: 'mute', value: muted });
  }
  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
  }
}

export class Player {
  constructor(sampleRate) {
    this.ctx = sampleRate ? new AudioContext({ sampleRate }) : new AudioContext();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.connect(this.ctx.destination);
    this.head = 0;
    this.sources = new Set();
  }
  now() {
    return this.ctx.currentTime;
  }
  get playing() {
    return this.head > this.ctx.currentTime + 0.02;
  }
  #schedule(buffer, offset = 0, duration) {
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.analyser);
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
