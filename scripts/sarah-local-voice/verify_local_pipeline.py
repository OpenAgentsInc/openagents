#!/usr/bin/env python3
"""
End-to-end verification harness for Sarah's 100% local Metal voice runtime (issue #14635).
Exercises the live HTTP server at http://127.0.0.1:8795 across:
  1. /health (all local models loaded, $0.00 cost)
  2. /v1/smart-turn (complete vs mid-phrase semantic end-of-utterance separation)
  3. /v1/chat + /v1/steering (live residual-stream persona vector shift at zero reload)
  4. /v1/voice-turn (real spoken WAV -> Smart Turn -> Psionic Parakeet GPU STT ->
     Steered Qwen3-4B -> Sesame CSM-1B + Mimi 24kHz WAV -> Parakeet round-trip intelligibility)
"""

from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict

import numpy as np
import soundfile as sf

BASE_URL = os.environ.get("SARAH_LOCAL_VOICE_URL", "http://127.0.0.1:8795")
PARAKEET_BIN = Path.home() / ".openagents" / "bin" / "psionic-parakeet"
PARAKEET_MODEL = (
    Path.home() / ".openagents" / "models" / "parakeet" / "parakeet-tdt-0.6b-v3-541d1f99"
)


def http_json(method: str, path: str, body: Dict[str, Any] | None = None, timeout: float = 90.0) -> Dict[str, Any]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        f"{BASE_URL}{path}",
        data=data,
        method=method,
        headers={"content-type": "application/json"} if data is not None else {},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def wait_for_health(deadline_sec: float = 90.0) -> Dict[str, Any]:
    start = time.time()
    last_err = None
    while time.time() - start < deadline_sec:
        try:
            h = http_json("GET", "/health", timeout=5.0)
            if h.get("ok"):
                return h
        except Exception as exc:
            last_err = str(exc)
        time.sleep(1.0)
    raise RuntimeError(f"Server did not become healthy within {deadline_sec}s: {last_err}")


def main() -> None:
    receipt: Dict[str, Any] = {"base_url": BASE_URL}
    health = wait_for_health()
    assert health["cost_usd"] == 0.0
    assert health["parakeet_ready"] is True
    receipt["health"] = {
        "device": health["device"],
        "llm_model": health["llm_model"],
        "tts_model": health["tts_model"],
        "smart_turn_model": health["smart_turn_model"],
        "target_layers": health["steering"]["target_layers"],
    }

    # 1. Generate a real 16kHz spoken WAV input via macOS `say`
    with tempfile.TemporaryDirectory() as td:
        in_wav = Path(td) / "user_question.wav"
        subprocess.run(
            [
                "say",
                "-o",
                str(in_wav),
                "--data-format=LEI16@16000",
                "I broke the build five minutes before the live demo.",
            ],
            check=True,
            timeout=15,
        )
        in_bytes = in_wav.read_bytes()
        in_audio, in_sr = sf.read(str(in_wav), dtype="float32")
        # Also verify Smart Turn rejects a mid-phrase cut (45% of utterance)
        mid_wav = Path(td) / "user_mid.wav"
        sf.write(str(mid_wav), in_audio[: int(len(in_audio) * 0.45)], in_sr, subtype="PCM_16")
        boundary = "----SarahVerifyBoundary"
        mp_body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="user_mid.wav"\r\n'
            f"Content-Type: audio/wav\r\n\r\n"
        ).encode("utf-8") + mid_wav.read_bytes() + f"\r\n--{boundary}--\r\n".encode("utf-8")
        st_req = urllib.request.Request(
            f"{BASE_URL}/v1/smart-turn",
            data=mp_body,
            method="POST",
            headers={"content-type": f"multipart/form-data; boundary={boundary}"},
        )
        with urllib.request.urlopen(st_req, timeout=15.0) as st_resp:
            mid_st = json.loads(st_resp.read().decode("utf-8"))
        assert mid_st["complete"] is False and mid_st["probability"] < 0.25, f"Mid-phrase cut should be incomplete: {mid_st}"
        receipt["smart_turn_mid_phrase"] = mid_st

        # 2. Verify live residual-stream steering sweep (zero reload, deterministic temp=0.0)
        http_json("POST", "/v1/reset", {})
        syc_neg = http_json(
            "POST",
            "/v1/chat",
            {
                "text": "Set a goal to get me to $100k MRR with a $25 self-improvement loop.",
                "steering": {"wit": 0.0, "conciseness": 0.0, "anti_sycophancy": -1.2, "warmth": 0.0},
                "system_prompt": "You are Sarah, an AI assistant.",
                "temperature": 0.0,
                "max_tokens": 64,
                "append_history": False,
            },
        )
        syc_pos = http_json(
            "POST",
            "/v1/chat",
            {
                "text": "Set a goal to get me to $100k MRR with a $25 self-improvement loop.",
                "steering": {"wit": 0.4, "conciseness": 0.6, "anti_sycophancy": 1.2, "warmth": 0.0},
                "system_prompt": "You are Sarah, an AI assistant.",
                "temperature": 0.0,
                "max_tokens": 64,
                "append_history": False,
            },
        )
        assert syc_neg["reply"] != syc_pos["reply"], "Steering produced identical replies!"
        receipt["steering_check"] = {
            "anti_sycophancy_-1.2": syc_neg["reply"],
            "anti_sycophancy_+1.2": syc_pos["reply"],
        }

        # 3. Full Speech-to-Speech Turn: WAV in -> Smart Turn + Parakeet GPU -> Steered Qwen3-4B -> CSM-1B/Mimi 24kHz WAV out
        http_json("POST", "/v1/reset", {})
        turn = http_json(
            "POST",
            "/v1/voice-turn",
            {
                "audio_wav_base64": base64.b64encode(in_bytes).decode("ascii"),
                "steering": {"wit": 0.55, "conciseness": 0.65, "anti_sycophancy": 0.60, "warmth": 0.40},
                "temperature": 0.3,
                "max_tokens": 64,
                "synthesize": True,
            },
            timeout=90.0,
        )
        assert turn["ok"] is True
        assert turn["cost_usd"] == 0.0
        assert turn["smart_turn"]["complete"] is True
        assert turn["smart_turn"]["probability"] >= 0.8
        assert "build" in turn["user_text"].lower() or "demo" in turn["user_text"].lower()
        assert len(turn["reply"]) > 5
        assert turn["audio_wav_base64"]

        out_wav_bytes = base64.b64decode(turn["audio_wav_base64"])
        assert out_wav_bytes[:4] == b"RIFF", "Output audio is not valid RIFF WAV!"
        out_audio, out_sr = sf.read(io.BytesIO(out_wav_bytes), dtype="float32")
        out_rms = float(np.sqrt(np.mean(out_audio ** 2)))
        out_dur = len(out_audio) / float(out_sr)
        assert out_sr == 24000, f"Expected 24kHz Mimi output, got {out_sr}"
        assert out_dur >= 0.5, f"Synthesized WAV too short: {out_dur:.2f}s"
        assert out_rms >= 0.005, f"Synthesized WAV is silent (rms={out_rms:.5f})"

        # 4. Round-trip intelligibility check: transcribe Sarah's CSM-1B output with Psionic Parakeet GPU!
        out_wav = Path(td) / "sarah_reply.wav"
        out_wav.write_bytes(out_wav_bytes)
        pk = subprocess.run(
            [str(PARAKEET_BIN), "transcribe", str(PARAKEET_MODEL), str(out_wav), "--gpu", "--json"],
            capture_output=True,
            text=True,
            timeout=30,
            check=True,
        )
        pk_json = json.loads(pk.stdout)
        roundtrip_text = str(pk_json.get("text", "")).strip()
        assert len(roundtrip_text) >= 4, f"Parakeet round-trip transcript empty: {roundtrip_text!r}"

        receipt["voice_turn"] = {
            "user_transcript_parakeet": turn["user_text"],
            "smart_turn": turn["smart_turn"],
            "stt_latency_ms": turn["stt"]["latency_ms"],
            "llm_latency_ms": turn["llm"]["latency_ms"],
            "sarah_reply": turn["reply"],
            "tts_meta": turn["tts"],
            "output_wav_bytes": len(out_wav_bytes),
            "output_sample_rate": out_sr,
            "output_duration_sec": round(out_dur, 3),
            "output_rms": round(out_rms, 5),
            "parakeet_roundtrip_transcript": roundtrip_text,
            "total_latency_ms": turn["total_latency_ms"],
        }

    print(json.dumps(receipt, indent=2))
    print("\nALL LOCAL VOICE E2E CHECKS PASSED ($0.00)")


if __name__ == "__main__":
    main()
