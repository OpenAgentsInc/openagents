# Sarah Local Voice Lab — 100% Zero-Python Psionic Metal (`#14635`, `#14637`)

Zero-Python local voice tuning, critique/notes, blind A/B preference judging, and native Psionic Behavioral Surgery export workbench running on Apple Silicon Metal 4 (`$0.00` offline).

## Native Psionic Stack (Zero Python)

| Stage | Native Binary / Path | Role |
|---|---|---|
| **Brain + Live `/v1/lora` Hot-Swap** | `~/.openagents/bin/psionic-qwen4-serve` (`Qwen4-35B-A3B-Q4_K_M.gguf` + MTP + `qwen4-kernels.metal`) | Local 35B MoE brain on Metal 4 with millisecond `/v1/lora` adapter hot-swap + continuous `scale` slider |
| **Ear (STT — Default)** | `~/.openagents/bin/psionic-transcribe-serve` (`cohere-transcribe-2/nano`, Q8_0 Metal on `:18090`) | Native Pure-Coax + Apple Metal Cohere Transcribe 2 Nano (15.7× real-time, word timestamps + WPM, `clean|verbatim` modes) |
| **Ear (STT — Fallback)** | `~/.openagents/bin/psionic-parakeet --gpu --json` (`parakeet-tdt-0.6b-v3-541d1f99`) | Native Apple Metal Parakeet TDT fallback |
| **Voice Output (Default)** | `~/.openagents/bin/llama-server` (`Orpheus-3b-FT-Q8_0.gguf` Metal on `:8092`) + `~/.openagents/models/snac-24khz/decoder_model.onnx` (`onnxruntime-node`) | Apache-2.0 expressive human voices (`tara`, `leah`, `jess`, `mia`, `zoe`, `leo`, `dan`, `zac`) at 24 kHz with inline `<laugh>`, `<chuckle>`, `<sigh>`, `<gasp>` tags (zero voice actress needed, `$0.00` offline); auto-detects `psionic-csm-serve` on `:8092` when built; falls back to macOS `say` only when `:8092` is offline |
| **Training Ledger & Harvest** | `~/.openagents/sarah-voice-lab/{feedback.jsonl, ab_votes.jsonl, clips/, psionic-harvest.json}` | Captures 👍/👎 ratings, dislike tags, free-form notes, ideal rewrites, and blind A/B votes; exports native `qwen4-surgical-pack.cc` JSON for zero-Python `psionic-qwen4-tpu-train` (`bi_split_ipo_dpop`) |

## Run Locally

```bash
# 1. Start native Psionic Qwen4-35B Metal 4 server on :8091
~/.openagents/bin/psionic-qwen4-serve \
  --model ~/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M.gguf \
  --kernels ~/.openagents/bin/qwen4-kernels.metal \
  --mtp ~/.openagents/models/qwen4-35b-a3b/mtp-Qwen4-35B-A3B-Q4_K_M.gguf \
  --host 127.0.0.1 --port 8091

# 2. Start native Metal Orpheus-3B Q8_0 voice server on :8092
~/.openagents/bin/llama-server \
  --model ~/.openagents/models/orpheus-3b/Orpheus-3b-FT-Q8_0.gguf \
  --host 127.0.0.1 --port 8092 \
  -ngl 99 -c 4096 --parallel 2

# 3. Start native Psionic Cohere Transcribe 2 Nano Metal STT server on :18090
~/.openagents/bin/psionic-transcribe-serve \
  --model-dir ~/.openagents/models/cohere-transcribe-2/nano \
  --quant q8_0 --host 127.0.0.1 --port 18090 --idle-unload 0

# 4. Start the Zero-Python Sarah Local Voice Lab web UI on http://127.0.0.1:5180
node --experimental-strip-types scripts/sarah-local-voice/server.ts
```
