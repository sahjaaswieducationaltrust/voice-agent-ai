import 'dotenv/config';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { WebSocketServer, WebSocket } from 'ws';

import { config, configSummary, deepgramHeaders } from './src/config.js';
import { SCENARIOS } from './src/scenarios.js';
import { REGIONS, getRegion } from './src/regions.js';
import { lexicon, sttKeyterms } from './src/uk-slang.js';
import { buildAgentSettings, callerPrompt, sttKeytermsFor } from './src/agent-settings.js';
import { resolvePersona, publicPersona, createReplayPersona, GENERIC_RUBRIC } from './src/personas.js';
import { assessCall } from './src/assess.js';
import { transcribeAudio, checkDeepgram } from './src/deepgram.js';
import { checkLlm } from './src/llm.js';
import { startPipelineCall } from './src/pipeline.js';
import { gateway, awsLikelyConfigured } from './src/gateway/index.js';
import { forStorage, forDisplay, forLiveDisplay, maskTurn } from './src/gateway/guardrails.js';
import { audit } from './src/gateway/audit.js';
import { metricsText, gauge, count } from './src/gateway/telemetry.js';
import {
  audioHealth, cosyvoiceHealth, audioServiceEnabled, enabledCloneEngines, CLONE_ENGINES,
  cloneVoice, deleteClone, denoiseAudio, whisperTranscribe, engineLabel,
} from './src/audio-service.js';
import { LINE_PRESETS, applyLine, pcm16ToFloat, floatToPcm16, encodeWav } from './src/dsp.js';
import * as voices from './src/voices.js';
import { login, logout, currentUser, authEnabled } from './src/auth.js';
import { SAMPLES_DIR, consentStatement, heardConsent, signConsent, writeConsent, sha256, guardVoice, forgetVoice, tenantId } from './src/clone-guard.js';

const MAX_CALL_MS = config.limits.maxCallMinutes * 60 * 1000;
const IDLE_MS = config.limits.idleSeconds * 1000;
const CALLS_DIR = path.resolve(config.dataDir, 'calls');

// ---------------------------------------------------------------------------
// Logging (LOG_FORMAT=json for log shippers)
// ---------------------------------------------------------------------------
function logger(scope) {
  return (...args) => {
    const msg = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    if (config.logFormat === 'json') console.log(JSON.stringify({ t: new Date().toISOString(), scope, msg }));
    else console.log(`[${scope}]`, msg);
  };
}
const log = logger('server');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Azure App Service terminates HTTPS in front of the app
app.use((_req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
  });
  next();
});

// Probes for orchestrators (no auth): liveness and readiness.
let shuttingDown = false;
app.get('/healthz', (_req, res) => res.json({ ok: true }));
app.get('/readyz', async (_req, res) => {
  if (shuttingDown) return res.status(503).json({ ok: false, detail: 'shutting down' });
  const dg = await checkDeepgram();
  res.status(dg.ok ? 200 : 503).json({ ok: dg.ok, deepgram: dg.detail, activeCalls: activeCalls.size });
});

// Google Search Console ownership check (HTML-file method): set GOOGLE_SITE_VERIFICATION
// to the file name Google gives (e.g. google1a2b3c4d.html). Open, no sign-in needed.
const GOOGLE_VERIFY = (process.env.GOOGLE_SITE_VERIFICATION ?? '').trim().replace(/^\//, '');
if (/^google[\w-]+\.html$/.test(GOOGLE_VERIFY)) {
  app.get(`/${GOOGLE_VERIFY}`, (_req, res) => res.type('text/html').send(`google-site-verification: ${GOOGLE_VERIFY}`));
}

// ---- Sign-in (src/auth.js) ----
app.use(express.json({ limit: '2mb' }));
// Open without signing in: the login page and what it needs.
const PUBLIC_PATHS = new Set(['/login.html', '/js/login.js', '/styles.css', '/favicon.svg']);
app.post('/api/login', login);
app.post('/api/logout', logout);
app.get('/api/me', (req, res) => res.json({ user: currentUser(req), authEnabled: authEnabled() }));
app.use((req, res, next) => {
  if (PUBLIC_PATHS.has(req.path)) return next();
  const user = currentUser(req);
  if (user) {
    req.user = user;
    return next();
  }
  if (req.path.startsWith('/api/') || req.path === '/metrics') return res.status(401).json({ error: 'Please sign in.' });
  res.redirect(302, `/login.html${req.path === '/' ? '' : `?next=${encodeURIComponent(req.originalUrl)}`}`);
});
// Signed-in users skip the login page.
app.get('/login.html', (req, res, next) => (authEnabled() && currentUser(req) ? res.redirect(302, '/') : next()));
// Prometheus metrics: per-stage timings, provider calls, guardrail decisions.
app.get('/metrics', (_req, res) => res.type('text/plain; version=0.0.4').send(metricsText()));
app.use(express.static('public'));
// Browser-side noise suppression (RNNoise as WebAssembly, MIT).
app.use('/vendor/noise-suppressor', express.static('node_modules/@sapphi-red/web-noise-suppressor/dist'));

const calls = new Map(); // callId -> { persona, turns, startedAt, assessment }
const activeCalls = new Map(); // callId -> hangUp()
const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((err) => {
    log(`${req.method} ${req.path} failed:`, err.message);
    res.status(err.status || 500).json({ error: err.message });
  });
const scoringError = (err) =>
  /api key|auth|credential|401|403/i.test(err.message)
    ? `Scoring needs LLM credentials (${{ bedrock: 'AWS credentials with Bedrock access', anthropic: 'ANTHROPIC_API_KEY, or run ant auth login' }[config.llm.provider] ?? 'OPENAI_API_KEY'}). The transcript is below.`
    : `Scoring failed: ${err.message}`;
const badRequest = (msg) => Object.assign(new Error(msg), { status: 400 });

function saveCall(callId) {
  const c = calls.get(callId);
  if (!c) return;
  const record = {
    callId,
    persona: { id: c.persona.id, kind: c.persona.kind, title: c.persona.title, caller: c.persona.caller?.name },
    engine: c.engine,
    voice: c.voice,
    startedAt: new Date(c.startedAt).toISOString(),
    endedAt: c.endedAt ? new Date(c.endedAt).toISOString() : null,
    stt: c.stt,
    turns: c.turns.map((t) => ({ ...t, content: forStorage(t.content) })),
    assessment: c.assessment ?? null,
  };
  fs.promises
    .mkdir(CALLS_DIR, { recursive: true })
    .then(() => fs.promises.writeFile(path.join(CALLS_DIR, `${callId}.json`), JSON.stringify(record, null, 2)))
    .catch((err) => log('could not save call', err.message));
}

// The Deepgram Voice Agent can only use Deepgram STT and voices, and calls the
// LLM itself. Anything else (cloned or Polly voice, Transcribe/Whisper, Bedrock)
// needs the pipeline engine, which routes every call through the gateway.
function needsPipeline(voice, stt) {
  return voice.provider !== 'deepgram' || stt !== 'deepgram' || config.llm.provider === 'bedrock';
}
function chooseEngine(voice, stt) {
  if (config.callEngine === 'pipeline' || needsPipeline(voice, stt)) return 'pipeline';
  return 'agent';
}

const activeGauge = () => activeCalls.size;
gauge('voice_calls_active', activeGauge);

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------
app.get('/api/health', wrap(async (_req, res) => {
  const [deepgram, llm, audio, cosyvoice] = await Promise.all([checkDeepgram(), checkLlm(), audioHealth(), cosyvoiceHealth()]);
  res.json({
    deepgram,
    llm,
    audio,
    cosyvoice,
    engine: config.callEngine,
    activeCalls: activeCalls.size,
    maxCalls: config.limits.maxConcurrentCalls,
  });
}));

// What a call can be set up with: speech recognition engines and clone engines.
app.get('/api/options', (_req, res) => {
  res.json({
    stt: gateway.stt.options(),
    cloneEngines: CLONE_ENGINES.map((id) => ({ id, label: engineLabel(id), available: enabledCloneEngines().includes(id) })),
    llm: `${config.llm.provider} / ${config.llm.model}`,
    maxCallMinutes: config.limits.maxCallMinutes,
    models: modelSummary(),
  });
});

// Which model does each job, in plain words for the "How a call works" strip.
// Readable model names: claude-haiku-5-5 -> "Claude Haiku 5.5", gpt-4o-mini -> "GPT-4o mini".
function prettyModel(id) {
  const m = id.replace(/^anthropic\./, '');
  const claude = m.match(/^claude-([a-z]+)-(\d+)-(\d+)/i);
  if (claude) return `Claude ${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}`;
  if (/^gpt-/i.test(m)) return m.replace(/^gpt-/i, 'GPT-').replace(/-mini$/, ' mini').replace(/-nano$/, ' nano');
  return m;
}

// Which model does each job, in plain words for the "How a call works" strip.
// Says so when a step runs through Deepgram's own AI access or has no credentials.
function modelSummary() {
  const { provider, model, assessModel, baseUrl, apiKey } = config.llm;
  const selfHosted = provider === 'openai_compatible' && baseUrl && !/api\.openai\.com/.test(baseUrl);
  const name = (id) =>
    provider === 'bedrock' ? `${prettyModel(id)} on Bedrock`
      : selfHosted ? `${id} (self-hosted)`
        : provider === 'openai_compatible' ? `OpenAI ${prettyModel(id)}`
          : prettyModel(id);
  const hasCredentials = provider === 'bedrock' ? awsLikelyConfigured()
    : provider === 'anthropic' ? Boolean(process.env.ANTHROPIC_API_KEY)
      : Boolean(apiKey || selfHosted);
  const keyName = { anthropic: 'ANTHROPIC_API_KEY', bedrock: 'AWS credentials', openai_compatible: 'OPENAI_API_KEY' }[provider];
  // Stock-voice calls run on the Deepgram Voice Agent, which uses Deepgram's own access to the model when no key is set.
  const viaDeepgram = provider !== 'bedrock' && !hasCredentials && config.callEngine !== 'pipeline';
  return {
    caller: viaDeepgram ? `${name(model)} (through Deepgram)` : hasCredentials ? name(model) : `Not set up: add ${keyName}`,
    scoring: hasCredentials ? name(assessModel) : `Not set up: add ${keyName}`,
    voice: 'Deepgram Aura-2',
    clone: enabledCloneEngines().map(engineLabel),
    denoise: audioServiceEnabled() ? 'DeepFilterNet' : null,
  };
}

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
  const lib = voices.listVoices();
  res.json({
    voices: lib.voices.map((v) => {
      const guard = guardVoice(v);
      return { ...v, available: gateway.tts.available(v) && guard.ok, blocked: guard.ok ? null : guard.reason };
    }),
    consent: { spoken: config.cloneGuard.requireSpokenConsent, statement: consentStatement('') },
    assignments: lib.assignments,
    scenarios: SCENARIOS.map((s) => ({ key: s.id, title: s.title, caller: s.caller.name, defaultVoice: s.defaultVoice })),
    regions: REGIONS.map((r) => ({ key: `region:${r.id}`, id: r.id, title: `${r.name} (${r.place})`, caller: r.persona.name, defaultVoice: r.defaultVoice })),
    cloning: enabledCloneEngines().length > 0,
    cloneEngines: enabledCloneEngines().map((id) => ({ id, label: engineLabel(id) })),
    engine: config.callEngine,
  });
});

// Add another Deepgram Aura voice by model name.
app.post('/api/voices', wrap(async (req, res) => {
  const { label, voiceId, region } = req.body ?? {};
  try {
    res.json(voices.addVoice({ label, provider: 'deepgram', voiceId, region, source: 'manual' }));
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

// What a clone reference says. CosyVoice needs this transcript; it comes from
// Deepgram, or from Whisper when Deepgram isn't available.
async function sampleTranscript(file) {
  if (!(config.deepgram.mode === 'cloud' && !config.deepgram.apiKey)) {
    return (await transcribeAudio(file.buffer, file.mimetype, { diarize: false })).transcript;
  }
  return (await whisperTranscribe(file.buffer, file.mimetype)).text;
}

async function referenceTranscript(file) {
  try {
    return await sampleTranscript(file);
  } catch (err) {
    throw badRequest(`Could not transcribe the sample for CosyVoice: ${err.message}`);
  }
}

// Cloning guardrail 1: the speaker must read the consent statement in one of the samples.
async function findSpokenConsent(files, speaker) {
  let last = null;
  for (const [i, f] of files.entries()) {
    let transcript;
    try {
      transcript = await sampleTranscript(f);
    } catch (err) {
      throw badRequest(`Could not check the spoken consent (speech recognition failed: ${err.message}).`);
    }
    const heard = heardConsent(transcript, speaker);
    if (heard.ok) return { sample: i + 1, transcript, nameHeard: heard.nameHeard };
    last = heard;
  }
  throw badRequest(
    `No spoken consent found. One sample must have the speaker reading: "${consentStatement(speaker)}"` +
      (last?.missing.length ? ` (not heard: ${last.missing.join(', ')}).` : '.'),
  );
}

// The engine-neutral master copy: original samples + consent, so a voice can be
// re-cloned on another engine later without asking the speaker again.
// Cloning guardrail 3: the consent record is signed (HMAC) and holds a SHA-256 of each
// sample, so a changed record or sample blocks the voice. Returns the record's hash.
function keepSamples(groupId, files, record) {
  const dir = path.join(SAMPLES_DIR, groupId);
  fs.mkdirSync(dir, { recursive: true });
  const samples = files.map((f, i) => {
    const file = `sample-${i + 1}${path.extname(f.originalname) || '.wav'}`;
    fs.writeFileSync(path.join(dir, file), f.buffer);
    return { file, sha256: sha256(f.buffer), bytes: f.buffer.length };
  });
  return writeConsent(groupId, signConsent({ group: groupId, ...record, samples }));
}

// Clone a voice on one or more self-hosted engines. The browser converts samples to WAV first.
app.post('/api/voices/clone', upload(20, 5).array('samples', 5), wrap(async (req, res) => {
  const { label, region, consentSpeaker, consentConfirmed, collectedBy, denoise } = req.body ?? {};
  if (consentConfirmed !== 'true') throw badRequest('You must confirm the speaker has given permission for their voice to be cloned.');
  if (!label?.trim()) throw badRequest('Give the voice a name.');
  if (!consentSpeaker?.trim()) throw badRequest("Give the speaker's full name.");
  if (!collectedBy?.trim()) throw badRequest('Give your name as the person who collected the consent.');
  if (!req.files?.length) throw badRequest('Upload at least one audio sample.');
  const requested = String(req.body?.engines || 'chatterbox').split(',').map((e) => e.trim()).filter(Boolean);
  const engines = requested.filter((e) => enabledCloneEngines().includes(e));
  if (!engines.length) throw badRequest(`No clone engine available for: ${requested.join(', ')}. Check the audio services.`);
  const speaker = consentSpeaker.trim();
  const spoken = config.cloneGuard.requireSpokenConsent ? await findSpokenConsent(req.files, speaker) : null;
  const confirmedAt = new Date().toISOString();
  const groupId = crypto.randomUUID().slice(0, 8);
  const recordHash = keepSamples(groupId, req.files, {
    label: label.trim(),
    region: region || null,
    speaker,
    collectedBy: collectedBy.trim(),
    confirmedAt,
    statement: consentStatement(speaker),
    spokenConsent: spoken ? { sample: spoken.sample, transcript: spoken.transcript, nameHeard: spoken.nameHeard } : null,
  });
  const consent = { speaker, collectedBy: collectedBy.trim(), confirmedAt, spoken: Boolean(spoken), recordHash };
  audit('consent_signed', { group: groupId, tenantId: tenantId(), speaker, spoken: Boolean(spoken), recordHash });

  const created = [];
  const failed = [];
  for (const engine of engines) {
    try {
      let files = req.files;
      let promptText;
      let cleaned = false;
      if (engine === 'cosyvoice') {
        // CosyVoice clones from the first sample and needs its transcript. It has no noise
        // removal of its own, so the audio service (DeepFilterNet) cleans the clip first.
        files = req.files.slice(0, 1);
        if (denoise !== 'false' && audioServiceEnabled()) {
          try {
            const wav = await denoiseAudio(files[0].buffer, files[0].mimetype, files[0].originalname, 24000);
            files = [{ buffer: wav, mimetype: 'audio/wav', originalname: 'reference.wav' }];
            cleaned = true;
          } catch (err) {
            log('noise removal before CosyVoice failed, using the original clip:', err.message);
          }
        }
        promptText = await referenceTranscript(files[0]);
      }
      const meta = await cloneVoice({
        engine, name: label.trim(), consentSpeaker: speaker, files, promptText,
        denoise: engine === 'cosyvoice' ? false : denoise !== 'false',
      });
      if (cleaned) meta.denoised = true;
      const voice = voices.addVoice({
        label: engines.length > 1 ? `${label.trim()} (${engineLabel(engine)})` : label.trim(),
        provider: 'clone',
        engine,
        voiceId: meta.id,
        region,
        source: 'cloned',
        consent,
        meta: { engine: meta.engine, referenceSeconds: meta.reference_seconds, denoised: meta.denoised, samples: groupId },
      });
      audit('voice_cloned', { voiceId: voice.id, engine, speaker, samples: groupId });
      log('cloned voice', voice.id, `(${meta.engine}, ${meta.reference_seconds}s)`);
      created.push(voice);
    } catch (err) {
      log(`clone on ${engine} failed:`, err.message);
      failed.push({ engine, error: err.message });
    }
  }
  if (!created.length) throw Object.assign(new Error(failed.map((f) => f.error).join(' / ')), { status: 502 });
  if (region && getRegion(region)) voices.assignVoice(`region:${region}`, created[0].id);
  res.json({ voices: created, failed });
}));

app.delete('/api/voices/:id', wrap(async (req, res) => {
  const voice = voices.removeVoice(req.params.id);
  forgetVoice(req.params.id);
  if (voice?.provider === 'clone') {
    await deleteClone(voice.engine ?? 'chatterbox', voice.voiceId).catch((err) => log('clone delete', err.message));
  }
  if (voice) audit('voice_deleted', { voiceId: voice.id, provider: voice.provider });
  res.json({ ok: true });
}));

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
// line: clear (default) | phone | mobile — simulates the phone line so the
// voice check also tests speech recognition under call conditions.
app.post('/api/tts', wrap(async (req, res) => {
  const { text, voiceId, region, line = 'clear' } = req.body ?? {};
  if (!text?.trim() || text.length > 600) throw badRequest('Text is required (max 600 characters).');
  if (!LINE_PRESETS[line]) throw badRequest('Unknown line preset');
  const r = getRegion(region);
  const voice = voiceId
    ? voices.findVoice(voiceId)
    : voices.voiceForPersona({ assignKeys: r ? [`region:${r.id}`] : [], defaultVoice: r?.defaultVoice ?? 'dg-draco' });
  if (!voice) throw badRequest('Unknown voice');
  const fallback = voices.findVoice(r?.defaultVoice ?? 'dg-draco');

  let out;
  if (line === 'clear') {
    out = await gateway.tts.clip(voice, text.trim(), { fallbackVoice: fallback });
  } else {
    const started = Date.now();
    const rate = 16000;
    const pcm = await gateway.tts.pcm(voice, text.trim(), { sampleRate: rate, fallbackVoice: fallback });
    const degraded = floatToPcm16(applyLine(pcm16ToFloat(pcm), rate, line));
    out = { audio: encodeWav(degraded, rate), contentType: 'audio/wav', ms: Date.now() - started, provider: voice.provider, voiceLabel: voice.label };
  }
  res.set({
    'Content-Type': out.contentType,
    'X-TTS-Ms': String(out.ms),
    'X-Voice-Label': encodeURIComponent(out.voiceLabel),
    'X-Voice-Provider': out.provider,
    'X-Line': line,
  });
  res.send(out.audio);
}));

app.post('/api/transcribe', upload(60, 1).single('audio'), wrap(async (req, res) => {
  if (!req.file) throw badRequest('Upload an audio file.');
  const region = req.body?.region;
  const keyterms = sttKeyterms(getRegion(region) ? region : null);
  // Recordings: Deepgram (with speaker separation) or Whisper. Amazon Transcribe
  // batch jobs need S3, so it is offered for live calls only.
  if (req.body?.provider === 'whisper') {
    const started = Date.now();
    const w = await whisperTranscribe(req.file.buffer, req.file.mimetype, { hotwords: keyterms, filename: req.file.originalname });
    return res.json({ ms: Date.now() - started, duration: w.duration, transcript: w.text, utterances: w.segments.map((g) => ({ speaker: 0, start: g.start, end: g.end, text: g.text, words: [] })) });
  }
  const result = await transcribeAudio(req.file.buffer, req.file.mimetype, { keyterms, diarize: req.body?.diarize !== 'false' });
  res.json(result);
}));

// Remove background noise from a recording (DeepFilterNet on the audio service).
app.post('/api/denoise', upload(60, 1).single('audio'), wrap(async (req, res) => {
  if (!req.file) throw badRequest('Upload an audio file.');
  const started = Date.now();
  const wav = await denoiseAudio(req.file.buffer, req.file.mimetype, req.file.originalname, 16000);
  res.set({ 'Content-Type': 'audio/wav', 'X-Denoise-Ms': String(Date.now() - started) }).send(wav);
}));

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------
app.post('/api/assess', wrap(async (req, res) => {
  const callId = req.body?.callId;
  const call = calls.get(callId);
  if (!call) throw Object.assign(new Error('Call not found (the server may have restarted).'), { status: 404 });
  if (!call.turns.some((t) => t.role === 'user')) {
    return res.json({ turns: call.turns, assessment: null, error: "Nothing to score: you didn't say anything on this call." });
  }
  try {
    if (!call.assessment) {
      call.assessment = await assessCall(call.persona, call.turns);
      saveCall(callId);
    }
    res.json({ turns: call.turns, assessment: call.assessment });
  } catch (err) {
    log('assess', err.message);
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
    log('assess-replay', err.message);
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
//   /ws/call?scenario=|region=|replay=   a practice call (agent or pipeline engine)
//   /ws/listen?region=                    live STT only (practising against a recording)
// ---------------------------------------------------------------------------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });

server.on('upgrade', (req, socket, head) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (!['/ws/call', '/ws/listen'].includes(pathname) || !currentUser(req)) {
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

// Every transcript line leaves the server with personal data masked, whoever said it.
// Live pieces of a call also hide digit runs (see forLiveDisplay); accent practice
// (keepDigits) compares the words with a script, so it only gets the standard masking.
function screened(obj, { keepDigits = false } = {}) {
  if (obj?.type === 'ConversationText' && obj.content) return { ...obj, content: forDisplay(obj.content) };
  if (obj?.type === 'LiveTranscript' && obj.text) return { ...obj, text: keepDigits ? forDisplay(obj.text) : forLiveDisplay(obj.text) };
  return obj;
}
const sendJson = (ws, obj, opts) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(screened(obj, opts)));

// A call may ask for any enabled speech recognition engine; otherwise the default.
function pickStt(params) {
  const want = params.get('stt');
  return want && config.stt.enabled.includes(want) ? want : config.stt.provider;
}

// Keep-alive: ping every WS_PING_SECONDS; a client that misses two pings is dropped.
function keepAlive(ws) {
  let missed = 0;
  ws.on('pong', () => (missed = 0));
  const t = setInterval(() => {
    if (missed >= 2) return ws.terminate();
    missed++;
    if (ws.readyState === WebSocket.OPEN) ws.ping();
  }, config.limits.pingSeconds * 1000);
  ws.on('close', () => clearInterval(t));
}

function handleListen(browser, params) {
  keepAlive(browser);
  const region = getRegion(params.get('region')) ? params.get('region') : null;
  const stt = gateway.stt.open(pickStt(params), {
    keyterms: sttKeyterms(region),
    onEvent: (e) => sendJson(browser, e, { keepDigits: true }),
    onError: (err) => sendJson(browser, { type: 'Error', description: err.message }),
  });
  sendJson(browser, { type: 'ListenReady' });
  browser.on('message', (data, isBinary) => isBinary && stt.send(data));
  browser.on('close', () => stt.close());
}

function handleCall(browser, params) {
  if (shuttingDown) return browser.close(1012, 'Server restarting');
  if (activeCalls.size >= config.limits.maxConcurrentCalls) {
    sendJson(browser, { type: 'Error', description: 'All lines are busy: too many calls in progress. Try again in a minute.' });
    return browser.close(1013, 'Too many calls');
  }
  const persona = resolvePersona(params);
  if (!persona) return browser.close(4004, 'Unknown scenario');
  keepAlive(browser);

  const voice = voices.voiceForPersona(persona);
  const fallbackVoice = voices.findVoice(persona.defaultVoice) ?? voices.BUILT_IN_VOICES[0];
  const stt = pickStt(params);
  const engine = chooseEngine(voice, stt);
  const callId = crypto.randomUUID();
  const call = { persona, turns: [], startedAt: Date.now(), engine, voice: voice.label, stt };
  calls.set(callId, call);
  const clog = logger(`call ${callId.slice(0, 8)}`);
  const ctx = { callId, scenario: persona.id };
  clog('started', persona.id, `engine=${engine}`, `stt=${stt}`, `voice=${voice.label}`);
  count('voice_calls_total', { engine });
  audit('call_started', {
    callId, scenario: persona.id, engine, stt,
    tts: gateway.tts.providerName(voice), voiceId: voice.id,
    llm: engine === 'agent' ? 'deepgram-agent' : `${config.llm.provider}/${config.llm.model}`,
  });
  sendJson(browser, {
    type: 'CallStarted', callId, engine, voice: voice.label,
    stt: gateway.stt.label(engine === 'agent' ? 'deepgram' : stt),
    maxMinutes: config.limits.maxCallMinutes, persona: publicPersona(persona),
  });

  // Turns are kept masked, so scoring and the saved record never hold real personal data.
  const addTurn = (role, content) => call.turns.push({ role, content: maskTurn(content, { callId, role }), at: Date.now() - call.startedAt });

  // Call length: a warning a minute before the limit, then a clean end.
  const warnAt = MAX_CALL_MS - 60000;
  const warning = warnAt > 0 && setTimeout(() => sendJson(browser, { type: 'Notice', message: 'One minute left on this practice call.' }), warnAt);
  const maxLength = setTimeout(() => {
    sendJson(browser, { type: 'Notice', message: `Maximum call length (${config.limits.maxCallMinutes} minutes) reached.` });
    hangUp('Maximum call length reached');
  }, MAX_CALL_MS);
  // No audio from the browser (the mic streams continuously, silence included)
  // means the page or network has gone: end the call and free the line.
  let lastAudio = Date.now();
  const idle = setInterval(() => {
    if (Date.now() - lastAudio > IDLE_MS) hangUp('No audio received');
  }, 5000);

  const session = engine === 'pipeline' ? pipelineSession() : agentSession();
  activeCalls.set(callId, hangUp);

  function hangUp(reason = 'Call ended') {
    if (call.endedAt) return;
    call.endedAt = Date.now();
    clearTimeout(maxLength);
    clearTimeout(warning);
    clearInterval(idle);
    activeCalls.delete(callId);
    session.close();
    saveCall(callId);
    audit('call_ended', { callId, reason, seconds: Math.round((call.endedAt - call.startedAt) / 1000), turns: call.turns.length });
    clog('ended:', reason, '| turns:', call.turns.length);
    if (browser.readyState === WebSocket.OPEN) {
      sendJson(browser, { type: 'CallEnded', reason });
      browser.close(1000, 'Call ended');
    }
  }

  // ---- pipeline: our own STT -> LLM -> TTS, through the gateway ----
  function pipelineSession() {
    return startPipelineCall({
      system: callerPrompt(persona),
      opening: persona.opening,
      voice,
      fallbackVoice,
      sttProvider: stt,
      keyterms: sttKeytermsFor(persona),
      ctx,
      emit: (msg) => sendJson(browser, msg),
      sendAudio: (pcm) => browser.readyState === WebSocket.OPEN && browser.send(pcm, { binary: true }),
      onTurn: addTurn,
      onFatal: () => hangUp('Speech recognition failed'),
      log: clog,
    });
  }

  // ---- agent: the Deepgram Voice Agent runs the turn-taking ----
  function agentSession() {
    let ready = false;
    let userRaw = ''; // the trainee's current turn so far, unmasked (never leaves the server)
    let userTurn = null;
    // A second, independent STT stream of the trainee's mic so words appear on
    // screen while they speak (the Voice Agent only reports text after each turn).
    const liveStt = config.liveTranscript
      ? gateway.stt.open('deepgram', { keyterms: sttKeytermsFor(persona), onEvent: (e) => sendJson(browser, e), onError: (err) => clog('live stt', err.message) }, ctx)
      : null;
    const dg = new WebSocket(config.deepgram.agentUrl, { headers: deepgramHeaders() });
    const dgKeepAlive = setInterval(() => dg.readyState === WebSocket.OPEN && dg.send(JSON.stringify({ type: 'KeepAlive' })), 8000);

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
          // The agent can split one spoken answer into several messages ("...a b one two
          // three" | "four five six c"). They are joined before masking, so a number
          // split across them is still found, and the screen gets the whole turn again.
          if (msg.role === 'user') {
            userRaw = userRaw ? `${userRaw} ${msg.content}` : msg.content;
            if (userTurn) userTurn.content = forDisplay(userRaw);
            else call.turns.push((userTurn = { role: 'user', content: forDisplay(userRaw), at: Date.now() - call.startedAt }));
            return sendJson(browser, { ...msg, content: userRaw, full: true });
          }
          if (userTurn) userTurn.content = maskTurn(userRaw, { callId, role: 'user' }); // audited once per turn
          userRaw = '';
          userTurn = null;
          addTurn(msg.role, msg.content);
          break;
        case 'Error':
        case 'Warning':
          clog(msg.type, JSON.stringify(msg));
          break;
      }
      sendJson(browser, msg);
    });
    dg.on('error', (err) => {
      if (call.endedAt) return; // closed by us while still connecting
      clog('deepgram error', err.message);
      sendJson(browser, { type: 'Error', description: `Could not reach Deepgram: ${err.message}` });
    });
    dg.on('unexpected-response', (_req, res) => {
      clog('deepgram rejected connection', res.statusCode);
      sendJson(browser, { type: 'Error', description: `Deepgram rejected the connection (HTTP ${res.statusCode}). Check DEEPGRAM_API_KEY / DEEPGRAM_URL.` });
      hangUp('Deepgram rejected the connection');
    });
    dg.on('close', (code, reason) => {
      clog('deepgram closed', code, reason.toString());
      hangUp(reason.toString() || 'Call ended');
    });

    return {
      audio(chunk) {
        if (ready && dg.readyState === WebSocket.OPEN) {
          dg.send(chunk, { binary: true });
          liveStt?.send(chunk);
        }
      },
      close() {
        clearInterval(dgKeepAlive);
        liveStt?.close();
        if (dg.readyState === WebSocket.OPEN || dg.readyState === WebSocket.CONNECTING) dg.terminate();
      },
    };
  }

  browser.on('message', (data, isBinary) => {
    if (isBinary) {
      lastAudio = Date.now();
      return session.audio(data);
    }
    try {
      if (JSON.parse(data.toString()).type === 'HangUp') hangUp();
    } catch {
      /* ignore */
    }
  });
  browser.on('close', () => hangUp());
}

setInterval(() => {
  const cutoff = Date.now() - 6 * 3600 * 1000;
  for (const [id, c] of calls) if (c.startedAt < cutoff) calls.delete(id);
}, 3600 * 1000).unref();

// ---------------------------------------------------------------------------
// Start and graceful shutdown
// ---------------------------------------------------------------------------
server.listen(config.port, () => {
  log(`Voice Trainer running at http://localhost:${config.port}`);
  for (const [k, v] of Object.entries(configSummary())) log(`  ${k.padEnd(13)} ${v}`);
});

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${signal}: finishing ${activeCalls.size} call(s) and shutting down`);
  for (const hangUp of activeCalls.values()) hangUp('Server restarting');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
