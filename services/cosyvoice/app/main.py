"""CosyVoice clone service for Voice Trainer.

Same HTTP API as services/audio (the Chatterbox service), so the web app can use
either engine. Differences: /voices needs prompt_text (what the clip says) and uses
only the first clip; /tts with stream=true sends audio while the sentence is
still being generated (lower time to first audio, on a GPU).

Endpoints
  GET    /health
  GET    /voices
  POST   /voices        multipart: name, consent_speaker, files[] (first is used), prompt_text, denoise (ignored: the app cleans the clip first)
  DELETE /voices/{id}
  POST   /tts           {voice_id, text, format: pcm|wav, sample_rate, stream}

Configuration (environment)
  COSYVOICE_REPO        clone of github.com/FunAudioLLM/CosyVoice (default /opt/CosyVoice)
  COSYVOICE_MODEL       Hugging Face model id (default FunAudioLLM/Fun-CosyVoice3-0.5B-2512)
  COSYVOICE_MODEL_DIR   where the model is kept (default /models/Fun-CosyVoice3-0.5B)
  COSYVOICE_DATA_DIR    voices (default ./data)
  COSYVOICE_TOKEN       bearer token (optional)
"""
from __future__ import annotations

import asyncio
import hmac
import logging
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path

import numpy as np
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from . import audio as A
from .engine import CosyVoiceEngine

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("cosyvoice")

TOKEN = os.getenv("COSYVOICE_TOKEN", "")
MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_MB", "60")) * 1024 * 1024
MAX_TEXT = 600

engine = CosyVoiceEngine(
    data_dir=Path(os.getenv("COSYVOICE_DATA_DIR", "data")).resolve(),
    repo_dir=Path(os.getenv("COSYVOICE_REPO", "/opt/CosyVoice")),
    model_dir=Path(os.getenv("COSYVOICE_MODEL_DIR", "/models/Fun-CosyVoice3-0.5B")),
    model_id=os.getenv("COSYVOICE_MODEL", "FunAudioLLM/Fun-CosyVoice3-0.5B-2512"),
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    threading.Thread(target=engine.load, daemon=True).start()
    yield


app = FastAPI(title="Voice Trainer CosyVoice service", version="1.0.0", lifespan=lifespan)


def auth(authorization: str | None = Header(default=None)) -> None:
    if TOKEN and not hmac.compare_digest((authorization or "").removeprefix("Bearer ").strip(), TOKEN):
        raise HTTPException(status_code=401, detail="Invalid or missing token")


@app.exception_handler(RuntimeError)
async def not_ready(_req, exc: RuntimeError):
    return JSONResponse(status_code=503, content={"detail": str(exc)})


@app.get("/health")
def health():
    import torch

    state = {"state": engine.state, "error": engine.error, "model": engine.model_dir.name}
    status = {"ready": "ok", "error": "error"}.get(engine.state, "loading")
    device = "cuda" if torch.cuda.is_available() else "cpu"
    return {"status": status, "device": device, "services": {"clone": state}, "voices": len(engine.list())}


@app.get("/voices", dependencies=[Depends(auth)])
def list_voices():
    return engine.list()


@app.post("/voices", dependencies=[Depends(auth)])
async def create_voice(
    name: str = Form(..., min_length=1, max_length=80),
    consent_speaker: str = Form(..., min_length=1, max_length=120),
    files: list[UploadFile] = File(...),
    prompt_text: str = Form("", max_length=2000),
    denoise: bool = Form(False),  # noqa: ARG001 - accepted for API parity
):
    if not prompt_text.strip():
        raise HTTPException(status_code=400, detail="CosyVoice needs prompt_text: the words spoken in the clip.")
    data = await files[0].read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File too large")
    try:
        clip = A.decode(data)
    except ValueError as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    try:
        return await asyncio.to_thread(engine.create, name.strip(), consent_speaker.strip(), clip, prompt_text.strip(), False)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/voices/{voice_id}", dependencies=[Depends(auth)])
def delete_voice(voice_id: str):
    try:
        engine.delete(voice_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Voice not found") from exc
    return {"ok": True}


class TTSRequest(BaseModel):
    voice_id: str
    text: str = Field(min_length=1, max_length=MAX_TEXT)
    format: str = Field(default="pcm", pattern="^(pcm|wav)$")
    sample_rate: int = Field(default=24000, ge=8000, le=48000)
    exaggeration: float | None = None  # Chatterbox only; ignored
    stream: bool = False


def _produce(req: TTSRequest, loop: asyncio.AbstractEventLoop, queue: asyncio.Queue, stop: threading.Event) -> None:
    """Runs in its own thread; hands chunks to the event loop. Stops early if the client goes."""
    try:
        for chunk in engine.chunks(req.voice_id, req.text.strip(), req.stream):
            if stop.is_set():
                break
            loop.call_soon_threadsafe(queue.put_nowait, A.resample(chunk, engine.sample_rate, req.sample_rate))
        loop.call_soon_threadsafe(queue.put_nowait, None)
    except Exception as exc:  # noqa: BLE001
        loop.call_soon_threadsafe(queue.put_nowait, exc)


@app.post("/tts", dependencies=[Depends(auth)])
async def tts(req: TTSRequest, request: Request):
    try:
        engine.get(req.voice_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Voice not found") from exc
    engine._require_ready()
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue = asyncio.Queue()
    stop = threading.Event()
    threading.Thread(target=_produce, args=(req, loop, queue, stop), daemon=True).start()

    if req.format == "wav" or not req.stream:
        parts = []
        while (item := await queue.get()) is not None:
            if isinstance(item, Exception):
                raise HTTPException(status_code=500, detail=f"Generation failed: {item}")
            parts.append(item)
        audio = np.concatenate(parts) if parts else np.zeros(0, np.float32)
        if req.format == "wav":
            return Response(A.to_wav(audio, req.sample_rate), media_type="audio/wav")
        return Response(A.to_pcm16(audio), media_type=f"audio/L16; rate={req.sample_rate}; channels=1")

    # Streaming: the first chunk decides whether the request succeeded, so errors before
    # any audio still come back as a proper HTTP error (and the app can fall back).
    first = await queue.get()
    if isinstance(first, Exception):
        raise HTTPException(status_code=500, detail=f"Generation failed: {first}")

    async def body():
        item = first
        try:
            while item is not None:
                if isinstance(item, Exception):
                    log.warning("generation failed mid-stream: %s", item)
                    return
                yield A.to_pcm16(item)
                if await request.is_disconnected():
                    return
                item = await queue.get()
        finally:
            stop.set()

    return StreamingResponse(body(), media_type=f"audio/L16; rate={req.sample_rate}; channels=1")
