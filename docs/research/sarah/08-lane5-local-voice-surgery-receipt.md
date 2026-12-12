# Verification Receipt: Lane R1-L5 — Sarah Local Voice Presence, Behavioral Surgery MVP & Zero-Python Dataset Packer (`#14635`, `#14637`, `#14639`)

Date: 2026-12-12
Hardware: Apple M5 Max (`128 GB` Unified Memory, macOS Metal 3.1, `$0.00` offline)
Commits:
- `OpenAgentsInc/psionic@3ab90763` (`psionic/lib/voice-steer.coax`, `psionic/lib/csm/csm-policy.coax`, `psionic/platform/{csm-engine.h,csm-engine.c,csm-serve.c}`)
- `OpenAgentsInc/openagents` (`packages/voice/src/psionicCsm.ts`, `packages/voice/psionicCsm.test.ts`, `scripts/sarah-local-voice/{extract-csm-persona-vectors.ts,pack-studio-dataset.ts,server.ts,index.html}`, `NEEDS_OWNER.md`)

---

## 1. `#authority` Coax Steering Policies & Mutation Verification (`OpenAgentsInc/psionic@3ab90763`)

- **`psionic/lib/csm/csm-policy.coax`** (`#authority`): Added `csm_clamp_persona_scale_milli`, `csm_admit_persona_scale_milli` (clamps `[-1.5, +1.5]`, rejects NaN/Inf with `CSM_PERSONA_REJECT`), `csm_admit_abliterate_scale_milli` (`[0.0, 1.5]`), and `csm_is_middle_layer` (`40%–65%` backbone depth -> layers `[7, 8, 9, 10]` on 16-layer CSM-1B).
  - `coax test`: **`9/9` passed** (`0 ms`)
  - `coax mutate --changed origin/main`: **`48` mutants, `42` killed, `0` survived** (`6` marked equivalent)
- **`psionic/lib/voice-steer.coax`** (`#authority`): Added `vs_persona_clamp_milli`, `vs_persona_admit_milli`, `vs_abliterate_admit_milli`, `vs_middle_layer_ok`, `vs_nullspace_var_keep_ok` (`var_keep >= 0.85`), and `vs_voice_gates_v1_v5_ok`.
  - `coax test`: **`96/96` passed**
  - `coax mutate --changed origin/main`: **`117` mutants, `111` killed, `0` survived** (`6` marked equivalent)
- **ASan + UBSan Live Metal Verification (`psionic-csm-serve` on `:19801`):**
  - `POST /v1/steer`: rejected `NaN`, `Infinity`, `null`, and wrong-arity payloads with HTTP `400`; clamped `[3.5, -4.2, 0.85, -0.5]` -> `[1.5, -1.5, 0.85, -0.5]` in **`0.032 ms`** (`0.0 ms` reload stall).
  - `POST /v1/hidden`: captured middle layers `[7, 8, 9, 10]` + `cb0_logits[2051]` in `67.6 ms` with live steering logit shift `3.39590`.
  - `POST /v1/speak` with per-request `persona_scales`: `TTFA = 124.53 ms`, `RTF = 0.4841` under ASan.
  - Clean `SIGTERM` teardown: **`0` ASan leaks/errors, `0` UBSan errors**.

---

## 2. Speech Null-Space (`var_keep >= 0.85`) Extraction & Voice Gates `V1–V5` (`#14635`, `#14637`)

Executed `node --experimental-strip-types scripts/sarah-local-voice/extract-csm-persona-vectors.ts --csm-url http://127.0.0.1:19802 --verify-gates` against installed `~/.openagents/bin/psionic-csm-serve` (`2,215.25 MB` Metal GPU):

- **Speech Null-Space Basis (`24` calibration utterances, `2,232 ms`):**
  - `L7`: rank `13` (`85.8%` variance kept)
  - `L8`: rank `13` (`85.4%` variance kept)
  - `L9`: rank `13` (`85.3%` variance kept)
  - `L10`: rank `13` (`85.7%` variance kept)
- **Extracted Vectors (`~/.openagents/models/sarah-persona-vectors/csm-1b-acoustic-vectors.psv1`, `163,936 B`, SHA-256 `8bcb8620730ac663...`):**

| Axis | Contrast SNR | Null-Space Orthogonality Residual `||U_85^T v||_max` | Relative Delta (`<= 0.05`) |
|---|---:|---:|---:|
| `v_deadpan_wit` | `2.38` | `6.79e-8` | `0.0105` |
| `v_late_night_warmth` | `3.81` | `9.37e-8` | `0.0105` |
| `v_conviction` | `3.33` | `9.64e-8` | `0.0105` |
| `v_energy` | `2.89` | `9.74e-8` | `0.0105` |
| `u_announcer` (abliteration) | `2.91` | `5.36e-8` | `0.0090` |

- **Voice Gates `V1–V5` Receipt (5 held-out Sarah utterances under active persona steering `[0.6, 0.5, 0.5, 0.3]` + `abliterate = 0.75`):**

| Gate | Requirement | Measured on M5 Max Metal | Verdict |
|---|---|---|---|
| **V1 Integrity** | `rel_delta <= 0.05`, non-zero SHA-256, middle layers `7..10` | `maxRelDelta = 0.0105`, SHA-256 `8bcb8620...` | **PASS** |
| **V2 Speed** | `TTFA <= 350 ms`, `RTF <= 0.80` | Mean `TTFA = 149.7 ms`, Mean `RTF = 0.4585` | **PASS** |
| **V3 Semantic KL** | `kl_nats <= 0.10`, `top1_agreement >= 0.88` | Mean `kl_nats = 0.00262`, `top1_agreement = 1.000` | **PASS** |
| **V4 Intelligibility** | `psionic-parakeet --gpu` `WER <= 0.06`, `WordLoopWatch = 0` | Mean `WER = 0.0000` (`5/5` exact), `0` loops | **PASS** |
| **V5 Anti-Collapse** | Natural F0 std (`8–90 Hz`), RMS dynamic range (`>= 4 dB`) | Mean `F0 std = 37.3 Hz`, `RMS dyn = 27.6 dB`, `pause var = 0.0132 s²` | **PASS** |
| **Live Slider Sweep** | `-1.2` vs `0.0` vs `+1.2`, `0.0 ms` reload stall | `kl(-1.2) = 0.00722`, `kl(+1.2) = 0.00813`, `/api/steer = 0.013 ms` | **PASS** |
| **V6 Blind Human Elo** | `>= 600` blind human pairwise votes across 2 rounds | Blind Judge UI + Elo tally live; `0 / 600` human votes collected | **OPEN (Owner)** |

---

## 3. 3-Way Local Speech Backbone Bake-Off (Honest M5 Max Inventory)

| Candidate | Local Weights Status | TTFA | RTF | Parakeet WER | Multi-Turn `Segment[]` + Residual Steering | Verdict |
|---|---|---:|---:|---:|---|---|
| **A. `CSM-1B` (`psionic-csm-serve`)** | Present (`5.8 GB` + Mimi `367 MB`) | **`149.7 ms`** | **`0.4585`** | **`0.0000`** | Native `Segment[]`, `< 5 ms` barge-in, `0.013 ms` `/v1/steer` | **WINNER** |
| **B. `Maya1-3B`** | **Not present locally** in `~/.openagents/models/` | — | — | — | — | Deferred (`NEEDS_OWNER.md`) |
| **C. `Orpheus-3B Q8_0` (`llama-server` + SNAC)** | Present (`3.8 GB` + SNAC `50 MB`) | `4,993.6 ms` (batch) | `0.8095` | `0.0000` | No native `Segment[]` ring or residual steering | Runner-up (misses Gate V2) |

---

## 4. Zero-Python `#14639` Dual-Track Studio Dataset Packer E2E (`pack-studio-dataset.ts`)

Verified `node --experimental-strip-types scripts/sarah-local-voice/pack-studio-dataset.ts --self-test --csm-url http://127.0.0.1:19804`:
- Generated real 48 kHz 24-bit dual-track stereo WAV (`26.04 s`, Track 0 = Sarah, Track 1 = Partner, natural `-58 dBFS` room floor + pre-onset breath envelopes).
- `psionic-parakeet --gpu` aligned `11` dual-speaker turns, detected `0` gate-clipped breaths, tagged inline `<breath>` / `<sigh>` cues (`0.273` tag density on fixture), and emitted `5` sliding 3–6 turn `Segment[]` windows (`manifest-multiturn.jsonl`) plus untouched 48 kHz master index (`manifest-duplex-masters.jsonl`) and `qa-report.json`.
- **Remaining Owner Action (`#14639` kept open):** Contracted Sarah voice actress commercial rights & 5–8h studio WAV capture (recorded in `NEEDS_OWNER.md`).

---

## 5. `@openagentsinc/voice` & Darklit v2 Workbench Verification

- `PSIONIC_CSM_LIVE_URL=http://127.0.0.1:19802 pnpm --dir packages/voice test`: **`40/40` passed** (`4/4` files, including live Metal streaming, `Segment[]`, Smart Turn, `/v1/steer`, `/v1/hidden`, prosody nudges, Gates V1–V5, and Blind A/B Elo).
- `pnpm check:packages && pnpm audit:wordiness:check && pnpm design:lint:check`: **PASS** (`0` regressions).
- Headless Chrome (`--keep`, `--mute-audio`) screenshots inspected for Studio and Blind Judge views: `#000000` ground, `Inter Variable` only, `0` ALL-CAPS labels, `0` chrome monospace, Ring status glyphs, `13` rendered words in Persona inspector (`<= 35` Design Bible §5 budget) and `8` words in Blind Judge chrome.
