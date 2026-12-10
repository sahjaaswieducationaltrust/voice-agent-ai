"""Self-hosted audio service for Voice Trainer.

Endpoints
  GET    /health                 liveness + model status
  GET    /voices                 list cloned voices
  POST   /voices                 clone a voice (multipart: name, consent_speaker, files[], denoise, prompt_text)
  DELETE /voices/{id}
  POST   /tts                    {voice_id, text, format: pcm|wav, sample_rate, exaggeration, stream}
  POST   /denoise                multipart file -> cleaned WAV
  POST   /stt                    multipart file (+ hotwords) -> {text, segments, duration}   (Whisper)
  WS     /stt/stream             live Whisper STT with VAD (see app/stt.py for the protocol)

Configuration (environment)
  AUDIO_DATA_DIR   where voices are stored (default ./data)
  AUDIO_DEVICE     cuda | cpu | auto (default auto)
  CLONE_MODEL      turbo | standard (default turbo)
  AUDIO_SERVICE_TOKEN  if set, requests must send "Authorization: Bearer <token>"
  ENABLE_CLONE / ENABLE_DENOISE / ENABLE_WHISPER   set to 0 to skip loading a model
  WHISPER_MODEL    faster-whisper model (default large-v3-turbo; large-v3 for best accuracy)
  WHISPER_WORKERS  parallel transcriptions (default 1; raise on GPU)
  WHISPER_THREADS  CPU threads for Whisper (default: half the logical cores)
  WHISPER_PARTIALS live partial results, 1/0 (default: on with CUDA, off on CPU)
"""
from __future__ import annotations

import asyncio
import hmac
import logging
import time
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path

import torch
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile, WebSocket
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from . import audio as A
from .clone import CloneEngine
from .denoise import Denoiser
from .stt import WhisperEngine, serve_stream

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("audio")

DATA_DIR = Path(os.getenv("AUDIO_DATA_DIR", "data")).resolve()
DEVICE = os.getenv("AUDIO_DEVICE", "auto")
if DEVICE == "auto":
    DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
CLONE_MODEL = os.getenv("CLONE_MODEL", "turbo")
TOKEN = os.getenv("AUDIO_SERVICE_TOKEN", "")
ENABLE_CLONE = os.getenv("ENABLE_CLONE", "1") != "0"
ENABLE_DENOISE = os.getenv("ENABLE_DENOISE", "1") != "0"
ENABLE_WHISPER = os.getenv("ENABLE_WHISPER", "1") != "0"
WHISPER_PARTIALS = os.getenv("WHISPER_PARTIALS", "1" if DEVICE == "cuda" else "0") == "1"
MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_MB", "60")) * 1024 * 1024
MAX_TEXT = 600

clone = CloneEngine(DATA_DIR, CLONE_MODEL, DEVICE)
denoiser = Denoiser()
whisper = WhisperEngine(os.getenv("WHISPER_MODEL", "large-v3-turbo"), DEVICE, workers=int(os.getenv("WHISPER_WORKERS", "1")), threads=int(os.getenv("WHISPER_THREADS", "0")))


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Load models in the background so /health answers straight away and
    # orchestrators can tell "starting" from "broken".
    def load():
        if ENABLE_DENOISE:
            denoiser.load()
        if ENABLE_WHISPER:
            whisper.load()
        if ENABLE_CLONE:
            clone.load()

    threading.Thread(target=load, daemon=True).start()
    yield


app = FastAPI(title="Voice Trainer audio service", version="1.0.0", lifespan=lifespan)


def token_ok(authorization: str | None) -> bool:
    if not TOKEN:
        return True
    given = (authorization or "").removeprefix("Bearer ").strip()
    return hmac.compare_digest(given, TOKEN)


def auth(authorization: str | None = Header(default=None)) -> None:
    if not token_ok(authorization):
        raise HTTPException(status_code=401, detail="Invalid or missing token")


async def read_limited(upload: UploadFile) -> bytes:
    data = await upload.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File too large")
    return data


@app.exception_handler(RuntimeError)
async def not_ready(_req, exc: RuntimeError):
    return JSONResponse(status_code=503, content={"detail": str(exc)})


@app.get("/health")
def health():
    states = {}
    if ENABLE_CLONE:
        states["clone"] = {"state": clone.state, "error": clone.error, "model": f"chatterbox-{CLONE_MODEL}"}
    if ENABLE_DENOISE:
        states["denoise"] = {"state": denoiser.state, "error": denoiser.error, "model": "DeepFilterNet3"}
    if ENABLE_WHISPER:
        states["whisper"] = {"state": whisper.state, "error": whisper.error, "model": whisper.model_name}
    overall = "ok" if all(s["state"] == "ready" for s in states.values()) else (
        "error" if any(s["state"] == "error" for s in states.values()) else "loading"
    )
    return {"status": overall, "device": DEVICE, "services": states, "voices": len(clone.list()) if ENABLE_CLONE else 0}


# ---- voices --------------------------------------------------------------------
@app.get("/voices", dependencies=[Depends(auth)])
def list_voices():
    return clone.list()


@app.post("/voices", dependencies=[Depends(auth)])
async def create_voice(
    name: str = Form(..., min_length=1, max_length=80),
    consent_speaker: str = Form(..., min_length=1, max_length=120),
    denoise: bool = Form(True),
    files: list[UploadFile] = File(...),
    prompt_text: str | None = Form(None),  # used by CosyVoice; Chatterbox doesn't need it
):
    if not 1 <= len(files) <= 5:
        raise HTTPException(status_code=400, detail="Upload between 1 and 5 audio clips.")
    clips = []
    for f in files:
        try:
            audio, sr = A.decode(await read_limited(f))
        except ValueError as exc:
            raise HTTPException(status_code=415, detail=f"{f.filename}: {exc}") from exc
        if denoise and denoiser.state == "ready":
            audio, sr = denoiser.enhance(audio, sr)
        clips.append((audio, sr))
    try:
        return clone.create(name.strip(), consent_speaker.strip(), clips, denoised=denoise and denoiser.state == "ready")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/voices/{voice_id}", dependencies=[Depends(auth)])
def delete_voice(voice_id: str):
    try:
        clone.delete(voice_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Voice not found") from exc
    return {"ok": True}


# ---- speech --------------------------------------------------------------------
class TTSRequest(BaseModel):
    voice_id: str
    text: str = Field(min_length=1, max_length=MAX_TEXT)
    format: str = Field(default="pcm", pattern="^(pcm|wav)$")
    sample_rate: int = Field(default=24000, ge=8000, le=48000)
    exaggeration: float | None = Field(default=None, ge=0.0, le=2.0)
    # Same API as the CosyVoice service. Chatterbox can't stream, so the whole
    # sentence is sent as one chunk either way.
    stream: bool = False


@app.post("/tts", dependencies=[Depends(auth)])
def tts(req: TTSRequest):
    # Sync endpoint: FastAPI runs it in a worker thread, so generation doesn't block the event loop.
    try:
        audio, sr = clone.synthesize(req.voice_id, req.text.strip(), req.exaggeration)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Voice not found") from exc
    audio = A.resample(audio, sr, req.sample_rate)
    if req.format == "wav":
        return Response(A.to_wav(audio, req.sample_rate), media_type="audio/wav")
    return Response(A.to_pcm16(audio), media_type=f"audio/L16; rate={req.sample_rate}; channels=1")


@app.post("/denoise", dependencies=[Depends(auth)])
async def denoise_file(file: UploadFile = File(...), sample_rate: int = Form(48000)):
    try:
        audio, sr = A.decode(await read_limited(file))
    except ValueError as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    clean, out_sr = denoiser.enhance(audio, sr)
    clean = A.resample(clean, out_sr, sample_rate)
    return Response(A.to_wav(clean, sample_rate), media_type="audio/wav")


# ---- speech-to-text (Whisper) ------------------------------------------------------
@app.post("/stt", dependencies=[Depends(auth)])
async def stt_file(file: UploadFile = File(...), hotwords: str | None = Form(None), language: str = Form("en")):
    try:
        audio, sr = A.decode(await read_limited(file))
    except ValueError as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    audio = A.resample(audio, sr, 16000)
    started = time.time()
    # Whole recordings may contain long silences: let Whisper's own VAD skip them.
    out = await asyncio.to_thread(whisper.transcribe, audio, language=language.split("-")[0], hotwords=hotwords, vad_filter=True)
    return {**out, "duration": round(len(audio) / 16000, 2), "ms": int((time.time() - started) * 1000)}


@app.websocket("/stt/stream")
async def stt_stream(ws: WebSocket):
    if not token_ok(ws.headers.get("authorization")):
        await ws.close(code=4401)
        return
    await ws.accept()
    await serve_stream(ws, whisper, WHISPER_PARTIALS)
