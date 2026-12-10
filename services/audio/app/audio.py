"""Audio helpers: decoding uploads, resampling, trimming and encoding."""
from __future__ import annotations

import io

import numpy as np
import soundfile as sf
import torch
import torchaudio.functional as AF


def decode(data: bytes) -> tuple[np.ndarray, int]:
    """Decode WAV/FLAC/OGG/MP3 bytes to mono float32 in [-1, 1]."""
    try:
        audio, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    except Exception as exc:  # noqa: BLE001 - surface a clean message to the client
        raise ValueError(
            "Unsupported or corrupt audio. Send WAV, FLAC, OGG or MP3 (the web app converts other formats to WAV)."
        ) from exc
    return audio.mean(axis=1), int(sr)


def resample(audio: np.ndarray, sr: int, target: int) -> np.ndarray:
    if sr == target:
        return audio
    t = torch.from_numpy(np.ascontiguousarray(audio)).unsqueeze(0)
    return AF.resample(t, sr, target).squeeze(0).numpy()


def trim_silence(audio: np.ndarray, sr: int, threshold_db: float = -40.0, frame_ms: int = 20) -> np.ndarray:
    """Trim leading/trailing frames quieter than threshold_db relative to the peak."""
    if audio.size == 0:
        return audio
    frame = max(1, int(sr * frame_ms / 1000))
    n = len(audio) // frame
    if n == 0:
        return audio
    frames = audio[: n * frame].reshape(n, frame)
    energy = 20 * np.log10(np.sqrt((frames**2).mean(axis=1)) + 1e-9)
    loud = np.where(energy > energy.max() + threshold_db)[0]
    if loud.size == 0:
        return audio
    return audio[loud[0] * frame : (loud[-1] + 1) * frame]


def normalise(audio: np.ndarray, peak: float = 0.95) -> np.ndarray:
    m = float(np.abs(audio).max()) if audio.size else 0.0
    return audio * (peak / m) if m > 0 else audio


def to_pcm16(audio: np.ndarray) -> bytes:
    return (np.clip(audio, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def to_wav(audio: np.ndarray, sr: int) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, np.clip(audio, -1.0, 1.0), sr, format="WAV", subtype="PCM_16")
    return buf.getvalue()
