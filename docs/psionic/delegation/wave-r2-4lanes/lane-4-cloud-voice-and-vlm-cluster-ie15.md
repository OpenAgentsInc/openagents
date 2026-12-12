# Wave R2 · Lane 4 Delegation Brief — Co-Located Production WebSocket Voice Cluster & VLM Screenshot Prefix Cache (`openagents#14649` / `IE-15`)

You are **Lane R2-L4** of the 4-lane **Wave R2** push. Your mission is to ship **`IE-15`** ([`OpenAgentsInc/openagents#14649`](https://github.com/OpenAgentsInc/openagents/issues/14649), under Wave 4 Epic [`openagents#14654`](https://github.com/OpenAgentsInc/openagents/issues/14654)):
1. **Co-Located Production WebSocket Voice Cluster (`< 200 ms` STT, `< 150 ms` TTS TTFB, `15 ms` SNAC/Mimi Micro-Batching):** Build the zero-Python/Effect v4 co-located WebSocket voice gateway (`voiceClusterRoutes.ts` + `#authority` `voice-cluster-policy.coax` + `bootstrap-voice.sh`) keeping STT (`psionic/platform/cohere-asr.c` / Parakeet), LLM (`oa-fleet-router` same-zone fast path, `< 1 ms` intra-zone RTT), and TTS (`psionic-csm-serve` / FP8 Orpheus/Kokoro with `15 ms` dynamic codec micro-batching) co-located in the **same GCP zone** (`Ch. 6.1–6.4` Co-Location Law).
2. **Content-Addressed VLM Screenshot Prefix Cache (`vlmScreenshotPrefixCache.ts` + `psionic/lib/vision-cache.coax`):** Reuse `PI-05`'s newly shipped 23-layer `inkling2_vision` ViT (`psionic@4e09cfc9`) + `psionic-prefix-pool` (`8cf5ac56`) so repeated Computer-Use / browser-agent screenshots hash visual patch embeddings by `HMAC-SHA256(tenant_salt, patch_rgba_sha256)` (`tile-level` dedup for unchanged screen regions!), skipping redundant ViT + prefill compute on unchanged viewport tiles.

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktrees (NEVER edit `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r2-lane4-voice origin/main
  git -C /Users/christopherdavid/work/openagents -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-r2-lane4-voice origin/main
  ```
- **Exclusive Allowed File Write Scope:**
  - **`OpenAgentsInc/psionic`:** `psionic/lib/vision-cache.coax`, `psionic/platform/{cohere-asr.c,cohere-asr.h,csm-serve.c,inkling-vision.c,inkling-vision.h}`, `psionic/tests/vlm_vision_cache_test.c`. *(Do **NOT** edit `psionic/check.sh` — owned by `R2-L3` — or `qwen4-*` — owned by `R2-L1`/`R2-L2`!)*
  - **`OpenAgentsInc/openagents`:**
    - New `#authority` `runtime/gateway/voice-cluster-policy.coax`
    - New `apps/web/src/server/routes/voiceClusterRoutes.ts`, `apps/web/src/server/lib/vlmScreenshotPrefixCache.ts`, and `apps/web/src/tests/VoiceClusterRoutes.test.ts`
    - `scripts/gcp-confidential-gpu/bootstrap-voice.sh` and `vendor/psionic` bump.
- **Hardware & Port Lock:**
  - Dedicated loopback ports: **`19711–19720` ONLY** · Scratch dir: `/tmp/oa-r2-lane4` · Co-located voice target (`us-central1` L4 / `g4-standard-48` `:8095` — **0** contention with `oa-conf-h100-us-1`, `oa-serve-us`, or `oa-serve-asia`).

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 14649 -R OpenAgentsInc/openagents --comments`, `docs/googlecloud/2026-12-10-provisioning-and-hosting-master-plan.md`, `psionic/lib/vision-cache.coax`, `psionic/platform/{cohere-asr.c,csm-serve.c,inkling-vision.c}` (`4e09cfc9`), and `apps/web/src/server/routes/inferenceRoutes.ts` first.

### Step 1: `#authority` Co-Location & Barge-In Budget Policy (`runtime/gateway/voice-cluster-policy.coax`) + `15 ms` TTS Codec Micro-Batching
1. Write `#test` + `#forall` checks first and implement `#authority` `runtime/gateway/voice-cluster-policy.coax` (`0` surviving mutants!):
   - Enforce **Same-Zone Co-Location Law**: pair STT + LLM + TTS endpoints strictly within the same region/zone (`cross_zone_rtt_ms <= 2`), failing over the full 3-stage voice tuple atomically if any stage breaches health (`STT P95 > 200 ms`, `TTS TTFB P95 > 150 ms`, or `5xx > 1%`).
   - Enforce `15 ms` dynamic codec micro-batching window (`batch_wait_ms <= 15`, `max_batch = 8`) and `< 10 ms` duplex WebSocket barge-in cancellation token propagation across LLM + TTS streams.
2. Wire `15 ms` Mimi/SNAC frame micro-batching + streaming PCM/Opus WebSocket framing in `csm-serve.c` / `voiceClusterRoutes.ts` (strict Effect v4: `0` `console.*`, `0` `Date.now()`, `0` `*Unsafe`, `0` `new Promise`).

### Step 2: Tile-Hash VLM Screenshot Prefix Cache (`vision-cache.coax` + `inkling-vision.c` + `vlmScreenshotPrefixCache.ts`)
1. Extend `psionic/lib/vision-cache.coax` (`0` surviving mutants) + `inkling-vision.c` (`4e09cfc9`) to cache projected `2x2`-merged ViT patch embeddings keyed by `HMAC-SHA256(tenant_salt, patch_sha256)` with `--zdr` zeroing, so consecutive agent screenshots with `80%–95%` static UI chrome recompute only dirty `20x20` patch blocks and feed straight into `ink_prefill_embd_override`.
2. Wire `vlmScreenshotPrefixCache.ts` into the gateway multimodal `image_url` path and verify `>= 4×` ViT latency reduction on 10-step agent browser sequences with bit-exact embedding parity on clean/dirty patch mixes.

### Step 3: End-to-End Verification (`19711–19720`), Push & Close `openagents#14649`
1. Verify `vlm_vision_cache_test.c` + `VoiceClusterRoutes.test.ts` (duplex WebSocket STT → LLM → TTS `< 200 ms` STT / `< 150 ms` TTS TTFB / `< 10 ms` barge-in abort + VLM tile-cache hit/ZDR isolation on ports `19711–19720`), plus `bootstrap-voice.sh --dry-run` / live zone check.
2. Push `psionic` `HEAD:main`, bump `vendor/psionic` in `openagents`, run `pnpm --dir apps/web typecheck` + Vitest + `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, push `HEAD:main`, close `OpenAgentsInc/openagents#14649` (checking off `IE-15` in `#14654` & `#14655`), and remove temporary worktrees + `/tmp/oa-r2-lane4`.
