// Accent lab: a tile map of UK accents. Each region can be heard, checked
// (voice -> speech-to-text round trip), tested with your own voice, and called.
import { $, $$, esc, api, json, toast, initials, highlight, compareWords } from './util.js';
import { startAiCall } from './call.js';

let regions = [];
let voices = [];
let selected = null;
let currentAudio = null;

const TILE = 86;
const STEP = 94;

export async function initLab(focusId) {
  [regions, { voices }] = await Promise.all([api('/api/regions'), api('/api/voices')]);
  renderMap();
  select(focusId ?? selected?.id ?? 'liverpool');
}

function renderMap() {
  $('#tile-map').innerHTML = regions
    .map((r) => {
      const own = !r.voice.builtIn;
      return `<button class="tile" data-region="${r.id}" style="left:${r.tile.c * STEP + 6}px;top:${r.tile.r * STEP + 6}px;width:${TILE}px;height:${TILE}px"
        title="${esc(r.name)} · ${esc(r.place)}"><i class="${own ? 'own' : ''}"></i><b>${esc(r.place)}</b><span>${esc(r.name)}</span></button>`;
    })
    .join('');
  $$('#tile-map .tile').forEach((t) => (t.onclick = () => select(t.dataset.region)));
}

function select(id) {
  selected = regions.find((r) => r.id === id) ?? regions[0];
  $$('#tile-map .tile').forEach((t) => t.classList.toggle('on', t.dataset.region === selected.id));
  renderDetail();
}

function renderDetail() {
  const r = selected;
  const voiceOpts = voices
    .map((v) => `<option value="${esc(v.id)}" ${v.id === r.voice.id ? 'selected' : ''}>${esc(v.label)}</option>`)
    .join('');
  $('#region-detail').innerHTML = `
    <div class="panel">
      <div class="rd-head">
        <div class="avatar">${esc(initials(r.place))}</div>
        <div><div class="kicker">${esc(r.place)}</div><h2>${esc(r.name)} English</h2></div>
      </div>
      <label class="field">Voice for this accent
        <select id="rd-voice">${voiceOpts}</select>
      </label>
      <p class="muted small" style="margin:8px 0 0">${
        r.voice.builtIn
          ? 'Using a stock British voice. The words and slang are regional, but the accent is standard British. For an authentic accent, clone a local speaker on the <a href="#/voices">Voices</a> page.'
          : 'A regional voice is assigned to this accent.'
      }</p>
    </div>

    <div class="panel">
      <h3>Slang you'll hear</h3>
      <div class="chips">${r.slang.map(([w, m]) => `<span class="chip">${esc(w)} <em>· ${esc(m)}</em></span>`).join('')}</div>
    </div>

    <div class="panel">
      <h3>Sample lines</h3>
      ${r.samples.map((s, i) => `<div class="sample"><button class="play" data-sample="${i}" title="Play">▶</button><div>${highlight(s).html}</div></div>`).join('')}
      <div class="sample"><button class="play" id="rd-play-own" title="Play">▶</button>
        <input type="text" id="rd-own" placeholder="Type your own line to hear it in this voice…" /></div>
    </div>

    <div class="panel">
      <div class="row between">
        <div><h3>Voice check</h3><p class="muted small" style="margin:0">Speaks the first sample line, plays it, then transcribes it with UK English speech-to-text and compares the result word by word. Pick a line condition to hear the voice, and test recognition, as it would sound on a real call.</p></div>
        <div class="row gap">
          <select id="rd-line" title="Line condition for samples and the check">
            <option value="clear">Clear line</option>
            <option value="phone">Phone line (8 kHz)</option>
            <option value="mobile">Poor mobile</option>
          </select>
          <button class="btn primary" id="rd-check">Run check</button>
        </div>
      </div>
      <div class="checks" id="rd-checks"></div>
    </div>

    <div class="panel">
      <div class="row between">
        <div><h3>Try your own slang</h3><p class="muted small" style="margin:0">Record up to 8 seconds of yourself using local slang and see what speech-to-text hears.</p></div>
        <button class="btn" id="rd-rec">● Record</button>
      </div>
      <div id="rd-rec-out"></div>
    </div>

    <div class="panel">
      <div class="row between">
        <div><h3>Test call: ${esc(r.persona.name)}</h3><p class="muted small" style="margin:0">${esc(r.persona.situation)}</p></div>
        <button class="btn primary" id="rd-call">Start call</button>
      </div>
    </div>`;

  $('#rd-voice').onchange = async (e) => {
    await api('/api/assign', json({ key: `region:${r.id}`, voiceId: e.target.value }, 'PUT'));
    toast('Voice updated for this accent.');
    await initLab(r.id);
  };
  $$('#region-detail [data-sample]').forEach((b) => (b.onclick = () => speak(r.samples[+b.dataset.sample], b)));
  $('#rd-play-own').onclick = (e) => {
    const text = $('#rd-own').value.trim();
    if (text) speak(text, e.currentTarget);
  };
  $('#rd-check').onclick = () => runCheck(r);
  $('#rd-rec').onclick = () => recordOwn(r);
  $('#rd-call').onclick = () =>
    startAiCall({ region: r.id }, { callerName: r.persona.name, meta: `${r.name} · ${r.place}`, task: r.persona.situation });
}

async function tts(region, text) {
  const t0 = performance.now();
  const line = $('#rd-line')?.value || 'clear';
  const res = await fetch('/api/tts', json({ region: region.id, text, line }));
  if (!res.ok) throw new Error((await res.json()).error);
  return {
    blob: await res.blob(),
    ms: Math.round(performance.now() - t0),
    voice: decodeURIComponent(res.headers.get('X-Voice-Label') || ''),
    line: $('#rd-line')?.selectedOptions[0]?.textContent ?? 'Clear line',
  };
}

function play(blob) {
  currentAudio?.pause();
  currentAudio = new Audio(URL.createObjectURL(blob));
  return new Promise((resolve) => {
    currentAudio.onended = resolve;
    currentAudio.onerror = resolve;
    currentAudio.play().catch(resolve);
  });
}

async function speak(text, btn) {
  btn.classList.add('busy');
  try {
    const { blob } = await tts(selected, text);
    await play(blob);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.classList.remove('busy');
  }
}

// ---- round-trip check ------------------------------------------------------
async function runCheck(r) {
  const box = $('#rd-checks');
  const btn = $('#rd-check');
  btn.disabled = true;
  const expected = r.samples[0];
  const steps = [
    { id: 'tts', label: 'Generate speech in this voice' },
    { id: 'play', label: 'Play it back' },
    { id: 'stt', label: 'Transcribe with UK English + slang boost' },
    { id: 'cmp', label: 'Compare with the original line' },
  ];
  box.innerHTML = steps
    .map((s) => `<div class="check-row" id="ck-${s.id}"><span class="st">·</span><div><div>${s.label}</div><div class="d"></div></div><span class="t"></span></div>`)
    .join('');
  let current = 'tts';
  const set = (id, state, detail = '', time = '') => {
    if (state === 'run') current = id;
    const row = $(`#ck-${id}`);
    row.querySelector('.st').className = `st ${state}`;
    row.querySelector('.st').textContent = state === 'ok' ? '✓' : state === 'err' ? '✕' : state === 'run' ? '…' : '·';
    row.querySelector('.d').innerHTML = detail;
    row.querySelector('.t').textContent = time;
  };
  try {
    set('tts', 'run');
    const { blob, ms, voice, line } = await tts(r, expected);
    set('tts', 'ok', `${esc(voice)} · ${esc(line)}`, `${ms} ms`);

    set('play', 'run', 'Listen for the accent and the slang.');
    set('stt', 'run');
    const form = new FormData();
    form.append('audio', blob, blob.type === 'audio/wav' ? 'sample.wav' : 'sample.mp3');
    form.append('region', r.id);
    form.append('diarize', 'false');
    const t0 = performance.now();
    const sttDone = api('/api/transcribe', { method: 'POST', body: form }).then((r) => ({ ...r, took: Math.round(performance.now() - t0) }));
    sttDone.catch(() => {});
    await play(blob);
    set('play', 'ok', 'Played.');
    const stt = await sttDone;
    set('stt', 'ok', `“${highlight(stt.transcript).html}”`, `${stt.took} ms`);

    const { accuracy, marks } = compareWords(expected, stt.transcript);
    const slangExpected = highlight(expected).found.map((f) => f.term.toLowerCase());
    const slangHeard = new Set(highlight(stt.transcript).found.map((f) => f.term.toLowerCase()));
    const slangOk = slangExpected.filter((t) => slangHeard.has(t));
    const diff = marks.map((m) => `<span class="${m.ok ? 'hit' : 'miss'}">${esc(m.w)}</span>`).join(' ');
    set(
      'cmp',
      accuracy >= 80 ? 'ok' : 'err',
      `${accuracy}% of words matched · slang recognised ${slangOk.length}/${slangExpected.length}${
        slangExpected.length > slangOk.length ? ` (missed: ${slangExpected.filter((t) => !slangHeard.has(t)).map(esc).join(', ')})` : ''
      }<div class="diff">${diff}</div>`,
    );
  } catch (err) {
    set(current, 'err', esc(err.message));
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

// ---- record your own slang ---------------------------------------------------
async function recordOwn(r) {
  const btn = $('#rd-rec');
  const out = $('#rd-rec-out');
  if (btn.dataset.rec) return btn.recorder?.stop();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    return toast('Microphone access was blocked.', true);
  }
  const chunks = [];
  const rec = new MediaRecorder(stream);
  btn.recorder = rec;
  btn.dataset.rec = '1';
  btn.textContent = '■ Stop';
  btn.classList.add('danger');
  out.innerHTML = '<p class="muted small">Recording… say something with local slang.</p>';
  const timeout = setTimeout(() => rec.state === 'recording' && rec.stop(), 8000);
  rec.ondataavailable = (e) => chunks.push(e.data);
  rec.onstop = async () => {
    clearTimeout(timeout);
    stream.getTracks().forEach((t) => t.stop());
    delete btn.dataset.rec;
    btn.textContent = '● Record';
    btn.classList.remove('danger');
    out.innerHTML = '<p class="muted small"><span class="spinner"></span> Transcribing…</p>';
    try {
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      const form = new FormData();
      form.append('audio', blob, 'clip.webm');
      form.append('region', r.id);
      form.append('diarize', 'false');
      const res = await api('/api/transcribe', { method: 'POST', body: form });
      const { html, found } = highlight(res.transcript);
      out.innerHTML = `<div class="diff">${html || '<span class="muted">No speech detected.</span>'}</div>
        <p class="muted small">${found.length ? `Slang recognised: ${found.map((f) => `<b>${esc(f.term)}</b> (${esc(f.meaning)})`).join(', ')}` : 'No known slang recognised.'} · ${res.ms} ms</p>`;
    } catch (err) {
      out.innerHTML = `<p class="msg err">${esc(err.message)}</p>`;
    }
  };
  rec.start();
}
