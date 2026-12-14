import { $, $$, esc, api, loadLexicon, initials, toast, options, loadOptions, sttChoice, setSttChoice } from './util.js';
import { startAiCall, isCallActive, hangUpSilently } from './call.js';
import { initLab } from './lab.js';
import { initReplay, stopPractice } from './replay.js';
import { initVoices } from './voices.js';

const NAV_PAGES = ['calls', 'lab', 'replay', 'voices'];
let regions = [];

export function showPage(name) {
  $$('.page').forEach((p) => (p.hidden = p.dataset.page !== name));
  $$('.nav a').forEach((a) => a.classList.toggle('on', a.dataset.nav === name));
  window.scrollTo(0, 0);
}

export function go(name) {
  if (location.hash === `#/${name}`) route();
  else location.hash = `#/${name}`;
}

async function route() {
  const [name, arg] = location.hash.replace(/^#\//, '').split('/');
  const page = NAV_PAGES.includes(name) ? name : 'calls';
  if (isCallActive()) hangUpSilently(); // leaving a call from the sidebar ends it
  stopPractice();
  showPage(page);
  try {
    if (page === 'lab') await initLab(arg);
    if (page === 'replay') await initReplay(regions);
    if (page === 'voices') await initVoices();
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadCalls() {
  const scenarios = await api('/api/scenarios');
  $('#scenario-list').innerHTML = scenarios
    .map(
      (s) => `<article class="scenario">
      <div class="avatar">${esc(initials(s.caller.name))}</div>
      <div>
        <div class="meta"><span class="level ${s.level.toLowerCase()}">${esc(s.level)}</span><span class="muted small">${esc(s.caller.name)} · ${esc(s.caller.role)}</span></div>
        <h2>${esc(s.title)}</h2>
        <p>${esc(s.summary)}</p>
      </div>
      <button class="btn primary" data-scenario="${esc(s.id)}">Start call</button>
    </article>`,
    )
    .join('');
  $$('#scenario-list [data-scenario]').forEach((b) => {
    const s = scenarios.find((x) => x.id === b.dataset.scenario);
    b.onclick = () => startAiCall({ scenario: s.id }, { callerName: s.caller.name, meta: `${s.caller.role} · ${s.level}`, task: s.summary });
  });

  $('#accent-strip').innerHTML = regions
    .map((r) => `<button class="accent-chip" data-region="${r.id}"><b>${esc(r.place)}</b><span>${esc(r.name)} · ${esc(r.persona.name)}</span></button>`)
    .join('');
  $$('#accent-strip [data-region]').forEach((b) => (b.onclick = () => go(`lab/${b.dataset.region}`)));
}

// "How a call works": the model behind each step, as configured on the server.
function renderModels() {
  const m = options.models ?? {};
  const stt = options.stt.find((o) => o.id === sttChoice());
  $('#m-stt').textContent = stt?.label ?? '—';
  $('#m-caller').textContent = m.caller ?? '—';
  $('#m-voice').textContent = m.clone?.length ? `${m.voice}, or a cloned voice` : m.voice ?? '—';
  $('#m-scoring').textContent = m.scoring ?? '—';
}

function renderSttSelect() {
  const sel = $('#stt-select');
  const current = sttChoice();
  // Only engines that work on this server.
  sel.innerHTML = options.stt
    .filter((o) => o.available)
    .map((o) => `<option value="${esc(o.id)}" ${o.id === current ? 'selected' : ''}>${esc(o.label)}</option>`)
    .join('');
  const hint = () => {
    const o = options.stt.find((x) => x.id === sel.value);
    $('#stt-hint').textContent = o?.id === 'whisper' ? 'Self-hosted. Slow on CPU.' : '';
  };
  sel.onchange = () => {
    setSttChoice(sel.value);
    hint();
    renderModels();
    toast(`Next calls use ${sel.selectedOptions[0].textContent}.`);
  };
  hint();
}

async function loadHealth() {
  const box = $('#health-list');
  try {
    const h = await api('/api/health');
    const row = (label, s, optional) =>
      `<div class="h-row" title="${esc(s.detail)}"><i class="pip ${s.ok ? 'ok' : optional ? 'off' : 'err'}"></i>${label}<span>${s.ok ? 'OK' : optional ? 'off' : 'check'}</span></div>`;
    const on = (s) => (s.device ? ` (${s.device.toUpperCase()})` : '');
    box.innerHTML = [
      row(h.deepgram.mode === 'self-hosted' ? 'Deepgram (self-hosted)' : 'Deepgram', h.deepgram),
      row(`Audio service${on(h.audio)}`, h.audio, !h.audio.configured),
      row(`CosyVoice${on(h.cosyvoice)}`, h.cosyvoice, !h.cosyvoice.configured),
      row(`AI model (${esc({ openai_compatible: 'OpenAI', anthropic: 'Claude', bedrock: 'Bedrock' }[h.llm.provider] ?? h.llm.provider ?? 'LLM')})`, h.llm),
    ].join('');
    const dn = $('#replay-denoise');
    if (dn && !h.audio.ok) {
      dn.disabled = true;
      dn.closest('label').title = 'Needs the audio service (AUDIO_SERVICE_URL)';
    }
    if (!h.deepgram.ok) toast(`Deepgram: ${h.deepgram.detail}`, true);
  } catch {
    box.innerHTML = '<div class="h-row"><i class="pip err"></i>Server unreachable</div>';
  }
}

// Signed-in user and Log out (hidden when sign-in is off, e.g. local use).
async function loadUser() {
  const me = await api('/api/me');
  if (!me.authEnabled || !me.user) return;
  $('#user-name').textContent = me.user;
  $('#user-avatar').textContent = initials(me.user) || '?';
  $('#user-box').hidden = false;
  $('#logout-btn').addEventListener('click', async () => {
    if (isCallActive() && !confirm('A call is in progress. End it and log out?')) return;
    hangUpSilently?.();
    await fetch('/api/logout', { method: 'POST' }).catch(() => {});
    location.replace('/login.html?signedout=1');
  });
}

async function boot() {
  loadUser().catch(() => {});
  regions = await api('/api/regions');
  await Promise.all([loadLexicon(), loadCalls(), loadOptions().then(() => { renderSttSelect(); renderModels(); })]);
  window.addEventListener('hashchange', route);
  route();
  loadHealth();
}

boot().catch((err) => toast(err.message, true));
