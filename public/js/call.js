// Live call with the AI caller (Deepgram Voice Agent).
import { api, json, toast, sttChoice } from './util.js';
import { Mic, Player } from './audio.js';
import { CallScreen } from './callscreen.js';
import { showResults } from './results.js';

const OUTPUT_RATE = 24000;
let active = null;

export function isCallActive() {
  return Boolean(active && !active.ended);
}

export function hangUpSilently() {
  if (active && !active.ended) active.finish({ showFeedback: false });
}

// query: { scenario } | { region } | { replay }; card: optional info to show while connecting
export async function startAiCall(query, card = {}) {
  hangUpSilently();
  const screen = new CallScreen({
    callerName: card.callerName ?? 'Caller',
    meta: card.meta,
    task: card.task,
    onEnd: () => call.finish({ showFeedback: true }),
  });

  const call = {
    ended: false,
    callId: null,
    persona: null,
    cur: null, // caller turn currently receiving text/audio
    revealing: new Set(),
    finish,
  };
  active = call;

  let ws = null;
  const mic = new Mic();
  try {
    await mic.start((chunk) => call.ready && !screen.muted && ws.readyState === WebSocket.OPEN && ws.send(chunk));
  } catch {
    screen.status('Microphone blocked. Allow microphone access in the browser and try again.');
    screen.setPill('ended', 'No mic');
    toast('Microphone access was blocked.', true);
    return;
  }
  const player = new Player(OUTPUT_RATE);
  screen.meterYou.attach(mic.analyser);
  screen.meterCaller.attach(player.analyser);
  screen.attachAudio(mic, player);
  screen.onMute = (m) => mic.setMuted(m);

  const params = new URLSearchParams(query);
  const stt = sttChoice();
  if (stt && !params.has('stt')) params.set('stt', stt);
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/call?${params}`);
  ws.binaryType = 'arraybuffer';

  // ---- caller turns ----
  function callerTurn() {
    if (!call.cur) {
      call.cur = { ui: screen.convo.callerTurn(), start: null, queued: 0, done: false };
      call.revealing.add(call.cur);
    }
    return call.cur;
  }
  function interruptCaller() {
    player.stop();
    for (const t of call.revealing) t.ui.interrupt();
    call.revealing.clear();
    call.cur = null;
  }
  // Reveal caller words in step with playback.
  (function loop() {
    if (call.ended) return;
    const now = player.now();
    for (const t of call.revealing) {
      if (t.start == null) continue;
      const elapsed = now - t.start;
      const estimate = Math.max(t.queued, t.ui.charCount * 0.065);
      const total = t.done ? t.queued : estimate;
      t.ui.revealFraction(total > 0 ? elapsed / total : 0);
      if (t.done && elapsed >= t.queued) {
        t.ui.finish();
        call.revealing.delete(t);
      }
    }
    if (player.playing) screen.status('Caller is speaking…');
    requestAnimationFrame(loop);
  })();

  ws.onmessage = (e) => {
    if (e.data instanceof ArrayBuffer) {
      const t = callerTurn();
      const r = player.playPcm(e.data);
      if (r) {
        if (t.start == null) t.start = r.start;
        t.queued += r.duration;
      }
      return;
    }
    const msg = JSON.parse(e.data);
    switch (msg.type) {
      case 'CallStarted':
        call.callId = msg.callId;
        call.persona = msg.persona;
        if (msg.engine) screen.convo.sys([msg.engine === 'pipeline' ? 'Own pipeline' : 'Deepgram Voice Agent', `voice: ${msg.voice}`, msg.stt && `speech-to-text: ${msg.stt}`].filter(Boolean).join(' · '));
        screen.setHeader({
          callerName: msg.persona.caller.name,
          meta: [msg.persona.caller.role, msg.persona.level].filter(Boolean).join(' · '),
          task: msg.persona.summary,
        });
        break;
      case 'Notice':
        screen.convo.sys(msg.message);
        toast(msg.message);
        break;
      case 'SettingsApplied':
        call.ready = true;
        screen.setPill('live', 'Live');
        screen.startTimer();
        screen.convo.sys('Call connected');
        screen.status(call.persona?.kind === 'replay' ? 'Connected. You speak first.' : 'Caller is speaking…');
        break;
      case 'ConversationText':
        if (msg.role === 'assistant') callerTurn().ui.addText(msg.content);
        else {
          screen.convo.userCommit(msg.content, msg.full);
          screen.convo.typing(true);
          screen.status('Caller is thinking…');
        }
        break;
      case 'LiveTranscript':
        screen.convo.userLive(msg.text, msg.isFinal);
        if (msg.text) screen.status('You are speaking…');
        break;
      case 'UserStartedSpeaking':
        if (call.revealing.size) {
          interruptCaller();
          screen.convo.sys('You interrupted the caller');
        }
        screen.convo.typing(false);
        screen.status('You are speaking…');
        break;
      case 'AgentAudioDone':
        if (call.cur) {
          call.cur.done = true;
          call.cur = null;
        }
        setTimeout(() => !player.playing && !call.ended && screen.status('Your turn'), 300);
        break;
      case 'LatencyReport':
        screen.setLatency(msg);
        break;
      case 'Error':
        screen.status(`Problem: ${msg.description || msg.message || 'unknown error'}`);
        toast(msg.description || msg.message || 'Something went wrong', true);
        break;
      case 'CallEnded':
        finish({ showFeedback: true });
        break;
    }
  };
  ws.onclose = () => !call.ended && finish({ showFeedback: true });

  function finish({ showFeedback }) {
    if (call.ended) return;
    call.ended = true;
    for (const t of call.revealing) t.ui.finish();
    screen.convo.closeUser();
    screen.convo.typing(false);
    screen.end();
    try { ws.send(JSON.stringify({ type: 'HangUp' })); } catch { /* closed */ }
    ws.close();
    mic.stop();
    player.close();
    if (!showFeedback) return;
    showResults({
      title: call.persona?.title ?? 'Practice call',
      callerName: call.persona?.caller.name ?? 'Caller',
      retry: () => startAiCall(query, card),
      load: async () => {
        if (!call.callId) throw new Error('The call did not connect.');
        return api('/api/assess', json({ callId: call.callId }));
      },
    });
  }
}
