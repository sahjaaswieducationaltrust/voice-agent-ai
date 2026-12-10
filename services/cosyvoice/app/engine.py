"""CosyVoice zero-shot cloning adapter (Apache-2.0, FunAudioLLM).

Same voice store layout as the Chatterbox service:
  <DATA_DIR>/voices/<id>/reference.wav   the reference clip (24 kHz, silence trimmed)
  <DATA_DIR>/voices/<id>/meta.json       name, consent, transcript of the clip

CosyVoice needs the exact words spoken in the reference clip (prompt_text), so it
clones from one clip of 3–30 seconds rather than several clips joined together.
"""
from __future__ import annotations

import inspect
import json
import logging
import os
import re
import shutil
import sys
import threading
import time
import uuid
from collections.abc import Iterator
from pathlib import Path

import numpy as np
import torch

from . import audio as A

log = logging.getLogger("cosyvoice.engine")

REF_SR = 24000
MIN_REF_SECONDS = 3.0
MAX_REF_SECONDS = 30.0  # the transcript must match the clip, so it is never cut
VOICE_ID = re.compile(r"^[a-f0-9]{12}$")
V3_PREFIX = "You are a helpful assistant.<|endofprompt|>"


class CosyVoiceEngine:
    def __init__(self, data_dir: Path, repo_dir: Path, model_dir: Path, model_id: str) -> None:
        self.voices_dir = data_dir / "voices"
        self.voices_dir.mkdir(parents=True, exist_ok=True)
        self.repo_dir = repo_dir
        self.model_dir = model_dir
        self.model_id = model_id
        self.state = "not_loaded"
        self.error: str | None = None
        self._model = None
        self._spk_cache = False
        self._cached: set[str] = set()
        self._lock = threading.Lock()  # the model is not thread-safe: one generation at a time
        is_v3 = "cosyvoice3" in (model_id + str(model_dir)).lower()
        self.prefix = os.getenv("COSYVOICE_PROMPT_PREFIX", V3_PREFIX if is_v3 else "")

    @property
    def sample_rate(self) -> int:
        return int(getattr(self._model, "sample_rate", 24000))

    def load(self) -> None:
        self.state = "loading"
        started = time.time()
        try:
            # CosyVoice is not a pip package: it runs from a clone of its repository.
            for p in (self.repo_dir, self.repo_dir / "third_party" / "Matcha-TTS"):
                if str(p) not in sys.path:
                    sys.path.append(str(p))
            if not (self.model_dir / "cosyvoice.yaml").exists() and not any(self.model_dir.glob("cosyvoice*.yaml")):
                from huggingface_hub import snapshot_download

                log.info("Downloading %s to %s", self.model_id, self.model_dir)
                snapshot_download(self.model_id, local_dir=str(self.model_dir))
            from cosyvoice.cli.cosyvoice import AutoModel

            self._model = AutoModel(model_dir=str(self.model_dir))
            # Newer releases can cache a speaker's prompt features by id (saves work per sentence).
            self._spk_cache = hasattr(self._model, "add_zero_shot_spk") and (
                "zero_shot_spk_id" in inspect.signature(self._model.inference_zero_shot).parameters
            )
            self.state = "ready"
            log.info("CosyVoice ready (%s, %d Hz, speaker cache %s) in %.1fs", self.model_dir.name, self.sample_rate, self._spk_cache, time.time() - started)
        except Exception as exc:  # noqa: BLE001
            self.state, self.error = "error", str(exc)
            log.exception("CosyVoice failed to load")

    def _require_ready(self) -> None:
        if self.state != "ready":
            raise RuntimeError(f"CosyVoice is not ready ({self.state}{': ' + self.error if self.error else ''})")

    # ---- voice store ------------------------------------------------------------
    def _dir(self, voice_id: str) -> Path:
        if not VOICE_ID.match(voice_id):
            raise KeyError(voice_id)
        return self.voices_dir / voice_id

    def list(self) -> list[dict]:
        out = []
        for meta in sorted(self.voices_dir.glob("*/meta.json")):
            try:
                out.append(json.loads(meta.read_text(encoding="utf-8")))
            except (OSError, json.JSONDecodeError):
                continue
        return out

    def get(self, voice_id: str) -> dict:
        path = self._dir(voice_id) / "meta.json"
        if not path.exists():
            raise KeyError(voice_id)
        return json.loads(path.read_text(encoding="utf-8"))

    def delete(self, voice_id: str) -> None:
        d = self._dir(voice_id)
        if not d.exists():
            raise KeyError(voice_id)
        self._cached.discard(voice_id)
        shutil.rmtree(d)

    def create(self, name: str, consent_speaker: str, clip: tuple[np.ndarray, int], prompt_text: str, denoised: bool) -> dict:
        self._require_ready()
        audio, sr = clip
        ref = A.trim_silence(A.resample(audio, sr, REF_SR), REF_SR)
        seconds = len(ref) / REF_SR
        if seconds < MIN_REF_SECONDS:
            raise ValueError(f"Need at least {MIN_REF_SECONDS:.0f} seconds of clear speech; got {seconds:.1f} s.")
        if seconds > MAX_REF_SECONDS:
            raise ValueError(f"For CosyVoice the first sample must be under {MAX_REF_SECONDS:.0f} seconds (it is {seconds:.0f} s). Use a shorter clip.")
        voice_id = uuid.uuid4().hex[:12]
        d = self.voices_dir / voice_id
        d.mkdir(parents=True)
        (d / "reference.wav").write_bytes(A.to_wav(A.normalise(ref), REF_SR))
        meta = {
            "id": voice_id,
            "name": name,
            "consent_speaker": consent_speaker,
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "reference_seconds": round(seconds, 1),
            "prompt_text": prompt_text,
            "denoised": denoised,
            "engine": f"cosyvoice-{self.model_dir.name}",
        }
        (d / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
        try:
            with self._lock:
                self._prepare(voice_id, meta)  # checks the clip loads
        except Exception:
            shutil.rmtree(d, ignore_errors=True)
            raise
        return meta

    # ---- synthesis ----------------------------------------------------------------
    def _prepare(self, voice_id: str, meta: dict) -> None:
        if self._spk_cache and voice_id not in self._cached:
            self._model.add_zero_shot_spk(self.prefix + meta["prompt_text"], str(self._dir(voice_id) / "reference.wav"), voice_id)
            self._cached.add(voice_id)

    def chunks(self, voice_id: str, text: str, stream: bool) -> Iterator[np.ndarray]:
        """Float audio chunks at self.sample_rate. With stream=True the first chunk
        arrives before the sentence is finished."""
        self._require_ready()
        meta = self.get(voice_id)
        with self._lock, torch.inference_mode():
            self._prepare(voice_id, meta)
            if self._spk_cache:
                gen = self._model.inference_zero_shot(text, "", "", zero_shot_spk_id=voice_id, stream=stream)
            else:
                ref = str(self._dir(voice_id) / "reference.wav")
                gen = self._model.inference_zero_shot(text, self.prefix + meta["prompt_text"], ref, stream=stream)
            for out in gen:
                yield out["tts_speech"].squeeze(0).float().cpu().numpy()
