# Master Delegation Hub — Completing All Remaining Open Issues (`Waves R1–R5`)

Canonical zero-collision execution packs and copy-paste launch prompts covering **100% of all 30 open issues** (`23` concrete deliverables + `7` tracking epics) across `OpenAgentsInc/openagents` and `OpenAgentsInc/psionic`.

---

## 1. Live Ground-Truth Status (`2026-12-12`)

- **Shipped Earlier (DO NOT RE-RUN):**
  - **Stage 1A (`OO-01` `#14658`/`#14647`, `OO-02` `#14659`/`#14656`, `OO-03` `#14660`/`#14657`):** Shipped in `826e61947c` (`convo fd39bb6b`), `7e8c72035a` (`convo a54850dc`), and `b8b6b30137` (`convo 97c03150`).
  - **Inference Wave 1 Core (`IE-01` `psionic#1227`, `IE-02` `#14645`, `IE-04` `psionic#1229`, `IE-05` `psionic#1230`, `IE-09` `psionic#1233`, `IE-18` `psionic#1238`, `#14638` CSM Speech):** Shipped (`1762e106`..`96585bea`, `2254454cf9`, `764572b76b`).
  - **Unified `Qwen4` + `Inkling 2 Mini` Serving & Live `/playground` (`PI-01..PI-08`):** Shipped (`psionic@8cf5ac56`, `psionic@4e09cfc9`, `openagents@25175238fe`).
- **Active Right Now (`Wave R0` Lock):**
  - `convo 35ba13b3` (`../psionic-r12`) is actively finishing `R12` (`v16` surgical champion + `BF16` & `NVFP4` Spellbreaker head-to-head) on **`oa-serve-asia`**, **`oa-serve-us`**, and **`psionic/platform/qwen4-tpu-serve.cc`**.
  - **Wave R1 (`5` lanes below) has ZERO overlap with `35ba13b3` and can be launched immediately right now.**

---

## 2. Master 5-Wave Schedule (`18` Zero-Collision Lanes → `30/30` Open Issues Completed)

Every wave enforces **strict single-writer file locks** (`qwen4-cuda.c`, `qwen4-serve.c`, `qwen4-tpu-serve.cc`, `psionic/check.sh`, `inferenceRoutes.ts`) and **exclusive accelerator locks** (`oa-conf-h100-us-1`, `g4-standard-48`, `oa-serve-us`, `oa-serve-asia`, `local-m5`):

| Wave | Pack Index | Parallel Lanes | Concrete Issues Closed | Tracking Epics Closed |
|---|---|---:|---|---|
| **Wave R1** *(Launch Now)* | [`wave-r1-5lanes/README.md`](./wave-r1-5lanes/README.md) & [`stage2a-swarm-3lanes/README.md`](./stage2a-swarm-3lanes/README.md) | **5** (`R1-L1..L5`) | `openagents#14661` (`OO-07`), `psionic#1242` (`OO-11`), `openagents#14663` (`OO-17`), `psionic#1228` (`IE-03`/`OO-04`), `openagents#14648` (`IE-14`), `openagents#14635` + `#14637`/`#14639` *(eng; studio/votes in `NEEDS_OWNER.md`)* | — |
| **Wave R2** *(After R1 + `35ba13b3`)* | [`wave-r2-4lanes/README.md`](./wave-r2-4lanes/README.md) | **4** (`R2-L1..L4`) | `openagents#14646` (`IE-06`), `psionic#1237` (`IE-17`/`OO-05`), `psionic#1231` (`IE-07`), `psionic#1211`, `openagents#14649` (`IE-15`) | **`openagents#14651`** (*Wave 1*), **`psionic#1212`** (*Surgical LoRA*) |
| **Wave R3** *(After R2)* | [`wave-r3-3lanes/README.md`](./wave-r3-3lanes/README.md) | **3** (`R3-L1..L3`) | `psionic#1241` (`OO-06`), `psionic#1232` (`IE-08`), `psionic#1236` (`IE-12`) | **`openagents#14652`** (*Wave 2*) |
| **Wave R4** *(After R3)* | [`wave-r4-3lanes/README.md`](./wave-r4-3lanes/README.md) | **3** (`R4-L1..L3`) | `psionic#1234` (`IE-10`), `psionic#1235` (`IE-11`), `psionic#1239` (`IE-19`), `openagents#14662` (`OO-15`) | **`openagents#14653`** (*Wave 3*) |
| **Wave R5** *(After R4)* | [`wave-r5-3lanes/README.md`](./wave-r5-3lanes/README.md) | **3** (`R5-L1..L3`) | `psionic#1243` (`OO-16`), `psionic#1240` (`IE-20`), `openagents#14664` (`OO-22`/`IE-16 v2`) | **`openagents#14654`** (*Wave 4*), **`openagents#14655`** (*Inference Master*), **`openagents#14665`** (*One Organism*) |
| **Web UI Track (`SWUI`)** *(Orthogonal)* | [`swui-3lanes/README.md`](./swui-3lanes/README.md) | **3** (`SWUI-L1..L3`) | `openagents#14667`–`#14672` (`SWUI-01..06`: `PlatformConsoleShell`, canonical `/playground` 4-Plane selector, `1080px` `/swarm` showcase, PirateFace proxy & unified Swarm/Forge) | **`openagents#14673`** (*Sleek Swarm, PirateFace & GPUtopia UI*) |
| **Zealot v1 (`ZL`)** *(Active From-Scratch Model)* | [`zealot-v1-6lanes/README.md`](./zealot-v1-6lanes/README.md) & [`psionic-zealot.project.json`](./zealot-v1-6lanes/psionic-zealot.project.json) | **6 + 1** (`ZL-00..05` + `WEB-PUBPROJ`) | `openagents#14998` (`ZL-00`), `psionic#1293` (`ZL-01`), `psionic#1294` (`ZL-02`), `openagents#14999` (`ZL-03`), `psionic#1295` (`ZL-04`), `openagents#15000` (`ZL-05`), `openagents#15001` (`WEB-PUBPROJ`) | **`openagents#15003`** (*Zealot v1 Epic* · Milestone `#15` & `psionic` Milestone `#7`) |
| **Modular Models v1 (`MM`)** *(Cartridges, Mutual `Null(U)` & `Engram` Overlays)* | [`modular-models-6lanes/README.md`](./modular-models-6lanes/README.md) & [`../2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md`](../2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md) | **6** (`MM-01..06`, `M0` 3 lanes ready now) | `psionic#1296` (`MM-01`), `psionic#1297` (`MM-02`), `psionic#1298` (`MM-03`), `openagents#15008` (`MM-04`), `openagents#15009` (`MM-05`), `openagents#15010` (`MM-06`) | **`openagents#15007`** (*Modular Models v1 Epic* · Milestone `#16` & `psionic` Milestone `#8`) |

---

## 3. Copy-Paste Launch Prompts (Same 1-Line Pattern Used in `fd39bb6b`, `a54850dc`, `97c03150`)

### Wave R1 — Launch All 5 Chats Immediately Now

- **Chat `R1-L1` (`OO-07` · `openagents#14661`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r1-5lanes/README.md and origin/main:docs/psionic/delegation/stage2a-swarm-3lanes/lane-1-ir7-bep52-nipxp-oo07.md in full, and execute Lane R1-L1 end-to-end strictly within its worktree, file-ownership, and port (19401-19410) contract.
  ```
- **Chat `R1-L2` (`OO-11` · `psionic#1242`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r1-5lanes/README.md and origin/main:docs/psionic/delegation/stage2a-swarm-3lanes/lane-2-split-and-wan-moa-oo11.md in full, and execute Lane R1-L2 end-to-end strictly within its worktree, file-ownership, and port (19501-19510) contract.
  ```
- **Chat `R1-L3` (`OO-17` · `openagents#14663`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r1-5lanes/README.md and origin/main:docs/psionic/delegation/stage2a-swarm-3lanes/lane-3-dual-ledger-settlement-oo17.md in full, and execute Lane R1-L3 end-to-end strictly within its worktree, file-ownership, and port (19601-19610) contract.
  ```
- **Chat `R1-L4` (`IE-03` + `IE-14` · `psionic#1228` + `openagents#14648`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r1-5lanes/README.md and origin/main:docs/psionic/delegation/wave-r1-5lanes/lane-4-h100-sgmv-and-canary-ie03-ie14.md in full, and execute Lane R1-L4 end-to-end strictly within its worktree, file-ownership, oa-conf-h100-us-1 lock, and port (19701-19710) contract.
  ```
- **Chat `R1-L5` (`Sarah Local Voice` · `openagents#14635`, `#14637`, `#14639`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r1-5lanes/README.md and origin/main:docs/psionic/delegation/wave-r1-5lanes/lane-5-sarah-local-voice-surgery.md in full, and execute Lane R1-L5 end-to-end strictly within its worktree, file-ownership, local Metal GPU lock, and port (19801-19810) contract.
  ```

---

### Wave R2 — Launch All 4 Chats Once Wave R1 + `convo 35ba13b3` Finish

- **Chat `R2-L1` (`IE-06` + `IE-17` · `openagents#14646` + `psionic#1237` → Closes `#14651`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r2-4lanes/README.md and origin/main:docs/psionic/delegation/wave-r2-4lanes/lane-1-tpu-prefix-lora-metrics-ie06-ie17.md in full, and execute Lane R2-L1 end-to-end strictly within its worktree, file-ownership, oa-serve-us lock, and port (19411-19420) contract.
  ```
- **Chat `R2-L2` (`IE-07` · `psionic#1231`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r2-4lanes/README.md and origin/main:docs/psionic/delegation/wave-r2-4lanes/lane-2-hopper-fp8-wgmma-fa3-ie07.md in full, and execute Lane R2-L2 end-to-end strictly within its worktree, file-ownership, oa-conf-h100-us-1 lock, and port (19511-19520) contract.
  ```
- **Chat `R2-L3` (`Multi-Model Surgery Factory` · `psionic#1211` → Closes `psionic#1212`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r2-4lanes/README.md and origin/main:docs/psionic/delegation/wave-r2-4lanes/lane-3-multimodel-surgery-factory-1211.md in full, and execute Lane R2-L3 end-to-end strictly within its worktree, file-ownership, oa-serve-asia lock, and port (19611-19620) contract.
  ```
- **Chat `R2-L4` (`IE-15` · `openagents#14649`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r2-4lanes/README.md and origin/main:docs/psionic/delegation/wave-r2-4lanes/lane-4-cloud-voice-and-vlm-cluster-ie15.md in full, and execute Lane R2-L4 end-to-end strictly within its worktree, file-ownership, and port (19711-19720) contract.
  ```

---

### Wave R3 — Launch All 3 Chats Once Wave R2 Finishes

- **Chat `R3-L1` (`OO-06` · `psionic#1241`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r3-3lanes/README.md and origin/main:docs/psionic/delegation/wave-r3-3lanes/lane-1-tassadar-exec-vm-decode-oo06.md in full, and execute Lane R3-L1 end-to-end strictly within its worktree, file-ownership, oa-serve-us lock, and port (19421-19430) contract.
  ```
- **Chat `R3-L2` (`IE-08` · `psionic#1232` → Closes `#14652`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r3-3lanes/README.md and origin/main:docs/psionic/delegation/wave-r3-3lanes/lane-2-blackwell-nvfp4-mxfp8-fa4-ie08.md in full, and execute Lane R3-L2 end-to-end strictly within its worktree, file-ownership, g4-standard-48 sm_120 lock, and port (19521-19530) contract.
  ```
- **Chat `R3-L3` (`IE-12` · `psionic#1236`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r3-3lanes/README.md and origin/main:docs/psionic/delegation/wave-r3-3lanes/lane-3-dflash2-block-drafter-ie12.md in full, and execute Lane R3-L3 end-to-end strictly within its worktree, file-ownership, oa-conf-h100-us-1 lock, and port (19621-19630) contract.
  ```

---

### Wave R4 — Launch All 3 Chats Once Wave R3 Finishes

- **Chat `R4-L1` (`IE-10` + `IE-11` · `psionic#1234` + `psionic#1235`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r4-3lanes/README.md and origin/main:docs/psionic/delegation/wave-r4-3lanes/lane-1-gpu-speculation-kc-mtp-ast-ie10-ie11.md in full, and execute Lane R4-L1 end-to-end strictly within its worktree, file-ownership, GPU locks, and port (19431-19440) contract.
  ```
- **Chat `R4-L2` (`IE-19` · `psionic#1239` → Closes `#14653`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r4-3lanes/README.md and origin/main:docs/psionic/delegation/wave-r4-3lanes/lane-2-tpu-mtp-ngram-speculation-ie19.md in full, and execute Lane R4-L2 end-to-end strictly within its worktree, file-ownership, oa-serve-us lock, and port (19531-19540) contract.
  ```
- **Chat `R4-L3` (`OO-15` · `openagents#14662`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r4-3lanes/README.md and origin/main:docs/psionic/delegation/wave-r4-3lanes/lane-3-tassadar-w4-rollout-factory-oo15.md in full, and execute Lane R4-L3 end-to-end strictly within its worktree, file-ownership, and port (19631-19640) contract.
  ```

---

### Wave R5 (Capstone) — Launch All 3 Chats Once Wave R4 Finishes

- **Chat `R5-L1` (`OO-16` · `psionic#1243`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r5-3lanes/README.md and origin/main:docs/psionic/delegation/wave-r5-3lanes/lane-1-diloco-byzantine-quarantine-oo16.md in full, and execute Lane R5-L1 end-to-end strictly within its worktree, file-ownership, oa-serve-asia lock, and port (19441-19450) contract.
  ```
- **Chat `R5-L2` (`IE-20` · `psionic#1240`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r5-3lanes/README.md and origin/main:docs/psionic/delegation/wave-r5-3lanes/lane-2-tpu-v2-zero-flip-daemon-ie20.md in full, and execute Lane R5-L2 end-to-end strictly within its worktree, file-ownership, oa-serve-us lock, and port (19541-19550) contract.
  ```
- **Chat `R5-L3` (`OO-22` / `IE-16 v2` · `openagents#14664` → Closes `#14654`, `#14655`, `#14665`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/wave-r5-3lanes/README.md and origin/main:docs/psionic/delegation/wave-r5-3lanes/lane-3-unified-tco-standby-controller-oo22.md in full, and execute Lane R5-L3 end-to-end strictly within its worktree, file-ownership, and port (19641-19650) contract.
  ```

---

### Sleek Swarm, PirateFace & GPUtopia Web UI Track (`SWUI-L1..L3` · Epic `#14673`)

`SWUI-L1` and `SWUI-L2` have `0%` file overlap with `Waves R1–R5` and with each other; `SWUI-L3` runs once `R1-L1..L3` (`OO-07`, `OO-11`, `OO-17`) and `SWUI-L1` + `SWUI-L2` merge.

- **Chat `SWUI-L1` (`SWUI-02` + `SWUI-03` · `openagents#14668` + `#14669`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/swui-3lanes/README.md and origin/main:docs/psionic/delegation/swui-3lanes/lane-1-console-shell-and-playground-swui02-03.md in full, and execute Lane SWUI-L1 end-to-end strictly within its worktree, file-ownership, and port (19811-19820) contract.
  ```
- **Chat `SWUI-L2` (`SWUI-04` · `openagents#14670`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/swui-3lanes/README.md and origin/main:docs/psionic/delegation/swui-3lanes/lane-2-public-swarm-showcase-and-models-swui04.md in full, and execute Lane SWUI-L2 end-to-end strictly within its worktree, file-ownership, and port (19821-19830) contract.
  ```
- **Chat `SWUI-L3` (`SWUI-01` + `SWUI-05` + `SWUI-06` · `openagents#14667` + `#14671` + `#14672` → Closes `#14673`):**
  ```text
  git fetch origin main, read origin/main:docs/psionic/delegation/swui-3lanes/README.md and origin/main:docs/psionic/delegation/swui-3lanes/lane-3-pirateface-proxy-mesh-unify-and-ship-swui01-05-06.md in full, and execute Lane SWUI-L3 end-to-end strictly within its worktree, file-ownership, and port (19831-19840) contract.
  ```
