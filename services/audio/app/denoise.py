"""Noise removal with DeepFilterNet 3 (MIT / Apache-2.0). Runs fine on CPU."""
from __future__ import annotations

import logging
import threading

import numpy as np
import torch

from . import audio as A

log = logging.getLogger("audio.denoise")


class Denoiser:
    def __init__(self) -> None:
        self.state = "not_loaded"
        self.error: str | None = None
        self._model = None
        self._df_state = None
        self._lock = threading.Lock()

    @property
    def sample_rate(self) -> int:
        return int(self._df_state.sr()) if self._df_state else 48000

    def load(self) -> None:
        self.state = "loading"
        try:
            from df.enhance import init_df  # imported lazily: heavy

            self._model, self._df_state, _ = init_df(log_level="WARNING", log_file=None)
            self.state = "ready"
            log.info("DeepFilterNet ready (sr=%s)", self.sample_rate)
        except Exception as exc:  # noqa: BLE001
            self.state, self.error = "error", str(exc)
            log.exception("DeepFilterNet failed to load")

    def enhance(self, audio: np.ndarray, sr: int, attenuation_db: float | None = None) -> tuple[np.ndarray, int]:
        """Return (clean_audio, sample_rate). Output is at DeepFilterNet's rate (48 kHz)."""
        if self.state != "ready":
            raise RuntimeError(f"Noise removal is not ready ({self.state}{': ' + self.error if self.error else ''})")
        from df.enhance import enhance

        x = A.resample(audio, sr, self.sample_rate)
        t = torch.from_numpy(np.ascontiguousarray(x)).unsqueeze(0)
        with self._lock, torch.inference_mode():
            y = enhance(self._model, self._df_state, t, atten_lim_db=attenuation_db)
        return y.squeeze(0).cpu().numpy(), self.sample_rate
