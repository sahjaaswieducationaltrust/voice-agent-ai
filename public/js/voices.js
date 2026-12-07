import { $, $$, esc, api, json, toast } from './util.js';

const PROVIDER = { deepgram: 'Deepgram', eleven_labs: 'ElevenLabs', cartesia: 'Cartesia' };
let state;
let bound = false;

export async function initVoices() {
  state = await api('/api/voices');
  render();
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
    if (!id || !confirm('Remove this voice from the library?')) return;
    await api(`/api/voices/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await initVoices();
  });
  $('#clone-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#clone-msg');
    msg.className = 'msg';
    msg.innerHTML = '<span class="spinner"></span> Cloning…';
    try {
      const v = await api('/api/voices/clone', { method: 'POST', body: new FormData(e.target) });
      msg.className = 'msg ok';
      msg.textContent = `Cloned "${v.label}"${v.region ? ' and assigned it to that accent' : ''}.`;
      e.target.reset();
      await initVoices();
    } catch (err) {
      msg.className = 'msg err';
      msg.textContent = err.message;
    }
  });
  $('#add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    body.consentConfirmed = body.consentConfirmed === 'true';
    const msg = $('#add-msg');
    try {
      const v = await api('/api/voices', json(body));
      msg.className = 'msg ok';
      msg.textContent = `Added "${v.label}". Assign it below.`;
      e.target.reset();
      await initVoices();
    } catch (err) {
      msg.className = 'msg err';
      msg.textContent = err.message;
    }
  });
}

function render() {
  const { voices, assignments, scenarios, regions, providers } = state;
  const usable = (v) => v.provider === 'deepgram' || providers[v.provider];
  const regionName = Object.fromEntries(regions.map((r) => [r.id, r.title]));

  $$('.region-select').forEach((s) => {
    s.innerHTML = `<option value="">None / general</option>${regions.map((r) => `<option value="${r.id}">${esc(r.title)}</option>`).join('')}`;
  });

  const options = (current) =>
    voices
      .map((v) => `<option value="${esc(v.id)}" ${v.id === current ? 'selected' : ''}>${esc(v.label)}${usable(v) ? '' : ' (API key missing)'}</option>`)
      .join('');
  const rows = [
    ...scenarios.map((s) => ({ ...s, used: 'Practice call', current: assignments[s.key] })),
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
      (v) => `<tr>
        <td>${esc(v.label)} ${v.source === 'cloned' ? '<span class="tag clone">cloned</span>' : v.builtIn ? '<span class="tag">stock</span>' : ''}</td>
        <td class="muted">${esc(regionName[v.region] ?? (v.builtIn ? 'Standard British' : '—'))}</td>
        <td>${PROVIDER[v.provider]}${usable(v) ? '' : ' <span class="tag">key missing</span>'}</td>
        <td><code>${esc(v.voiceId)}</code></td>
        <td class="muted">${v.builtIn ? 'Stock voice' : v.consent ? `${esc(v.consent.speaker)}, ${new Date(v.consent.confirmedAt).toLocaleDateString('en-GB')}` : '—'}</td>
        <td>${v.builtIn ? '' : `<button class="btn small ghost" data-remove="${esc(v.id)}">Remove</button>`}</td></tr>`,
    )
    .join('');

  $('#clone-note').textContent = `1–5 clean clips, about 1–3 minutes in total, one speaker, no music. Uses ElevenLabs.${
    providers.eleven_labs ? '' : ' ELEVENLABS_API_KEY is not set on the server, so cloning is unavailable.'
  }`;
}
