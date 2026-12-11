# Verification Receipt: Native Coax/Metal `psionic-csm-serve` (`#14638`) on Apple M5 Max

Date: 2026-12-11
Hardware: Apple M5 Max (`128 GB` Unified Memory, macOS Metal 3.1)
Issues: `OpenAgentsInc/openagents#14638` (unblocks `#14635`, `#14637`)
Modules:
- `OpenAgentsInc/psionic`: `psionic/lib/csm/{types,csm-policy,front,kernels,bundle}.coax`, `psionic/platform/csm-{engine,mimi,smart-turn,tokenizer,serve,build}.*`, `psionic/tests/csm_serve_test.c`
- `OpenAgentsInc/openagents`: `packages/voice/src/psionicCsm.ts` (`@openagentsinc/voice/psionic-csm`)

---

## 1. `#authority` Coax Speech Contracts & Mutation Gate

`psionic/lib/csm/csm-policy.coax` (`#authority;`) enforces:
1. **Multi-turn `Segment[]` acoustic context window framing & bounded ring eviction** (`csm_segment_token_footprint`, `csm_evict_segment_ring`) — preserves the newest maximal suffix of turns inside CSM-1B's `2,048`-token context while reserving target text + generation room.
2. **Streaming `24 kHz` Mimi RVQ codebook frame scheduling & SLA gate** (`csm_schedule_mimi_chunk`, `csm_verify_streaming_sla`) — emits a `<= 2` frame (`160 ms`) initial chunk so `TTFA <= 350 ms`, then clamps steady-state chunks to `[1, 16]` frames (`RTF <= 0.800`).
3. **Smart Turn v3.2 EOU + `<= 5 ms` (`5,000 us`) barge-in cancellation state machine** (`csm_turn_step`) — transitions `IDLE -> SPEAKING_USER -> EOU_COMMIT -> SYNTH_STREAMING -> BARGE_IN_CANCELLED` and rejects any cancellation exceeding `5,000 us`.
4. **`/v1/lora` hot-swap admission & continuous `[0.0, 2.0]` clamping with zero-NaN guard** (`csm_clamp_lora_scale_milli`, `csm_admit_lora_hotswap`) — maps `NaN`/`Inf` and negative inputs to `0` (`0.0f`) and clamps `> 2.0` to `2.0f`.

Verification receipt:
- `COAX_JOBS_LOAD=4 ./coax/bin/coax test psionic/lib/csm/csm-policy.coax`: **`7/7` passed** (`10,609` `#forall` property cases, `0 ms`).
- `COAX_JOBS_LOAD=4 ./coax/bin/coax test psionic/lib/csm/types.coax`: **`3/3` passed**.
- `COAX_JOBS_LOAD=4 ./coax/bin/coax mutate psionic/lib/csm/csm-policy.coax --changed origin/main`: **`246` mutants, `239` killed, `0` survived** (`7` proven equivalents).

---

## 2. Live Apple M5 Max Release Telemetry & `psionic-parakeet --gpu` Round-Trip WER

Resident footprint: `2,579.8 MB` total weights (`CSM-1B` Split-Q8S + `Kyutai Mimi` 24 kHz 32-RVQ + `Smart Turn v3.2` Whisper-Tiny), `2,215.2 MB` Metal GPU resident (`mem_mb`), zero Python dependencies.

| Utterance | Prompt | `TTFA` (`<= 350 ms`) | `RTF` (`<= 0.80`) | Smart Turn v3.2 (`<= 25 ms`) | `psionic-parakeet --gpu` Transcript | Word Errors |
|---|---|---:|---:|---:|---|---:|
| `0` | `"Hey Chris, Sarah here on native Psionic Metal. Ready to ship the local voice engine."` | `156.33 ms` | `0.456` | `23.42 ms` | `"Hey Chris, Sarah here on native psionic metal, ready to ship the local voice engine."` | `0 / 15` |
| `1` | `"Streaming 24 kHz audio keeps latency low and cancellation instant."` | `155.35 ms` | `0.456` | `21.85 ms` | `"Streaming 24 kHz audio keeps latency low and cancellation instant."` | `0 / 10` |
| `2` | `"All tests passed with zero surviving mutants on Apple Silicon."` | `127.66 ms` | `0.452` | `21.08 ms` | `"All tests passed with zero surviving mutants on Apple Silicon."` | `0 / 10` |
| `3` | `"Let us check the multi-turn acoustic context window and keep things crisp."` | `157.39 ms` | `0.456` | `21.39 ms` | `"Let us check the multi-turn acoustic context window and keep things crisp."` | `0 / 12` |
| `4` | `"Good morning, what are we building first today?"` | `127.12 ms` | `0.454` | `21.41 ms` | `"Good morning, what are we building first today?"` | `0 / 8` |
| **Aggregate** | **5 held-out OpenAgents/Sarah utterances (`55` words)** | **Mean `144.77 ms` (Max `157.39 ms`)** | **Mean `0.455` (Max `0.456`)** | **Mean `21.83 ms` (Max `23.42 ms`)** | **100% exact lexical match** | **`0 / 55` (`WER = 0.0000 <= 0.06`)** |

---

## 3. ASan + UBSan Live Integration Verification (`psionic/tests/csm_serve_test.c`)

Compiled and executed with `-fsanitize=address,undefined -Wall -Wextra -Werror` against a live ASan/UBSan-instrumented `psionic-csm-serve` on loopback port `18701`:
- **Lock-free `GET /health` during active Metal synthesis:** `0.29 ms` response latency (zero contention on generation mutex).
- **Cold `req#1` chunked `24 kHz` RIFF WAV streaming (under ASan):** `239.69 ms` `TTFA` (`<= 350 ms`), `0.528` `RTF` (`<= 0.80`).
- **Sub-frame `POLLHUP` barge-in cancellation:** `2,209 us` (`2.21 ms <= 5.00 ms`) from client TCP socket close (`SO_LINGER` / `AbortController`) to Metal 4-layer / 2-codebook preemption and engine idle recovery.
- **Multi-turn `Segment[]` ring eviction:** `55`-turn conversational history (`> 3,000` tokens) cleanly evicted oldest `16` segments (`X-Psionic-Evicted-Segments: 16`) and synthesized `24 kHz` WAV without overflow.
- **Live `/v1/lora` hot-swap:** Verified `gguf_lora_v3` `load` (`scale = 1.25`), upper clamp (`4.5 -> 2.0`), lower clamp (`-1.5 -> 0.0`), zero-NaN guard (`"NaN" -> 0.0`), finite non-NaN synthesis at `scale = 0.65`, and zero-restart `unload`.
- **Clean `SIGTERM` teardown:** `0` ASan leaks/errors, `0` UBSan errors (fixed unaligned `mmap` / ONNX `raw_data` float loads and macOS `512 KB` worker `pthread` stack overflow in `csm-smart-turn.c`).

---

## 4. `@openagentsinc/voice` Effect v4 Client (`packages/voice/src/psionicCsm.ts`)

Added `@openagentsinc/voice/psionic-csm` (`PsionicCsmClientService`, `makePsionicCsmClient`, `makePsionicCsmClientLayer`) providing:
- `health()` — typed `Schema` decode of lock-free `/health` telemetry (`ttfa_ms`, `rtf`, `mem_mb`, `active_lora_id`, `cached_prompts`).
- `speakWav(req)` — `24 kHz` WAV + `Int16Array` / `Float32Array` decode + `X-Psionic-*` headers + `Segment[]` multi-turn history.
- `speakStream(req)` — `Stream.Stream<PsionicCsmAudioChunk, PsionicCsmError>` stripping split 44-byte `0xFFFFFFFF` RIFF headers, aligning odd TCP chunk boundaries to 16-bit samples, and propagating both `AbortSignal` and Effect stream interruption (`Stream.take` / fiber cancel) to abort the socket immediately (`< 5 ms` server cancel).
- `setLora(req)` & `smartTurn(req)` — live persona LoRA hot-swap with `[0.0, 2.0]` zero-NaN clamping and `<= 25 ms` Smart Turn v3.2 EOU inference.
