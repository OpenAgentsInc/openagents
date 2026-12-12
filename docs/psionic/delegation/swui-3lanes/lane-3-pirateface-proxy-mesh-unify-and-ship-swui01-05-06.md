# SWUI · Lane 3 Delegation Brief — PirateFace Web Proxy, 4-Plane `MeshService`, Unified Web/Desktop Swarm & End-to-End Ship (`openagents#14667` + `#14671` + `#14672` → Closes Epic `#14673`)

You are **Lane SWUI-L3** of the 3-lane **Swarm, PirateFace & GPUtopia Sleek Web UI** push (Master Epic [`openagents#14673`](https://github.com/OpenAgentsInc/openagents/issues/14673)), launching after `Wave R1` (`OO-07`, `OO-11`, `OO-17`) and `SWUI-L1` + `SWUI-L2` merge to `origin/main`. Your mission is to wire everything together end-to-end and close **`#14667`**, **`#14671`**, **`#14672`**, and **Master Epic `#14673`**:
1. **`SWUI-01` ([`OpenAgentsInc/openagents#14667`](https://github.com/OpenAgentsInc/openagents/issues/14667)):** Add `60s`-SWR passkey-free `GET /api/mesh/pirateface/{pyramid,search}` & `POST /api/mesh/pirateface/by-sha256` routes in `meshRoutes.ts` + `MeshService.ts`, and refresh `MESH_SUPPORTED_MODELS` (`Qwen4 v15`, `Inkling 2 Mini 64K/1M/Base`, `mesh-moa`) + live 4-Plane `oa-fleet-router` topology projection (`Plane 0..3`). Zero Convex schema changes!
2. **`SWUI-05` ([`OpenAgentsInc/openagents#14671`](https://github.com/OpenAgentsInc/openagents/issues/14671)):**
   - Redirect `/mesh/playground` → `/playground` (preserving `?model=`/`?tier=`) and render unauthenticated `/mesh` via `SWUI-L2`'s sleek `SwarmShowcasePage`!
   - Eliminate the `"No desktops"` dead end in `swarmReadOnlyView.ts` / `MeshPage.ts`: embed live `PirateFaceSwarmPyramid` + `PirateFaceSearchSheet` for **all** Web/Mobile/Desktop users, add **remote `Seed` / `Pause` / `Resume` over `DesktopHostHub`** when paired hosts exist, unify split `activeView === "swarm"` / `"mesh"` in `mainShellView.ts`, and wire `Test in Playground` (`/playground?model=ckpt:<id>`) + `Publish to PirateFace` (`btmh` + `.psig`) on completed `Forge` jobs!
3. **`SWUI-06` ([`OpenAgentsInc/openagents#14672`](https://github.com/OpenAgentsInc/openagents/issues/14672)):** Full screen-inventory sync (`docs/design/screens/mesh.md`), `pnpm --dir apps/web shots` visual review across all routes at `1440x900` & `390x844`, Electron `apps/desktop/build.sh` + `swarmSmokeE2E`, and `openagents.com` deployment verification.

---

## 1. Strict Resource, File & Non-Collision Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/openagents` ONLY — NEVER edit `/Users/christopherdavid/work/openagents`):**
  ```bash
  git -C /Users/christopherdavid/work/openagents -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-swui-lane3-wireup origin/main
  ```
- **Allowed File Write Scope:**
  - `packages/shared/src/mesh.ts`
  - `apps/web/src/server/{MeshService.ts,routes/meshRoutes.ts,routes/routeAuth.ts}`
  - `apps/web/src/client/pages/MeshPage.ts`, `apps/web/src/client/slices/{MeshSlice.ts,SettingsAndOverlaysSlice.ts}`
  - `apps/web/src/client/app/views/{mainShellView.ts,swarmReadOnlyView.ts,swarmClientView.ts}`
  - `packages/ui/src/desktop-kit/{MeshWorkspaceView.ts,meshWorkspaceSupplyTabs.ts,meshWorkspaceConsumeTabs.ts}` *(connecting PirateFace pyramid/search & Forge actions into `SWUI-L1`'s tokenized shell)*
  - `docs/design/screens/{mesh.md,screen-paths.json,duplicate-actions.allow.json}`
  - `apps/web/src/tests/{MeshRoutes.test.ts,MeshWorkspaceClient.test.ts,SwarmReadOnlyMonitor.play.test.ts}`
  - Do **NOT** touch `apps/web/convex/` or `apps/web/confect/` (existing tables suffice — zero Convex drift!) and do **NOT** touch `OpenAgentsInc/psionic`.
  - Loopback ports: **`19831–19840` ONLY** · Scratch dir: `/tmp/oa-swui-l3`.

---

## 2. Step-by-Step Mission

Read `docs/design/DESIGN-BIBLE.md`, `docs/psionic/2026-12-12-swarm-pirateface-gputopia-sleek-web-ui-plan.md`, and `timeout 30 gh issue view` for `14667`, `14671`, `14672`, and `14673` first.

### Step 1: Passkey-Free PirateFace Web Proxy & Live 4-Plane `MeshService` (`SWUI-01` / `#14667`)
1. Obey strict Effect v4 + Oxlint rules (`0` `console.*`, `0` `Date.now()` — use `Clock`, `0` `*Unsafe`, `0` `new Promise`) and strict v1.0 USD-only JSON (`0` `sats`/`Bitcoin`/`Lightning`/`Wallet` fields; preserve `OO-17`'s `swarmDualLedgerSettlement.ts` integration in `MeshService.ts`!).
2. Add `GET /api/mesh/pirateface/pyramid`, `GET /api/mesh/pirateface/search`, and `POST /api/mesh/pirateface/by-sha256` (`public` in `routeAuth.ts`, `60s` SWR in-memory cache, `4s` upstream timeout, tracker passkey redaction, deterministic fallback snapshot on upstream timeout) and update `MESH_SUPPORTED_MODELS` + 4-Plane `oa-fleet-router` topology projection in `MeshService.ts`.

### Step 2: Unify Web/Desktop Swarm, Remote Desktop Seeding & `Forge -> PirateFace -> Playground` (`SWUI-05` / `#14671`)
1. Redirect `/mesh/playground` → `/playground` (preserving `?model=`/`?tier=`), and render unauthenticated `/mesh` using `SwarmShowcasePage` (`SWUI-L2`).
2. Upgrade `/mesh/network` (`PirateFace` sub-lens) & `swarmReadOnlyView.ts` / `mainShellView.ts` so:
   - Unpaired web visitors see live `PirateFaceSwarmPyramid` + `PirateFaceSearchSheet` + `Copy magnet (btmh)` / `Pair device` (zero `"No desktops"` dead end!).
   - Paired web/mobile users see live `SwarmThroughputSparkline`, multi-shard GGUF grouping, and remote `Seed` / `Pause` / `Resume` buttons dispatched via `DesktopHostHub`.
   - Completed `Forge` jobs (`status === "done"`) expose **`Test in Playground`** (`/playground?model=ckpt:<jobId>`) and **`Publish to PirateFace`** (`btmh` + `#1216` `.psig` manifest).
3. Update `docs/design/screens/mesh.md` (`pnpm --dir apps/web check:ui` green).

### Step 3: Full E2E Verification, Visual Shots Audit & Production Ship (`SWUI-06` / `#14672` → Closes `#14673`)
1. Run `pnpm lint`, `pnpm check:packages && pnpm test:packages`, `pnpm --dir apps/web verify`, `pnpm --dir apps/web check:ui`, `pnpm audit:wordiness:check && pnpm design:lint:check`, and `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`.
2. Run `pnpm --dir apps/web shots` (+ headless `--keep` shots of `/swarm`, `/playground`, `/models/qwen4-35b-a3b`, `/mesh/earn`, `/mesh/network`, `/mesh/forge`, `/mesh/api`, `/mesh/credits` at `1440x900` & `390x844`), **read every generated PNG yourself**, and report rendered word counts & `0` crypto/sats verification (`DevWalletBridge.test.ts` green).
3. Run `apps/desktop/build.sh` / `swarmSmokeE2E.ts`, rebase `/Users/christopherdavid/work/oa-swui-lane3-wireup` onto `origin/main`, pass `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, push `HEAD:main`, bump `vendor/openagents` in `~/work/openagents.com` if clean & verify live `https://openagents.com/swarm` + `/playground`, close **`#14667`**, **`#14671`**, **`#14672`**, and **Master Epic `#14673`**, and clean up.
