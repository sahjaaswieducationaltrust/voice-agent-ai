"""Whisper speech-to-text (faster-whisper) with Silero VAD for live use.

Whisper transcribes whole segments; it is not a streaming model. For live calls
each session runs Silero VAD on the incoming 16 kHz audio, cuts the speech at a
pause, and transcribes that segment. Optional partial results re-transcribe the
growing segment about once a second (sensible on GPU only).

Hallucination guards: VAD-cut segments only (no silence reaches Whisper),
no conditioning on previous text, temperature 0 first.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import time

import numpy as np
import torch

log = logging.getLogger("audio.stt")

RATE = 16000
FRAME = 512  # Silero VAD window at 16 kHz (32 ms)


def whisper_language(lang: str) -> str:
    return (lang or "en").split("-")[0].lower()


class WhisperEngine:
    def __init__(self, model: str, device: str, compute_type: str | None = None, workers: int = 1, threads: int = 0) -> None:
        self.model_name = model
        # CPU: using every logical core makes CTranslate2 threads fight each other (and the
        # clone model's torch threads). Measured on an 8-thread laptop: 8 threads = 452 s,
        # 4 threads = 16 s for the same 4 s clip. Default to half the logical cores.
        self.threads = threads or max(1, (os.cpu_count() or 2) // 2)
        self.device = device
        self.compute_type = compute_type or ("float16" if device == "cuda" else "int8")
        self.workers = max(1, workers)
        self.state = "not_loaded"
        self.error: str | None = None
        self._model = None
        self._slots = threading.Semaphore(self.workers)

    def load(self) -> None:
        self.state = "loading"
        started = time.time()
        try:
            from faster_whisper import WhisperModel

            self._model = WhisperModel(
                self.model_name, device=self.device, compute_type=self.compute_type, num_workers=self.workers,
                cpu_threads=self.threads if self.device == "cpu" else 0,
            )
            self.state = "ready"
            log.info("Whisper %s ready on %s/%s (%d CPU threads) in %.1fs", self.model_name, self.device, self.compute_type, self.threads, time.time() - started)
        except Exception as exc:  # noqa: BLE001
            self.state, self.error = "error", str(exc)
            log.exception("Whisper failed to load")

    def require_ready(self) -> None:
        if self.state != "ready":
            raise RuntimeError(f"Whisper is not ready ({self.state}{': ' + self.error if self.error else ''})")

    def transcribe(self, audio: np.ndarray, *, language: str = "en", hotwords: str | None = None, vad_filter: bool = False) -> dict:
        """audio: mono float32 at 16 kHz. Returns {text, segments}."""
        self.require_ready()
        with self._slots:
            segments, _info = self._model.transcribe(
                audio,
                language=language,
                beam_size=5 if self.device == "cuda" else 1,
                vad_filter=vad_filter,
                condition_on_previous_text=False,
                hotwords=hotwords or None,
            )
            segs = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segments]
        return {"text": " ".join(s["text"] for s in segs).strip(), "segments": segs}


class LiveSession:
    """One live STT stream. Feed PCM16 bytes; events go to `send` (async)."""

    def __init__(self, engine: WhisperEngine, send, *, partials: bool, silence_ms: int = 500, max_segment_s: float = 25.0) -> None:
        from silero_vad import VADIterator, load_silero_vad

        self.engine = engine
        self.send = send
        self.partials = partials
        self.language = "en"
        self.hotwords: str | None = None
        # The VAD model keeps internal state, so every session gets its own.
        self.vad = VADIterator(load_silero_vad(), threshold=0.5, sampling_rate=RATE, min_silence_duration_ms=silence_ms, speech_pad_ms=100)
        self.max_segment = int(max_segment_s * RATE)
        self.pending = np.zeros(0, dtype=np.float32)  # not yet run through VAD
        self.preroll = np.zeros(0, dtype=np.float32)  # last ~0.3 s before speech
        self.speech: list[np.ndarray] | None = None  # current segment while speaking
        self.queue: asyncio.Queue = asyncio.Queue()
        self.worker = asyncio.create_task(self._work())
        self.last_partial = 0.0
        self.partial_busy = False

    def configure(self, msg: dict) -> None:
        self.language = whisper_language(msg.get("language", "en"))
        words = [w for w in msg.get("hotwords", []) if isinstance(w, str)][:50]
        self.hotwords = ", ".join(words) or None

    async def feed(self, data: bytes) -> None:
        if len(data) % 2:
            data = data[:-1]
        audio = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0
        self.pending = np.concatenate([self.pending, audio])
        while len(self.pending) >= FRAME:
            frame, self.pending = self.pending[:FRAME], self.pending[FRAME:]
            event = self.vad(torch.from_numpy(frame))
            if self.speech is None:
                self.preroll = np.concatenate([self.preroll, frame])[-int(0.3 * RATE):]
                if event and "start" in event:
                    self.speech = [self.preroll.copy()]
                    await self.send({"type": "speech_started"})
            else:
                self.speech.append(frame)
                size = sum(len(s) for s in self.speech)
                if (event and "end" in event) or size >= self.max_segment:
                    self._cut()
                elif self.partials and time.monotonic() - self.last_partial > 1.0 and not self.partial_busy and size > RATE // 2:
                    self.last_partial = time.monotonic()
                    self.partial_busy = True
                    await self.queue.put(("partial", np.concatenate(self.speech)))

    def _cut(self) -> None:
        if self.speech:
            self.queue.put_nowait(("final", np.concatenate(self.speech)))
        self.speech = None
        self.preroll = np.zeros(0, dtype=np.float32)

    async def _work(self) -> None:
        while True:
            kind, audio = await self.queue.get()
            if kind == "stop":
                return
            try:
                out = await asyncio.to_thread(self.engine.transcribe, audio, language=self.language, hotwords=self.hotwords)
                if kind == "partial":
                    self.partial_busy = False
                    # A final may have overtaken this partial; then it's stale.
                    if self.speech is not None and out["text"]:
                        await self.send({"type": "partial", "text": out["text"]})
                elif out["text"]:
                    await self.send({"type": "final", "text": out["text"]})
            except Exception as exc:  # noqa: BLE001
                self.partial_busy = False
                log.warning("live transcription failed: %s", exc)
                await self.send({"type": "error", "detail": str(exc)})

    async def finish(self) -> None:
        """End of audio: transcribe what is left, then stop."""
        if self.speech is not None:
            self._cut()
        await self.queue.put(("stop", None))
        await self.worker

    def close(self) -> None:
        self.worker.cancel()


async def serve_stream(ws, engine: WhisperEngine, partials: bool) -> None:
    """WebSocket protocol:
    client -> {"type":"config","language","hotwords"} | binary PCM16 16 kHz | {"type":"end"}
    server -> {"type":"ready"} {"type":"speech_started"} {"type":"partial","text"} {"type":"final","text"} {"type":"error","detail"}
    """
    closed = False

    async def send(obj):
        # The client may hang up while a transcription is still running: drop late results quietly.
        nonlocal closed
        if closed:
            return
        try:
            await ws.send_text(json.dumps(obj))
        except Exception:  # noqa: BLE001
            closed = True

    if engine.state != "ready":
        await send({"type": "error", "detail": f"Whisper is not ready ({engine.state})"})
        await ws.close(code=1011)
        return
    session = LiveSession(engine, send, partials=partials)
    await send({"type": "ready"})
    try:
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                closed = True
                session.close()
                return
            if msg.get("bytes"):
                await session.feed(msg["bytes"])
            elif msg.get("text"):
                data = json.loads(msg["text"])
                if data.get("type") == "config":
                    session.configure(data)
                elif data.get("type") == "end":
                    await session.finish()
                    if not closed:
                        closed = True
                        await ws.close(code=1000)
                    return
    except Exception:  # noqa: BLE001
        session.close()
        raise
