# AI Telephony Voice Simulator

A browser-based practice-call tool for contact-centre trainees. AI callers speak with UK regional accents and slang, over a clean line or a simulated bad phone line. Trainees can practise against real customer recordings, and Claude scores every call.

It is built to move off third-party clouds piece by piece. Speech-to-text and TTS run on **Deepgram cloud or self-hosted Deepgram**. Voice cloning and noise removal run in **our own audio service** (open-source models). The LLM can be Claude or any **self-hosted OpenAI-compatible server**. Every switch is a setting in `.env`, with no code change.

## What's in it

| Page | What it does |
|---|---|
| **Practice calls** | Scripted training scenarios with hidden caller facts and a scoring rubric. The caller speaks first, and you can interrupt at any time. |
| **Accent lab** | A clickable UK map with 10 accents: Scottish, Northern Irish, Geordie, Scouse, Mancunian, Yorkshire, Brummie, Welsh, West Country and London. Each place lets you hear its sample lines, run a **voice check**, record yourself using slang, and start a call with a local caller. The voice check speaks a line, transcribes it, and compares the two word by word. Run it on a **clear line, an 8 kHz phone line or a poor mobile line** to see how recognition holds up in call conditions. |
| **Recorded calls** | Upload a customer recording, optionally **remove background noise** first, and Deepgram transcribes it and separates the speakers. You then either **practise replying** (each customer line plays, then you answer out loud) or **continue live with the AI**, which takes on that customer's situation, mood and slang. |
| **Voices** | **Clone a voice** on our own server from a recording the speaker agreed to (samples are cleaned of noise first). Add other Deepgram Aura voices. Assign voices to scenarios and accents. |

**During a call:**
- Your words appear while you speak, and the caller's words appear in step with the audio.
- Slang is underlined with its meaning.
- A **Line conditions** panel adds phone-line realism to what you hear:
  - the caller's line: clear, phone (8 kHz) or poor mobile with crackle and dropouts;
  - background noise at the caller's end (street, busy office, wind or mains hum) with a level slider.
- Two options apply to your microphone:
  - **remove noise from my mic** (RNNoise, running in the browser);
  - **phone-quality mic** (8 kHz, G.711-style), to test speech-to-text on call-centre audio.
- The side panel shows response times.

## Tech stack

| Layer | Technology | Used for |
|---|---|---|
| Front end | Plain HTML, CSS and JavaScript (ES modules); no framework, no build step | The single-page app in `public/` |
| Browser audio | Web Audio API, `AudioWorklet`, Canvas; RNNoise (WebAssembly, `@sapphi-red/web-noise-suppressor`) | Mic capture and resampling, mic noise removal, phone-line simulation, background noise, meters |
| Server | Node.js 22+ (tested on 24), Express 4, `ws` 8 | Static files, REST API, WebSocket call relay, the pipeline call engine |
| Core AI Gateway | `src/gateway/` (in-process) | The one way into every speech and AI provider: provider switching, guardrail hooks, metrics (`/metrics`), audit log, personal-data masking |
| Speech-to-text | Deepgram **Nova-3** (cloud or self-hosted), **Amazon Transcribe**, or self-hosted **Whisper** large-v3-turbo with Silero VAD. Chosen per call in the sidebar | Live calls, live on-screen transcript, uploaded recordings |
| Call engine A | Deepgram **Voice Agent API** | One connection runs STT → LLM → TTS, with turn-taking and barge-in |
| Call engine B | **Our own pipeline** (`src/pipeline.js`) | Deepgram streaming STT → streamed LLM → sentence-by-sentence TTS, with barge-in. Works with any voice, including clones |
| Caller's brain (LLM) | **Claude Haiku 5.5** on **Amazon Bedrock** or the Anthropic API, or any OpenAI-compatible server (vLLM, Ollama…) | Plays the caller in character, with regional slang |
| Caller's voice (TTS) | Deepgram **Aura-2** British voices (cloud or self-hosted); **Amazon Polly**; **self-hosted cloned voices** | The caller's speech |
| Voice cloning | **Chatterbox Turbo** (MIT) in `services/audio`; **CosyVoice 3** (Apache-2.0, GPU) in `services/cosyvoice`. Both behind the same API | Zero-shot clone from consented speech |
| Noise removal | **DeepFilterNet 3** (MIT/Apache-2.0) in `services/audio`; RNNoise in the browser | Cleaning recordings and clone samples; cleaning the trainee's mic live |
| Phone-line simulation | Our own DSP (`src/dsp.js` on the server; Web Audio in the browser) | 8 kHz band-limiting, μ-law companding, noise, dropouts |
| Audio service | Python 3.11, FastAPI, PyTorch 2.6 | Hosts cloning and noise removal behind a small HTTP API |
| Call scoring | **Claude Opus 5.5** (Bedrock or Anthropic API), structured JSON output | Rubric scores and feedback after each call |
| Storage | JSON files in `DATA_DIR` | Voice library and consent records, call transcripts and scores (`data/calls/`) |
| Deployment | Docker, Docker Compose (`deploy/`) | App, audio service (CPU or GPU), optional self-hosted Deepgram |

## Architecture

### Overview

```
┌──────────────────────────── Browser (public/) ─────────────────────────────┐
│ Mic ─▶ [RNNoise] ─▶ [8 kHz phone sim] ─▶ 16 kHz PCM                         │
│ Speaker ◀─ [line sim: band-pass, μ-law, dropouts] ◀─ [background noise] ◀─ 24 kHz PCM │
└───────────────┬─────────────────────────────────────────▲──────────────────┘
                │ WebSocket /ws/call, /ws/listen          │ REST /api/*
┌───────────────▼─────────────────────────────────────────┴──────────────────┐
│ Node server (server.js) — holds every key; the browser has none            │
│  call engine "agent": relay to Deepgram Voice Agent                         │
│  call engine "pipeline": STT ─▶ LLM (streamed) ─▶ TTS per sentence          │
├─────────────────────────────────────────────────────────────────────────────┤
│ Core AI Gateway (src/gateway): stt · tts · llm · guardrail hooks ·          │
│ metrics · audit · personal-data masking                                     │
└──────┬──────────────┬───────────────────┬──────────────────┬───────────────┘
       ▼              ▼                   ▼                  ▼
  Deepgram         AWS                 Audio service      CosyVoice service
  cloud or         • Bedrock (Claude)  (services/audio)   (services/cosyvoice)
  self-hosted      • Transcribe        • Chatterbox       • CosyVoice 3 clone
  • Nova-3 STT     • Polly             • DeepFilterNet    GPU
  • Aura-2 TTS                         • Whisper STT
  • Voice Agent                        CPU or GPU
```

### Cloud today, self-hosted tomorrow

| Piece | Today (demo) | Fully self-hosted | Switch |
|---|---|---|---|
| STT and TTS | Deepgram cloud | Deepgram self-hosted containers (`deploy/docker-compose.deepgram.yml`) | `DEEPGRAM_URL=http://api:8080` |
| Voice Agent | Deepgram cloud | Self-hosted, if your Deepgram licence includes it. Otherwise use the pipeline engine | `DEEPGRAM_AGENT_URL`, or `CALL_ENGINE=pipeline` |
| STT | Deepgram cloud | Deepgram self-hosted, or Whisper in the audio service | `STT_PROVIDER`, `STT_PROVIDERS` |
| LLM | Claude on Bedrock (approved route) | vLLM / Ollama / TGI on your GPU | `LLM_PROVIDER=bedrock` or `openai_compatible` |
| Cloning, noise removal | Audio service (already ours) | Same, on a GPU, plus CosyVoice | `AUDIO_SERVICE_URL`, `COSYVOICE_URL`, GPU overlays |
| Scoring | Claude | Same LLM settings | `LLM_PROVIDER`, `ASSESS_MODEL` |

### Two call engines

`CALL_ENGINE` chooses who runs the conversation. Both send the browser the same events, so the UI is identical.

- **`agent`:** the Deepgram Voice Agent does STT, LLM and TTS over one WebSocket. It is the simplest option, and Deepgram does the turn-taking. Its voices are Deepgram's only. A second STT stream puts your words on screen as you speak (`LIVE_TRANSCRIPT`).
- **`pipeline`:** our server runs the call (`src/pipeline.js`):
  1. Deepgram streaming STT shows your words live and detects the end of your turn (`speech_final` / `UtteranceEnd`).
  2. The LLM reply is **streamed** and cut into sentences as tokens arrive.
  3. Each sentence goes to TTS straight away and **streams** to the browser as it is generated, in strict order.
  4. If you speak over the caller (two or more words), the reply is cancelled and the browser stops playback.
  5. Only what was actually spoken goes into the conversation history.

  This engine works with **any voice, including cloned ones**, and with **any LLM**, including your own.
- **`auto`** (default): pipeline when the voice (clone, Polly) or the chosen speech-to-text (Whisper, Transcribe) needs it, agent otherwise.

Measured on this POC (Deepgram cloud, CPU audio service, LLM time excluded):

| Step | Time |
|---|---|
| Your turn ending → first caller audio, Aura voice in the pipeline | about 0.4–0.6 s |
| Cloned voice on **CPU** | 6–15 s per sentence: not usable live. Use a GPU. |
| Cloning a voice from a 10 s sample (CPU) | about 1–2 s, after a one-time model warm-up |
| Noise removal (CPU) | about 0.3 s for 10 s of audio |

### A live practice call

1. The browser opens `/ws/call?scenario=…` (or `region=…`, or `replay=…`). The server builds the caller's **persona**, picks the voice and the engine, and sends `CallStarted`.
2. The mic is captured in an `AudioWorklet` at 48 kHz. It is optionally cleaned by RNNoise and optionally made phone-quality, then resampled to 16 kHz 16-bit mono and sent in 80 ms chunks.
3. **Agent engine:** the server opens the Deepgram Voice Agent and answers `Welcome` with `Settings` (STT with slang keyterms, the LLM prompt, the voice, the opening line). **Pipeline engine:** see above.
4. Caller audio arrives as 24 kHz PCM and goes through the line simulation and background noise you chose. The caller's words are revealed in step with playback.
5. When you start speaking (`UserStartedSpeaking`), playback stops straight away, and the words the caller didn't get to say are struck through.
6. When the call ends, the transcript is saved to `data/calls/<id>.json`. `POST /api/assess` asks Claude Opus 5.5 for rubric scores, which are saved with it.

### Recorded-call practice

1. Optionally, `POST /api/denoise` cleans the upload with DeepFilterNet. You then practise against the cleaned audio.
2. `POST /api/transcribe` sends it to Deepgram's pre-recorded API with speaker separation and word timings.
3. **Practise replying:** each customer segment plays from the file. Then `/ws/listen` (live STT only) captures your reply. A pause of about 1 s, or "Done replying", moves on. Scoring uses `POST /api/assess-replay`.
4. **Continue live with AI:** `POST /api/replays` turns the transcript into a persona, and a normal call starts with `/ws/call?replay=<id>`.

### Voice cloning

1. On the Voices page you upload 1–5 clips (one speaker, consent confirmed) and tick **Chatterbox**, **CosyVoice** or both. The browser converts the clips to WAV.
2. The original samples and the consent record are kept in `DATA_DIR/voice-samples/<id>`, so a voice can be re-cloned on another engine later without asking the speaker again.
3. **Chatterbox:** the audio service removes noise, trims silence, joins the clips into a 6–20 s reference and caches the speaker conditioning. **CosyVoice:** the first clip (3–30 s) is cleaned by the audio service, transcribed (Deepgram, or Whisper), and sent with its transcript, which CosyVoice needs.
4. Each engine's voice is stored with its consent record. If you chose an accent, the voice is assigned to it. Calls with a cloned voice run on the pipeline engine.
4. Chatterbox adds an inaudible Perth watermark to everything it generates. This helps show that the audio is synthetic.

### Server endpoints

| Endpoint | Purpose |
|---|---|
| `GET /healthz`, `/readyz` | Liveness, and readiness (checks Deepgram). No auth, for load balancers |
| `GET /api/health` | Deepgram (cloud or self-hosted), audio service, CosyVoice service, LLM |
| `GET /api/options` | Speech-to-text engines and clone engines a call can use |
| `GET /metrics` | Prometheus metrics: time per stage (`voice_stage_seconds`), provider usage and errors, active calls |
| `GET /api/scenarios`, `/api/regions`, `/api/lexicon` | Scenario cards, accent data, and the slang glossary |
| `GET/POST /api/voices`, `DELETE /api/voices/:id` | Voice library. Deleting a clone also deletes it from the audio service |
| `POST /api/voices/clone` | Clone a voice on the audio service (consent required) |
| `PUT /api/assign` | Assign a voice to a scenario or `region:<id>` |
| `POST /api/tts` | Speak a line in a library voice. `line`: `clear`, `phone` or `mobile` |
| `POST /api/transcribe` | Transcribe an upload (up to 60 MB) |
| `POST /api/denoise` | Remove background noise from an upload, returning WAV |
| `POST /api/assess`, `/api/assess-replay` | Score a live call or a recording-practice session |
| `POST /api/replays` | Turn an uploaded transcript into a live AI persona |
| `WS /ws/call` | A practice call (`?stt=deepgram\|transcribe\|whisper`). Sends `CallStarted {engine, voice, stt, maxMinutes}`, `Notice`, `SettingsApplied`, `ConversationText`, `LiveTranscript`, `UserStartedSpeaking`, `AgentAudioDone`, `LatencyReport`, `CallEnded` and binary 24 kHz PCM. Receives mic PCM and `{"type":"HangUp"}` |
| `WS /ws/listen` | Live STT only |

The **audio service** (`services/audio`, port 8800) offers `GET /health`, `GET/POST /voices`, `DELETE /voices/{id}`, `POST /tts` (`pcm` or `wav`), `POST /denoise`, `POST /stt` and `WS /stt/stream` (Whisper). The **CosyVoice service** (`services/cosyvoice`, port 8810) offers the same voice and TTS endpoints; `POST /tts` with `stream: true` sends audio while the sentence is still being generated. Set `AUDIO_SERVICE_TOKEN` / `COSYVOICE_TOKEN` on both sides to require a bearer token.

### Code layout

| Piece | Where |
|---|---|
| Server, REST API, WebSockets, engine choice, shutdown | `server.js` |
| All settings, validated at startup | `src/config.js` |
| Pipeline call engine | `src/pipeline.js` |
| Core AI Gateway: provider switching, guardrail hooks, metrics, audit | `src/gateway/` (`index.js`, `guardrails.js`, `telemetry.js`, `audit.js`, `providers/`) |
| Streaming LLM (Bedrock / Anthropic / OpenAI-compatible), sentence splitter | `src/llm.js` |
| Deepgram live STT, pre-recorded STT, TTS (streamed), health | `src/deepgram.js` |
| Clients for the audio and CosyVoice services | `src/audio-service.js` |
| Phone-line simulation, WAV | `src/dsp.js` |
| Voice library and consent records | `src/voices.js` |
| Voice Agent `Settings` and the caller prompt | `src/agent-settings.js` |
| Accents, scenarios, slang, personas | `src/regions.js`, `src/scenarios.js`, `src/uk-slang.js`, `src/personas.js` |
| Claude scoring | `src/assess.js` |
| Audio service: API, cloning, noise removal, Whisper | `services/audio/app/main.py`, `clone.py`, `denoise.py`, `stt.py` |
| CosyVoice service | `services/cosyvoice/app/main.py`, `engine.py` |
| Evaluation (STT, TTS, listening test) | `eval/` (see below) |
| Browser: call, call screen, line conditions | `public/js/call.js`, `public/js/callscreen.js` |
| Browser: mic, RNNoise, playback and line simulation | `public/js/audio.js`, `public/mic-worklet.js` |
| Browser: conversation view | `public/js/transcript.js` |
| Browser: accent lab, recorded calls, voices, feedback | `public/js/lab.js`, `replay.js`, `voices.js`, `results.js` |
| Unit tests | `test/` (`npm test`) |
| Docker | `Dockerfile`, `services/audio/Dockerfile`, `services/cosyvoice/Dockerfile`, `deploy/` |

### Security, privacy and limits

- **Keys stay on the server.** The browser talks only to this server.
- **Self-hosting keeps audio in-house.** With `DEEPGRAM_URL` set, a self-hosted LLM and the audio service, no call audio or transcript leaves your network. The exceptions are Claude scoring, if you keep it, and Deepgram's licence check, which sends usage metadata, not audio.
- **Sign-in and log out** (`src/auth.js`). Set `DEMO_PASSWORD` (with `DEMO_USER`, and `DEMO_USERS=name:password,...` for more people) and every page, API call and WebSocket needs signing in on `/login.html`. The session cookie is HttpOnly, SameSite=Lax and Secure over HTTPS; sessions end after `SESSION_HOURS` idle, on server restart, or with **Log out** (bottom of the sidebar), which ends them on the server too. Five wrong passwords lock that address out for a minute. Sign-ins, failures and log-outs go to the audit log. Scripts can still send Basic credentials. `/healthz` and `/readyz` stay open for probes.
- **Consent for cloned voices.** Cloning requires the speaker's name and a confirmation. Both are stored with the voice on the app and on the audio service. Removing a voice deletes its reference audio.
- **Headers:** `nosniff`, `X-Frame-Options: DENY`, and a `Permissions-Policy` that allows the microphone only on this site.
- **Guardrails:** the gateway checks the trainee's transcript, the LLM input and every sentence the caller speaks. No checks run yet: set `GUARDRAILS_URL` to plug in a service (`GUARDRAILS_ON_ERROR` = `open` or `closed`).
- **Personal data:** whoever says it (trainee or AI caller), NI numbers, dates of birth, card and bank details, emails, phone numbers and postcodes are replaced with standard dummy values (`QQ 12 34 56 C`, `01/01/1900`, `07700 900000`…) on screen, in scoring, before the LLM and in saved transcripts (`MASK_LIVE_TRANSCRIPTS`, `MASK_STORED_TRANSCRIPTS`, `PII_MASK_STYLE`). Numbers spoken as words ("a b one two three…", "nineteen eighty four") and turns split by the speech engine are handled. Each masking is audited (kind only, never the value). Clones, calls and deletions are written to an audit log in `DATA_DIR/audit/`.
- **Voice cloning guardrails** (`src/clone-guard.js`): a voice is cloned only if the speaker reads the consent statement aloud in a sample (checked by speech recognition) and a collector is named; the consent record is signed (HMAC-SHA256, `CONSENT_SIGNING_KEY`) with a SHA-256 of every sample. Every use re-checks the voice's tenant (`TENANT_ID`) and the signature: an edited record, a changed sample or a voice from another tenant is blocked.
- **Limits:** `MAX_CONCURRENT_CALLS` (default 50) and `MAX_CALL_MINUTES` (default 30, with a one-minute warning). A call with no audio for `CALL_IDLE_SECONDS` (60) is ended, and WebSockets are pinged every 20 s. Uploads are capped at 60 MB, and clone samples at 5 files. On `SIGTERM`, calls are ended cleanly and saved before the process exits.

## Setup

### Local (no Docker)

```bash
npm install
cp .env.example .env      # add DEEPGRAM_API_KEY at minimum
npm start                 # http://localhost:3000
npm test                  # unit tests
```

Audio service, for cloning and noise removal (Python 3.11; the first start downloads about 4 GB of models):

```bash
cd services/audio
python -m venv .venv && .venv/bin/pip install -r requirements.txt   # Windows: .venv\Scripts\pip
.venv/bin/uvicorn app.main:app --port 8800
# then in .env:  AUDIO_SERVICE_URL=http://127.0.0.1:8800
```

- **Whisper on CPU:** works for tests but is slow (about 4 s of work per 1 s of speech here). `WHISPER_THREADS` defaults to half the logical cores; using all of them made it about 30 times slower. Set `WHISPER_MODEL=small.en` for a faster CPU demo.
- **Claude:** with `LLM_PROVIDER=bedrock`, use your AWS credentials (eu-west-2 runs on EU or Global inference profiles). With `anthropic`, pipeline calls and scoring need `ANTHROPIC_API_KEY` (or run `ant auth login`). Agent-engine calls work without it, because Deepgram provides the LLM. If Claude Code warns that its own `/login` is expiring, run `/login` first.
- The **System** panel at the bottom left shows Deepgram, the audio service, CosyVoice and the LLM. The **Speech-to-text** picker above it chooses the engine for the next calls.

Use Chrome or Edge with a headset. Browsers allow microphone access only on `localhost` or HTTPS.

### Docker

```bash
cd deploy
cp ../.env.example .env                      # fill it in
docker compose up -d --build                 # app + audio service, Deepgram cloud
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build      # audio service on a GPU
docker compose -f docker-compose.yml -f docker-compose.gpu.yml \
               -f docker-compose.deepgram.yml up -d --build                       # + self-hosted Deepgram
docker compose -f docker-compose.yml -f docker-compose.gpu.yml \
               -f docker-compose.cosyvoice.yml up -d --build                      # + CosyVoice (GPU)
```

Self-hosted Deepgram needs all of the following:
- a Deepgram **Enterprise self-hosted licence** (the self-hosted API key, plus quay.io image access);
- the config files from Deepgram's `self-hosted-resources` repository, in `deploy/deepgram/config/`;
- model files in `deploy/deepgram/models/`;
- a Linux x86-64 host with NVIDIA GPUs and outbound HTTPS to `license.deepgram.com`.

See the comments in `deploy/docker-compose.deepgram.yml`. Put HTTPS (a reverse proxy) in front of the app for anything beyond localhost.

## Evaluation

The `eval/` scripts produce the evidence for choosing engines: the same audio, the same text normaliser and the same scoring for every engine.

```bash
npm run eval:fetch -- --groups scf,nof,mif,wef,irm --per-group 120     # OpenSLR 83 (CC BY-SA 4.0) -> eval/data/manifests/openslr83.csv
npm run eval:prepare -- --out eval/work                                 # clean, phone (8 kHz G.711), mobile (noise + dropouts)
npm run eval:stt -- --set eval/work/set.json --providers deepgram,whisper --out eval/results/stt
npm run eval:tts -- --voices dg-draco,<clone id> --out eval/results/tts # time to first audio, real-time factor, round-trip WER, listening page
npm run eval:listening -- --run eval/results/tts --scores <folder of exported ratings>
```

- **STT:** word error rate with a 95% confidence interval, broken down by accent and line condition; key-term (slang) recall; delay from end of speech to final words. Results are saved as each clip finishes, so an interrupted run resumes with the same `--out`.
- **TTS:** time to first audio, real-time factor, round-trip WER, and a blind listening page (`listen/index.html`) for the panel to rate.
- Each run writes `report.html` (charts) and `report.md`. Pass marks are in `eval/lib/report.js` (`PASS`) for the panel to sign off.

## About accents and voices

The callers' **words** are regional: the slang, the grammar and each persona's prompt. The **sound** depends on the voice. Deepgram's stock voices are standard British. For a real Scouse or Geordie sound, clone a local speaker (with their consent) and assign the clone to the region. Every caller from that region then uses it.

Strong dialect words (for example Geordie "divvent knaa") are still hard for speech-to-text, even with keyterm boosting, and worse on a phone line. Run the Accent lab's voice check on the **phone** and **poor mobile** presets before a demo so you know what to expect.

## Known limits of this POC

- **Chatterbox was retired by its maintainers in August 2026.** It still works and is MIT-licensed, but receives no fixes. CosyVoice is the second engine behind the same API.
- **CosyVoice was not run on this machine.** Its service was tested with the model stubbed out; the real model needs Linux and, for live use, a GPU.
- **AWS paths (Bedrock, Transcribe, Polly) were not run here**, because there are no AWS credentials on this machine.
- **Cloned voices need a GPU for live calls.** On CPU they are fine for previews and the Accent lab, but too slow for conversation.
- **Self-hosted Deepgram was not run here**, because it needs the licence and GPUs. The compose file follows Deepgram's published template. Deepgram's documentation doesn't say how a self-hosted Voice Agent reaches an LLM, or whether it accepts other TTS. The pipeline engine covers both cases with Deepgram STT and TTS only.
- **Storage is JSON files.** For several app instances, move voices and calls to a database and the voice files to shared storage.

## From POC to production

- **Phone line:** connect Twilio, Vonage or Telnyx media streams. Their 8 kHz μ-law audio is what the phone-line presets already simulate. The pipeline engine needs a resampling step only.
- **Accounts and audit:** add logins per trainee, keep call records in a database, and add retention rules for recordings and transcripts.
- **Capacity:** one GPU audio service handles cloned-voice TTS for a few calls at a time (generation is serialised per model instance). Run more replicas behind the app for more concurrent cloned-voice calls.
- **Cost:** agent-engine calls run two Deepgram STT streams (the agent's own, plus the on-screen transcript). Set `LIVE_TRANSCRIPT=false` to save one. Pipeline calls use one stream.
- The policy details in the sample scenarios are illustrative. Replace them with your client's procedures.
