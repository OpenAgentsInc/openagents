# Repository Map & Build/Test Command Reference

Companion reference to [AGENTS.md](../AGENTS.md). Kept separate so root `AGENTS.md` stays comfortably inside every agent harness's rule budget (<24 KB in Antigravity).

## What is here

The repository was reset (the Nuke, `0b401561a0`, 2026-10-27). The old Rust, TypeScript and app workspaces are gone. Use history only to read them, with `git show 0b401561a0^:<path>`. Never restore them wholesale.

| Path | What |
| --- | --- |
| `coax/` | Coax, the language everything is being built in: specification ([coax/spec.md](../coax/spec.md)), grammar, book (`python3 psionic/tests/book.py --book coax`), `coax0` (the C++20 bootstrap compiler emitting C11/Wasm/Metal/WGSL), `coax/lib/` (stdlib including `inky/`, `microcoder/`, `agent/`, `crypto/`, `bitcoin/`, `lightning/`, `nostr/`, `net/`, `sys/`, `lean/`, `tbench/`), `coax/INVARIANTS.md`, `coax/web/` (browser host, Wasm build, `coax serve`, HTTP API), and `coax/remote/` (build hosts, hooks, green-main pipeline) |
| `metaverse-engine/` | The OpenAgents Metaverse Engine, the engine every realm runs on, in Coax: engine-core (`core/loop.coax`, see [metaverse-engine/README.md](../metaverse-engine/README.md)), physics, rendering, audio, animation, networking (`net/voice-wire.coax`), session, realm editor (`metaverse-engine/editor/`), `metaverse-engine/INVARIANTS.md`, and `book/` (check with `python3 psionic/tests/book.py --book aethyr` or `--book metaverse-engine`) |
| `rules/` | The SRD 5.2.1 combat rules (`rules/srd/`), their own context (#13270): dice, checks, combat, spells, conditions and rests, used by Everglade's room and by other worlds. They load only the engine and `coax/`; [docs/dnd/README.md](dnd/README.md) is their specification |
| `metaverse/` | The OpenAgents Metaverse's realms and content in Coax: `home.coax`, `light.coax`, `grid.coax`, `gridwalk.coax`, `cast.coax` (`tools/pack_cast.py`), `haunt.coax`, `haunt-buffer.coax`, `hud.coax`, `splice-bots/`, voice engine (`voice.coax`, `voice-floor.coax`, `voice-asr.coax`, `voice-host/`, `platform/voice.h`, `platform/voice.c`, `platform/host.c`; wire codecs in `metaverse-engine/net/voice-wire.coax`, metering in `pay/voice-meter.coax`) |
| `everglade/` | Everglade, the MMORPG on the D&D 5E SRD: `book/` (`python3 psionic/tests/book.py --book everglade`), `docs/`, `model/`, `world/`, `server/`, `client/`, `shared/`, `hud/`, `content/`, `everglade/INVARIANTS.md`, and `features.coax`. Check: `coax/web/tool.sh everglade-parity` |
| `gamebuilder/` | GameBuilder 3D creation core, CLI/MCP, standalone worlds (`worlds/`), and `gamebuilder.org` (`web/`, `deploy/`), folded into the monorepo (#13854, #13855). Every action routes through `core/commands.coax`; see [gamebuilder/INVARIANTS.md](../gamebuilder/INVARIANTS.md). Check: `gamebuilder/scripts/check.sh` |
| `pay/` | The Payments context's money rules (#13320), every one `#authority` with zero surviving mutants: Spark wallet (`wallet.coax`, `wallet-backup.coax`, `wallet-vault.coax`, `wallet-policy.coax`, `wallet-vault-store.coax`), Lightning Addresses (`lnaddr-policy.coax`), tips and upgrades (`makerpay-policy.coax`), speech metering (`voice-meter.coax`), and Executor escrow (`pay/INVARIANTS.md`). Adapters stay with their host; Bitcoin, Lightning and LNURL libraries stay in `coax/lib/`. See [contexts](architecture/contexts.md) |
| `components/` | The component system ([spec](../components/spec.md), #13153): one set of UI components in Coax for every app, in layers: `core/` (the one Markdown parser, text, colour, syntax roles), `layout/` (the one line wrapper), `paint/`, `skin/`, `backend/` (`gpu.coax`, `gpu-shader.coax`, `dom.coax`, `terminal.coax`), `kit/`, `chat/` (with `fonts/` and `icons/`; `zeron/` was retired in #13847), `app/`, and `gallery/`. Never write a second Markdown parser, line wrapper or edit buffer outside it; check with `coax/web/tool.sh components-check` |
| `psionic/` | Psionic, the machine-learning library and inference/training engine in Coax: `lib/` (including native Metal Inkling 2 Mini runtime/server), runnable `book/` (`python3 psionic/tests/book.py --book psionic`), `examples/`, `platform/`, `tests/`, `fixtures/`, `psionic/INVARIANTS.md`, and `docs/` (`docs/targets/`, `docs/serving/`) |
| `coder/` | Coder, the terminal coding agent: `book/` (*Coder: Coding Agents From Scratch*, `python3 psionic/tests/book.py --book coder`), `tui/` (the `coder` terminal UI, `coder.coax`, `coder.sh`, `tests/`, `fixtures/` — strictly a leaf TUI; enforced by `layer-check` `tui-boundary`), `plugins/`, `golemancy/`, and `tests/` |
| `bitcoin/` | *Bitcoin From Scratch* (`book/`, `python3 psionic/tests/book.py --book bitcoin`), `examples/`, `fixtures/`, `explorer/`, `lab/`, and `bitcoin/INVARIANTS.md`. The libraries it teaches live under `coax/lib/crypto/`, `coax/lib/bitcoin/`, and `coax/lib/lightning/` |
| `nostr/` | Nostr: `nips/` (official, external and OpenAgents NIPs, pinned), `nostr/INVARIANTS.md`, and `book/`, *Nostr From Scratch* (`python3 psionic/tests/book.py --book nostr`; libraries in `coax/lib/crypto/`, `coax/lib/nostr/`, and `coax/lib/net/`) |
| `openagents/` | Canonical OpenAgents runtime & book: `core/` (`agent-core` pure checked `#authority` agent libraries), `runtime/` (`oa-worker.coax`, `oa-subagent.coax`, `oa-serve.coax`), `daemon/` (`host.coax` + `host-*.coax` resident environment daemon & `tests/`), `workers/` (`claudeworker.coax`, `agyworker.coax`, `gitguard.coax`, `tests/`, `legacy/`), `knowledge/`, `registry/`, `examples/`, and `book/` (*The OpenAgents Book*, contract [openagents/book/CONTRACT.md](../openagents/book/CONTRACT.md); check with `python3 psionic/tests/book.py --book openagents`) |
| `web/` | Isolated Apache-2.0 TypeScript / Effect v4 / `@effect/ui` / Confect workspace (its own `web/pnpm-workspace.yaml` so Coax/C/Swift builds stay Node-free): unified `@effect/ui` ADE frontend targeting Web SSR/SPA, Desktop WKWebView (`pnpm --dir web build:desktop`), and iOS WKWebView (`pnpm --dir web build:mobile`); standalone pure Effect v4 ACP v1+v2 SDK (`web/packages/effect-acp`, `web/src/acp/`); Effect MCP 2026 server & Progressive Gateway (`web/src/mcp/`); self-hostable control plane & Confect/Convex schema (`web/src/server/`, `web/confect/`); open sandbox runtime (`web/src/sandbox/`, `web/Dockerfile.sandbox`); and ADE evals (`pnpm --dir web eval:ade`). Consumed directly by Desktop/iOS builds and pinned as `vendor/openagents` by the private `OpenAgentsInc/openagents.com` hosted shell (which also owns private marketing `site/`). Verify with `pnpm --dir web verify`. |
| `apps/desktop/` | Clean-slate v1 bare **Coax + `@effect/ui`** macOS desktop app (`core.coax` C11 core + thin AppKit/`WKWebView` `main.swift` host + `OpenAgents.icns` + `web/src/client/BareApp.ts`). Build & launch with `apps/desktop/build.sh --open`. |
| `apps/openagents-desktop/` | Legacy v1 Desktop app targeting macOS first (with shared Coax core and Linux/Windows hosts): thin native `WKWebView` / WebView shell embedding `Contents/Resources/WebUI/` built directly from in-repo `web/` (`pnpm --dir web build:desktop`), paired with unified OpenAgents Coax worker (`openagents/runtime/oa-worker.coax`), resident daemon (`openagents/daemon/host.coax`), delegated workers (`openagents/workers/gitguard.coax`, `claudeworker.coax`), and local Inkling 2 Mini on Psionic Metal. **Primary build/install is `--minimal`** (`build.sh`, `install.sh` default to `--minimal`; `--full` only when requested). Deprecates the previous Coax-drawn desktop UI canvas and `apps/openagents-macos/`. Check with `apps/openagents-desktop/check.sh`, `pnpm --dir web check:native-bridges`, and `v1-bundle-check.coax`. See [apps/openagents-desktop/README.md](../apps/openagents-desktop/README.md) and [docs/desktop/coax-desktop.md](desktop/coax-desktop.md) |
| `apps/openagents-ios/` | Thin native SwiftUI iOS client (`com.openagents.app`, `#14168`; post-v1 mobile rollout): embeds the in-repo `web/` mobile WKWebView bundle (`pnpm --dir web build:mobile` → `Generated/WebUI/`, zero `.wasm` verified by `apps/openagents-ios/check.sh` and `pnpm --dir web check:native-bridges`) alongside the compiled Coax C bridge (`client-core.coax` → `Generated/client_core.c`) for NIP-44 `seal.coax`, Tailscale direct grants, push/Live Activities, voice dictation, and Keychain auth. Generate & verify with `apps/openagents-ios/generate.sh` and `apps/openagents-ios/check.sh`. See [apps/openagents-ios/README.md](../apps/openagents-ios/README.md) |
| `apps/openagents-macos/` | **Deprecated** standalone SwiftUI macOS prototype (`MenuBarExtra`, port `47109`, `#13993`, installs as `/Applications/OpenAgentsMac.app` so it never clobbers `/Applications/OpenAgents.app`). Superseded by canonical `apps/openagents-desktop/` (`@effect/ui` + Coax Desktop coding agent); do not add new features here. See [apps/openagents-macos/README.md](../apps/openagents-macos/README.md) |
| `apps/openagents-web/` | **Legacy / quarantined Coax Web** pages ([coax/web.md](../coax/web.md)): retained only for active Coax-to-Wasm / WebGPU Everglade, Metaverse, books, and `coax/web/api/` surfaces. **Do not add new OpenAgents ADE / chat / settings / control-plane UI here** — the canonical OpenAgents Web & shared WKWebView frontend lives in `web/` (and private marketing copy lives in `OpenAgentsInc/openagents.com/site/`). |
| `apps/openagents-cli/` | The `openagents` command line in Coax ([plan](cli/2026-11-01-openagents-cli-v1.md)): `nostr` (NIP-06 identity in a 0600 key file, never the Keychain unless `OPENAGENTS_KEYCHAIN=1`; signing and NIP-98), `pylon`, `project`/`projects`, `chat`, `wallet`, `transcribe`, `labs`, and more. Build with `apps/openagents-cli/build.sh` |
| `apps/shared/` | Coax and native host code shared across apps: `antigravity/` (cross-Apple Coax `#authority` C core + SwiftUI/Network client engine shared by `apps/openagents-ios/` and `apps/openagents-macos/`), `app/` (shared app core and views), `host/` (Apple/Linux GPU hosts), `native/` (Swift/C services), `auth/`, `chat/`, `composer/`, `login/`, `home/`, `aethyrforge/`, `tester/`, and dictation (`dictation*.coax`); `apps/INVARIANTS.md` covers app-layer invariants |
| `evals/` | Automated evaluation suites: `evals/openagents-desktop/` (Tiers 0–4 and compaction; `evals/openagents-desktop/run.sh`, [docs/coder/desktop-evals-spec.md](coder/desktop-evals-spec.md)), `evals/session-history/` (read-only `ATIF-v1.8` trajectory ingest/mine/sanitize/friction pipeline; [docs/coder/session-history-evals-spec.md](coder/session-history-evals-spec.md)), and `evals/terminal-bench/` (Harbor adapter and policies) |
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
pnpm --dir web verify                        # full web/ gate (check, ui, arch, boundary, native-bridges, effect-acp, test, web/desktop/mobile builds)
pnpm --dir web eval:ade                      # deterministic held-out 4-dimension ADE browser scorecard
pnpm --dir web/packages/effect-acp test      # standalone @openagentsinc/effect-acp build + ACP TCK conformance suite
apps/openagents-desktop/build.sh             # primary --minimal desktop build embedding web/ (--fast for -Onone local dev; --full only if requested)
apps/openagents-desktop/install.sh           # build origin/main (--minimal), verify v1-bundle-check, install /Applications/OpenAgents.app, sync daemon
coax/web/tool.sh apps/openagents-desktop/v1-bundle-check.coax PATH
evals/openagents-desktop/run.sh              # Tier 0, Tier 1, compaction (--tier 2 / --tier 3 / --tier 4)
evals/session-history/run.sh friction        # transcript friction hillclimb scorecard across Antigravity + OpenAgents Desktop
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
coax/web/serve.sh apps/openagents-web
coax/web/tool.sh assets-sync --check
coax/web/tool.sh coax/web/wgsl-module.coax --site --check
coax/web/tool.sh coax/web/changelog-page.coax --check
coax/web/tool.sh everglade-parity
coax/web/tool.sh everglade/model/tools/zone-cells.coax --check everglade/world/zone-cells.coax everglade/content/everglade.content
coax/web/tool.sh components-check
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
