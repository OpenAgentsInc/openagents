# Sarah Local Voice Lab — 100% Zero-Python Psionic Metal (`#14635`, `#14637`)

Zero-Python local voice tuning, critique/notes, blind A/B preference judging, and native Psionic Behavioral Surgery export workbench running on Apple Silicon Metal 4 (`$0.00` offline).

## Native Psionic Stack (Zero Python)

| Stage | Native Binary / Path | Role |
|---|---|---|
| **Brain + Live `/v1/lora` Hot-Swap** | `~/.openagents/bin/psionic-qwen4-serve` (`Qwen4-35B-A3B-Q4_K_M.gguf` + MTP + `qwen4-kernels.metal`) | Local 35B MoE brain on Metal 4 with millisecond `/v1/lora` adapter hot-swap + continuous `scale` slider |
| **Ear (STT — Default)** | `~/.openagents/bin/psionic-transcribe-serve` (`cohere-transcribe-2/nano`, Q8_0 Metal on `:18090`) | Native Pure-Coax + Apple Metal Cohere Transcribe 2 Nano (15.7× real-time, word timestamps + WPM, `clean|verbatim` modes) |
| **Ear (STT — Fallback)** | `~/.openagents/bin/psionic-parakeet --gpu --json` (`parakeet-tdt-0.6b-v3-541d1f99`) | Native Apple Metal Parakeet TDT fallback |
| **Voice Output** | Auto-detects native `psionic-csm-serve` on `:8092` (when built); immediate zero-Python offline macOS speech (`say`) + live browser WebAudio DSP | Instant `$0.00` offline voice playback & speed/pitch/EQ tuning |
| **Training Ledger & Harvest** | `~/.openagents/sarah-voice-lab/{feedback.jsonl, ab_votes.jsonl, clips/, psionic-harvest.json}` | Captures 👍/👎 ratings, dislike tags, free-form notes, ideal rewrites, and blind A/B votes; exports native `qwen4-surgical-pack.cc` JSON for zero-Python `psionic-qwen4-tpu-train` (`bi_split_ipo_dpop`) |

## Run Locally

```bash
# 1. Start native Psionic Qwen4-35B Metal 4 server on :8091
~/.openagents/bin/psionic-qwen4-serve \
  --model ~/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M.gguf \
  --kernels ~/.openagents/bin/qwen4-kernels.metal \
  --mtp ~/.openagents/models/qwen4-35b-a3b/mtp-Qwen4-35B-A3B-Q4_K_M.gguf \
  --host 127.0.0.1 --port 8091

# 2. Start the Zero-Python Sarah Local Voice Lab web UI on http://127.0.0.1:5180
node --experimental-strip-types scripts/sarah-local-voice/server.ts
```
