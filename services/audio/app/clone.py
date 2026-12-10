"""Zero-shot voice cloning.

The engine is behind a small adapter (`CloneEngine`) so it can be swapped without
changing the HTTP API the web app uses. The first adapter is Resemble AI's
Chatterbox (MIT). Note: Chatterbox was retired by its maintainers in Aug 2026
(no further updates), so treat it as replaceable.

Voices are stored on disk:
  <DATA_DIR>/voices/<id>/reference.wav   cleaned reference clip (24 kHz)
  <DATA_DIR>/voices/<id>/conds-<model>.pt cached speaker conditioning
  <DATA_DIR>/voices/<id>/meta.json        name, consent, timestamps
"""
from __future__ import annotations

import json
import logging
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

import numpy as np
import torch

from . import audio as A

log = logging.getLogger("audio.clone")

REF_SR = 24000
MIN_REF_SECONDS = 6.0  # Turbo needs > 5 s
MAX_REF_SECONDS = 20.0  # the model only conditions on ~10 s; keep a little extra
VOICE_ID = re.compile(r"^[a-f0-9]{12}$")


class CloneEngine:
    """Chatterbox adapter. model: 'turbo' (faster, English) or 'standard' (emotion control)."""

    def __init__(self, data_dir: Path, model: str, device: str) -> None:
        self.voices_dir = data_dir / "voices"
        self.voices_dir.mkdir(parents=True, exist_ok=True)
        self.model_name = model
        self.device = device
        self.state = "not_loaded"
        self.error: str | None = None
        self._tts = None
        self._conds_cls = None
        self._cache: dict[str, object] = {}
        self._lock = threading.Lock()  # one generation at a time per model instance

    @property
    def sample_rate(self) -> int:
        return int(getattr(self._tts, "sr", 24000))

    def load(self) -> None:
        self.state = "loading"
        started = time.time()
        try:
            if self.model_name == "turbo":
                from chatterbox.tts_turbo import ChatterboxTurboTTS, Conditionals

                self._tts = ChatterboxTurboTTS.from_pretrained(device=self.device)
            else:
                from chatterbox.tts import ChatterboxTTS, Conditionals

                self._tts = ChatterboxTTS.from_pretrained(device=self.device)
            self._conds_cls = Conditionals
            self.state = "ready"
            log.info("Chatterbox %s ready on %s in %.1fs", self.model_name, self.device, time.time() - started)
        except Exception as exc:  # noqa: BLE001
            self.state, self.error = "error", str(exc)
            log.exception("Chatterbox failed to load")

    def _require_ready(self) -> None:
        if self.state != "ready":
            raise RuntimeError(f"Voice engine is not ready ({self.state}{': ' + self.error if self.error else ''})")

    # ---- voice store --------------------------------------------------------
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
        self._cache.pop(voice_id, None)
        shutil.rmtree(d)

    def create(self, name: str, consent_speaker: str, clips: list[tuple[np.ndarray, int]], denoised: bool) -> dict:
        """clips: list of (mono float audio, sample_rate), already cleaned if denoised."""
        self._require_ready()
        parts = [A.trim_silence(A.resample(a, sr, REF_SR), REF_SR) for a, sr in clips]
        gap = np.zeros(int(0.25 * REF_SR), dtype=np.float32)
        ref = np.concatenate([p for clip in parts for p in (clip, gap)]) if parts else np.zeros(0, np.float32)
        seconds = len(ref) / REF_SR
        if seconds < MIN_REF_SECONDS:
            raise ValueError(f"Need at least {MIN_REF_SECONDS:.0f} seconds of clear speech; got {seconds:.1f} s after trimming silence.")
        ref = A.normalise(ref[: int(MAX_REF_SECONDS * REF_SR)])

        voice_id = uuid.uuid4().hex[:12]
        d = self.voices_dir / voice_id
        d.mkdir(parents=True)
        ref_path = d / "reference.wav"
        ref_path.write_bytes(A.to_wav(ref, REF_SR))
        try:
            self._conditionals(voice_id)  # validates the clip and warms the cache
        except Exception:
            shutil.rmtree(d, ignore_errors=True)
            raise
        meta = {
            "id": voice_id,
            "name": name,
            "consent_speaker": consent_speaker,
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "reference_seconds": round(min(seconds, MAX_REF_SECONDS), 1),
            "denoised": denoised,
            "engine": f"chatterbox-{self.model_name}",
        }
        (d / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
        return meta

    # ---- synthesis -----------------------------------------------------------
    def _conditionals(self, voice_id: str):
        if voice_id in self._cache:
            return self._cache[voice_id]
        d = self._dir(voice_id)
        cached = d / f"conds-{self.model_name}.pt"
        if cached.exists():
            conds = self._conds_cls.load(cached, map_location="cpu").to(self.device)
        else:
            ref = d / "reference.wav"
            if not ref.exists():
                raise KeyError(voice_id)
            with self._lock:
                self._tts.prepare_conditionals(str(ref))
                conds = self._tts.conds
            conds.save(cached)
        self._cache[voice_id] = conds
        return conds

    def synthesize(self, voice_id: str, text: str, exaggeration: float | None = None) -> tuple[np.ndarray, int]:
        self._require_ready()
        conds = self._conditionals(voice_id)
        kwargs = {}
        if self.model_name != "turbo" and exaggeration is not None:
            kwargs["exaggeration"] = float(exaggeration)
        with self._lock, torch.inference_mode():
            self._tts.conds = conds
            wav = self._tts.generate(text, **kwargs)
        return wav.squeeze(0).cpu().numpy(), self.sample_rate
