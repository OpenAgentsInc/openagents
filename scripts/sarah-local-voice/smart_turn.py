#!/usr/bin/env python3
"""
Local Pipecat Smart Turn v3.2 ONNX semantic end-of-utterance detector.

Uses Whisper Tiny 80-mel log-spectrogram features over the last 8.0 seconds of
16kHz mono audio (left-padded with silence so the trailing edge sits at frame 799)
and runs smart-turn-v3.2-cpu.onnx (int8, ~12ms on Apple Silicon).
"""

from __future__ import annotations

import io
import time
from pathlib import Path
from typing import Any, Dict, Tuple

import numpy as np
import onnxruntime as ort
import soundfile as sf
from scipy.signal import resample_poly
from transformers import WhisperFeatureExtractor

DEFAULT_SMART_TURN_MODEL = (
    Path.home() / ".openagents" / "models" / "smart-turn-v3" / "smart-turn-v3.2-cpu.onnx"
)
TARGET_SAMPLE_RATE = 16_000
WINDOW_SECONDS = 8
MAX_SAMPLES = TARGET_SAMPLE_RATE * WINDOW_SECONDS


def truncate_or_left_pad_16k(audio: np.ndarray, sample_rate: int) -> np.ndarray:
    """Convert audio to 16kHz mono float32 and keep the last 8s (left-padded with zeros)."""
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1)
    audio = np.asarray(audio, dtype=np.float32)

    if sample_rate != TARGET_SAMPLE_RATE and len(audio) > 0:
        from math import gcd

        g = gcd(int(sample_rate), TARGET_SAMPLE_RATE)
        audio = resample_poly(audio, TARGET_SAMPLE_RATE // g, int(sample_rate) // g).astype(np.float32)

    if len(audio) > MAX_SAMPLES:
        audio = audio[-MAX_SAMPLES:]
    elif len(audio) < MAX_SAMPLES:
        pad = np.zeros(MAX_SAMPLES - len(audio), dtype=np.float32)
        audio = np.concatenate([pad, audio])

    return audio


class SmartTurnDetector:
    def __init__(self, model_path: Path = DEFAULT_SMART_TURN_MODEL, threshold: float = 0.5) -> None:
        self.model_path = Path(model_path)
        self.threshold = float(threshold)
        self.feature_extractor = WhisperFeatureExtractor(
            feature_size=80,
            sampling_rate=TARGET_SAMPLE_RATE,
            hop_length=160,
            chunk_length=WINDOW_SECONDS,
            n_fft=400,
        )
        opts = ort.SessionOptions()
        opts.inter_op_num_threads = 1
        opts.intra_op_num_threads = 2
        self.session = ort.InferenceSession(
            str(self.model_path),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        self.input_name = self.session.get_inputs()[0].name
        self.output_name = self.session.get_outputs()[0].name

    def predict_array(self, audio: np.ndarray, sample_rate: int) -> Dict[str, Any]:
        t0 = time.perf_counter()
        pcm = truncate_or_left_pad_16k(audio, sample_rate)
        feats = self.feature_extractor(
            pcm,
            sampling_rate=TARGET_SAMPLE_RATE,
            return_tensors="np",
            padding="max_length",
            max_length=MAX_SAMPLES,
            truncation=True,
            do_normalize=True,
        )
        input_features = np.asarray(feats["input_features"], dtype=np.float32)
        raw_out = self.session.run([self.output_name], {self.input_name: input_features})[0]
        logit = float(np.squeeze(raw_out))
        # Smart Turn v3 ONNX outputs a post-sigmoid probability in [0, 1] or raw logit;
        # clamp/convert safely: if outside [0, 1], apply sigmoid.
        if 0.0 <= logit <= 1.0:
            prob = logit
        else:
            prob = float(1.0 / (1.0 + np.exp(-np.clip(logit, -40.0, 40.0))))
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "complete": bool(prob >= self.threshold),
            "probability": round(prob, 4),
            "threshold": self.threshold,
            "latency_ms": latency_ms,
            "model": self.model_path.name,
        }

    def predict_wav_bytes(self, wav_bytes: bytes) -> Dict[str, Any]:
        audio, sr = sf.read(io.BytesIO(wav_bytes), dtype="float32")
        return self.predict_array(audio, int(sr))

    def predict_wav_file(self, wav_path: Path) -> Dict[str, Any]:
        audio, sr = sf.read(str(wav_path), dtype="float32")
        return self.predict_array(audio, int(sr))


if __name__ == "__main__":
    import json
    import sys

    det = SmartTurnDetector()
    if len(sys.argv) > 1:
        res = det.predict_wav_file(Path(sys.argv[1]))
    else:
        # Quick smoke on silence
        res = det.predict_array(np.zeros(TARGET_SAMPLE_RATE, dtype=np.float32), TARGET_SAMPLE_RATE)
    print(json.dumps(res, indent=2))
