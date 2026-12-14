// Central configuration. Every setting comes from the environment (.env), is
// validated once at startup, and is printed (without secrets) so operators can
// see exactly what a deployment is using. Moving from a laptop to GPUs, or from
// cloud to self-hosted, changes values here, never code.

const env = process.env;
const str = (k, d = '') => (env[k] ?? '').trim() || d;
const int = (k, d) => {
  const v = Number.parseInt(env[k] ?? '', 10);
  return Number.isFinite(v) ? v : d;
};
const bool = (k, d) => {
  const v = (env[k] ?? '').trim().toLowerCase();
  return v ? ['1', 'true', 'yes', 'on'].includes(v) : d;
};
const oneOf = (k, allowed, d) => {
  const v = str(k, d);
  if (!allowed.includes(v)) throw new Error(`${k} must be one of: ${allowed.join(', ')} (got "${v}")`);
  return v;
};
const list = (k, d) => str(k, d).split(',').map((s) => s.trim()).filter(Boolean);
const trimSlash = (u) => u.replace(/\/+$/, '');

export const STT_PROVIDERS = ['deepgram', 'transcribe', 'whisper'];
export const LLM_PROVIDERS = ['anthropic', 'bedrock', 'openai_compatible'];

function deepgramConfig() {
  // DEEPGRAM_URL unset -> Deepgram cloud. Set it to your self-hosted API
  // container (e.g. http://deepgram-api:8080) to run fully on your own servers.
  const selfHosted = Boolean(str('DEEPGRAM_URL'));
  const httpUrl = trimSlash(str('DEEPGRAM_URL', 'https://api.deepgram.com'));
  const wsUrl = httpUrl.replace(/^http/, 'ws');
  const agentUrl = str('DEEPGRAM_AGENT_URL', selfHosted ? `${wsUrl}/v1/agent/converse` : 'wss://agent.deepgram.com/v1/agent/converse');
  return {
    mode: selfHosted ? 'self-hosted' : 'cloud',
    apiKey: str('DEEPGRAM_API_KEY'),
    httpUrl,
    wsUrl,
    agentUrl,
  };
}

function llmConfig() {
  // "openai" / "open_ai" = the OpenAI API itself (an OpenAI-compatible server at api.openai.com).
  // No LLM_PROVIDER set: use OpenAI when only an OpenAI key is present, else Claude.
  const fallback = str('OPENAI_API_KEY') && !str('ANTHROPIC_API_KEY') ? 'openai' : 'anthropic';
  const raw = oneOf('LLM_PROVIDER', [...LLM_PROVIDERS, 'open_ai', 'openai'], fallback);
  const provider = raw === 'open_ai' || raw === 'openai' ? 'openai_compatible' : raw;
  const defaults = {
    anthropic: { model: 'claude-haiku-5-5', assess: 'claude-opus-5-5' },
    // Claude in Amazon Bedrock: model IDs carry the "anthropic." prefix.
    bedrock: { model: 'anthropic.claude-haiku-5-5', assess: 'anthropic.claude-opus-5-5' },
    openai_compatible: { model: 'gpt-4o-mini', assess: 'gpt-4o' },
  }[provider];
  // A model name left over from another provider (e.g. claude-* with OpenAI) would
  // fail on every call: fall back to that provider's default instead.
  const fits = (m) => provider === 'anthropic' ? /^claude/i.test(m)
    : provider === 'bedrock' ? /anthropic\.|claude/i.test(m)
    : !/^(claude|anthropic\.)/i.test(m);
  const pick = (k, d) => (fits(str(k)) ? str(k, d) : d);
  return {
    provider,
    model: pick('LLM_MODEL', defaults.model),
    assessModel: pick('ASSESS_MODEL', defaults.assess),
    // openai_compatible: your own server, e.g. vLLM at http://llm:8000/v1
    baseUrl: trimSlash(str('LLM_BASE_URL')),
    apiKey: str('LLM_API_KEY') || (provider === 'openai_compatible' ? str('OPENAI_API_KEY') : ''),
  };
}

function buildConfig() {
  const cfg = {
    env: str('NODE_ENV', 'development'),
    port: int('PORT', 3000),
    logFormat: oneOf('LOG_FORMAT', ['text', 'json'], 'text'),
    // Sign-in (src/auth.js). Off when no password is set.
    auth: {
      user: str('DEMO_USER', 'demo'),
      password: str('DEMO_PASSWORD'),
      users: str('DEMO_USERS'), // more people: "name:password,name2:password2"
      sessionHours: int('SESSION_HOURS', 12),
    },

    deepgram: deepgramConfig(),
    aws: {
      // London by default: UK data residency for Transcribe, Polly and Bedrock.
      region: str('AWS_REGION', str('AWS_DEFAULT_REGION', 'eu-west-2')),
    },

    stt: {
      // Default engine for calls; a call can pick another enabled one.
      provider: oneOf('STT_PROVIDER', STT_PROVIDERS, 'deepgram'),
      // Which engines the app offers. Each still needs its own credentials/service.
      enabled: list('STT_PROVIDERS', 'deepgram,transcribe,whisper').filter((p) => STT_PROVIDERS.includes(p)),
      model: str('STT_MODEL', 'nova-3'),
      language: str('STT_LANGUAGE', 'en-GB'),
      // Amazon Transcribe custom vocabulary (created in AWS beforehand), for slang and domain terms.
      transcribeVocabulary: str('TRANSCRIBE_VOCABULARY'),
    },

    tts: {
      // Amazon Polly engine: neural (fast, cheaper) or generative (more natural).
      pollyEngine: oneOf('POLLY_ENGINE', ['neural', 'generative', 'standard'], 'neural'),
    },

    // agent    = Deepgram Voice Agent runs the whole call (STT + LLM + TTS). Deepgram
    //            calls the LLM itself, so this mode bypasses the Core AI Gateway.
    // pipeline = this server runs the call through the gateway: STT -> LLM -> TTS.
    // auto     = pipeline when the call needs anything the agent can't do
    //            (cloned or Polly voice, non-Deepgram STT, Bedrock), otherwise agent.
    callEngine: oneOf('CALL_ENGINE', ['auto', 'agent', 'pipeline'], 'auto'),
    // In agent mode, a second STT stream shows your words while you speak.
    liveTranscript: bool('LIVE_TRANSCRIPT', true),

    llm: llmConfig(),
    anthropicKeySet: Boolean(str('ANTHROPIC_API_KEY')),

    // Self-hosted audio service: Chatterbox cloning, DeepFilterNet noise removal, Whisper STT.
    audioService: { url: trimSlash(str('AUDIO_SERVICE_URL')), token: str('AUDIO_SERVICE_TOKEN') },
    // Optional second clone engine: CosyVoice (services/cosyvoice), same API.
    cosyvoice: { url: trimSlash(str('COSYVOICE_URL')), token: str('COSYVOICE_TOKEN', str('AUDIO_SERVICE_TOKEN')) },

    guardrails: {
      // External guardrail service (added later). Empty = built-in checks only:
      // audit logging and masking personal data in stored transcripts.
      url: trimSlash(str('GUARDRAILS_URL')),
      token: str('GUARDRAILS_TOKEN'),
      timeoutMs: int('GUARDRAILS_TIMEOUT_MS', 300),
      // open = allow if the guardrail service is down; closed = block.
      onError: oneOf('GUARDRAILS_ON_ERROR', ['open', 'closed'], 'open'),
      maskStoredTranscripts: bool('MASK_STORED_TRANSCRIPTS', true),
      // Mask personal data live: on screen, in scoring and before the LLM.
      maskLiveTranscripts: bool('MASK_LIVE_TRANSCRIPTS', true),
      // dummy = standard fake value in the same format; label = "[NI number]".
      piiStyle: oneOf('PII_MASK_STYLE', ['dummy', 'label'], 'dummy'),
    },

    cloneGuard: {
      // Voices belong to one tenant (organisation); a voice from another tenant is never used.
      tenantId: str('TENANT_ID', 'default'),
      // Signs consent records (HMAC-SHA256). Unset: a key is generated in DATA_DIR on first use.
      consentKey: str('CONSENT_SIGNING_KEY'),
      // The speaker must read the consent statement aloud in one of the samples.
      requireSpokenConsent: bool('CLONE_REQUIRE_SPOKEN_CONSENT', true),
    },

    limits: {
      maxConcurrentCalls: int('MAX_CONCURRENT_CALLS', 50),
      // 20-minute training calls plus margin.
      maxCallMinutes: int('MAX_CALL_MINUTES', 30),
      // A call with no audio from the browser for this long is ended.
      idleSeconds: int('CALL_IDLE_SECONDS', 60),
      // WebSocket keep-alive ping; a client that misses two is dropped.
      pingSeconds: int('WS_PING_SECONDS', 20),
    },
    dataDir: str('DATA_DIR', 'data'),
  };

  if (!cfg.stt.enabled.includes(cfg.stt.provider)) cfg.stt.enabled.unshift(cfg.stt.provider);
  if (cfg.deepgram.mode === 'cloud' && !cfg.deepgram.apiKey) {
    console.warn('[config] DEEPGRAM_API_KEY is not set: Deepgram cloud calls will fail.');
  }
  return cfg;
}

export const config = buildConfig();

export function configSummary() {
  const c = config;
  return {
    deepgram: `${c.deepgram.mode} (${c.deepgram.httpUrl})`,
    stt: `${c.stt.provider} by default; offered: ${c.stt.enabled.join(', ')}`,
    callEngine: c.callEngine,
    llm: `${c.llm.provider} / ${c.llm.model}${c.llm.baseUrl ? ` @ ${c.llm.baseUrl}` : ''}`,
    assessModel: c.llm.assessModel,
    awsRegion: c.aws.region,
    audioService: c.audioService.url || 'not configured',
    cosyvoice: c.cosyvoice.url || 'not configured',
    guardrails: c.guardrails.url || 'built-in (audit + masking)',
    limits: `${c.limits.maxConcurrentCalls} calls, ${c.limits.maxCallMinutes} min, idle ${c.limits.idleSeconds}s`,
    auth: c.auth.password || c.auth.users ? `sign-in on (session ${c.auth.sessionHours}h)` : 'off',
  };
}

// Deepgram auth header. Self-hosted installs normally sit in a private network
// with no client auth, so the header is only sent when a key is configured.
export function deepgramHeaders() {
  return config.deepgram.apiKey ? { Authorization: `Token ${config.deepgram.apiKey}` } : {};
}
