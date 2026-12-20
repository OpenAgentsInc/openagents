# Graphene Grotto × OpenAgents: Unreal Engine Pivot & Dogfooding Plan

**Status:** Active engineering specification (2026-12-20)  
**Scope:** Retiring the legacy Metaverse Engine, shifting primary game development to Unreal Engine, and dogfooding OpenAgents Cloud Projects, Psionic Code, and the Plugin System vNext (`openagents.plugin.manifest.v2`) to drive rapid Unreal Engine delivery for Graphene Grotto’s flagship title, *Splicebots*.

---

## 1. Strategic Context

OpenAgents, Inc. has taken a **20% equity stake** in **Graphene Grotto**, an independent game studio building *Splicebots*.

- **Clean IP boundary:** OpenAgents, Inc. retains 100% ownership of all OpenAgents platform technology, agent pipelines, runtime infrastructure, and Unreal Engine tooling/bridges. Graphene Grotto owns *Splicebots*-specific creative and game assets and operates independently on standard outside-vendor terms, with royalty-free showcase rights for OpenAgents demos and marketing.
- **Engine pivot:** OpenAgents is **retiring and sunsetting its previous custom Metaverse Engine** (the legacy `metaverse/*` renderer, web Mars sandbox prototypes, and `Effect-3D` viewer specs). Primary game development and 3D authoring work is shifting to **Unreal Engine (UE 5.x)**.
- **Dogfooding loop:** Rather than treating game production as an ad-hoc side workflow, we are driving the entire Unreal Engine pipeline through OpenAgents’ own products:
  1. **OpenAgents Cloud API, Teams & Environments** (`https://openagents.com/api/teams`, `/api/environments`, `/api/chat/environments/v1`) — where the private **`Graphene Grotto`** Team (`2ba68830-1e66-4e8d-9c82-efca9a553d9a`, slug `graphene-grotto`, `pro`, members `chris@openagents.com` and `kikidesignsfun@gmail.com`) and default sandbox Environment (`a8edfb75-21a1-43ad-b466-1fcb789ab4b0`, attached repos `OpenAgentsInc/openagents`, `OpenAgentsInc/SPLICEBOTS`, `OpenAgentsInc/cakbags`) are already live.
  2. **Psionic Code** (`apps/psionic-code`, `v05-cloud` build), authenticated via OpenAgents Cloud login (`~/.openagents/psionic-code/auth.json`) with 100% of inference routed through `https://openagents.com/api/v1`, now wired directly to the OpenAgents Control-Plane API via `psi cloud` and the `openagents_cloud` agent tool.
  3. **OpenAgents Plugin System vNext** (`PLG-01`..`PLG-06`), used next to build and iterate on a **private, internal-only Unreal Engine plugin** enabled strictly for our own accounts/workspaces right now.

---

## 2. Immediate Target Milestone (Today, Dec 20, 2026 → Jan 15, 2027)

Our first live end-to-end proof of this workflow is Graphene Grotto’s **World Look** brief (`"Salt Flat Dusk"`) toward the **January 15, 2027 *Splicebots* Steam page vertical slice**:

- **Art direction in one line:** *"Astroneer’s shapes with Sky’s light."*
- **End-of-day goal (Dec 20, 2026):** Drive Unreal Engine directly from **Psionic Code** through our private Unreal Engine plugin to assemble the `"Salt Flat Dusk"` scene and capture **3 Steam-page-ready Photo Mode screenshots** (tiny Explorer figure, monumental distant rock slab, cool grey haze, pastel mauve-to-amber dusk sky, shallow reflective salt-flat water, matte painted low-poly boulders, drill-less Digger with single glowing core light).
- **Full technical and scene specification:** See [unreal-plugin-and-salt-flat-dusk-spec.md](unreal-plugin-and-salt-flat-dusk-spec.md).

---

## 3. What Exists on `main` Today vs. What Must Pivot or Be Built

A survey of `origin/main` shows that most core building blocks already exist, while a few targeted bridges and deprecations are required to get the end-to-end Unreal Engine workflow live immediately.

| Layer | Exists Today on `main` | Required Pivot / Immediate Work |
|---|---|---|
| **Legacy Metaverse / 3D Worlds** | Legacy specs in `docs/desktop/2026-11-20-gamebuilder-3d-worlds-audit.md`, `docs/desktop/metaverse-viewer-and-gamebuilder-pane-spec.md`, `docs/desktop/2026-11-30-effect-3d-inference-hud-spec.md`; legacy protocol schemas `protocols/proto/coder/desktop-metaverse-*.json`; legacy GameBuilder bridge comment in `apps/desktop/src/main/desktopExtendedServices.ts`. | **Sunset / freeze.** Stop investing rendering or scene work in the legacy custom Metaverse Engine and web Mars sandbox. Keep registered wire shapes untouched until formally deprecated so `wire-check` stays green; route all new 3D/game-authoring work through the Unreal Engine plugin. |
| **OpenAgents Cloud Auth** | `apps/psionic-code/src/auth/openagentsAuth.ts` supports WorkOS browser PKCE OAuth, headless email magic code, and `oa_live_*` / `oa_at_*` API keys stored in `~/.openagents/psionic-code/auth.json` with auto-refresh. `apps/psionic-code/src/capabilities/cloud.live.ts` routes inference to `https://openagents.com/api/v1`. | **Ready to use.** Verify active cloud login via `psi` against `https://openagents.com` and confirm model catalog + credits before driving Unreal tasks. |
| **OpenAgents Cloud Teams, Environments & Control Plane** | Live on `https://openagents.com`: Team `graphene-grotto` (`2ba68830-1e66-4e8d-9c82-efca9a553d9a`) + Default Environment `a8edfb75-21a1-43ad-b466-1fcb789ab4b0` (`OpenAgentsInc/openagents`, `OpenAgentsInc/SPLICEBOTS`, `OpenAgentsInc/cakbags`) via `/api/teams`, `/api/teams/:id`, `/api/environments`, `/api/chat/environments/v1`, `/api/v1/conversations`. *(Note: standalone `GET/POST /api/projects` is not deployed on prod; only `/api/projects/:id/mcp/*` routes exist in OpenAPI.)* | **Implemented (`#14942`, `#14943`):** `psi cloud` CLI (`whoami`, `status`, `teams`, `team`, `envs`, `env`, `hosts`, `conversations`, `use`, `unbind`, `api`) + workspace binding (`.openagents/cloud.json`) + `openagents_cloud` agent tool, shipped in the installed `0.5.0-rc.1` `v05-cloud` binary. |
| **Plugin System vNext (`PLG-01`..`PLG-06`)** | Full 4-tier manifest (`openagents.plugin.manifest.v2` in `packages/shared/src/plugin-vnext.ts`), 10 capability slots (`skills`, `commands`, `agents`, `hooks`, `mcpServers`, `lspServers`, `cliShims`, `mods`, `uiApps`, `evalSuites`), SHA-256 quarantine (`apps/psionic-code/src/plugins/quarantine.ts`), deterministic scope precedence (`admin > profile > user > workspace` in `namespaceResolver.ts`), and full `psi plugin` CLI (`cliController.ts`). | **Build private Unreal Engine plugin (P0):** Author `openagents/unreal-engine` locally as a `declarative` / `first-party-effect` v2 plugin, keep it **unpublished** (never broadcast to Nostr `NIP-EXT` `kind:3184` or the public clearinghouse), and enable it strictly in our local `user` / `workspace` (or `admin`) scope via `psi plugin install` + `psi plugin approve`. |
| **Unreal Engine Execution Bridge** | No Unreal Engine plugin or MCP server exists in `openagents` yet. | **Build minimal UE 5.x bridge (P0):** Implement a local `stdio` MCP server + CLI shim inside the private plugin that drives Unreal Editor via UE’s Python Remote Execution / Remote Control HTTP API (`127.0.0.1:30010`) with a headless `UnrealEditor-Cmd` fallback, exposing deterministic scene-authoring, camera/Photo Mode, and high-res screenshot tools. |

---

## 4. Minimum Refactor & Workflow Rollout Plan

### Phase 0 — Cloud Account, Team & Environment Verification (Live)
1. Verified live **`Graphene Grotto`** Team (`2ba68830-1e66-4e8d-9c82-efca9a553d9a`) and Default Environment (`a8edfb75-21a1-43ad-b466-1fcb789ab4b0`, `OpenAgentsInc/SPLICEBOTS`) on `https://openagents.com`.
2. Verified active Psionic Code cloud login (`~/.openagents/psionic-code/auth.json` → `psi whoami`, `psi cloud teams`, `psi cloud team graphene-grotto`, `psi cloud envs`).

### Phase 1 — Psionic Code OpenAgents Cloud API CLI & Agent Tool (`#14942`, `#14943`)
Implemented strictly behind `#capabilities/cloud` / `__PSIONIC_FEATURE_CLOUD__` so `verify:purity` for local-only builds remains 100% green:
- `psi cloud whoami | status | teams | team <slug> | envs | env <name> | hosts | conversations | use <team> | unbind | api <METHOD> <path>`
- Workspace binding persisted in `.openagents/cloud.json` and exposed to agent sessions via the `openagents_cloud` workspace tool.
- Built and installed the `0.5.0-rc.1` `v05-cloud` `psi` binary on PATH.

### Phase 2 — Private Unreal Engine Plugin (`openagents/unreal-engine`) (Today)
Scaffold and install a private `openagents.plugin.manifest.v2` bundle enabled **only for us**:
- Never publish to `pluginClearingRoutes.ts` or public `NIP-EXT` relays.
- Register via `psi plugin install <local-plugin-dir>`, validate with `psi plugin validate` and `psi plugin test`, and explicitly approve the SHA-256 quarantine digests for its `mcpServers` / `cliShims` with `psi plugin approve`.
- Provide 4 core MCP tools (`ue_status`, `ue_run_python`, `ue_photo_mode`, `ue_screenshot`) plus the `unreal-salt-flat-dusk` skill so Psionic Code can author levels, tune lighting/fog/water/materials, and inspect rendered PNGs in a tight autonomous visual loop.

### Phase 3 — Drive `"Salt Flat Dusk"` & Capture Steam Screenshots in Unreal Engine (Today, EOD)
Run Psionic Code against the `graphene-grotto` project with `openagents/unreal-engine` enabled:
1. Generate/update the `SaltFlatDusk` Unreal Engine level from idempotent Unreal Python scripts executed through `ue_run_python`.
2. Switch to low/wide Photo Mode camera presets via `ue_photo_mode` and capture high-res PNGs via `ue_screenshot`.
3. Inspect the actual rendered PNGs against all 13 `Show me` criteria in [unreal-plugin-and-salt-flat-dusk-spec.md](unreal-plugin-and-salt-flat-dusk-spec.md) and iterate until 3 Steam-page-ready dusk screenshots pass visual review.

---

## 5. Deprecation Policy for the Legacy Metaverse Engine

- **No new feature work** lands in the legacy Metaverse Engine or web Mars sandbox.
- **No silent breakage of existing repo gates:** Legacy protocol files (`protocols/proto/coder/desktop-metaverse-*.json`) and existing desktop service wrappers remain intact until scheduled cleanup commits remove them along with their `registry.json` entries and pass `tool.sh wire-check` + `pnpm --dir apps/desktop typecheck`.
- **Single source of truth for game tooling going forward:** All game-authoring primitives (scene construction, lighting, look-dev, cameras, screenshots, packaging) live inside the **Unreal Engine plugin** driven by **Psionic Code**.

---

## 6. Related Documents

- [Salt Flat Dusk — Unreal Engine 5.9 Screenshot Gallery](salt-flat-dusk-shots.md)
- [Unreal Engine Plugin & "Salt Flat Dusk" Technical Spec](unreal-plugin-and-salt-flat-dusk-spec.md)
- [Repository Map](../REPO-MAP.md)
- [Projects Simplification Audit](../audits/2026-12-07-projects-simplification-audit.md)
- [Legacy GameBuilder & 3D Worlds Audit (Superseded)](../desktop/2026-11-20-gamebuilder-3d-worlds-audit.md)
- [Legacy Metaverse Viewer & GameBuilder Pane Spec (Superseded)](../desktop/metaverse-viewer-and-gamebuilder-pane-spec.md)
