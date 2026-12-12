# Wave R1 · Lane 5 Delegation Brief — Sarah Local Voice Presence, Behavioral Surgery MVP & Zero-Python Dataset Packer (`openagents#14635`, `#14637`, `#14639`)

You are **Lane R1-L5** of the 5-lane **Wave R1** execution push, running on local Apple Silicon Metal alongside `convo 35ba13b3` and sibling lanes `R1-L1`..`R1-L4` (none of which use the local Mac GPU). Your mission is to ship **100% of the engineering deliverables** across the local Sarah Voice track:
1. **[`OpenAgentsInc/openagents#14635`](https://github.com/OpenAgentsInc/openagents/issues/14635) (*Sarah 100% Local Psionic Voice Presence + Residual-Stream Persona Vectors*):** Offline `$0.00` speech-to-speech loop over shipped `psionic-csm-serve` (`0da01330` / `764572b76b`: `CSM-1B` + Mimi 24 kHz + Smart Turn v3.2 + `< 5 ms` barge-in) + contrast residual-stream persona vectors (`v_deadpan_wit`, `v_late_night_warmth`, `v_conviction`, `v_energy`) wired to live zero-reload sliders in the Sarah Voice Workbench.
2. **[`OpenAgentsInc/openagents#14637`](https://github.com/OpenAgentsInc/openagents/issues/14637) (*Maya-Class Local Voice via Behavioral Surgery `zerosft-voice-prosody-ipo-nullspace-v1`*):** Multi-turn `Segment[]` audio context, 3-way local bake-off (`CSM-1B` vs. `Maya1-3B` vs. `Orpheus-3B` where local weights exist, reporting honestly if any candidate weight is absent), Speech Null-Space (`var_keep = 0.85`) + "AI Announcer" middle-layer directional abliteration + `sarah-brain-surgery-v1` Gates 1–6, and the live Blind A/B Audio Judge UI in `scripts/sarah-local-voice/`.
3. **[`OpenAgentsInc/openagents#14639`](https://github.com/OpenAgentsInc/openagents/issues/14639) (*Zero-Python Studio Dataset Processing Pipeline*):** Build & test the zero-Python `psionic-parakeet --gpu` word-alignment + inline paralinguistic tagger (`<laugh>`, `<chuckle>`, `<sigh>`, `<breath>`) + 3–6 turn dual-track WAV manifest packer CLI, while **honestly keeping `#14639` (actress contract + 5–8h studio WAVs) and `#14637`'s `>= 600` human blind votes open** in `NEEDS_OWNER.md` per `AGENTS.md` (*"No UI that lies; never fake human votes or studio recordings"*).

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktrees (NEVER edit `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r1-lane5-voice origin/main
  git -C /Users/christopherdavid/work/openagents -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-r1-lane5-sarah origin/main
  ```
- **Exclusive Allowed File Write Scope:**
  - **`OpenAgentsInc/psionic` *(if extending residual steering / speech null-space)*:**
    - `psionic/lib/voice-steer.coax`, `psionic/lib/csm/**`, `psionic/platform/{csm-engine.c,csm-engine.h,csm-serve.c}`
    - Do **NOT** edit `psionic/check.sh` (owned by **Lane R1-L2**) or any `qwen4-*` / `tpu/*` files!
  - **`OpenAgentsInc/openagents`:**
    - `scripts/sarah-local-voice/**`, `packages/voice/**`, `docs/research/sarah/**`, `NEEDS_OWNER.md`
    - Do **NOT** edit `apps/web/**`, `runtime/pay/**`, `runtime/gateway/**`, or `scripts/gcp-confidential-gpu/**`.
- **Local & Cloud Resource Lock:**
  - **Sole Wave R1 owner of local Apple M5 Max Metal GPU** (`psionic-csm-serve` + `psionic-parakeet --gpu` on ports **`19801–19810` ONLY**, always terminated on exit; headless Chrome `--keep` only for UI screenshots — never open visible windows or play unmuted audio!). Zero Cloud GPU/TPU usage. Scratch dir: `/tmp/oa-r1-lane5`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 14635 -R OpenAgentsInc/openagents`, `timeout 30 gh issue view 14637 -R OpenAgentsInc/openagents --comments`, `timeout 30 gh issue view 14639 -R OpenAgentsInc/openagents`, `docs/research/sarah/{04-maya-level-voice-training,05-maya-voice-mvp-behavioral-surgery-spec}.md`, `psionic/lib/voice-steer.coax`, `psionic/platform/csm-serve.c`, `packages/voice/src/{psionicCsm,sarahSoul}.ts`, and `scripts/sarah-local-voice/server.ts` first.

### Step 1: Residual-Stream Acoustic Steering & Speech Null-Space Surgery (`psionic` + `packages/voice/`)
1. Extend `#authority` `psionic/lib/voice-steer.coax` (`#test` + `#forall` + `0` surviving mutants) and `csm-serve.c` (`POST /v1/steer` or per-request `persona_scales` vector `[4]` clamped to `[-1.5, +1.5]` with NaN/Inf rejection) so `h_l <- h_l + sum_i c_i * v_i` applies cleanly across middle speech backbone layers (`40%–65%` depth) with `0.0 ms` reload stall.
2. Extract & verify the 4 contrast persona vectors (`v_deadpan_wit`, `v_late_night_warmth`, `v_conviction`, `v_energy`) + "AI Announcer" middle-layer directional abliteration inside a `var_keep = 0.85` clean-phonetic Speech Null-Space, verifying Voice Gates `V1–V5` (`TTFA <= 350 ms`, `RTF <= 0.80`, semantic `kl_nats <= 0.10`, `psionic-parakeet` `WER <= 0.06`, `0` `WordLoopWatch` triggers, natural F0/pause variance).

### Step 2: Multi-Turn `Segment[]` Workbench, Blind A/B Judge UI & Zero-Python `#14639` Packer (`openagents`)
1. Obey strict Effect v4 + `@effect/tsgo` + Oxlint + Darklit v2 rules (`#000000` ground, `Inter Variable`, `0` ALL-CAPS labels, `<= 35` words per inspector).
2. Wire rolling 3–5 turn `Segment[]` audio context + `< 5 ms` user prosody extraction + live zero-reload 4-slider persona controls + the **Blind A/B Pairwise Audio Judge** (`psionic-parakeet` `WER <= 0.06` pre-filter + Elo tally persistence) in `scripts/sarah-local-voice/` and `packages/voice/`.
3. Add `scripts/sarah-local-voice/pack-studio-dataset.ts` invoking zero-Python `psionic-parakeet --gpu` on dual-track 48 kHz WAVs (`Track 0 = Sarah`, `Track 1 = Partner`), verifying zero gate-clipped breaths, emitting inline paralinguistic tags + 3–6 turn sliding manifests, and testing it end-to-end on synthetic/sample dual-mono WAV fixtures.

### Step 3: Real Metal E2E Verification (`19801–19810`), Honest Issue Closure & Clean Up
1. Push `psionic` changes first (`git -C /Users/christopherdavid/work/psionic-r1-lane5-voice push origin HEAD:main` after rebase & `coax mutate`).
2. Run live local M5 Max Metal speech-to-speech E2E on `:19801–19810` (`TTFA`, `RTF`, `WER`, persona slider logit/prosody delta receipts, and headless `--keep` `--mute-audio` Workbench screenshot inspected by you).
3. Run `pnpm check:packages && pnpm --dir packages/voice test` + `pnpm audit:wordiness:check && pnpm design:lint:check`, rebase `/Users/christopherdavid/work/oa-r1-lane5-sarah` onto `origin/main`, pass `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, and push `HEAD:main`.
4. Close `#14635` if every acceptance box holds; post complete engineering + Gate `V1–V5` receipts on `#14637` and `#14639` (recording the remaining human blind listening votes and studio actress capture cleanly in `NEEDS_OWNER.md`), and remove temporary worktrees + `/tmp/oa-r1-lane5`.
