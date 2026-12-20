# Technical Specification: Private Unreal Engine Plugin, Cloud Project Binding & `"Salt Flat Dusk"`

**Date:** 2026-12-20  
**Companion to:** [README.md](README.md)  
**Purpose:** Define the minimum concrete contracts needed to (1) bind Psionic Code to the `graphene-grotto` OpenAgents Cloud Project, (2) ship a private, internal-only Unreal Engine plugin on Plugin System vNext (`openagents.plugin.manifest.v2`), and (3) drive Unreal Engine from Psionic Code to deliver Kiki’s `"Salt Flat Dusk"` Steam-page screenshots today.

---

## 1. OpenAgents Cloud Project Binding in Psionic Code

### 1.1 Existing Server Surface (`apps/web`)
OpenAgents Cloud already stores projects in `TeamProjectStore` (`apps/web/src/server/TeamProjectStore.ts`) and exposes project-scoped MCP endpoints in `apps/web/src/mcp/GatewayRoutes.ts`:
- `GET /api/projects` / `POST /api/projects` (project catalog and creation)
- `GET /api/projects/:id/mcp/tools`
- `GET /api/projects/:id/mcp/skills`
- `GET /api/projects/:id/mcp/resource`
- `POST /api/projects/:id/mcp/call`
- `GET /api/projects/:id/mcp/connectors`

### 1.2 Minimal Psionic Code Client & CLI Addition (`apps/psionic-code`)
All cloud project calls MUST live strictly behind the `#capabilities/cloud` seam (`apps/psionic-code/src/capabilities/cloud.live.ts` + disabled stub in `cloud.disabled.ts`) so `pnpm --dir apps/psionic-code verify:purity` stays green.

1. **Auth reuse:** Read the active bearer token (`oa_at_*` / `oa_live_*`) and origin (`https://openagents.com` or `OPENAGENTS_BASE_URL`) from `loadValidOpenAgentsAuth()` (`apps/psionic-code/src/auth/openagentsAuth.ts`). Never call direct Google/Gemini endpoints.
2. **Workspace project binding file (`.openagents/project.json`):**
   ```json
   {
     "origin": "https://openagents.com",
     "projectId": "prj_...",
     "slug": "graphene-grotto",
     "teamId": "team_..."
   }
   ```
3. **CLI subcommands (`psi project`):**
   - `psi project list [--json]` — lists projects accessible to the authenticated cloud account.
   - `psi project use <slug-or-id>` — validates access and writes `.openagents/project.json` in the current workspace.
   - `psi project status [--json]` — prints the bound project, active connectors, and attached MCP tools/skills.
4. **Session hydration:** When `.openagents/project.json` (or `--project <slug>`) is present in cloud mode, Psionic Code injects the project’s instructions and registers its `/api/projects/:id/mcp/tools` into `toolSurfaceAssembler.ts`.

---

## 2. Private Unreal Engine Plugin (`openagents/unreal-engine`)

### 2.1 Private / Internal-Only Access Control
To keep the plugin enabled **only for us right now** using existing `PLG-01`..`PLG-05` primitives (`packages/shared/src/plugin-vnext.ts`, `apps/psionic-code/src/plugins/namespaceResolver.ts`, `apps/psionic-code/src/plugins/trustStore.ts`):

- **Namespace:** `openagents/unreal-engine` (first-party reserved namespace `openagents/*`; `namespaceResolver.ts` blocks third-party plugins from claiming it).
- **Zero public distribution:** Do **not** publish a `NIP-EXT` (`kind:3184`) manifest to public relays or register a clearinghouse listing under `/api/v1/plugins/clearing/*`.
- **Local-only install & scope gating:**
  1. Author the plugin bundle in a local directory (or private workspace path).
  2. Install locally via `psi plugin install <path-to-unreal-engine-plugin>`.
  3. Enable exclusively at `user` or `workspace` scope (`psi plugin enable openagents/unreal-engine --scope workspace`) — never enabled globally by default in shipped user builds.
  4. Approve the exact SHA-256 content digests of its `mcpServers` and `cliShims` slots via `psi plugin approve <capabilityKey>` to clear `.psionic-pending-hook-trust-<sha256>` quarantine.

### 2.2 Manifest Contract (`openagents-plugin.json`)
Schema ID: `openagents.plugin.manifest.v2` (`PLUGIN_MANIFEST_V2_SCHEMA`), trust tier: `declarative` (upgradable to `first-party-effect` if we later add native Effect host hooks), pricing: `DEFAULT_FREE_PLUGIN_PRICING` (`mode: "free"`).

Capability slots used:
- **`skills`:**
  - `unreal-lookdev` — Unreal Engine 5.x Python API guide for dusk lighting (`SkyAtmosphere`, `DirectionalLight`, `ExponentialHeightFog`, `PostProcessVolume`), planar/water reflections, smooth landscape/mesh generation, matte PBR materials, and Photo Mode camera framing.
- **`commands`:**
  - `/ue-status` — inspect running Unreal Editor, project path, loaded level, and Python Remote Execution connectivity.
  - `/ue-exec` — execute an idempotent Unreal Python script and return structured stdout/stderr JSON.
  - `/ue-shot` — toggle Photo Mode (clean viewport, zero gizmos/HUD), frame a CineCamera preset, and capture a high-res PNG.
- **`mcpServers` (`stdio` transport, SHA-256 quarantined):**
  - `unreal-bridge` — local TypeScript/Node (or Effect CLI) MCP server communicating with Unreal Engine over **UE Python Remote Execution** (multicast/TCP command channel enabled via UE’s built-in *Python Editor Script Plugin*) or **UE Remote Control API** (`http://127.0.0.1:30010/remote/object/call`), with a headless `UnrealEditor-Cmd <Project.uproject> -ExecutePythonScript=<script.py>` fallback when no GUI editor is attached.
- **`evalSuites`:**
  - Deterministic validation suite verifying manifest decode (`psi plugin validate`), MCP handshake (`ue_status` dry-run), and screenshot artifact existence (`psi plugin test`).

### 2.3 Minimal MCP Tool Surface (`unreal-bridge`)

Keep the v0 tool surface strictly to **5 deterministic tools** so Psionic Code can iterate cleanly without tool bloat:

| Tool | Inputs | Behavior & Output |
|---|---|---|
| `ue_status` | `{ uprojectPath? }` | Probes live Unreal Editor Python Remote Execution / Remote Control (`127.0.0.1:30010`) and local `UnrealEditor` / `UnrealEditor-Cmd` binary path. Returns `{ connected, mode: "live" \| "headless", engineVersion, uproject, currentLevel }`. |
| `ue_run_python` | `{ scriptPath \| code, timeoutSec? }` | Runs an idempotent Unreal Python script inside the Editor (or via `UnrealEditor-Cmd` headless). Enforces a hard timeout (default 60s) and returns structured `{ ok, stdout, stderr, artifacts[] }`. |
| `ue_scene_inspect` | `{ actorFilter? }` | Lists actors, transforms, lights, fog, cameras, and material bindings in the current level so Psionic Code verifies state before/after edits instead of guessing. |
| `ue_photo_mode` | `{ enabled, cameraLocation, cameraRotation, focalLengthMm?, aspectRatio? }` | Switches viewport to Game View (`G`), hides editor UI/gizmos/grid/icons, spawns or moves a `CineCameraActor` to a low, wide-angle composition (e.g., 24–28mm, low Z near the salt flat), and pilots the camera. |
| `ue_screenshot` | `{ outPath, width?, height?, cameraActor? }` | Captures a high-resolution PNG (`1920x1080` or `2560x1440`) via `AutomationLibrary.take_high_res_screenshot` / `HighResShot` and waits until the PNG file is flushed on disk. Returns `{ ok, path, width, height, bytes }` so Psionic Code can inspect the image directly. |

---

## 3. `"Salt Flat Dusk"` Scene Specification (Target Deliverable for Today)

All 13 `Show me` requirements from Graphene Grotto’s December 20, 2026 **Splicebots World Look** build request, mapped directly to Unreal Engine 5.x primitives driven via `ue_run_python`:

| # | Brief Requirement | Unreal Engine 5.x Implementation Target |
|---|---|---|
| 1 | Dedicated `"Salt Flat Dusk"` world/level | New level `/Game/Maps/SaltFlatDusk` (cleanly reproducible via an idempotent Python generator script). |
| 2 | **Dusk sky:** low sun, pastel mauve fading to dusty amber at horizon | `SkyAtmosphere` + `SkyLight` (real-time capture) tuned with low solar elevation (3°–7°), Rayleigh/Mie scattering and tint curve transitioning from dusty amber at the horizon up into pastel mauve zenith. |
| 3 | **Fog:** cool grey haze softening distant objects | `ExponentialHeightFog` with cool desaturated blue-grey inscattering color, smooth start distance, and tuned fog density/height falloff so distant forms soften atmospherically without washing out the foreground. |
| 4 | **One low sun** with soft shadows | Single `DirectionalLight` at low pitch matching the sky sun disc, warm dusk tint, soft source angle (`SourceAngle` ~2°–4°) for painterly soft shadows, no harsh secondary fill lights. |
| 5 | **Ground:** smooth, pale salt flat (not voxel blocks; hard edges only where cut) | Smooth high-resolution Landscape or displaced static plane in pale matte salt-crust albedo (warm off-white / dusty cream) with subtle micro-variation and zero blocky grid steps. |
| 6 | **Shallow still water patches** reflecting the sky | Flat water mesh patches sitting millimeters above shallow salt-flat depressions with a crisp mirror-like clearcoat/low-roughness reflective material (`PlanarReflection` or Lumen reflection capture) reflecting the mauve-amber dusk sky and distant monolith. |
| 7 | **Rounded low-poly boulders** replacing red boxes | Procedural or imported rounded, faceted low-poly boulder meshes scattered organically with matte painted mineral tones (muted terracotta/slate/sand, zero boxy primitives). |
| 8 | **One huge rock slab far away** for scale contrast | Monumental tilted or vertical low-poly rock monolith placed far back in the haze (~150–400m away, 80–150m tall) so the foreground Explorer reads tiny against its silhouette. |
| 9 | **Explorer:** readable person in all-black suit (head, body, legs) | Clean stylized low-poly humanoid silhouette mesh (distinct head/helmet, torso, arms, legs) in matte charcoal/all-black suit — no cyan block. |
| 10 | **Digger:** no drill cone ("never has a digging snout") | Clean low-poly tracked/bodied Digger mesh with the front drill cone removed. |
| 11 | **Emissive discipline:** only robots/builds glow; Digger gets one small glowing core light | Strict emissive budget: Digger has one small warm/cyan emissive core element (+ subtle local `PointLight` with tight attenuation radius); ground, boulders, monolith, and sky have `Emissive = 0`. |
| 12 | **Unified matte finish:** same painted finish & brightness range | Shared master material (`M_SplicebotsMatte`) with high roughness (`0.82–0.95`), `Specular` ~0.15–0.25, `Metallic = 0`, subtle stylized painterly color variation, and clamped luminance range (`PostProcessVolume` with disabled auto-exposure drift + gentle Filmic tone curve). |
| 13 | **Photo mode:** one key/button hides all UI + low, wide camera | In-editor `ue_photo_mode` + optional PIE Photo Mode input binding (`P` / UI toggle) that hides all HUD/debug overlays and switches to low, wide-angle framing (`24–28mm`). |

### Explicitly Out of Scope Today (`Not today`)
Other biomes, new robots, robot-dog Digger, creatures, building materials, LED lights, or new gameplay UI.

---

## 4. End-of-Day Verification Rubric

Work is complete only when **all four** gates pass with real artifacts (never stubbed or dry-run-only):

1. **Plugin integrity:** `psi plugin validate` and `psi plugin test` pass on `openagents/unreal-engine`, installed and enabled only in our local private scope.
2. **Live Unreal Engine drive via Psionic Code:** Psionic Code connects through OpenAgents Cloud auth (`https://openagents.com/api/v1`), invokes `ue_status` → `ue_run_python` → `ue_photo_mode` → `ue_screenshot`, and builds `/Game/Maps/SaltFlatDusk` reproducibly.
3. **Visual screenshot check (3 Steam-page compositions):** Capture and visually inspect at least 3 high-res PNGs (16:9, 1920×1080 or 2560×1440) showing:
   - Shot 1: Low, wide hero shot — tiny black-suited Explorer + drill-less Digger (with glowing core) in the foreground, shallow reflective water patch, rounded boulders, huge distant rock slab emerging from cool grey haze under pastel mauve-to-amber dusk light.
   - Shot 2: Reflection shot — Explorer & Digger framed across a still reflective salt-flat water mirror with soft low-sun shadows.
   - Shot 3: Scale silhouette shot — low horizon emphasizing the monumental monolith and soft painterly salt-flat terrain.
4. **Handoff readiness:** Kiki can reproduce or grab the 3 screenshots cleanly for the January 15, 2027 *Splicebots* Steam page.
