# SWUI · Lane 2 Delegation Brief — Sleek `1080px` Public `/swarm` Showcase, Top-Nav Promotion & `/models/:slug` PirateFace BEP 52 Badges (`openagents#14670`)

You are **Lane SWUI-L2** of the 3-lane **Swarm, PirateFace & GPUtopia Sleek Web UI** push (Master Epic [`openagents#14673`](https://github.com/OpenAgentsInc/openagents/issues/14673)). Your mission is to ship and close **`SWUI-04`** ([`OpenAgentsInc/openagents#14670`](https://github.com/OpenAgentsInc/openagents/issues/14670)):
1. **Top-Nav Promotion (`lander.json` & `packages/shared/src/site-chrome.ts`):** Promote **`Playground`** (`/playground`) and **`Swarm`** (`/swarm`) into the unified public header across `/`, `/models`, `/swarm`, `/download`, `/changelog`, `/blog`, and `/docs` (`Models · Playground · Swarm · Docs · Pricing · Download`).
2. **Sleek `1080px` Public `/swarm` Showcase Page (`SwarmShowcasePage.ts` mounted at `/swarm` in `publicRouteViews.ts`):** Built on the exact `1080px` `oa-landing-container` + `#000000` void + `LandingHeader`/`LandingFooter` + `BentoGrid` (`3599b6efbb`) system:
   - **Interactive Dual-Graph Hero Stage:** 2-way `SegmentedControl` switching between **`Compute planes` (`SplineGraph` across all 4 native OpenAgents planes)** and **`PirateFace weights` (`PirateFaceSwarmPyramid` BitTorrent v2 BEP 52 tracker/DHT/category flow pyramid)** with `15%` focus dimming (`DESIGN-BIBLE.md` Principle 12).
   - **4-Card Asymmetric Darklit `BentoGrid`:** Word-budgeted mosaic (`<= 4w` titles, `<= 16w` summaries, `20px` outer corners / `8px` inner hairlines) highlighting *Four compute planes*, *PirateFace BEP 52 Merkle weights*, *Owner-first Earn Mode (`< 5 ms` preemption)*, and *Surgical LoRA Forge (`86 MiB` SGMV)*—plus a clean CTA into `/mesh/earn` (`Start earning`) or `/playground` (`Open Playground`).
   - **Searchable Open-Weight BEP 52 Catalog Strip:** Flagship models & Surgical LoRAs with `urn:btmh:1220...` copy pill, live seeder count (hydrating non-blockingly from `/api/mesh/overview` & `/api/mesh/pirateface/*` with graceful pinned metadata fallback!), `Try in Playground`, and `Seed in Desktop`.
3. **PirateFace BEP 52 Verification Strip on `/models/:slug` (`ModelDetailPage.ts` + `models.json`):** Display verified BEP 52 `btmh` root + one-click copy, live seeder count, `Try in Playground` (`/playground?model=...`), and `Seed in Desktop` (`openagents://swarm/seed?...` / `/download`) on open-weight model pages (`Qwen4-35B-A3B`, `Inkling-2-Mini`, `Inkling-2-Mini-Base`).

---

## 1. Strict Resource, File & Non-Collision Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/openagents` ONLY — NEVER edit `/Users/christopherdavid/work/openagents`):**
  ```bash
  git -C /Users/christopherdavid/work/openagents -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-swui-lane2-showcase origin/main
  ```
- **Exclusive Allowed File Write Scope:**
  - `packages/shared/src/{site-chrome.ts,routes.ts}` *(adding `Swarm: Route.make("/swarm")`)*
  - `apps/web/src/client/content/{lander.json,models.json,swarm.json}`
  - New `apps/web/src/client/pages/SwarmShowcasePage.ts` and `apps/web/src/client/pages/{ModelsPage.ts,ModelDetailPage.ts}`
  - `apps/web/src/client/app/views/publicRouteViews.ts` and `apps/web/src/styles/site-chrome.css`
  - New `apps/web/src/tests/SwarmShowcasePage.test.ts` and `docs/design/screens/{header.md,home.md}` *(if `pnpm --dir apps/web check:ui` requires header nav inventory sync!)*
- **FORBIDDEN Files (Zero Collision With `SWUI-L1`, `SWUI-L3`, & `Wave R1`):**
  - Do **NOT** edit `packages/ui/**` or `PlaygroundPage.ts` / `playground.json` (owned by **`SWUI-L1`** — import `BentoGrid`, `BentoCard`, `SplineGraph`, `PirateFaceSwarmPyramid`, `SegmentedControl`, `CopyButton`, `LandingHeader`, `LandingFooter` read-only from `@openagentsinc/ui`!).
  - Do **NOT** edit `MeshPage.ts`, `MeshSlice.ts`, `MeshService.ts`, `meshRoutes.ts`, or `mainShellView.ts` (owned by **`SWUI-L3`** / `R1-L3`).
  - Loopback ports: **`19821–19830` ONLY** · Scratch dir: `/tmp/oa-swui-l2` · `0 GB` GPU.

---

## 2. Step-by-Step Mission

Read `docs/design/DESIGN-BIBLE.md`, `docs/psionic/2026-12-12-swarm-pirateface-gputopia-sleek-web-ui-plan.md`, `timeout 30 gh issue view 14670 -R OpenAgentsInc/openagents`, `apps/web/src/client/pages/{ModelsPage,ModelDetailPage}.ts`, `packages/ui/src/{BentoCard,BentoGrid,SplineGraph}.ts`, `packages/ui/src/desktop-kit/PirateFaceSwarmPyramid.ts`, and `packages/shared/src/site-chrome.ts` first.

### Step 1: Unified Public Top Nav (`Playground` & `Swarm`) + `/models/:slug` BEP 52 Strip
1. Obey Darklit v2 + v1.0 USD-only rules (`#000000` ground, `Inter Variable` `>= 12px`, `0` ALL-CAPS labels, `"Log in"` never `"Sign in"`, `0` `sats`/`Bitcoin`/`Lightning`/`Wallet` strings anywhere!).
2. Add `Swarm: Route.make("/swarm")` in `packages/shared/src/routes.ts` and add `{ label: "Playground", href: "/playground" }` + `{ label: "Swarm", href: "/swarm" }` to both `SITE_NAV_LINKS` (`packages/shared/src/site-chrome.ts`) and `lander.json` so every public page (`SiteHeader`, `LandingHeader`, server-rendered docs/pricing/legal) shares one identical header! (Sync `docs/design/screens/header.md` / `home.md` if `check:ui` tracks header links.)
3. Add verified BEP 52 `btmh` (`urn:btmh:1220...`) metadata + `Try in Playground` + `Seed in Desktop` actions to open-weight models in `models.json` and render a clean Darklit verification row on `ModelDetailPage.ts` (hydrating live seeder counts from `/api/mesh/pirateface/by-sha256` with graceful fallback when offline/404).

### Step 2: Build `SwarmShowcasePage.ts` (`1080px` Dual-Graph + `BentoGrid` + BEP 52 Catalog)
1. Obey strict Effect v4 + Oxlint rules (`0` `console.*`, `0` `Date.now()`, `0` `*Unsafe`, `0` `new Promise`).
2. Implement `SwarmShowcasePage.ts` and mount `case "Swarm":` in `publicRouteViews.ts`:
   - Interactive `Compute planes` (`SplineGraph` showing `Plane 0` Paired Devices, `Plane 1` Confidential GPU TEE, `Plane 2` Cloud TPU Fleet, `Plane 3` Community Pylons) ↔ `PirateFace weights` (`PirateFaceSwarmPyramid` with `fontSize: 12`) stage, hydrating live `/api/mesh/overview` & `/api/mesh/pirateface/pyramid` with crisp pinned baseline structure when offline.
   - 4-card asymmetric `BentoGrid` mosaic (`BentoCard` word budgets strictly respected!) + live filterable open-weight BEP 52 catalog rows with `CopyButton` for `btmh` and direct links to `/playground?model=...` & `/mesh/earn`.

### Step 3: Verify, Inspect Screenshots, Push & Close `#14670`
1. Run `pnpm lint`, `pnpm check:packages`, `pnpm --dir apps/web typecheck`, `pnpm --dir apps/web check:ui`, `pnpm audit:wordiness:check && pnpm design:lint:check`, and `SwarmShowcasePage.test.ts`.
2. Capture headless `--keep` screenshots (`1440x900` & `390x844` on `:19821`) of `/swarm` (both `Compute planes` and `PirateFace weights` modes) and `/models/qwen4-35b-a3b`, **read the PNGs yourself**, and verify visual polish + word counts.
3. Rebase `/Users/christopherdavid/work/oa-swui-lane2-showcase` onto `origin/main`, pass `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, push `HEAD:main`, close **`#14670`** (checking off `SWUI-04` in `#14673`), and remove the worktree + `/tmp/oa-swui-l2`.
