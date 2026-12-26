---
name: coax-authority-and-shaders
description: Author #authority policy procedures, Effect-in-Coax (#service / #layer / #provide), zero-copy CSHM/PMU1 binary contracts, and cross-backend Coax shaders (.wgsl / .metal / .spv).
---

# Coax `#authority`, Native Bridge & Shaders

Consult the offline guides before authoring Coax policy kernels, binary slots, or GPU shaders:

```sh
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs coax-authority
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs native-bridge
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs gpu-and-3d
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs ota-pmu1
```

## Rules

1. **`#authority` Policy & Admission Kernels**:
   - Money, quota, memory-headroom (`MobileMemAdmission`), capability grants (`Grant { via }`), and OTA verification (`PMU1` 2-strike rollback) belong in `#authority;` Coax procedures.
   - Write `#test` and `#forall` property checks first and verify `0` surviving mutants (`coax mutate FILE --changed origin/main`).
2. **Effect-in-Coax (`#service` / `#layer` / `#provide`)**:
   - Coax services declare typed capability boundaries with `#service`, wire implementations with `#layer`, and discharge requirements with `#provide`, mirroring Effect 4.2.0 `Context.Service` + `Layer` 1:1.
3. **Host Bridge & `psionic://shm/` Binary Ring**:
   - Control-plane RPCs traverse `CoalesceHostPort` (49 typed RPC methods gated by explicit `CoalesceCapabilityGrant` declarations in `CoalesceApp.define({ grants })`).
   - High-throughput tensors, audio frames, and GPU geometry traverse `CoalesceBinaryPort` (`CSHM` framed slots with generation fences and optional CRC32C flags) — never base64-encode bulk payloads over JSON RPC.
4. **Persisted Wire Compatibility (`coax compat`)**:
   - Version persisted structs and SQL schemas forward-only; run `verifyCoaxPersistedCompat` (`coax compat`) alongside migrations so stored workflow checkpoints and OTA bundles never break across upgrades.
5. **Unified Coax Shaders**:
   - Author GPU compute/render kernels once in Coax and compile to WebGPU `.wgsl`, Apple `.metal`, and Vulkan `.spv` without hand-written per-platform shader drift.
