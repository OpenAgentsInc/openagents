# Repository Map & Build/Test Command Reference

Companion reference to [AGENTS.md](../AGENTS.md). Kept separate so root `AGENTS.md` stays comfortably inside every agent harness's rule budget (<24 KB in Antigravity).

## What is here

The repository was reset (the Nuke, `0b401561a0`, 2026-10-27). The old Rust, TypeScript and app workspaces are gone. Use history only to read them, with `git show 0b401561a0^:<path>`. Never restore them wholesale.

| Path | What |
| --- | --- |
| `apps/` | Shipped product applications sharing the root Effect/TS pnpm workspace (`packages/`) and Coax CLI/daemon: **`apps/desktop/`** (canonical cross-platform Electron OpenAgents Desktop coding agent + `@openagentsinc/agent` + Gemini 4 Neon + WorkOS + Convex sync; [apps/desktop/README.md](../apps/desktop/README.md)), **`apps/web/`** (unified `@effect/ui` web SPA/SSR, mobile WKWebView bundle, Effect MCP 2026 server, Confect/Convex control plane, open sandbox runtime `Dockerfile.sandbox`, and ADE evals; [apps/web/README.md](../apps/web/README.md)), **`apps/ios/`** (thin SwiftUI + `apps/web/` WKWebView + headless `ios-app.coax`; zero `.wasm`; [apps/ios/README.md](../apps/ios/README.md)), **`apps/android/`** (native Android client wrapping `apps/web/`), **`apps/cli/`** (`openagents` CLI in Coax: Nostr NIP-06/98, pylon, projects, chat, wallet, transcribe, labs), **`apps/daemon/`** (`host.coax` / `openagents-host` environment broker compiled into `oa-api`), and **`apps/coax-site/`** (non-game OpenAgents Coax web surfaces: account/chat/docs/lightning/nostr/psionic/wallet/coax changelog) |
| `packages/` | Shared Apache-2.0 TypeScript / Effect v4 workspace packages under the universal **`@openagentsinc/*`** npm namespace: **`packages/shared/`** (`@openagentsinc/shared` — schemas, provider catalogs, turn decision router), **`packages/ui/`** (`@openagentsinc/ui` — shared `@effect/ui` component library & themes), **`packages/agent/`** (`@openagentsinc/agent` — `@opencode/sdk/effect` engine & BYOK/Psionic/SubQ/Fireworks provider plugins), **`packages/voice/`** (`@openagentsinc/voice` — Gemini Live / realtime voice tools & screen), **`packages/effect-acp/`** (`@openagentsinc/effect-acp` — standalone Effect v4 ACP SDK), and **`packages/effect-3d/`** (`@openagentsinc/effect-3d` — WebGL/WebGPU 3D package) |
| `vendor/coax` (`coax` symlink, `coax.toml`) | Git submodule pinning public **`OpenAgentsInc/coax`** (exposed at root via `coax -> vendor/coax/coax` and `[packages] coax = "vendor/coax/coax/lib"` in `coax.toml`): specification ([coax/spec.md](../coax/spec.md)), grammar, `coax0` compiler (`coax/build.sh` installs published builds from `OpenAgentsInc/coax` Releases in seconds), `coax/lib/` generic stdlib, `coax/web/` (browser/Wasm host, generic repo checkers `tools-check`, `layer-check`, `wire-check`, `prepush`, `suites`, `shot`, `drive`), `coax/remote/` (build hosts, hooks), and `vendor/coax/books/coax/` (The Coax Book) |
| `coax-libs/` | OpenAgents product Coax libraries separated from generic `coax/lib/`: `agent/` (`core/`, `runtime/`, `workers/`, `knowledge/`, `intel/`, `aethyrforge/`), `dictation/`, `inky/`, `microcoder/` (Psionic/host runtime & git-guard), `workos/`, `cloud/`, `local/`, `project/`, `repo/`, `boat/`, `access/`, `convex-sync/`, `gbench/`, `tbench/`, `lean/`, `rlm/`, `tui/`, and `gateway/pylon.coax` |
| `services/` | Hosted OpenAgents product backend services (separated from `coax/web/`): `services/api/` (HTTP API server, migrations, `messaging/`, `deploy.sh`, `test.sh`), `services/script-job/`, `services/agent/`, `services/project/`, `services/repo/`, `services/boat/`, `services/voice/`, `services/unlock/`, and `services/tools/` |
| `vendor/psionic` (`psionic` symlink, `coax.toml`) | Git submodule pinning public **`OpenAgentsInc/psionic`** (exposed at root via `psionic -> vendor/psionic/psionic` and `[packages] psionic = "vendor/psionic/psionic/lib"` in `coax.toml`): pure-Coax ML inference & training engine (Metal 4 / CUDA / CPU), Pylon compute mesh, native Inkling & Ergo Metal sidecars, and `vendor/psionic/books/psionic/` (The Psionic Book). Desktop packages pinned GitHub Release binaries by default via `apps/desktop/script/stage-psionic.ts` (with `PSIONIC_DIR` local source override) |
| `metaverse/` | Unified Game Engine & Metaverse umbrella (all frontend Coax/WebGPU lives strictly here): **`metaverse/engine/`** (OpenAgents Metaverse Engine: `core/loop.coax`, physics, rendering, audio, animation, game HUD/UI, networking, session, realm editor `editor/`, `INVARIANTS.md`), **`metaverse/worlds/`** (realms & world content: `home.coax`, `light.coax`, `grid.coax`, `haunt.coax`, `aethyrforge/`, `microduck/`, `splice-bots/`, voice engine & `voice-host/`, `gpu/`, `native/`, `kms/`), **`metaverse/everglade/`** (Everglade MMORPG on D&D 5E SRD: `model/`, `world/`, `server/`, `client/`, `shared/`, `hud/`, `content/`, `features.coax`), **`metaverse/gamebuilder/`** (GameBuilder 3D creation core, CLI/MCP, standalone worlds, `gamebuilder.org` web/deploy), **`metaverse/rules/`** (SRD 5.2.1 combat rules under `metaverse/rules/srd/`), **`metaverse/web/`** (Coax-to-Wasm/WebGPU web surfaces for realms, Everglade, WorldBuilder), **`metaverse/room/`** (multiplayer room server, VM deploy, compat, release-set policies), **`metaverse/tools/`** (game/realm verification, parity, flyover, and `agent-reference` tools), and **`metaverse/assets/`** (shared metaverse geometry, textures, fonts, icons) |
| `bitcoin/` | Bitcoin examples, fixtures, explorer, lab, and `bitcoin/INVARIANTS.md` (book lives in `books/bitcoin/`; core libraries in `coax/lib/crypto/`, `coax/lib/bitcoin/`, `coax/lib/lightning/`) |
| `nostr/` | Nostr: `nips/` (official, external, and OpenAgents NIPs, pinned), `relay/` (NIP-01 relay server implementation), `coax-nostr/` (guard, fuzz, and audit harnesses), examples, tools, and `nostr/INVARIANTS.md` (book in `books/nostr/`; core libraries in `coax/lib/nostr/`) |
| `pay/` | The Payments context's money rules (#13320), every one `#authority` with zero surviving mutants: Spark wallet (`wallet.coax`, `wallet-backup.coax`, `wallet-vault.coax`, `wallet-policy.coax`, `wallet-vault-store.coax`), Lightning Addresses (`lnaddr-policy.coax`), tips and upgrades (`makerpay-policy.coax`), speech metering (`voice-meter.coax`), and Executor escrow (`pay/INVARIANTS.md`). See [contexts](architecture/contexts.md) |
| `proto/` | Protocol protobuf schemas, descriptors, `registry.json`, vendor schemas, and checks (`coax/web/tool.sh wire-check`, `scripts/proto.sh check`) |
| `assets/` | Shared asset registry ([assets/registry/README.md](../assets/registry/README.md): lockfiles, collections, recipes, schemas; hydrate via `coax/web/tool.sh assets-sync`) |
| `books/` | 6 repository books (`books/metaverse-engine/`, `books/everglade/`, `books/coder/`, `books/bitcoin/`, `books/nostr/`, and `books/claude-code/`; `books/coax/` and `books/psionic/` live in `OpenAgentsInc/coax` and `OpenAgentsInc/psionic`). Verify with `scripts/check-books.sh --check` or `python3 scripts/check-book.py --book NAME` |
| `docs/` | Architecture ([docs/architecture/contexts.md](architecture/contexts.md)), protocol spec ([docs/protocol/openagents-protocol-spec.md](protocol/openagents-protocol-spec.md)), cross-cutting invariants ([docs/INVARIANTS-CROSS-CUTTING.md](INVARIANTS-CROSS-CUTTING.md)), plans ([docs/plans/README.md](plans/README.md)), audits, verification, Lightning/Spark wallet, Metaverse, voice, desktop/coder specs, books glossary, and transcripts |
| `evals/` | Automated evaluation suites: `evals/session-history/` (read-only `ATIF-v1.8` trajectory ingest/mine/sanitize/friction pipeline; [docs/coder/session-history-evals-spec.md](coder/session-history-evals-spec.md)) and `evals/terminal-bench/` (Harbor adapter and policies) |
| `scripts/` | Repo-wide entrypoints (`check.sh`, `proto.sh`, `join-pylon.sh`, `check-books.sh`, `tools-port.txt`, NIP sync) |
| `contexts.txt` | Bounded-context folder/file ownership and allowed-load table enforced by `coax/web/tool.sh layer-check` ([docs/architecture/contexts.md](architecture/contexts.md)) |
| `.agents/` | Antigravity & OpenAgents progressive-disclosure workspace customizations: `.agents/rules/` (always-on hygiene, glob-scoped Coax/Desktop rules, model-decision git rules) and `.agents/skills/` (on-demand runbooks: `coax-pitfalls`, `desktop-ship-verify`, `session-handoff`, `transcript-hillclimb`) |

## Shared asset library

Read [the asset registry usage guide](../assets/registry/README.md) before importing, using or remixing Quaternius assets. The portable catalog is `assets/registry/`; originals, immutable revisions and editable Blender forks live under `~/.openagents/assets/`. The shared command is `~/.openagents/bin/asset-registry`. Hydrate lockfile-pinned binary assets (`assets/registry/collections/*.lock.json`) into `~/.openagents/assets/sha256/` with `coax/web/tool.sh assets-sync [--group all|realms|psionic|gamebuilder|splicebots] [--check]`. Use stable asset IDs and pinned collections; preserve source provenance and Character Create's frozen save keys. Do not add new app-private source copies.

## Full Command Reference

```sh
# Remote / heavy commands & web pages
coax/remote/pages.sh origin/main                       # main's built pages into this worktree (never a full build.sh)
coax/remote/remote.sh run -- coax/bin/coax test FILE   # runs here, or on a host when the Mac is busy
OA_REMOTE=1 coax/remote/remote.sh run -- services/api/test.sh            # full API suite (~16m, never run on Mac)
OA_REMOTE=1 coax/remote/remote.sh run -- services/api/test.sh --part 1/2 # and 2/2 side by side (~13m)
OA_REMOTE=1 coax/remote/remote.sh run -- env API_TESTS_ONLY=auth_checks.coax services/api/test.sh

# Coax compiler, tests & mutation
coax/build.sh                                # install published compiler in seconds (or COAX_MUTATION=0 coax/build.sh)
coax/tests/run.sh --part I/8                 # one eighth of Coax suites (each <15m)
coax/tests/run.sh --only UNIT...             # just those suites (--list names them)
coax/bin/coax test FILE                      # file's checks (--list, --only SUBSTR)
coax/bin/coax mutate FILE --changed          # mutate procedures changed since origin/main (--unit A --unit B, --jobs N, --shard I/N)
coax/bin/coax status --jobs                  # shared build-worker budget
coax/bin/coax serve status                   # resident compiler daemon (COAX_SERVE=0 disables)

# Apps, Root pnpm Workspace & Evals
pnpm install                                 # install all root workspace packages (@openagentsinc/*) and apps
pnpm check:packages && pnpm test:packages    # typecheck + test all shared packages (@openagentsinc/{shared,ui,agent,voice,effect-acp,effect-3d})
pnpm --dir apps/web verify                   # full apps/web/ gate (check, ui, arch, boundary, native-bridges, test, web/mobile builds)
pnpm --dir apps/web eval:ade                 # deterministic held-out 4-dimension ADE browser scorecard
pnpm --dir packages/effect-acp test          # standalone @openagentsinc/effect-acp build + ACP TCK conformance suite
pnpm --dir apps/desktop typecheck            # Electron main/preload/renderer TypeScript checks
pnpm --dir apps/desktop test                 # Electron desktop unit test suite
apps/desktop/build.sh --open                 # package & launch OpenAgents Desktop (--installer for DMG/NSIS/AppImage)
evals/session-history/run.sh friction        # transcript friction hillclimb scorecard
apps/ios/generate.sh                         # stage in-repo apps/web/ mobile WebUI + XcodeGen project
apps/ios/build.sh                            # iOS simulator build (full steps in apps/ios/README.md)
apps/ios/check.sh                            # verifies zero .wasm / Metal / legacy symbols in iOS app
apps/cli/build.sh
metaverse/gamebuilder/scripts/check.sh

# Psionic, Books, Proto, Metaverse & Repo Checks
psionic/check.sh --only UNIT...
psionic/tests/check_elephant_slices.sh DIR   # Elephant original-weight slices (~15s)
scripts/check-books.sh                       # or python3 psionic/tests/book.py --book NAME
scripts/check.sh                             # outside-contributor local check suite
scripts/proto.sh check
python3 metaverse/worlds/test_home.py
metaverse/worlds/test_sanitized.sh
metaverse/worlds/test_voice.sh [WAV...]
coax/tests/net/tls.sh [--public [URL]]
coax/web/serve.sh metaverse/web
coax/web/tool.sh assets-sync --check
coax/web/tool.sh coax/web/wgsl-module.coax --site --check
coax/web/tool.sh coax/web/changelog-page.coax --check
coax/web/tool.sh everglade-parity
coax/web/tool.sh metaverse/everglade/model/tools/zone-cells.coax --check metaverse/everglade/world/zone-cells.coax metaverse/everglade/content/everglade.content
coax/web/tool.sh everglade2-drift --page ORIGIN --room PORT
coax/web/tool.sh layer-check
coax/web/tool.sh prepush --replay COMMIT     # or --replay-check
coax/web/tool.sh code-route-check
coax/web/tool.sh realm-frame-check
coax/web/tool.sh agent-reference --write
coax/web/tool.sh wire-check
coax/web/tool.sh shot URL OUT.png 1280x720 --keep --eval JS
coax/web/tool.sh shot --compare A.png B.png
coax/web/tool.sh shot URL OUT.png --eval "JSON.stringify(coaxial.loadMarks())"
```
