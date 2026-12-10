// Practise against an uploaded customer recording.
//  1. Upload -> Deepgram transcribes with speaker separation and word timings.
//  2. Mark which speaker is the customer.
//  3a. Practise: each customer line plays (words appear in sync), then you reply out loud.
//  3b. Or hand the customer over to the AI, which continues the call live.
import { $, $$, esc, api, json, toast, clock, highlight } from './util.js';
import { Mic, Player } from './audio.js';
import { CallScreen } from './callscreen.js';
import { showResults } from './results.js';
import { startAiCall } from './call.js';

let file = null; // what is transcribed and played (cleaned copy if noise removal is on)
let sourceFile = null; // what the user uploaded
let result = null;
let roles = {}; // speaker -> 'customer' | 'agent' | 'ignore'
let overrides = {}; // utterance index -> role (when speaker separation gets it wrong)
const NEXT_ROLE = { customer: 'agent', agent: 'ignore', ignore: 'customer' };
const roleOf = (i) => overrides[i] ?? roles[result.utterances[i].speaker];
let previewPlayer = null;
let previewBuffer = null;
let initialised = false;
let activeFinish = null;

export function stopPractice() {
  activeFinish?.(false);
}

export async function initReplay(regions) {
  if (initialised) return;
  initialised = true;
  $('#replay-region').innerHTML += regions.map((r) => `<option value="${r.id}">${esc(r.name)} (${esc(r.place)})</option>`).join('');

  const drop = $('#drop');
  const pick = (f) => {
    if (!f) return;
    file = sourceFile = f;
    previewBuffer = null;
    $('#drop-file').textContent = `${f.name} · ${(f.size / 1048576).toFixed(1)} MB`;
    $('#btn-transcribe').disabled = false;
  };
  $('#replay-file').onchange = (e) => pick(e.target.files[0]);
  drop.ondragover = (e) => {
    e.preventDefault();
    drop.classList.add('over');
  };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    pick(e.dataTransfer.files[0]);
  };
  $('#btn-transcribe').onclick = transcribe;
  $('#btn-replay-reset').onclick = reset;
  $('#btn-practise').onclick = practise;
  $('#btn-continue-live').onclick = continueLive;
}

function setStep(n) {
  $$('#replay-steps span').forEach((s) => {
    const k = +s.dataset.step;
    s.className = k === n ? 'on' : k < n ? 'done' : '';
  });
}

function reset() {
  result = null;
  $('#replay-review').hidden = true;
  $('#replay-upload').hidden = false;
  setStep(1);
}

async function transcribe() {
  const msg = $('#replay-upload-msg');
  const btn = $('#btn-transcribe');
  btn.disabled = true;
  msg.className = 'msg';
  try {
    file = sourceFile;
    previewBuffer = null;
    if ($('#replay-denoise').checked) {
      msg.innerHTML = '<span class="spinner"></span> Removing background noise (DeepFilterNet)…';
      const f = new FormData();
      f.append('audio', sourceFile, sourceFile.name);
      const res = await fetch('/api/denoise', { method: 'POST', body: f });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Noise removal failed (${res.status})`);
      file = new File([await res.blob()], sourceFile.name.replace(/\.[^.]+$/, '') + '.clean.wav', { type: 'audio/wav' });
    }
    msg.innerHTML = '<span class="spinner"></span> Transcribing with UK English speech-to-text…';
    const form = new FormData();
    form.append('audio', file, file.name);
    form.append('region', $('#replay-region').value);
    result = await api('/api/transcribe', { method: 'POST', body: form });
    if (!result.utterances.length) throw new Error('No speech was found in this recording.');
    const speakers = [...new Set(result.utterances.map((u) => u.speaker))];
    roles = Object.fromEntries(speakers.map((s, i) => [s, speakers.length === 1 || i === 0 ? 'customer' : 'agent']));
    overrides = {};
    msg.textContent = '';
    $('#replay-upload').hidden = true;
    $('#replay-review').hidden = false;
    setStep(2);
    renderReview();
  } catch (err) {
    msg.className = 'msg err';
    msg.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

function renderReview() {
  const speakers = Object.keys(roles);
  $('#replay-meta').textContent = `${result.utterances.length} lines · ${speakers.length} speaker${speakers.length > 1 ? 's' : ''} · ${clock(result.duration ?? 0)} long · transcribed in ${(result.ms / 1000).toFixed(1)} s`;
  $('#speaker-roles').innerHTML = speakers
    .map(
      (s) => `<label class="spk">Speaker ${+s + 1}
      <select data-spk="${s}">
        <option value="customer" ${roles[s] === 'customer' ? 'selected' : ''}>Customer</option>
        <option value="agent" ${roles[s] === 'agent' ? 'selected' : ''}>Agent</option>
        <option value="ignore" ${roles[s] === 'ignore' ? 'selected' : ''}>Ignore</option>
      </select></label>`,
    )
    .join('');
  $$('#speaker-roles select').forEach((sel) => (sel.onchange = () => ((roles[sel.dataset.spk] = sel.value), (overrides = {}), renderReview())));
  $('#replay-utterances').innerHTML = result.utterances
    .map((u, i) => {
      const role = roleOf(i);
      return `<div class="utt"><span class="time">${clock(u.start)}</span>
        <button class="role ${role}" data-cycle="${i}" title="Click to change who said this line">${role === 'customer' ? 'Customer' : role === 'agent' ? 'Agent' : 'Ignored'} · S${u.speaker + 1} ⇄</button>
        <span>${highlight(u.text).html}</span>
        <button class="play" data-utt="${i}" title="Play this line">▶</button></div>`;
    })
    .join('');
  $$('#replay-utterances [data-utt]').forEach((b) => (b.onclick = () => previewUtt(result.utterances[+b.dataset.utt], b)));
  $$('#replay-utterances [data-cycle]').forEach((b) => (b.onclick = () => {
    const i = +b.dataset.cycle;
    overrides[i] = NEXT_ROLE[roleOf(i)];
    renderReview();
  }));
  const hasCustomer = result.utterances.some((_, i) => roleOf(i) === 'customer');
  $('#btn-practise').disabled = !hasCustomer;
  $('#btn-continue-live').disabled = !hasCustomer;
}

async function decodeFile(player) {
  return player.decode(await file.arrayBuffer());
}

async function previewUtt(u, btn) {
  try {
    previewPlayer ??= new Player();
    previewBuffer ??= await decodeFile(previewPlayer);
    previewPlayer.stop();
    previewPlayer.playBuffer(previewBuffer, u.start, u.end - u.start + 0.15);
    btn.classList.add('busy');
    setTimeout(() => btn.classList.remove('busy'), (u.end - u.start) * 1000);
  } catch (err) {
    toast(`Could not play this file in the browser: ${err.message}`, true);
  }
}

// Merge consecutive utterances from the same role into turns.
function buildTurns() {
  const turns = [];
  for (const [i, u] of result.utterances.entries()) {
    const role = roleOf(i);
    if (role === 'ignore') continue;
    const last = turns[turns.length - 1];
    if (last && last.role === role) {
      last.text += ` ${u.text}`;
      last.end = u.end;
      last.words.push(...u.words);
    } else turns.push({ role, text: u.text, start: u.start, end: u.end, words: [...u.words] });
  }
  return turns;
}

function regionLabel() {
  const sel = $('#replay-region');
  return sel.value ? sel.options[sel.selectedIndex].text : 'General UK';
}

// ---- 3b: AI continues as the customer --------------------------------------
async function continueLive() {
  try {
    const turns = buildTurns().map((t) => ({ role: t.role, text: t.text }));
    const { id } = await api('/api/replays', json({ region: $('#replay-region').value || null, turns }));
    startAiCall({ replay: id }, { callerName: 'Customer', meta: `From your recording · ${regionLabel()}`, task: 'The AI is now the customer from your recording. You speak first: pick the call up as a new handler.' });
  } catch (err) {
    toast(err.message, true);
  }
}

// ---- 3a: turn-by-turn practice ----------------------------------------------
async function practise() {
  setStep(3);
  const turns = buildTurns();
  const region = $('#replay-region').value || null;
  let ended = false;
  const scored = []; // { role: 'assistant'|'user'|'reference', content }

  const screen = new CallScreen({
    callerName: 'Customer',
    meta: `Recorded call · ${regionLabel()}`,
    task: 'Listen to each customer line, then reply out loud as if you were on the call. Press "Done replying" when you finish (or just pause, and it moves on).',
    onEnd: () => finish(true),
  });
  const btnNext = screen.addButton('Done replying ▸', () => resolveReply?.(), 'primary');
  const btnAgain = screen.addButton('Replay line', () => replayLine?.());
  const showOriginal = screen.addButton('Original agent: shown', () => {
    showOriginal.dataset.off = showOriginal.dataset.off ? '' : '1';
    showOriginal.textContent = `Original agent: ${showOriginal.dataset.off ? 'hidden' : 'shown'}`;
  });
  btnNext.disabled = true;
  btnAgain.disabled = true;
  activeFinish = (show) => finish(show);

  const player = new Player();
  const mic = new Mic();
  let ws;
  let listening = false;
  let resolveReply = null;
  let replayLine = null;
  let replyHeard = false;

  try {
    await mic.start((chunk) => listening && !screen.muted && ws?.readyState === WebSocket.OPEN && ws.send(chunk));
  } catch {
    toast('Microphone access was blocked.', true);
    screen.status('Microphone blocked.');
    return;
  }
  screen.onMute = (m) => mic.setMuted(m);
  screen.meterYou.attach(mic.analyser);
  screen.meterCaller.attach(player.analyser);
  screen.attachAudio(mic, player);

  let buffer;
  try {
    buffer = await decodeFile(player);
  } catch (err) {
    toast(`The browser can't play this file: ${err.message}`, true);
    return finish(false);
  }

  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/listen?${new URLSearchParams({ region: region ?? '' })}`);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'LiveTranscript' && listening) {
      screen.convo.userLive(msg.text, msg.isFinal);
      if (msg.text) {
        replyHeard = true;
        screen.status('You are speaking…');
      }
    } else if (msg.type === 'LiveUtteranceEnd' && listening && replyHeard) {
      setTimeout(() => listening && resolveReply?.(), 700); // natural pause ends your reply
    } else if (msg.type === 'Error') toast(msg.description, true);
  };
  await new Promise((res) => (ws.onopen = res));

  screen.setPill('live', 'Practice');
  screen.startTimer();
  screen.convo.sys('Recording loaded. The customer speaks first.');

  // Play one customer turn with words appearing in sync.
  async function playCustomer(turn) {
    screen.status('Customer is speaking…');
    const ui = screen.convo.callerTurn('Customer');
    ui.addText(
      turn.words.map((w) => w.w).join(' '),
      turn.words.map((w) => w.start),
    );
    const { start } = player.playBuffer(buffer, turn.start, turn.end - turn.start + 0.1);
    await new Promise((done) => {
      (function tick() {
        if (ended) return done();
        const t = player.now() - start + turn.start;
        ui.revealUntil(t);
        if (player.now() >= start + (turn.end - turn.start)) return done();
        requestAnimationFrame(tick);
      })();
    });
    ui.finish();
  }

  async function waitForReply(turn) {
    replyHeard = false;
    listening = true;
    btnNext.disabled = false;
    btnAgain.disabled = false;
    screen.status('Your turn: reply now');
    replayLine = async () => {
      listening = false;
      screen.convo.closeUser();
      await playCustomer(turn);
      listening = true;
      screen.status('Your turn: reply now');
    };
    await new Promise((res) => (resolveReply = res));
    resolveReply = null;
    listening = false;
    btnNext.disabled = true;
    btnAgain.disabled = true;
    await new Promise((r) => setTimeout(r, 500)); // let the last words arrive
    return screen.convo.closeUser();
  }

  for (let i = 0; i < turns.length && !ended; i++) {
    const turn = turns[i];
    if (turn.role === 'agent') continue; // shown after your reply as a reference
    await playCustomer(turn);
    if (ended) break;
    scored.push({ role: 'assistant', content: turn.text });
    const reply = await waitForReply(turn);
    if (ended) break;
    if (reply) scored.push({ role: 'user', content: reply });
    else screen.convo.sys('No reply heard');
    const original = turns[i + 1]?.role === 'agent' ? turns[i + 1] : null;
    if (original) {
      scored.push({ role: 'reference', content: original.text });
      if (!showOriginal.dataset.off) screen.convo.addLine('reference', original.text, 'Original agent said');
    }
  }
  if (!ended) {
    screen.convo.sys('End of recording');
    finish(true);
  }

  function finish(showFeedback) {
    if (ended) return;
    ended = true;
    activeFinish = null;
    resolveReply?.();
    screen.convo.closeUser();
    screen.end();
    ws?.close();
    mic.stop();
    player.close();
    if (!showFeedback) return;
    showResults({
      title: 'Recorded call practice',
      callerName: 'Customer',
      turns: scored,
      retry: practise,
      load: () => api('/api/assess-replay', json({ region, turns: scored })),
    });
  }
}
