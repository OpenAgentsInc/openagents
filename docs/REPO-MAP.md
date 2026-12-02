# Repository Map & Build/Test Command Reference

Companion reference to [AGENTS.md](../AGENTS.md). Kept separate so root `AGENTS.md` stays comfortably inside every agent harness's rule budget (<24 KB in Antigravity).

## What is here

The repository was reset (the Nuke, `0b401561a0`, 2026-10-27). The old Rust, TypeScript and app workspaces are gone. Use history only to read them, with `git show 0b401561a0^:<path>`. Never restore them wholesale.

| Path | What |
| --- | --- |
| `coax/` | Coax, the language and core toolchain: specification ([coax/spec.md](../coax/spec.md)), grammar, book (`python3 psionic/tests/book.py --book coax`), `coax0` (C++20 bootstrap compiler emitting C11/Wasm/Metal/WGSL), `coax/lib/` (stdlib including `ui_core/`, `dictation/`, `inky/`, `microcoder/`, `agent/`, `crypto/`, `bitcoin/`, `lightning/`, `nostr/`, `net/`, `sys/`, `lean/`, `tbench/`), `coax/INVARIANTS.md`, `coax/web/` (Game Engine browser host, Wasm build, `coax serve`, HTTP API + `api/messaging/`), and `coax/remote/` (build hosts, hooks, green-main pipeline) |
| `metaverse-engine/` | The OpenAgents Metaverse Engine, the engine every realm runs on, in Coax: engine-core (`core/loop.coax`, see [metaverse-engine/README.md](../metaverse-engine/README.md)), physics, rendering, audio, animation, game HUD/UI (`ui/`, `ui/comp/`), networking (`net/voice-wire.coax`), session, realm editor (`metaverse-engine/editor/`), `metaverse-engine/INVARIANTS.md`, and `book/` (check with `python3 psionic/tests/book.py --book aethyr` or `--book metaverse-engine`) |
| `rules/` | The SRD 5.2.1 combat rules (`rules/srd/`), their own context (#13270): dice, checks, combat, spells, conditions and rests, used by Everglade's room and by other worlds. They load only the engine and `coax/`; [docs/dnd/README.md](dnd/README.md) is their specification |
| `metaverse/` | The OpenAgents Metaverse's realms and content in Coax: `home.coax`, `light.coax`, `grid.coax`, `gridwalk.coax`, `cast.coax` (`tools/pack_cast.py`), `haunt.coax`, `haunt-buffer.coax`, `hud.coax`, `aethyrforge/`, `microduck/`, `splice-bots/`, voice engine (`voice.coax`, `voice-floor.coax`, `voice-asr.coax`, `voice-host/`, `platform/voice.h`, `platform/voice.c`, `platform/host.c`; wire codecs in `metaverse-engine/net/voice-wire.coax`, metering in `pay/voice-meter.coax`) |
| `everglade/` | Everglade, the MMORPG on the D&D 5E SRD: `book/` (`python3 psionic/tests/book.py --book everglade`), `docs/`, `model/`, `world/`, `server/`, `client/`, `shared/`, `hud/`, `content/`, `everglade/INVARIANTS.md`, and `features.coax`. Check: `coax/web/tool.sh everglade-parity` |
| `gamebuilder/` | GameBuilder 3D creation core, CLI/MCP, standalone worlds (`worlds/`), and `gamebuilder.org` (`web/`, `deploy/`), folded into the monorepo (#13854, #13855). Every action routes through `core/commands.coax`; see [gamebuilder/INVARIANTS.md](../gamebuilder/INVARIANTS.md). Check: `gamebuilder/scripts/check.sh` |
| `pay/` | The Payments context's money rules (#13320), every one `#authority` with zero surviving mutants: Spark wallet (`wallet.coax`, `wallet-backup.coax`, `wallet-vault.coax`, `wallet-policy.coax`, `wallet-vault-store.coax`), Lightning Addresses (`lnaddr-policy.coax`), tips and upgrades (`makerpay-policy.coax`), speech metering (`voice-meter.coax`), and Executor escrow (`pay/INVARIANTS.md`). Adapters stay with their host; Bitcoin, Lightning and LNURL libraries stay in `coax/lib/`. See [contexts](architecture/contexts.md) |
| `psionic/` | Psionic, the machine-learning library and inference/training engine in Coax: `lib/` (including native Metal Inkling 2 Mini runtime/server), runnable `book/` (`python3 psionic/tests/book.py --book psionic`), `examples/`, `platform/`, `tests/`, `fixtures/`, `psionic/INVARIANTS.md`, and `docs/` (`docs/targets/`, `docs/serving/`) |
| `coder/` | Coder, the terminal coding agent: `book/` (*Coder: Coding Agents From Scratch*, `python3 psionic/tests/book.py --book coder`), `tui/` (the `coder` terminal UI, `coder.coax`, `coder.sh`, `tests/`, `fixtures/` — strictly a leaf TUI; enforced by `layer-check` `tui-boundary`), `plugins/`, `golemancy/`, and `tests/` |
| `bitcoin/` | *Bitcoin From Scratch* (`book/`, `python3 psionic/tests/book.py --book bitcoin`), `examples/`, `fixtures/`, `explorer/`, `lab/`, and `bitcoin/INVARIANTS.md`. The libraries it teaches live under `coax/lib/crypto/`, `coax/lib/bitcoin/`, and `coax/lib/lightning/` |
| `nostr/` | Nostr: `nips/` (official, external and OpenAgents NIPs, pinned), `nostr/INVARIANTS.md`, and `book/`, *Nostr From Scratch* (`python3 psionic/tests/book.py --book nostr`; libraries in `coax/lib/crypto/`, `coax/lib/nostr/`, and `coax/lib/net/`) |
| `openagents/` | Coax agent core & sandbox runtimes: `core/` (`agent-core` pure checked `#authority` agent libraries), `runtime/` (`oa-worker.coax`, `oa-subagent.coax`, `oa-serve.coax`), `daemon/` (`host.coax` environment broker compiled into `oa-api`), `workers/` (`gitguard.coax` sandbox git guard, `legacy/mcworker.coax` for `coder/tui/` & CLI), `knowledge/`, and `registry/` |
| `web/` | Isolated Apache-2.0 TypeScript / Effect v4 / `@effect/ui` / Confect workspace (its own `web/pnpm-workspace.yaml` so Coax/C/Swift builds stay Node-free): unified `@effect/ui` frontend and component library targeting Web SSR/SPA, Electron Desktop (`apps/desktop/`), iOS WKWebView (`pnpm --dir web build:mobile`), and Android (`@openagentsinc/ui` consolidation spec: [docs/web/2026-12-02-openagentsinc-ui-package-spec.md](web/2026-12-02-openagentsinc-ui-package-spec.md)); `@opencode/sdk/effect` agent engine (`web/src/opencode/`); standalone Effect v4 ACP SDK (`web/packages/effect-acp`, `web/src/acp/`); WebGL/WebGPU 3D package (`web/packages/effect-3d`); Effect MCP 2026 server & Progressive Gateway (`web/src/mcp/`); self-hostable control plane & Confect/Convex schema (`web/src/server/`, `web/confect/`); open sandbox runtime (`web/src/sandbox/`, `web/Dockerfile.sandbox`); and ADE evals (`pnpm --dir web eval:ade`). Pinned as `vendor/openagents` by `OpenAgentsInc/openagents.com`. Verify with `pnpm --dir web verify`. |
| `apps/desktop/` | Canonical cross-platform **OpenAgents Desktop** coding agent (Electron + `@effect/ui` from `web/` + embedded `@opencode/sdk/effect` + Gemini 4 Neon + WorkOS + Convex sync). See [apps/desktop/README.md](../apps/desktop/README.md). Verify with `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`; launch with `apps/desktop/build.sh --open`. |
| `apps/openagents-ios/` | Thin native SwiftUI iOS client (`com.openagents.app`): embeds the in-repo `web/` mobile WKWebView bundle (`pnpm --dir web build:mobile` → `Generated/WebUI/`, zero `.wasm` verified by `apps/openagents-ios/check.sh` and `pnpm --dir web check:native-bridges`) alongside the headless compiled Coax C bridge (`ios-app.coax`) and `Sources/Platform/` Keychain/auth/HTTP helpers. Generate, build & verify with `apps/openagents-ios/build.sh` and `apps/openagents-ios/check.sh`. See [apps/openagents-ios/README.md](../apps/openagents-ios/README.md) |
| `apps/openagents-android/` | Native Android client wrapping `web/` mobile frontend |
| `apps/metaverse-web/` | Game Engine Coax-to-Wasm / WebGPU web surfaces ([coax/web.md](../coax/web.md)): Everglade, Metaverse realms, WorldBuilder, ARWES HUD lab, and static SSR `/books`, `/coax/changelog`, `/nip/01`. **No general OpenAgents ADE / chat / settings / auth UI here** — those live in `web/`. |
| `apps/openagents-cli/` | The `openagents` command line in Coax ([plan](cli/2026-11-01-openagents-cli-v1.md)): `nostr` (NIP-06 identity in a 0600 key file, never the Keychain unless `OPENAGENTS_KEYCHAIN=1`; signing and NIP-98), `pylon`, `project`/`projects`, `chat`, `wallet`, `transcribe`, `labs`, and more. Build with `apps/openagents-cli/build.sh` |
| `evals/` | Automated evaluation suites: `evals/session-history/` (read-only `ATIF-v1.8` trajectory ingest/mine/sanitize/friction pipeline; [docs/coder/session-history-evals-spec.md](coder/session-history-evals-spec.md)) and `evals/terminal-bench/` (Harbor adapter and policies) |
| `os/` | Metaverse OS ([spec](os/2026-11-02-verse-os.md)), which CoderOS becomes: the machine's programs in Coax (compositor, desk, camera, hands, recording, CPU limits, update agent, and `verse-session.coax` with `#authority` `verse-pylon-policy`), and `os/nix/`, the NixOS modules, realms package and image (owner-approved 2026-11-02: the one place Nix lives here) |
| `proto/` | The protocol's protobuf schemas, descriptors, `registry.json`, vendor schemas and checks (`coax/web/tool.sh wire-check`, `scripts/proto.sh check`) |
| `contexts.txt` | Bounded-context folder/file ownership and allowed-load table enforced by `coax/web/tool.sh layer-check` ([docs/architecture/contexts.md](architecture/contexts.md)) |
| `assets/` | Shared asset registry ([assets/registry/README.md](../assets/registry/README.md): lockfiles, collections, recipes, schemas) and `assets/metaverse/` |
| `tools/`, `scripts/`, `bench/`, `resources/` | `tools/` holds `coax-nostr/` (guard, fuzz and audit harnesses), `coax-unicode/`, and `ple-ifc-to-scene.py`; `scripts/` holds repo-wide entrypoints (`check.sh`, `proto.sh`, `join-pylon.sh`, `check-books.sh`, NIP sync); `bench/` holds voice benchmarks (`bench/voice/`); `resources/` holds `lean-checker/OpenAgentsVerify.lean` |
| `docs/` | Architecture ([docs/architecture/contexts.md](architecture/contexts.md)), protocol spec ([docs/protocol/openagents-protocol-spec.md](protocol/openagents-protocol-spec.md)), cross-cutting invariants ([docs/INVARIANTS-CROSS-CUTTING.md](INVARIANTS-CROSS-CUTTING.md)), plans ([docs/plans/README.md](plans/README.md)), audits, verification, Lightning/Spark wallet, Metaverse, voice, desktop/coder specs, books glossary and transcripts |
| `.agents/` | Antigravity & OpenAgents progressive-disclosure workspace customizations: `.agents/rules/` (always-on hygiene, glob-scoped Coax/Desktop rules, model-decision git rules) and `.agents/skills/` (on-demand runbooks: `coax-pitfalls`, `desktop-ship-verify`, `session-handoff`, `transcript-hillclimb`) |

## Shared asset library

Read [the asset registry usage guide](../assets/registry/README.md) before importing, using or remixing Quaternius assets. The portable catalog is `assets/registry/`; originals, immutable revisions and editable Blender forks live under `~/.openagents/assets/`. The shared command is `~/.openagents/bin/asset-registry`. Hydrate lockfile-pinned binary assets (`assets/registry/collections/*.lock.json`) into `~/.openagents/assets/sha256/` with `coax/web/tool.sh assets-sync [--group all|realms|psionic|gamebuilder|splicebots] [--check]`. Use stable asset IDs and pinned collections; preserve source provenance and Character Create's frozen save keys. Do not add new app-private source copies.

## Full Command Reference

```sh
# Remote / heavy commands & web pages
coax/remote/pages.sh origin/main                       # main's built pages into this worktree (never a full build.sh)
coax/remote/remote.sh run -- coax/bin/coax test FILE   # runs here, or on a host when the Mac is busy
OA_REMOTE=1 coax/remote/remote.sh run -- coax/web/api/test.sh            # full API suite (~16m, never run on Mac)
OA_REMOTE=1 coax/remote/remote.sh run -- coax/web/api/test.sh --part 1/2 # and 2/2 side by side (~13m)
OA_REMOTE=1 coax/remote/remote.sh run -- env API_TESTS_ONLY=auth_checks.coax coax/web/api/test.sh

# Coax compiler, tests & mutation
coax/build.sh                                # install published compiler in seconds (or COAX_MUTATION=0 coax/build.sh)
coax/tests/run.sh --part I/8                 # one eighth of Coax suites (each <15m)
coax/tests/run.sh --only UNIT...             # just those suites (--list names them)
coax/bin/coax test FILE                      # file's checks (--list, --only SUBSTR)
coax/bin/coax mutate FILE --changed          # mutate procedures changed since origin/main (--unit A --unit B, --jobs N, --shard I/N)
coax/bin/coax status --jobs                  # shared build-worker budget
coax/bin/coax serve status                   # resident compiler daemon (COAX_SERVE=0 disables)

# Apps, Web Workspace & Evals
pnpm --dir web verify                        # full web/ gate (check, ui, arch, boundary, native-bridges, effect-acp, effect-3d, test, web/mobile builds)
pnpm --dir web eval:ade                      # deterministic held-out 4-dimension ADE browser scorecard
pnpm --dir web/packages/effect-acp test      # standalone @openagentsinc/effect-acp build + ACP TCK conformance suite
pnpm --dir apps/desktop typecheck            # Electron main/preload/renderer TypeScript checks
pnpm --dir apps/desktop test                 # Electron desktop unit test suite
apps/desktop/build.sh --open                 # package & launch OpenAgents Desktop (--installer for DMG/NSIS/AppImage)
evals/session-history/run.sh friction        # transcript friction hillclimb scorecard
apps/openagents-ios/generate.sh              # stage in-repo web/ mobile WebUI + XcodeGen project
apps/openagents-ios/build.sh                 # iOS simulator build (full steps in apps/openagents-ios/README.md)
apps/openagents-ios/check.sh                 # verifies zero .wasm / Metal / legacy symbols in iOS app
apps/openagents-cli/build.sh
gamebuilder/scripts/check.sh

# Psionic, Books, Proto, Metaverse & Repo Checks
psionic/check.sh --only UNIT...
psionic/tests/check_elephant_slices.sh DIR   # Elephant original-weight slices (~15s)
scripts/check-books.sh                       # or python3 psionic/tests/book.py --book NAME
scripts/check.sh                             # outside-contributor local check suite
scripts/proto.sh check
python3 metaverse/test_home.py
metaverse/test_sanitized.sh
metaverse/test_voice.sh [WAV...]
coax/tests/net/tls.sh [--public [URL]]
coax/web/serve.sh apps/metaverse-web
coax/web/tool.sh assets-sync --check
coax/web/tool.sh coax/web/wgsl-module.coax --site --check
coax/web/tool.sh coax/web/changelog-page.coax --check
coax/web/tool.sh everglade-parity
coax/web/tool.sh everglade/model/tools/zone-cells.coax --check everglade/world/zone-cells.coax everglade/content/everglade.content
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
