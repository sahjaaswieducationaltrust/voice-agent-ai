import { $, $$, esc, api, loadLexicon, initials, toast } from './util.js';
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

async function loadHealth() {
  const box = $('#health-list');
  try {
    const h = await api('/api/health');
    const row = (label, s, optional) =>
      `<div class="h-row" title="${esc(s.detail)}"><i class="pip ${s.ok ? 'ok' : optional ? 'off' : 'err'}"></i>${label}<span>${s.ok ? 'OK' : optional ? 'off' : 'check'}</span></div>`;
    box.innerHTML = [
      row('Deepgram', h.deepgram),
      row('Claude scoring', h.claude),
      row('ElevenLabs', h.elevenlabs, true),
      row('Cartesia', h.cartesia, true),
    ].join('');
    if (!h.deepgram.ok) toast(`Deepgram: ${h.deepgram.detail}`, true);
  } catch {
    box.innerHTML = '<div class="h-row"><i class="pip err"></i>Server unreachable</div>';
  }
}

async function boot() {
  regions = await api('/api/regions');
  await Promise.all([loadLexicon(), loadCalls()]);
  window.addEventListener('hashchange', route);
  route();
  loadHealth();
}

boot().catch((err) => toast(err.message, true));
