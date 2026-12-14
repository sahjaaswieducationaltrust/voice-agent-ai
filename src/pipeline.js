// Pipeline call engine: this server runs the conversation, and every model call
// goes through the Core AI Gateway (src/gateway).
//
//   trainee mic ──► gateway.stt (Deepgram | Amazon Transcribe | Whisper)
//                     │  interim words  → shown on screen as you speak
//                     │  end of turn    → final result / utterance end
//                     ▼
//                   gateway.llm (Claude API | Bedrock | OpenAI-compatible), streamed
//                     │  split into sentences as tokens arrive
//                     │  each sentence passes the llm_output guardrail
//                     ▼
//                   gateway.tts per sentence (Deepgram | Polly | cloned voice),
//                   generated ahead and played strictly in order
//                     ▼
//                   browser speaker (24 kHz PCM)
//
// It emits the same events as the Deepgram Voice Agent (SettingsApplied,
// ConversationText, UserStartedSpeaking, AgentAudioDone, LatencyReport, Error),
// so the browser does not care which engine is running a call.

import { gateway } from './gateway/index.js';
import { observe } from './gateway/telemetry.js';
import { forDisplay } from './gateway/guardrails.js';
import { SentenceSplitter } from './llm.js';

export const OUTPUT_SAMPLE_RATE = 24000;
const BARGE_IN_WORDS = 2; // words heard while the caller talks before we stop them

// Starts consuming an async iterable straight away (so TTS for later sentences
// runs ahead) and replays everything it buffered to whoever reads it later.
export function prefetch(iterable) {
  const chunks = [];
  let done = false;
  let error = null;
  let wake = null;
  (async () => {
    try {
      for await (const c of iterable) {
        chunks.push(c);
        wake?.();
      }
    } catch (err) {
      error = err;
    }
    done = true;
    wake?.();
  })();
  return (async function* () {
    for (let i = 0; ; ) {
      if (i < chunks.length) yield chunks[i++];
      else if (error) throw error;
      else if (done) return;
      else await new Promise((r) => (wake = r));
    }
  })();
}

export function startPipelineCall({ system, opening, voice, fallbackVoice, sttProvider, keyterms, ctx = {}, emit, sendAudio, onTurn, onFatal, log }) {
  const history = []; // { role: 'user' | 'assistant', content }
  let heard = []; // finalised STT segments of the trainee's current turn
  let userSpeaking = false;
  let response = null; // AbortController of the reply in progress
  let speakingUntil = 0; // when the audio already sent should finish playing (ms)
  let closed = false;
  const ttsProvider = gateway.tts.providerName(voice);

  const callerBusy = () => Boolean(response) || Date.now() < speakingUntil;
  const words = (t) => t.trim().split(/\s+/).filter(Boolean).length;

  const stt = gateway.stt.open(
    sttProvider,
    {
      keyterms,
      onOpen: () => {
        emit({ type: 'SettingsApplied', engine: 'pipeline', stt: sttProvider });
        if (opening) respond({ fixedText: opening });
      },
      onEvent: (e) => {
        emit(e); // live words for the screen
        if (e.type === 'LiveTranscript' && e.text.trim()) {
          if (!userSpeaking && words(e.text) >= (callerBusy() ? BARGE_IN_WORDS : 1)) startUserTurn();
          if (e.isFinal) heard.push(e.text.trim());
          if (e.speechFinal && heard.length) endUserTurn();
        } else if (e.type === 'LiveUtteranceEnd' && heard.length) {
          endUserTurn();
        }
      },
      onError: (err) => {
        if (closed) return;
        log('stt', err.message);
        emit({ type: 'Error', description: `Speech recognition: ${err.message}` });
        onFatal?.();
      },
    },
    ctx,
  );

  function cancelReply() {
    response?.abort();
    response = null;
    speakingUntil = 0;
  }

  function startUserTurn() {
    userSpeaking = true;
    if (callerBusy()) cancelReply();
    emit({ type: 'UserStartedSpeaking' });
  }

  function endUserTurn() {
    const text = heard.join(' ');
    heard = [];
    if (!userSpeaking) startUserTurn(); // a short final ("yes") that never showed as interim
    userSpeaking = false;
    // The LLM only ever sees the masked text: real personal data never leaves for the model.
    history.push({ role: 'user', content: forDisplay(text) });
    onTurn('user', text);
    emit({ type: 'ConversationText', role: 'user', content: text });
    respond({ turnEndedAt: Date.now() });
  }

  async function respond({ fixedText, turnEndedAt = Date.now() } = {}) {
    cancelReply();
    const ctrl = new AbortController();
    response = ctrl;
    const { signal } = ctrl;
    const spoken = [];
    const timing = {};
    const splitter = new SentenceSplitter();
    let chain = Promise.resolve();

    // Each sentence passes the output guardrail, then TTS starts straight away;
    // it plays once the previous sentence is out.
    async function* guardedTts(sentence) {
      const g = fixedText ? { action: 'allow', text: sentence } : await gateway.check('llm_output', sentence, ctx);
      if (g.action === 'block') {
        log('guardrail blocked a caller sentence');
        return;
      }
      yield* gateway.tts.stream(voice, g.text, { sampleRate: OUTPUT_SAMPLE_RATE, signal, fallbackVoice, log });
    }

    const queue = (sentence) => {
      const readyAt = Date.now();
      const audio = prefetch(guardedTts(sentence));
      chain = chain.then(async () => {
        let first = true;
        for await (const pcm of audio) {
          if (signal.aborted) return;
          if (first) {
            first = false;
            if (!timing.firstAudio) {
              timing.firstAudio = Date.now();
              const total = (timing.firstAudio - turnEndedAt) / 1000;
              if (!fixedText) observe('voice_stage_seconds', { stage: 'turn_total', provider: `${sttProvider}+${ttsProvider}` }, total);
              emit({
                type: 'LatencyReport',
                engine: 'pipeline',
                ...(timing.firstToken && { ttt_token_latency: (timing.firstToken - turnEndedAt) / 1000 }),
                ...(timing.firstSentence && { ttt_text_latency: (timing.firstSentence - turnEndedAt) / 1000 }),
                tts_latency: (timing.firstAudio - readyAt) / 1000,
                total_latency: total,
              });
            }
            spoken.push(sentence);
            emit({ type: 'ConversationText', role: 'assistant', content: sentence });
          }
          sendAudio(pcm);
          speakingUntil = Math.max(Date.now(), speakingUntil) + (pcm.length / 2 / OUTPUT_SAMPLE_RATE) * 1000;
        }
      });
      chain.catch(() => {}); // surfaced by `await chain` below; avoid unhandled rejections
    };

    try {
      const source = fixedText
        ? (async function* () { yield fixedText; })()
        : gateway.llm.stream({ system, messages: history, signal }, ctx);
      for await (const delta of source) {
        if (signal.aborted) break;
        timing.firstToken ??= Date.now();
        for (const s of splitter.push(delta)) {
          timing.firstSentence ??= Date.now();
          queue(s);
        }
      }
      if (!signal.aborted) {
        for (const s of splitter.flush()) {
          timing.firstSentence ??= Date.now();
          queue(s);
        }
      }
      await chain;
    } catch (err) {
      if (!signal.aborted && !closed) {
        log('reply failed', err.message);
        emit({ type: 'Error', description: `The caller could not reply: ${err.message}` });
      }
    } finally {
      // Only what was actually sent to the speaker becomes part of the conversation.
      if (spoken.length) {
        const content = spoken.join(' ');
        history.push({ role: 'assistant', content });
        onTurn('assistant', content);
      }
      if (response === ctrl) response = null;
      if (!signal.aborted && !closed) emit({ type: 'AgentAudioDone' });
    }
  }

  return {
    audio(chunk) {
      if (!closed) stt.send(chunk);
    },
    close() {
      closed = true;
      cancelReply();
      stt.close();
    },
  };
}
