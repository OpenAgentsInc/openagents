# SWUI · Lane 1 Delegation Brief — Shared `PlatformConsoleShell`, Tokenized Darklit Mesh Views & Canonical `/playground` w/ 4-Plane Selector (`openagents#14668` + `#14669`)

You are **Lane SWUI-L1** of the 3-lane **Swarm, PirateFace & GPUtopia Sleek Web UI** push (Master Epic [`openagents#14673`](https://github.com/OpenAgentsInc/openagents/issues/14673)). Your mission is to ship and close **both**:
1. **`SWUI-02` ([`OpenAgentsInc/openagents#14668`](https://github.com/OpenAgentsInc/openagents/issues/14668)):** Extract `ModelPlayground.ts`'s sleek collapsible 3-column workbench chrome (`leftOpen` navigation rail + top bar + mobile drawer) into a shared `@openagentsinc/ui/showcase` **`PlatformConsoleShell`**, replace raw inline `.style({...})` dictionaries across `MeshWorkspaceView.ts`, `meshWorkspaceSupplyTabs.ts`, and `meshWorkspaceConsumeTabs.ts` with clean tokenized classes in `packages/ui/styles/darklit-showcase.css`, and fix `PirateFaceSwarmPyramid.ts:109` `fontSize: 11` → `12` (`Inter Variable` floor).
2. **`SWUI-03` ([`OpenAgentsInc/openagents#14669`](https://github.com/OpenAgentsInc/openagents/issues/14669)):** Make `/playground` the **single canonical Playground**—omitting the redundant `<textarea>` `"playground"` pill from `MeshWorkspaceView` navigation (routing `"Playground"` in `PlatformConsoleShell` straight to `/playground`), pointing `"API Keys"` in `playground.json` to live `/mesh/api` (fixing static `/docs/api-keys`!), exposing `Swarm` (`/mesh/network`), `Earn` (`/mesh/earn`), `Forge` (`/mesh/forge`), and `Credits` (`/mesh/credits`) in the rail, and adding a compact **4-Plane Compute / Privacy Selector** (`Auto`, `My Hardware`, `Confidential TEE`, `Cloud TPU`, `Pylon Swarm`, `Mesh MoA`) + verified execution-plane turn receipt badge in `PlaygroundPage.ts` / `ModelPlayground.ts`!

---

## 1. Strict Resource, File & Non-Collision Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/openagents` ONLY — NEVER edit `/Users/christopherdavid/work/openagents`):**
  ```bash
  git -C /Users/christopherdavid/work/openagents -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-swui-lane1-console origin/main
  ```
- **Exclusive Allowed File Write Scope:**
  - `packages/ui/src/showcase/{PlatformConsoleShell.ts,PlatformConsoleShell.stories.ts,ModelPlayground.ts,ModelPlayground.stories.ts,UiGpuTopiaShowcase.ts,index.ts}`
  - `packages/ui/src/desktop-kit/{MeshWorkspaceView.ts,MeshWorkspaceView.stories.ts,meshWorkspaceSupplyTabs.ts,meshWorkspaceConsumeTabs.ts,meshWorkspaceTypes.ts,PirateFaceSwarmPyramid.ts}`
  - `packages/ui/styles/darklit-showcase.css` and `packages/ui/src/index.ts`
  - `apps/web/src/client/pages/PlaygroundPage.ts`, `apps/web/src/client/lib/playgroundStream.ts`, `apps/web/src/client/content/playground.json`, and `apps/web/src/tests/PlaygroundStream.test.ts`
- **FORBIDDEN Files (Zero Collision With `SWUI-L2`, `SWUI-L3`, & `Wave R1`):**
  - Do **NOT** edit `apps/web/src/client/pages/MeshPage.ts`, `MeshSlice.ts`, or `MeshService.ts` (owned by **`SWUI-L3`** / `R1-L3` — keep `MeshWorkspaceViewOptions` prop types backwards-compatible so `MeshPage.ts` typechecks with zero edits!).
  - Do **NOT** edit `lander.json`, `models.json`, `site-chrome.ts`, `routes.ts`, `ModelsPage.ts`, `ModelDetailPage.ts`, or `publicRouteViews.ts` (owned by **`SWUI-L2`**).
  - Do **NOT** touch `/chat` views, `apps/web/convex/`, or `OpenAgentsInc/psionic`.
  - Loopback ports: **`19811–19820` ONLY** · Scratch dir: `/tmp/oa-swui-l1` · `0 GB` GPU.

---

## 2. Step-by-Step Mission

Read `docs/design/DESIGN-BIBLE.md`, `docs/psionic/2026-12-12-swarm-pirateface-gputopia-sleek-web-ui-plan.md`, `timeout 30 gh issue view 14668 -R OpenAgentsInc/openagents`, `timeout 30 gh issue view 14669 -R OpenAgentsInc/openagents`, `packages/ui/src/showcase/ModelPlayground.ts`, `packages/ui/src/desktop-kit/MeshWorkspaceView.ts`, and `apps/web/src/client/pages/PlaygroundPage.ts` first.

### Step 1: Extract `PlatformConsoleShell` & Tokenize `MeshWorkspaceView` (`SWUI-02` / `#14668`)
1. Obey Darklit v2 (`#000000` `--oa-void`, `--oa-surface-0` `#09090B` rail, `--oa-surface-1` `#0E0E11` cards, `1px` white `8%` hairlines, `Inter Variable` `>= 12px`, `0` ALL-CAPS labels, `0` shadows/glows, `0` resting prose, `Button <= 3w`, `Heading/Label/Tab <= 4w`, `<= 35w` per inspector, `"Log in"` never `"Sign in"`, `0` `sats`/`Bitcoin`/`Lightning`/`Wallet` strings in default v1 UI).
2. Extract `PlatformConsoleShell` in `packages/ui/src/showcase/PlatformConsoleShell.ts` + `.stories.ts` and refactor both `ModelPlaygroundView` and `MeshWorkspaceView` (when `authenticated === true`) to render inside `PlatformConsoleShell`, keeping `MeshWorkspaceViewOptions` 100% backwards-compatible (and keeping `MeshWalletView` strictly omitted unless `options.walletSlot` is explicitly passed!).
3. Replace raw inline `.style({...})` objects across `MeshWorkspaceView.ts`, `meshWorkspaceSupplyTabs.ts`, and `meshWorkspaceConsumeTabs.ts` with clean `oa-mc-*` / `oa-pg-*` classes in `packages/ui/styles/darklit-showcase.css`, and bump `PirateFaceSwarmPyramid.ts:109` default `fontSize` from `11` → `12` (`Inter Variable`).

### Step 2: Upgrade Canonical `/playground` With 4-Plane Routing & Unified Console Rail (`SWUI-03` / `#14669`)
1. Obey strict Effect v4 + Oxlint rules (`0` `console.*`, `0` `Date.now()`, `0` `*Unsafe`, `0` `new Promise`).
2. Add `?model=<id>` and `?tier=<plane>` URL query hydration on mount in `PlaygroundPage.ts` (so `/playground?model=ckpt:abc&tier=tee` pre-selects the checkpoint & plane!).
3. Add a compact **Plane** selector (`Auto`, `My Hardware`, `Confidential TEE`, `Cloud TPU`, `Pylon Swarm`, `Mesh MoA`) in `ModelPlayground.ts`'s right inspector rail, pass the corresponding `@private` / `@tier:tee` / `@tier:tpu` / `@tier:swarm` / `@moa` routing hint in `playgroundStream.ts`, parse `X-OA-Timing` (`plane=0..3,backend=...`), and display the verified plane badge alongside `TTFT` and `tok/s` on assistant turns.
4. Update `apps/web/src/client/content/playground.json` left rail so `API Keys` links to `/mesh/api` and `Swarm` (`/mesh/network`), `Earn` (`/mesh/earn`), `Forge` (`/mesh/forge`), and `Credits` (`/mesh/credits`) appear cleanly in the unified rail.

### Step 3: Verify, Inspect Screenshots, Push & Close `#14668` + `#14669`
1. Run `pnpm lint`, `pnpm check:packages && pnpm test:packages`, `pnpm --dir apps/web typecheck`, Vitest (`PlaygroundStream.test.ts`, `ComponentLibrary.test.ts`), and `pnpm audit:wordiness:check && pnpm design:lint:check`.
2. Capture headless `--keep` screenshots (`./vendor/coax/coax/web/tool.sh shot ... --keep` on loopback `:19811`) of `/playground` (`1440x900` & `390x844`) and `/library` `PlatformConsoleShell` stories, **read the PNGs yourself**, and verify word budgets + visual alignment.
3. Rebase `/Users/christopherdavid/work/oa-swui-lane1-console` onto `origin/main`, pass `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, push `HEAD:main`, close **`#14668`** and **`#14669`** (checking off `SWUI-02` & `SWUI-03` in `#14673`), and remove the worktree + `/tmp/oa-swui-l1`.
