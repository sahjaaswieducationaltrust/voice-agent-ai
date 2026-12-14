import { $, $$, esc, api, json, toast } from './util.js';

const PROVIDER = { deepgram: 'Deepgram Aura', polly: 'Amazon Polly', clone: 'Clone' };
const ENGINE = { chatterbox: 'Chatterbox', cosyvoice: 'CosyVoice' };
const engineName = (v) => (v.provider === 'clone' ? `${ENGINE[v.engine ?? 'chatterbox'] ?? v.engine} clone` : PROVIDER[v.provider] ?? v.provider);
let state;
let bound = false;

// Decode any browser-playable audio and re-encode it as 16-bit mono WAV at 24 kHz,
// so the audio service gets a format it can always read (Chrome records WebM/Opus).
async function toWav(file) {
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
    const rate = 24000;
    const seconds = Math.min(decoded.duration, 60);
    const off = new OfflineAudioContext(1, Math.ceil(seconds * rate), rate);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start();
    const data = (await off.startRendering()).getChannelData(0);
    const out = new DataView(new ArrayBuffer(44 + data.length * 2));
    const w = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); out.setUint32(4, 36 + data.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
    out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
    w(36, 'data'); out.setUint32(40, data.length * 2, true);
    for (let i = 0; i < data.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, data[i])) * 0x7fff, true);
    return new File([out.buffer], file.name.replace(/\.[^.]+$/, '') + '.wav', { type: 'audio/wav' });
  } catch {
    throw new Error(`${file.name}: this browser can't read that audio file.`);
  } finally {
    ctx.close();
  }
}

export async function initVoices() {
  state = await api('/api/voices');
  render();
  loadCloneStatus();
  if (bound) return;
  bound = true;

  document.addEventListener('change', async (e) => {
    const sel = e.target.closest('select[data-assign]');
    if (!sel) return;
    await api('/api/assign', json({ key: sel.dataset.assign, voiceId: sel.value }, 'PUT'));
    toast('Voice updated.');
    await initVoices();
  });
  $('#voice-table').addEventListener('click', async (e) => {
    const id = e.target.closest('[data-remove]')?.dataset.remove;
    if (!id || !confirm('Remove this voice? A cloned voice is deleted from the server too.')) return;
    await api(`/api/voices/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await initVoices();
  });
  $('#clone-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#clone-msg');
    const btn = e.target.querySelector('button[type=submit]');
    msg.className = 'msg';
    btn.disabled = true;
    try {
      const form = new FormData(e.target);
      const files = form.getAll('samples').filter((f) => f.size);
      form.delete('samples');
      form.set('denoise', form.get('denoise') === 'true' ? 'true' : 'false');
      const engines = form.getAll('engine');
      form.delete('engine');
      if (!engines.length) throw new Error('Choose at least one clone engine.');
      form.set('engines', engines.join(','));
      msg.innerHTML = '<span class="spinner"></span> Preparing samples…';
      for (const f of await Promise.all(files.map(toWav))) form.append('samples', f, f.name);
      msg.innerHTML = '<span class="spinner"></span> Cloning… (about a minute on CPU)';
      const { voices: made, failed } = await api('/api/voices/clone', { method: 'POST', body: form });
      msg.className = failed.length ? 'msg err' : 'msg ok';
      msg.textContent = [
        `Cloned: ${made.map((v) => v.label).join(', ')}.${made[0]?.region ? ' Assigned to that accent.' : ''}`,
        ...failed.map((f) => `${ENGINE[f.engine] ?? f.engine} failed: ${f.error}`),
      ].join(' ');
      e.target.reset();
      await initVoices();
    } catch (err) {
      msg.className = 'msg err';
      msg.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
}

async function loadCloneStatus() {
  const box = $('#clone-status');
  const submit = $('#clone-form button[type=submit]');
  const checks = $('#clone-engines');
  const form = $('#clone-form');
  // With no clone engine connected, show the form as a locked preview so people can see what cloning asks for.
  form.classList.toggle('locked', !state.cloning);
  const statement = () => state.consent?.statement.replace('[full name]', form.consentSpeaker.value.trim() || '[full name]') ?? '';
  $('#consent-box').hidden = !state.consent?.spoken;
  $('#consent-statement').textContent = statement();
  form.consentSpeaker.oninput = () => ($('#consent-statement').textContent = statement());
  for (const el of form.elements) el.disabled = !state.cloning;
  if (!state.cloning) {
    checks.innerHTML = ['Chatterbox Turbo', 'CosyVoice 3']
      .map((name) => `<label class="off"><input type="checkbox" disabled />${name}</label>`)
      .join('');
    box.innerHTML = '<div class="clone-off"><b>Preview only.</b> Cloning needs the self-hosted voice service (Chatterbox or CosyVoice) on a GPU machine, which isn\'t connected to this server yet. The stock voices above work without it.</div>';
    return;
  }
  try {
    const h = await api('/api/health');
    const status = { chatterbox: h.audio, cosyvoice: h.cosyvoice };
    checks.innerHTML = state.cloneEngines
      .map((e, i) => {
        const ok = status[e.id]?.ok;
        return `<label class="${ok ? '' : 'off'}" title="${esc(status[e.id]?.detail ?? '')}"><input type="checkbox" name="engine" value="${esc(e.id)}" ${ok && i === 0 ? 'checked' : ''} ${ok ? '' : 'disabled'} />${esc(e.label)}${ok ? '' : ' (not ready)'}</label>`;
      })
      .join('');
    const onCpu = state.cloneEngines.some((e) => status[e.id]?.ok && status[e.id]?.device === 'cpu');
    box.innerHTML = onCpu ? '<div class="cpu-warn">Running on <b>CPU</b>: cloned voices take seconds per sentence. Fine for testing, too slow for live calls.</div>' : '';
    submit.disabled = !state.cloneEngines.some((e) => status[e.id]?.ok);
  } catch {
    box.textContent = 'Clone service status unknown.';
  }
}

function render() {
  const { assignments, scenarios, regions } = state;
  const inUse = new Set(Object.values(assignments));
  const voices = state.voices.filter((v) => v.available !== false || v.blocked || inUse.has(v.id));
  const regionName = Object.fromEntries(regions.map((r) => [r.id, r.title]));

  $$('.region-select').forEach((s) => {
    s.innerHTML = `<option value="">None / general</option>${regions.map((r) => `<option value="${r.id}">${esc(r.title)}</option>`).join('')}`;
  });

  const options = (current) =>
    voices.map((v) => `<option value="${esc(v.id)}" ${v.id === current ? 'selected' : ''}>${esc(v.label)}${v.provider === 'clone' ? ' (clone)' : ''}${v.available === false ? ' (unavailable)' : ''}</option>`).join('');
  const rows = [
    ...scenarios.map((s) => ({ ...s, used: `Scenario: ${s.title}`, current: assignments[s.key] })),
    ...regions.map((r) => ({ ...r, used: `Accent: ${r.title}`, current: assignments[r.key] })),
  ];
  $('#assign-table tbody').innerHTML = rows
    .map(
      (r) => `<tr><td><b>${esc(r.caller)}</b></td><td class="muted">${esc(r.used)}</td>
      <td><select data-assign="${esc(r.key)}">${r.current ? '' : `<option value="" selected>Default (${esc(voices.find((v) => v.id === r.defaultVoice)?.label ?? '')})</option>`}${options(r.current)}</select></td></tr>`,
    )
    .join('');

  $('#voice-table tbody').innerHTML = voices
    .map(
      (v) => `<tr class="${v.available === false ? 'unavailable' : ''}" title="${v.blocked ? esc(v.blocked) : v.available === false ? 'Not available: its service is not configured or not reachable' : esc(v.voiceId)}">
        <td>${esc(v.label)} ${v.source === 'cloned' ? '<span class="tag clone">cloned</span>' : v.builtIn ? '<span class="tag">stock</span>' : ''}</td>
        <td class="muted">${esc(regionName[v.region] ?? (v.builtIn ? 'Standard British' : '—'))}</td>
        <td>${esc(engineName(v))}${v.meta?.denoised ? ' <span class="tag">denoised</span>' : ''}${v.blocked ? ' <span class="tag blocked">blocked</span>' : v.available === false ? ' <span class="tag">unavailable</span>' : ''}</td>
        <td class="muted">${v.builtIn ? 'Stock voice' : v.consent ? `${esc(v.consent.speaker)}, ${new Date(v.consent.confirmedAt).toLocaleDateString('en-GB')}${v.consent.recordHash ? ` <span class="tag ok" title="Signed consent record${v.consent.spoken ? ', spoken statement verified' : ''}">signed${v.consent.spoken ? ' · spoken' : ''}</span>` : ''}` : '—'}</td>
        <td>${v.builtIn ? '' : `<button class="btn small ghost" data-remove="${esc(v.id)}">Remove</button>`}</td></tr>`,
    )
    .join('');
}
