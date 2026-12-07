// Shared call screen: header, timer, status, meters, slang list, latency, controls.
import { $, esc, initials, clock } from './util.js';
import { Meter } from './audio.js';
import { Convo } from './transcript.js';
import { showPage } from './main.js';

const LATENCY_LABELS = {
  stt_latency: 'Speech to text',
  ttt_latency: 'Thinking (LLM)',
  ttt_token_latency: 'LLM first word',
  ttt_text_latency: 'LLM first sentence',
  tts_latency: 'Voice generation',
  total_latency: 'Total response',
};

export class CallScreen {
  constructor({ callerName, meta, task, onEnd }) {
    showPage('call');
    this.callerName = callerName;
    $('#call-avatar').textContent = initials(callerName);
    $('#call-name').textContent = callerName;
    $('#call-meta').textContent = meta ?? '';
    $('#call-task').textContent = task ?? '';
    $('#latency-panel').hidden = true;
    $('#latency').innerHTML = '';
    this.latency = {};
    this.slangSeen = new Set();
    $('#slang-heard').innerHTML = '<span class="muted small">Slang words will appear here, with meanings.</span>';
    $('#call-controls').innerHTML = '<button class="btn ghost" id="btn-mute">Mute mic</button>';
    this.setPill('connecting', 'Connecting');
    this.status('Connecting…');
    $('#call-timer').textContent = '00:00';

    this.convo = new Convo($('#convo'), { callerName, onSlang: (found) => this.addSlang(found) });
    this.convo.clear();

    this.meterCaller = new Meter($('#meter-caller'), '#f5b041');
    this.meterYou = new Meter($('#meter-you'), '#5cc8ff');
    this.meterCaller.start();
    this.meterYou.start();

    $('#btn-end').disabled = false;
    $('#btn-end').onclick = () => onEnd?.();
    this.muted = false;
    $('#btn-mute').onclick = () => {
      this.muted = !this.muted;
      $('#btn-mute').textContent = this.muted ? 'Unmute mic' : 'Mute mic';
      $('#btn-mute').classList.toggle('on', this.muted);
      this.onMute?.(this.muted);
    };
  }
  setHeader({ callerName, meta, task }) {
    if (callerName) {
      this.callerName = callerName;
      this.convo.callerName = callerName;
      $('#call-avatar').textContent = initials(callerName);
      $('#call-name').textContent = callerName;
    }
    if (meta) $('#call-meta').textContent = meta;
    if (task) $('#call-task').textContent = task;
  }
  addButton(label, onClick, cls = 'ghost') {
    const b = document.createElement('button');
    b.className = `btn ${cls}`;
    b.textContent = label;
    b.onclick = onClick;
    $('#call-controls').append(b);
    return b;
  }
  startTimer() {
    this.t0 = Date.now();
    this.timer = setInterval(() => ($('#call-timer').textContent = clock((Date.now() - this.t0) / 1000)), 500);
  }
  status(text) {
    $('#call-status').textContent = text;
  }
  setPill(state, text) {
    const p = $('#live-pill');
    p.className = `live-pill ${state}`;
    p.querySelector('span').textContent = text;
  }
  addSlang(found) {
    const box = $('#slang-heard');
    for (const f of found) {
      const k = f.term.toLowerCase();
      if (this.slangSeen.has(k)) continue;
      if (!this.slangSeen.size) box.innerHTML = '';
      this.slangSeen.add(k);
      box.insertAdjacentHTML('afterbegin', `<div class="sh"><b>${esc(f.term)}</b> <span>${esc(f.meaning)} · ${esc(f.region)}</span></div>`);
    }
  }
  setLatency(report) {
    for (const [k, v] of Object.entries(report)) if (k.endsWith('_latency') && typeof v === 'number') this.latency[k] = v;
    const rows = Object.entries(this.latency)
      .map(([k, v]) => `<span>${esc(LATENCY_LABELS[k] ?? k.replace(/_/g, ' '))}</span><b>${Math.round(v * 1000)} ms</b>`)
      .join('');
    $('#latency').innerHTML = rows;
    $('#latency-panel').hidden = !rows;
  }
  end() {
    clearInterval(this.timer);
    this.meterCaller.stop();
    this.meterYou.stop();
    this.setPill('ended', 'Ended');
    $('#btn-end').disabled = true;
  }
}
