#!/usr/bin/env python3
"""
Sarah 100% Local Apple Silicon Voice Runtime (issue #14635)
$0.00 / zero cloud dependencies:
  - STT:      Psionic Parakeet TDT 0.6B v3 (native Apple Metal binary: ~/.openagents/bin/psionic-parakeet --gpu)
  - Turn EOU: Pipecat Smart Turn v3.2 ONNX (Whisper Tiny semantic end-of-utterance, ~12ms)
  - Brain:    Qwen3-4B-4bit MLX on Metal GPU + live residual-stream Persona Vector steering
              (wit, conciseness, anti_sycophancy, warmth; zero-reload h_l <- h_l + sum c_tau v_{tau,l})
  - Voice:    Sesame CSM-1B + Kyutai Mimi 24kHz neural audio codec on Metal GPU

Tooling / local workbench runtime only (never shipped in Web/Desktop bundles).
Run via:
  ~/.openagents/venvs/sarah-local-voice/bin/python scripts/sarah-local-voice/local_voice_server.py
"""

from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import mlx.core as mx
import numpy as np
import soundfile as sf
import uvicorn
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from mlx_audio.tts.utils import load_model as load_tts_model
from mlx_lm import load as load_llm
from pydantic import BaseModel, Field

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from persona_vectors import (
    DEFAULT_MODEL_DIR,
    DEFAULT_VECTORS_FILE,
    TRAIT_NAMES,
    PersonaVectorSteerer,
    extract_all_persona_vectors,
    run_steered_reply,
)
from smart_turn import DEFAULT_SMART_TURN_MODEL, SmartTurnDetector

PARAKEET_BIN = Path.home() / ".openagents" / "bin" / "psionic-parakeet"
PARAKEET_MODEL_DIR = (
    Path.home() / ".openagents" / "models" / "parakeet" / "parakeet-tdt-0.6b-v3-541d1f99"
)
CSM_MODEL_DIR = Path.home() / ".openagents" / "models" / "csm-1b"
SOUL_MD_PATH = SCRIPT_DIR.parent.parent / "docs" / "sarah" / "SOUL.md"

CSM_REF_PROMPTS = {
    "conversational_a": (
        "like revising for an exam I'd have to try and like keep up the momentum because I'd "
        "start really early I'd be like okay I'm gonna start revising now and then like "
        "you're revising for ages and then I just like start losing steam I didn't do that "
        "for the exam we had recently to be fair that was a more of a last minute scenario "
        "but like yeah I'm trying to like yeah I noticed this yesterday that like Mondays I "
        "sort of start the day with this not like a panic but like a"
    ),
    "conversational_b": (
        "like a super Mario level. Like it's very like high detail. And like, once you get "
        "into the park, it just like, everything looks like a computer game and they have all "
        "these, like, you know, if, if there's like a, you know, like in a Mario game, they "
        "will have like a question block. And if you like, you know, punch it, a coin will "
        "come out. So like everyone, when they come into the park, they get like this little "
        "bracelet and then you can go punching question blocks around."
    ),
}


def load_sarah_soul_prompt() -> str:
    if SOUL_MD_PATH.exists():
        raw = SOUL_MD_PATH.read_text(encoding="utf-8").strip()
        return (
            raw
            + "\n\nCRITICAL FOR LIVE SPOKEN VOICE: Answer in 1 to 2 crisp spoken sentences "
            "(under 28 words unless asked to explain). Plain speech only — no markdown, no bullets, no emojis."
        )
    return (
        "You are Sarah, OpenAgents' sharp, grounded, quick-witted senior-engineer voice collaborator. "
        "Speak in 1 to 2 short natural sentences with contractions, zero markdown, zero corporate filler."
    )


class LocalVoiceRuntime:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.started_at = time.time()
        self.system_prompt = load_sarah_soul_prompt()
        self.history: List[Dict[str, str]] = []
        self.default_voice = "conversational_a"

        # 1. Smart Turn v3.2 ONNX
        t0 = time.time()
        self.smart_turn = SmartTurnDetector(DEFAULT_SMART_TURN_MODEL)
        self.smart_turn_load_sec = round(time.time() - t0, 2)

        # 2. Ensure persona vectors exist, then load Qwen3-4B + attach live residual-stream steerer
        if not DEFAULT_VECTORS_FILE.exists():
            extract_all_persona_vectors(DEFAULT_MODEL_DIR, DEFAULT_VECTORS_FILE)

        t1 = time.time()
        self.llm, self.tokenizer = load_llm(str(DEFAULT_MODEL_DIR))
        self.steerer = PersonaVectorSteerer(self.llm, DEFAULT_VECTORS_FILE, scale_gain=0.38)
        # Default Sarah co-founder stance in residual stream
        self.steerer.set_weights(
            {
                "wit": 0.45,
                "conciseness": 0.55,
                "anti_sycophancy": 0.60,
                "warmth": 0.35,
            }
        )
        self.llm_load_sec = round(time.time() - t1, 2)

        # 3. Load Sesame CSM-1B + Kyutai Mimi 24kHz neural voice codec
        t2 = time.time()
        self.tts = load_tts_model(str(CSM_MODEL_DIR))
        self.tts_sample_rate = int(getattr(self.tts, "sample_rate", 24_000))
        self.tts_load_sec = round(time.time() - t2, 2)

        print(
            f"[sarah-local-voice] Ready on {mx.default_device()} | "
            f"smart_turn={self.smart_turn_load_sec}s llm={self.llm_load_sec}s csm1b={self.tts_load_sec}s",
            flush=True,
        )

    def transcribe_wav_bytes(self, wav_bytes: bytes) -> Dict[str, Any]:
        if not PARAKEET_BIN.exists():
            raise RuntimeError(f"Psionic Parakeet binary not found at {PARAKEET_BIN}")
        t0 = time.perf_counter()
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            tf.write(wav_bytes)
            tmp_path = Path(tf.name)
        try:
            proc = subprocess.run(
                [
                    str(PARAKEET_BIN),
                    "transcribe",
                    str(PARAKEET_MODEL_DIR),
                    str(tmp_path),
                    "--gpu",
                    "--json",
                ],
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
            if proc.returncode != 0:
                raise RuntimeError(
                    f"psionic-parakeet failed ({proc.returncode}): {proc.stderr.strip() or proc.stdout.strip()}"
                )
            payload = json.loads(proc.stdout)
            return {
                "text": str(payload.get("text", "")).strip(),
                "backend": payload.get("backend", "metal"),
                "device": payload.get("device", "apple-metal"),
                "model": payload.get("model", "nvidia/parakeet-tdt-0.6b-v3"),
                "latency_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            }
        finally:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass

    def chat(
        self,
        user_text: str,
        weights: Optional[Dict[str, float]] = None,
        system_prompt: Optional[str] = None,
        max_tokens: int = 96,
        temperature: float = 0.4,
        append_history: bool = True,
    ) -> Dict[str, Any]:
        with self._lock:
            active_weights = (
                self.steerer.set_weights(weights) if weights else dict(self.steerer.weights)
            )
            prompt_to_use = system_prompt.strip() if system_prompt and system_prompt.strip() else self.system_prompt
            reply, latency_ms = run_steered_reply(
                self.llm,
                self.tokenizer,
                self.steerer,
                user_text=user_text,
                weights=active_weights,
                system_prompt=prompt_to_use,
                history=self.history if append_history else None,
                max_tokens=max_tokens,
                temp=temperature,
            )
            if append_history:
                self.history.append({"role": "user", "content": user_text})
                self.history.append({"role": "assistant", "content": reply})
                if len(self.history) > 24:
                    self.history = self.history[-24:]
            return {
                "reply": reply,
                "latency_ms": latency_ms,
                "steering": active_weights,
                "model": "qwen3-4b-4bit-mlx",
            }

    def synthesize_wav(
        self,
        text: str,
        voice: str = "conversational_a",
        max_audio_length_ms: float = 15_000.0,
    ) -> Dict[str, Any]:
        clean = text.strip()
        if not clean:
            raise ValueError("Empty text for synthesis")
        voice_key = voice if voice in CSM_REF_PROMPTS else self.default_voice
        ref_wav = str(CSM_MODEL_DIR / "prompts" / f"{voice_key}.wav")
        ref_text = CSM_REF_PROMPTS[voice_key]

        with self._lock:
            t0 = time.perf_counter()
            chunks: List[np.ndarray] = []
            for res in self.tts.generate(
                text=clean,
                ref_audio=ref_wav,
                ref_text=ref_text,
                speaker=0,
                max_audio_length_ms=max_audio_length_ms,
            ):
                chunks.append(np.array(res.audio, dtype=np.float32))
            audio = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
            latency_ms = round((time.perf_counter() - t0) * 1000.0, 1)

        buf = io.BytesIO()
        sf.write(buf, audio, self.tts_sample_rate, format="WAV", subtype="PCM_16")
        wav_bytes = buf.getvalue()
        dur_sec = round(len(audio) / float(self.tts_sample_rate), 3) if len(audio) else 0.0
        rms = round(float(np.sqrt(np.mean(audio ** 2))), 5) if len(audio) else 0.0
        rtf = round((latency_ms / 1000.0) / max(dur_sec, 1e-3), 3) if dur_sec > 0 else 0.0
        return {
            "wav_bytes": wav_bytes,
            "sample_rate": self.tts_sample_rate,
            "duration_sec": dur_sec,
            "rms": rms,
            "latency_ms": latency_ms,
            "rtf": rtf,
            "voice": voice_key,
            "model": "sesame-csm-1b+kyutai-mimi-24khz",
        }


# --- FastAPI App ---

app = FastAPI(title="Sarah Local Metal Voice Runtime", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

_runtime: Optional[LocalVoiceRuntime] = None


def get_runtime() -> LocalVoiceRuntime:
    global _runtime
    if _runtime is None:
        _runtime = LocalVoiceRuntime()
    return _runtime


class SteeringPayload(BaseModel):
    wit: Optional[float] = Field(default=None, ge=-2.5, le=2.5)
    conciseness: Optional[float] = Field(default=None, ge=-2.5, le=2.5)
    anti_sycophancy: Optional[float] = Field(default=None, ge=-2.5, le=2.5)
    warmth: Optional[float] = Field(default=None, ge=-2.5, le=2.5)


class ChatRequest(BaseModel):
    text: str
    steering: Optional[SteeringPayload] = None
    system_prompt: Optional[str] = None
    max_tokens: int = 96
    temperature: float = 0.4
    append_history: bool = True


class SpeakRequest(BaseModel):
    text: str
    voice: str = "conversational_a"
    max_audio_length_ms: float = 15_000.0


class VoiceTurnRequest(BaseModel):
    text: Optional[str] = None
    audio_wav_base64: Optional[str] = None
    steering: Optional[SteeringPayload] = None
    system_prompt: Optional[str] = None
    voice: str = "conversational_a"
    max_tokens: int = 96
    temperature: float = 0.4
    synthesize: bool = True


@app.on_event("startup")
def _startup() -> None:
    get_runtime()


@app.get("/health")
def health() -> Dict[str, Any]:
    rt = get_runtime()
    return {
        "ok": True,
        "cost_usd": 0.0,
        "local_only": True,
        "device": str(mx.default_device()),
        "parakeet_ready": PARAKEET_BIN.exists() and PARAKEET_MODEL_DIR.exists(),
        "smart_turn_model": DEFAULT_SMART_TURN_MODEL.name,
        "llm_model": "mlx-community/Qwen3-4B-4bit",
        "tts_model": "mlx-community/csm-1b + kyutai/mimi",
        "tts_sample_rate": rt.tts_sample_rate,
        "steering": rt.steerer.get_status(),
        "history_turns": len(rt.history) // 2,
        "uptime_sec": round(time.time() - rt.started_at, 1),
    }


@app.get("/v1/steering")
def get_steering() -> Dict[str, Any]:
    rt = get_runtime()
    return {"ok": True, **rt.steerer.get_status()}


@app.post("/v1/steering")
def set_steering(payload: SteeringPayload) -> Dict[str, Any]:
    rt = get_runtime()
    updates = {k: v for k, v in payload.model_dump().items() if v is not None}
    with rt._lock:
        weights = rt.steerer.set_weights(updates)
    return {"ok": True, "weights": weights, "target_layers": rt.steerer.target_layers}


@app.post("/v1/reset")
def reset_history() -> Dict[str, Any]:
    rt = get_runtime()
    with rt._lock:
        rt.history.clear()
    return {"ok": True, "history_turns": 0}


@app.post("/v1/smart-turn")
async def smart_turn_endpoint(file: UploadFile = File(...)) -> Dict[str, Any]:
    rt = get_runtime()
    wav_bytes = await file.read()
    res = rt.smart_turn.predict_wav_bytes(wav_bytes)
    return {"ok": True, **res}


@app.post("/v1/transcribe")
async def transcribe_endpoint(file: UploadFile = File(...)) -> Dict[str, Any]:
    rt = get_runtime()
    wav_bytes = await file.read()
    stt = rt.transcribe_wav_bytes(wav_bytes)
    st = rt.smart_turn.predict_wav_bytes(wav_bytes)
    return {"ok": True, "stt": stt, "smart_turn": st}


@app.post("/v1/chat")
def chat_endpoint(req: ChatRequest) -> Dict[str, Any]:
    rt = get_runtime()
    weights = (
        {k: v for k, v in req.steering.model_dump().items() if v is not None}
        if req.steering
        else None
    )
    res = rt.chat(
        user_text=req.text,
        weights=weights,
        system_prompt=req.system_prompt,
        max_tokens=req.max_tokens,
        temperature=req.temperature,
        append_history=req.append_history,
    )
    return {"ok": True, **res}


@app.post("/v1/speak")
def speak_endpoint(req: SpeakRequest) -> Response:
    rt = get_runtime()
    res = rt.synthesize_wav(req.text, voice=req.voice, max_audio_length_ms=req.max_audio_length_ms)
    return Response(
        content=res["wav_bytes"],
        media_type="audio/wav",
        headers={
            "X-Sarah-Latency-Ms": str(res["latency_ms"]),
            "X-Sarah-Duration-Sec": str(res["duration_sec"]),
            "X-Sarah-RTF": str(res["rtf"]),
            "X-Sarah-RMS": str(res["rms"]),
        },
    )


@app.post("/v1/voice-turn")
def voice_turn_endpoint(req: VoiceTurnRequest) -> Dict[str, Any]:
    rt = get_runtime()
    t_total = time.perf_counter()

    smart_turn_res: Optional[Dict[str, Any]] = None
    stt_res: Optional[Dict[str, Any]] = None
    user_text = (req.text or "").strip()

    if req.audio_wav_base64:
        wav_in = base64.b64decode(req.audio_wav_base64)
        smart_turn_res = rt.smart_turn.predict_wav_bytes(wav_in)
        stt_res = rt.transcribe_wav_bytes(wav_in)
        if not user_text:
            user_text = stt_res["text"]

    if not user_text:
        raise HTTPException(status_code=400, detail="Provide text or audible audio_wav_base64.")

    weights = (
        {k: v for k, v in req.steering.model_dump().items() if v is not None}
        if req.steering
        else None
    )
    chat_res = rt.chat(
        user_text=user_text,
        weights=weights,
        system_prompt=req.system_prompt,
        max_tokens=req.max_tokens,
        temperature=req.temperature,
        append_history=True,
    )

    tts_meta: Optional[Dict[str, Any]] = None
    audio_b64: Optional[str] = None
    if req.synthesize and chat_res["reply"]:
        tts_res = rt.synthesize_wav(chat_res["reply"], voice=req.voice)
        audio_b64 = base64.b64encode(tts_res["wav_bytes"]).decode("ascii")
        tts_meta = {k: v for k, v in tts_res.items() if k != "wav_bytes"}

    return {
        "ok": True,
        "cost_usd": 0.0,
        "user_text": user_text,
        "reply": chat_res["reply"],
        "steering": chat_res["steering"],
        "smart_turn": smart_turn_res,
        "stt": stt_res,
        "llm": {"model": chat_res["model"], "latency_ms": chat_res["latency_ms"]},
        "tts": tts_meta,
        "audio_wav_base64": audio_b64,
        "total_latency_ms": round((time.perf_counter() - t_total) * 1000.0, 1),
    }


def main() -> None:
    host = os.environ.get("SARAH_LOCAL_VOICE_HOST", "127.0.0.1")
    port = int(os.environ.get("SARAH_LOCAL_VOICE_PORT", "8795"))
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
