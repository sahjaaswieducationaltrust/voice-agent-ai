// Amazon Transcribe streaming STT (managed, runs in AWS_REGION; London by default).
// Same contract as the other live STT adapters:
//   onEvent({ type: 'LiveTranscript', text, isFinal, speechFinal })
//   returns { send(pcm16k), finish(), close() }
// Slang and domain terms: Transcribe has no per-request keyterms; create a custom
// vocabulary in AWS and set TRANSCRIBE_VOCABULARY.

import { TranscribeStreamingClient, StartStreamTranscriptionCommand } from '@aws-sdk/client-transcribe-streaming';
import { config } from '../../config.js';

let client;
const MAX_QUEUE = 400; // ~ 8-40 s of audio, depending on chunk size

export function openTranscribeStt({ onEvent, onError, onOpen }) {
  client ??= new TranscribeStreamingClient({ region: config.aws.region });
  const queue = [];
  let wake = null;
  let ended = false;
  let closed = false;
  const abort = new AbortController();
  let finished;
  const done = new Promise((r) => (finished = r));

  async function* audio() {
    for (;;) {
      if (queue.length) {
        yield { AudioEvent: { AudioChunk: queue.shift() } };
        continue;
      }
      if (ended) return;
      await new Promise((r) => (wake = r));
      wake = null;
    }
  }

  (async () => {
    try {
      const res = await client.send(
        new StartStreamTranscriptionCommand({
          LanguageCode: config.stt.language,
          MediaEncoding: 'pcm',
          MediaSampleRateHertz: 16000,
          AudioStream: audio(),
          EnablePartialResultsStabilization: true,
          PartialResultsStability: 'medium',
          ...(config.stt.transcribeVocabulary && { VocabularyName: config.stt.transcribeVocabulary }),
        }),
        { abortSignal: abort.signal },
      );
      onOpen?.();
      for await (const ev of res.TranscriptResultStream) {
        const fault = ev.BadRequestException ?? ev.LimitExceededException ?? ev.InternalFailureException ?? ev.ServiceUnavailableException ?? ev.ConflictException;
        if (fault) throw new Error(fault.Message ?? 'Transcribe stream error');
        for (const r of ev.TranscriptEvent?.Transcript?.Results ?? []) {
          const text = r.Alternatives?.[0]?.Transcript ?? '';
          // Transcribe finalises a segment at a pause, which is the end of a spoken turn.
          onEvent({ type: 'LiveTranscript', text, isFinal: !r.IsPartial, speechFinal: !r.IsPartial });
        }
      }
    } catch (err) {
      if (!closed) onError?.(new Error(`Amazon Transcribe: ${err.message}`));
    } finally {
      finished();
    }
  })();

  return {
    send(chunk) {
      if (ended || closed) return;
      if (queue.length >= MAX_QUEUE) queue.shift(); // never let a stalled stream grow memory
      queue.push(Buffer.from(chunk));
      wake?.();
    },
    async finish(timeoutMs = 15000) {
      ended = true;
      wake?.();
      await Promise.race([done, new Promise((r) => setTimeout(r, timeoutMs))]);
      closed = true;
    },
    close() {
      closed = true;
      ended = true;
      wake?.();
      abort.abort();
    },
  };
}
