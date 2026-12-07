import 'dotenv/config';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { WebSocketServer, WebSocket } from 'ws';

import { SCENARIOS } from './src/scenarios.js';
import { REGIONS, getRegion } from './src/regions.js';
import { lexicon, sttKeyterms } from './src/uk-slang.js';
import { buildAgentSettings, sttKeytermsFor } from './src/agent-settings.js';
import { resolvePersona, publicPersona, createReplayPersona, GENERIC_RUBRIC } from './src/personas.js';
import { assessCall, checkClaude } from './src/assess.js';
import { openLiveStt, transcribeAudio, checkDeepgram } from './src/deepgram.js';
import { synthesize } from './src/tts.js';
import * as voices from './src/voices.js';

const PORT = Number(process.env.PORT || 3000);
const DEEPGRAM_AGENT_URL = 'wss://agent.deepgram.com/v1/agent/converse';
const MAX_CALL_MS = 20 * 60 * 1000;

if (!process.env.DEEPGRAM_API_KEY) console.warn('[warn] DEEPGRAM_API_KEY is not set: calls will fail until you add it to .env');

// ---------------------------------------------------------------------------
// Optional basic auth for public demos
// ---------------------------------------------------------------------------
function authorised(header) {
  const { DEMO_USER, DEMO_PASSWORD } = process.env;
  if (!DEMO_PASSWORD) return true;
  if (!header?.startsWith('Basic ')) return false;
  const expected = Buffer.from(`${DEMO_USER || 'demo'}:${DEMO_PASSWORD}`);
  const given = Buffer.from(header.slice(6), 'base64');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const app = express();
app.use((req, res, next) => {
  if (authorised(req.headers.authorization)) return next();
  res.set('WWW-Authenticate', 'Basic realm="Voice Trainer"').status(401).send('Authentication required');
});
app.use(express.json({ limit: '2mb' }));
app.use(express.static('public'));

const calls = new Map(); // callId -> { persona, turns, startedAt, assessment }
const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((err) => {
    console.error(`[${req.path}]`, err);
    res.status(err.status || 500).json({ error: err.message });
  });
const scoringError = (err) =>
  /api key|auth|credential|401/i.test(err.message)
    ? 'Scoring needs Claude credentials: set ANTHROPIC_API_KEY in .env (or run ant auth login) and restart. The transcript is below.'
    : `Scoring failed: ${err.message}`;
const badRequest = (msg) => Object.assign(new Error(msg), { status: 400 });

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------
app.get('/api/health', wrap(async (_req, res) => {
  const [deepgram, claude] = await Promise.all([checkDeepgram(), checkClaude()]);
  res.json({
    deepgram,
    claude,
    elevenlabs: { ok: Boolean(process.env.ELEVENLABS_API_KEY), detail: process.env.ELEVENLABS_API_KEY ? 'Key set' : 'Not set (optional)' },
    cartesia: { ok: Boolean(process.env.CARTESIA_API_KEY), detail: process.env.CARTESIA_API_KEY ? 'Key set' : 'Not set (optional)' },
    llm: `${process.env.LLM_PROVIDER || 'anthropic'} / ${process.env.LLM_MODEL || 'claude-haiku-5-5'}`,
  });
}));

app.get('/api/scenarios', (_req, res) => {
  res.json(SCENARIOS.map((s) => publicPersona({ ...s, kind: 'scenario' })));
});

app.get('/api/regions', (_req, res) => {
  res.json(
    REGIONS.map((r) => {
      const voice = voices.voiceForPersona({ assignKeys: [`region:${r.id}`], defaultVoice: r.defaultVoice });
      const { brief, ...persona } = r.persona;
      return { ...r, persona, voice: { id: voice.id, label: voice.label, provider: voice.provider, builtIn: !!voice.builtIn } };
    }),
  );
});

app.get('/api/lexicon', (_req, res) => res.json(lexicon()));

// ---------------------------------------------------------------------------
// Voices
// ---------------------------------------------------------------------------
app.get('/api/voices', (_req, res) => {
  res.json({
    ...voices.listVoices(),
    scenarios: SCENARIOS.map((s) => ({ key: s.id, title: s.title, caller: s.caller.name, defaultVoice: s.defaultVoice })),
    regions: REGIONS.map((r) => ({ key: `region:${r.id}`, id: r.id, title: `${r.name} (${r.place})`, caller: r.persona.name, defaultVoice: r.defaultVoice })),
    providers: { eleven_labs: Boolean(process.env.ELEVENLABS_API_KEY), cartesia: Boolean(process.env.CARTESIA_API_KEY) },
  });
});

app.post('/api/voices', wrap(async (req, res) => {
  const { label, provider, voiceId, region, consentSpeaker, consentConfirmed } = req.body ?? {};
  if (provider !== 'deepgram' && !consentConfirmed) throw badRequest("Confirm you have the speaker's permission to use this voice.");
  const consent = provider === 'deepgram' ? null : { speaker: consentSpeaker || label, confirmedAt: new Date().toISOString() };
  try {
    res.json(voices.addVoice({ label, provider, voiceId, region, consent, source: 'manual' }));
  } catch (err) {
    throw badRequest(err.message);
  }
}));

const upload = (maxMb, maxFiles) =>
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxMb * 1024 * 1024, files: maxFiles },
    fileFilter: (_req, file, cb) =>
      cb(null, /^(audio|video)\//.test(file.mimetype) || /\.(mp3|wav|m4a|ogg|webm|flac|aac|mp4)$/i.test(file.originalname)),
  });

app.post('/api/voices/clone', upload(10, 5).array('samples', 5), wrap(async (req, res) => {
  const { label, region, consentSpeaker, consentConfirmed } = req.body ?? {};
  if (consentConfirmed !== 'true') throw badRequest('You must confirm the speaker has given permission for their voice to be cloned.');
  if (!label?.trim()) throw badRequest('Give the voice a name.');
  if (!req.files?.length) throw badRequest('Upload at least one audio sample.');
  const voiceId = await voices.cloneWithElevenLabs({
    name: label.trim(),
    description: `Voice Trainer clone. Consent confirmed for: ${consentSpeaker || label}`,
    files: req.files,
  });
  const voice = voices.addVoice({
    label: label.trim(),
    provider: 'eleven_labs',
    voiceId,
    region,
    source: 'cloned',
    consent: { speaker: consentSpeaker || label.trim(), confirmedAt: new Date().toISOString() },
  });
  if (region && getRegion(region)) voices.assignVoice(`region:${region}`, voice.id);
  res.json(voice);
}));

app.delete('/api/voices/:id', (req, res) => {
  voices.removeVoice(req.params.id);
  res.json({ ok: true });
});

// key: a scenario id or `region:<id>`
app.put('/api/assign', wrap(async (req, res) => {
  const { key, voiceId } = req.body ?? {};
  const valid = SCENARIOS.some((s) => s.id === key) || REGIONS.some((r) => `region:${r.id}` === key);
  if (!valid) throw badRequest('Unknown scenario or region');
  voices.assignVoice(key, voiceId || null);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Speech utilities (Accent Lab, uploaded recordings)
// ---------------------------------------------------------------------------
app.post('/api/tts', wrap(async (req, res) => {
  const { text, voiceId, region } = req.body ?? {};
  if (!text?.trim() || text.length > 600) throw badRequest('Text is required (max 600 characters).');
  const r = getRegion(region);
  const voice = voiceId
    ? voices.findVoice(voiceId)
    : voices.voiceForPersona({ assignKeys: r ? [`region:${r.id}`] : [], defaultVoice: r?.defaultVoice ?? 'dg-draco' });
  if (!voice) throw badRequest('Unknown voice');
  const fallback = voices.findVoice(r?.defaultVoice ?? 'dg-draco');
  const out = await synthesize(voice, text.trim(), fallback);
  res.set({
    'Content-Type': out.contentType,
    'X-TTS-Ms': String(out.ms),
    'X-Voice-Label': encodeURIComponent(out.voiceLabel),
    'X-Voice-Provider': out.provider,
  });
  res.send(out.audio);
}));

app.post('/api/transcribe', upload(60, 1).single('audio'), wrap(async (req, res) => {
  if (!req.file) throw badRequest('Upload an audio file.');
  const region = req.body?.region;
  const result = await transcribeAudio(req.file.buffer, req.file.mimetype, {
    keyterms: sttKeyterms(getRegion(region) ? region : null),
    diarize: req.body?.diarize !== 'false',
  });
  res.json(result);
}));

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------
app.post('/api/assess', wrap(async (req, res) => {
  const call = calls.get(req.body?.callId);
  if (!call) throw Object.assign(new Error('Call not found (the server may have restarted).'), { status: 404 });
  if (!call.turns.some((t) => t.role === 'user')) {
    return res.json({ turns: call.turns, assessment: null, error: "Nothing to score: you didn't say anything on this call." });
  }
  try {
    call.assessment ??= await assessCall(call.persona, call.turns);
    res.json({ turns: call.turns, assessment: call.assessment });
  } catch (err) {
    console.error('[assess]', err.message);
    res.json({ turns: call.turns, assessment: null, error: scoringError(err) });
  }
}));

// Turn-by-turn practice against an uploaded recording.
app.post('/api/assess-replay', wrap(async (req, res) => {
  const { region, turns } = req.body ?? {};
  if (!Array.isArray(turns) || !turns.length) throw badRequest('No turns to score.');
  const r = getRegion(region);
  const persona = {
    title: 'Responding to a real customer recording',
    summary: 'The trainee heard each line from an uploaded customer recording and spoke their own reply.',
    caller: { name: 'Customer (recording)' },
    brief: `A real customer recording${r ? ` (${r.name} accent, ${r.place})` : ''}. The customer's lines are fixed and do not react to the trainee.`,
    rubric: GENERIC_RUBRIC,
  };
  const clean = turns
    .filter((t) => ['user', 'assistant', 'reference'].includes(t.role) && typeof t.content === 'string')
    .slice(0, 200)
    .map((t) => ({ role: t.role, content: t.content.slice(0, 4000) }));
  if (!clean.some((t) => t.role === 'user')) return res.json({ assessment: null, error: "Nothing to score: you didn't reply to any lines." });
  try {
    res.json({ assessment: await assessCall(persona, clean) });
  } catch (err) {
    console.error('[assess-replay]', err.message);
    res.json({ assessment: null, error: scoringError(err) });
  }
}));

app.post('/api/replays', wrap(async (req, res) => {
  const { region, turns } = req.body ?? {};
  if (!Array.isArray(turns) || !turns.length) throw badRequest('No transcript to continue from.');
  const clean = turns.slice(0, 200).map((t) => ({ role: t.role === 'agent' ? 'agent' : 'customer', text: String(t.text ?? '').slice(0, 4000) }));
  res.json({ id: createReplayPersona({ region, turns: clean }) });
}));

// ---------------------------------------------------------------------------
// WebSockets
//   /ws/call?scenario=|region=|replay=   browser <-> Deepgram Voice Agent (+ live STT of the trainee)
//   /ws/listen?region=                    live STT only (practising against a recording)
// ---------------------------------------------------------------------------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (!['/ws/call', '/ws/listen'].includes(pathname) || !authorised(req.headers.authorization)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (browser, req) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/ws/listen') return handleListen(browser, url.searchParams);
  return handleCall(browser, url.searchParams);
});

const sendJson = (ws, obj) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(obj));

function handleListen(browser, params) {
  const region = getRegion(params.get('region')) ? params.get('region') : null;
  const stt = openLiveStt({
    keyterms: sttKeyterms(region),
    onEvent: (e) => sendJson(browser, e),
    onError: (err) => sendJson(browser, { type: 'Error', description: err.message }),
  });
  sendJson(browser, { type: 'ListenReady' });
  browser.on('message', (data, isBinary) => isBinary && stt.send(data));
  browser.on('close', () => stt.close());
}

function handleCall(browser, params) {
  const persona = resolvePersona(params);
  if (!persona) return browser.close(4004, 'Unknown scenario');

  const callId = crypto.randomUUID();
  const call = { persona, turns: [], startedAt: Date.now() };
  calls.set(callId, call);
  const log = (...a) => console.log(`[call ${callId.slice(0, 8)}]`, ...a);
  log('started', persona.id);
  sendJson(browser, { type: 'CallStarted', callId, persona: publicPersona(persona) });

  // Second, independent stream of the trainee's mic so words appear on screen
  // while they speak (the Voice Agent only reports text after each turn).
  const liveStt = openLiveStt({
    keyterms: sttKeytermsFor(persona),
    onEvent: (e) => sendJson(browser, e),
    onError: (err) => log('live stt', err.message),
  });

  const dg = new WebSocket(DEEPGRAM_AGENT_URL, { headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}` } });
  let ready = false;

  const keepAlive = setInterval(() => dg.readyState === WebSocket.OPEN && dg.send(JSON.stringify({ type: 'KeepAlive' })), 8000);
  const maxLength = setTimeout(() => {
    sendJson(browser, { type: 'Notice', message: 'Maximum call length reached.' });
    hangUp();
  }, MAX_CALL_MS);

  function hangUp() {
    if (call.endedAt) return;
    call.endedAt = Date.now();
    clearInterval(keepAlive);
    clearTimeout(maxLength);
    liveStt.close();
    if (dg.readyState === WebSocket.OPEN || dg.readyState === WebSocket.CONNECTING) dg.terminate();
    if (browser.readyState === WebSocket.OPEN) browser.close(1000, 'Call ended');
  }

  dg.on('message', (data, isBinary) => {
    if (isBinary) {
      if (browser.readyState === WebSocket.OPEN) browser.send(data, { binary: true });
      return;
    }
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    switch (msg.type) {
      case 'Welcome':
        dg.send(JSON.stringify(buildAgentSettings(persona)));
        break;
      case 'SettingsApplied':
        ready = true;
        break;
      case 'ConversationText':
        call.turns.push({ role: msg.role, content: msg.content, at: Date.now() - call.startedAt });
        break;
      case 'Error':
      case 'Warning':
        log(msg.type, JSON.stringify(msg));
        break;
    }
    sendJson(browser, msg);
  });

  dg.on('error', (err) => {
    log('deepgram error', err.message);
    if (!call.endedAt) sendJson(browser, { type: 'Error', description: `Could not reach Deepgram: ${err.message}` });
  });
  dg.on('unexpected-response', (_req, res) => {
    log('deepgram rejected connection', res.statusCode);
    sendJson(browser, { type: 'Error', description: `Deepgram rejected the connection (HTTP ${res.statusCode}). Check DEEPGRAM_API_KEY.` });
    hangUp();
  });
  dg.on('close', (code, reason) => {
    log('deepgram closed', code, reason.toString());
    sendJson(browser, { type: 'CallEnded', reason: reason.toString() || 'Call ended' });
    hangUp();
  });

  browser.on('message', (data, isBinary) => {
    if (isBinary) {
      if (ready && dg.readyState === WebSocket.OPEN) {
        dg.send(data, { binary: true });
        liveStt.send(data);
      }
      return;
    }
    try {
      if (JSON.parse(data.toString()).type === 'HangUp') hangUp();
    } catch {
      /* ignore */
    }
  });
  browser.on('close', () => {
    log('browser closed, turns:', call.turns.length);
    hangUp();
  });
}

setInterval(() => {
  const cutoff = Date.now() - 6 * 3600 * 1000;
  for (const [id, c] of calls) if (c.startedAt < cutoff) calls.delete(id);
}, 3600 * 1000).unref();

server.listen(PORT, () => console.log(`Voice Trainer running at http://localhost:${PORT}`));
