# Voice Trainer: AI caller simulator

A browser-based practice-call tool for contact-centre trainees. AI callers speak with UK regional accents and slang. Trainees can practise against real customer recordings. Claude scores every call.

## What's in it

| Page | What it does |
|---|---|
| **Practice calls** | Scripted training scenarios with hidden caller facts and a scoring rubric. The caller speaks first, and you can interrupt at any time. |
| **Accent lab** | A clickable UK map with 10 accents: Scottish, Northern Irish, Geordie, Scouse, Mancunian, Yorkshire, Brummie, Welsh, West Country and London. Each place lets you hear its sample lines, run a **voice check**, record yourself using slang to see what speech-to-text hears, and start a call with a local caller. The voice check speaks a line, transcribes it, and compares the two word by word. |
| **Recorded calls** | Upload a customer recording. Deepgram transcribes it and separates the speakers. You then either **practise replying** (each customer line plays, then you answer out loud) or **continue live with the AI**, which takes on that customer's situation, mood and slang. |
| **Voices** | Clone a voice from a recording the speaker agreed to (ElevenLabs), or paste an ElevenLabs or Cartesia voice ID. Assign voices to scenarios and accents. |

**Live transcript.** Your words appear while you speak, in grey while still being recognised. Caller words appear in step with the audio. Lines you cut off are struck through. Slang is underlined with its meaning, and collected in a "Slang heard" panel. The side panel also shows Deepgram's response times.

## Tech stack

| Layer | Technology | Used for |
|---|---|---|
| Front end | Plain HTML, CSS and JavaScript (ES modules); no framework, no build step | The single-page app in `public/` |
| Browser audio | Web Audio API, `AudioWorklet`, `MediaRecorder`, Canvas | Mic capture and resampling, caller playback, level meters, short recordings |
| Server | Node.js 20+ (tested on 24), Express 4 | Static files, REST API |
| Real-time transport | WebSockets (`ws` 8) | Browser ↔ server ↔ Deepgram audio and event relay |
| File uploads | `multer` 2 (in-memory) | Recordings and voice-clone samples |
| Config | `dotenv` | Keys and settings from `.env` |
| Speech-to-text | Deepgram **Nova-3**, `en-GB`, keyterm boosting for slang | Live calls, live on-screen transcript, uploaded recordings |
| Conversation (live call) | Deepgram **Voice Agent API** | One connection that runs STT → LLM → TTS, with turn-taking and barge-in |
| Caller's brain (LLM) | **Claude Haiku 5.5**, called by Deepgram | Plays the caller in character, with regional slang |
| Caller's voice (TTS) | Deepgram **Aura-2** British voices (default); ElevenLabs or Cartesia voices (optional) | The caller's speech |
| Voice cloning | ElevenLabs Instant Voice Clone | Cloning a voice from a recording the speaker agreed to |
| Call scoring | **Claude Opus 5.5** via `@anthropic-ai/sdk`, with structured JSON output | Rubric scores and feedback after each call |
| Storage | In-memory maps, plus `data/voices.json` | Call transcripts (kept 6 hours), voice library and assignments |

The model names are set in `.env`: `LLM_PROVIDER`/`LLM_MODEL` for the caller, `ASSESS_MODEL` for scoring, and `STT_MODEL`/`STT_LANGUAGE` for speech-to-text.

## Architecture

### Overview

```
┌──────────────────────── Browser (public/) ────────────────────────┐
│  Mic ─▶ AudioWorklet ─▶ 16 kHz PCM            Speaker ◀─ 24 kHz PCM │
│  Conversation view · Accent lab · Recorded calls · Voices           │
└───────────────┬──────────────────────────────────▲──────────────────┘
                │ WebSocket /ws/call, /ws/listen   │ REST /api/*
┌───────────────▼──────────────────────────────────┴──────────────────┐
│  Node server (server.js) — holds every API key; the browser has none │
│   • Call relay           • Live STT relay       • REST API           │
│   • Personas, prompts, voice settings (src/)                         │
└──────┬──────────────────┬──────────────────┬──────────────┬─────────┘
       │                  │                  │              │
       ▼                  ▼                  ▼              ▼
 Deepgram Voice     Deepgram STT       Deepgram TTS     Claude API
 Agent API          (live + upload)    (samples)        (Opus 5.5 scoring)
 STT → Claude Haiku
 5.5 → TTS ──────────────────▶ ElevenLabs / Cartesia (cloned or regional voices)
```

### A live practice call

1. The browser opens `/ws/call?scenario=…` (or `region=…`, or `replay=…`). The server builds the caller's **persona** from the scenario, accent or uploaded recording.
2. The server opens two Deepgram connections:
   - the **Voice Agent** (`wss://agent.deepgram.com/v1/agent/converse`). When Deepgram sends `Welcome`, the server replies with a `Settings` message: Nova-3 `en-GB` STT with slang keyterms, the Claude prompt for the persona, the voice, and the caller's opening line.
   - a **live STT stream** (`wss://api.deepgram.com/v1/listen`, interim results on). It exists only so your words appear on screen while you're still speaking. The Voice Agent reports text only at the end of each turn.
3. The mic is captured in an `AudioWorklet`, resampled to 16 kHz 16-bit mono, and sent in 80 ms chunks. The server forwards each chunk to both Deepgram connections.
4. The caller's audio comes back as 24 kHz 16-bit PCM and is scheduled for gapless playback. The caller's words are revealed in step with the playback clock.
5. When Deepgram sends `UserStartedSpeaking`, the browser stops the caller's audio straight away (barge-in). Words the caller didn't get to say are struck through.
6. The server records every `ConversationText` turn. When the call ends, the browser calls `POST /api/assess`. The server sends the transcript, the persona's hidden brief and the rubric to Claude Opus 5.5, which returns JSON scores.

### Recorded-call practice

1. `POST /api/transcribe` sends the upload to Deepgram's pre-recorded API with `diarize` and `utterances` on. The response gives the speakers, the lines and the timing of each word.
2. **Practise replying:** the browser plays each customer segment straight from the uploaded file, revealing words by their timestamps. It then listens on `/ws/listen`, which runs live STT only, with no AI caller. A pause of about 1 second, or the "Done replying" button, moves to the next line. Scoring uses `POST /api/assess-replay`, with the original agent's lines included as reference.
3. **Continue live with AI:** `POST /api/replays` stores the transcript in a temporary persona. Then a normal live call starts with `/ws/call?replay=<id>`. The AI caller continues as that customer, and the trainee speaks first.

### Accent lab voice check

`POST /api/tts` speaks the sample line in the voice assigned to the region. The browser plays the audio and posts the same audio to `POST /api/transcribe`. It then compares the original line with the transcript word by word, and checks which slang terms were recognised.

### Server endpoints

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | Checks that Deepgram and Claude are reachable, and whether ElevenLabs and Cartesia keys are set |
| `GET /api/scenarios`, `/api/regions`, `/api/lexicon` | Scenario cards, accent data, and the slang glossary |
| `GET/POST /api/voices`, `DELETE /api/voices/:id` | Voice library |
| `POST /api/voices/clone` | Clone a voice via ElevenLabs (consent required) |
| `PUT /api/assign` | Assign a voice to a scenario or `region:<id>` |
| `POST /api/tts` | Speak a line in a library voice (up to 600 characters) |
| `POST /api/transcribe` | Transcribe an upload (up to 60 MB) |
| `POST /api/assess`, `/api/assess-replay` | Score a live call or a recording-practice session |
| `POST /api/replays` | Turn an uploaded transcript into a live AI persona |
| `WS /ws/call` | Live call relay. Sends Deepgram events plus `CallStarted`, `LiveTranscript` and `CallEnded`. Receives mic PCM and `{"type":"HangUp"}` |
| `WS /ws/listen` | Live STT only. Sends `LiveTranscript` and `LiveUtteranceEnd` |

### Code layout

| Piece | Where |
|---|---|
| Server, REST API, WebSocket relays | `server.js` |
| Accents: slang, sample lines, local caller personas | `src/regions.js` |
| Training scenarios | `src/scenarios.js` |
| Slang guidance for the prompt, keyterms, glossary | `src/uk-slang.js` |
| Persona building (scenario / accent / recording) | `src/personas.js` |
| Deepgram Voice Agent `Settings` message | `src/agent-settings.js` |
| Deepgram live STT, pre-recorded STT, TTS, health check | `src/deepgram.js` |
| TTS in any library voice | `src/tts.js` |
| Voice library, cloning, BYO voice config | `src/voices.js` |
| Claude scoring | `src/assess.js` |
| Page shell and styles | `public/index.html`, `public/styles.css` |
| Router, health panel, scenario list | `public/js/main.js` |
| Live AI call | `public/js/call.js`, `public/js/callscreen.js` |
| Conversation view (live words, slang highlights) | `public/js/transcript.js` |
| Mic capture, playback, meters | `public/js/audio.js`, `public/mic-worklet.js` |
| Accent lab, recorded calls, voices, feedback | `public/js/lab.js`, `replay.js`, `voices.js`, `results.js` |

### Security and limits

- **API keys stay on the server.** The browser only talks to this server, never directly to Deepgram, Anthropic, ElevenLabs or Cartesia.
- **Optional login.** Setting `DEMO_USER` and `DEMO_PASSWORD` adds HTTP basic auth to every page, API call and WebSocket.
- **Consent for cloned voices.** Cloning requires the speaker's name and a confirmation that they agreed. Both are stored with the voice.
- **Limits:** a call lasts at most 20 minutes. Clone samples can be up to 5 files of 10 MB each. Call transcripts are cleared after 6 hours or when the server restarts.

## Setup

```bash
npm install
cp .env.example .env      # add DEEPGRAM_API_KEY at minimum
npm start                 # http://localhost:3000
```

- **Claude scoring:** run `ant auth login`, or set `ANTHROPIC_API_KEY`. Calls work without it, but you won't get scores. If Claude Code warns that its own `/login` is expiring, run `/login` first.
- **ElevenLabs / Cartesia:** optional. Only needed for cloned or regional voices.
- The **System** panel at the bottom left of the sidebar shows which services are connected.

Use Chrome or Edge with a headset. Browsers allow microphone access only on `localhost` or HTTPS.

## About accents and voices

The callers' **words** are regional: the slang, the grammar and each persona's prompt. The **sound** depends on the voice. Deepgram's stock voices are standard British. For an authentic Scouse or Geordie accent, clone a local speaker (with their consent), or use an accent voice from the ElevenLabs or Cartesia libraries. Assign it to the region on the Voices page or in the Accent lab, and every caller from that region uses it.

Strong dialect words (for example Geordie "divvent knaa") are still hard for speech-to-text, even with keyterm boosting. Run the Accent lab's voice check before a demo so you know what to expect.

## From demo to production

- **Phone line:** connect Twilio, Vonage or Telnyx media streams to the same Deepgram relay. Use `mulaw` at 8 kHz for audio. The scenarios, personas and scoring don't change.
- **Storage:** calls are kept in memory only, so add a database and logins. Store consent records for cloned voices.
- **Cost:** each live call runs two Deepgram STT streams (the agent's own, plus the on-screen live transcript). Turn the second off if you don't need it.
- The policy details in the sample scenarios are illustrative. Replace them with your client's procedures.
