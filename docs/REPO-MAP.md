# Repository Map & Build/Test Command Reference

Companion reference to [AGENTS.md](../AGENTS.md). Kept separate so root `AGENTS.md` stays comfortably inside every agent harness's rule budget (<24 KB in Antigravity).

## What is here

The repository was reset (the Nuke, `0b401561a0`, 2026-10-27). The old Rust, TypeScript and app workspaces are gone. Use history only to read them, with `git show 0b401561a0^:<path>`. Never restore them wholesale.

| Path | What |
| --- | --- |
| `apps/` | Shipped product applications sharing the root Effect/TS pnpm workspace (`packages/`) and Coax CLI/daemon: **`apps/desktop/`** (canonical cross-platform Electron OpenAgents Desktop coding agent + `@openagentsinc/agent` + Gemini 4 Neon + WorkOS + Convex sync; [apps/desktop/README.md](../apps/desktop/README.md)), **`apps/web/`** (unified `@effect/ui` web SPA/SSR, mobile WKWebView bundle, Effect MCP 2026 server, Confect/Convex control plane, open sandbox runtime `Dockerfile.sandbox`, and ADE evals; [apps/web/README.md](../apps/web/README.md)), **`apps/psionic-code/`** (`@openagentsinc/psionic-code` — clean-room Effect v4 + `@opentui/core` terminal coding agent (`psi` / `psionic-code`) with Cloud + Local Psionic Metal modes, `/goal` & `/persistent` loops, subagents, MCP, and local-bundle purity gates; [apps/psionic-code/README.md](../apps/psionic-code/README.md)), **`apps/gamebuilder/`** (`@openagentsinc/gamebuilder` — Effect-3D web client & authoritative multiplayer World Host server; [apps/gamebuilder/README.md](../apps/gamebuilder/README.md)), **`apps/world-chess/`** (`@openagentsinc/world-chess` — standalone Effect-3D multiplayer chess sandbox built on `@openagentsinc/worlds`), **`apps/ios/`** (thin SwiftUI + `apps/web/` WKWebView + headless `ios-app.coax`; zero `.wasm`; [apps/ios/README.md](../apps/ios/README.md)), **`apps/android/`** (native Android client wrapping `apps/web/`), **`apps/cli/`** (`openagents` CLI in Coax: Nostr NIP-06/98, pylon, projects, chat, wallet, transcribe, dictate, mcp), and **`apps/daemon/`** (`host.coax` / `openagents-host` environment broker) |
| `packages/` | Shared Apache-2.0 TypeScript / Effect v4 workspace packages under the universal **`@openagentsinc/*`** npm namespace: **`packages/shared/`** (`@openagentsinc/shared` — schemas, provider catalogs, turn decision router), **`packages/ui/`** (`@openagentsinc/ui` — shared `@effect/ui` component library, Darklit tokens, self-hosted `Psionic Sans` & `Psionic Mono` fonts), **`packages/agent/`** (`@openagentsinc/agent` — `@opencode/sdk/effect` engine & BYOK/Psionic/SubQ/Fireworks provider plugins), **`packages/voice/`** (`@openagentsinc/voice` — Gemini Live / realtime voice tools & screen), **`packages/effect-acp/`** (`@openagentsinc/effect-acp` — standalone Effect v4 ACP SDK), **`packages/effect-3d/`** (`@openagentsinc/effect-3d` — WebGL/WebGPU 3D package), **`packages/wallet/`** (`@openagentsinc/wallet` — cross-platform Breez Spark + Coax `#authority` wallet policy & Effect v4 driver), **`packages/worlds/`** (`@openagentsinc/worlds` — deterministic multiplayer 3D worlds engine on Effect v4 & `@openagentsinc/effect-3d`), and **`packages/workspace-sdk/`** (`@openagentsinc/workspace-sdk` — zero-dependency TypeScript & Python 3.11+ Workspace Action Bus SDKs generated from `/api/v1/catalog/export`; [packages/workspace-sdk/README.md](../packages/workspace-sdk/README.md)) |
| `runtime/` | OpenAgents product Coax libraries separated from generic `vendor/coax/coax/lib/`: `agent/` (`core/`, `runtime/`, `workers/`, `knowledge/`, `intel/`, `desktop/`, `environment/`, `observe/`, `router/`, `session/`, `workmem/`, `workspace/`, `device/`), `cloud/` (shared account-chat, agent-wire, NIP-98 & auth/project-chat policies), `convex-sync/` (`sync-egress-gate.coax`), `dictation/`, `gateway/pylon.coax`, `gbench/`, `lean/`, `local/`, `microcoder/` (Psionic/host runtime & git-guard), `pay/` (the Payments context's `#authority` money rules with zero surviving mutants: USD credit policy, Spark wallet, Lightning Addresses, tips/upgrades, voice metering, referrals, and capability payouts — see [runtime/pay/INVARIANTS.md](../runtime/pay/INVARIANTS.md) and [contexts](architecture/contexts.md)), `project/` (project fold, landing & publish Coax codecs), `repo/`, and `workos/` (WorkOS SDK & account identity wire codecs) |
| `protocols/` | Protocol specifications, schemas, examples, and relays: **`protocols/bitcoin/`** (Bitcoin examples, fixtures, explorer checks, lab, `INVARIANTS.md`), **`protocols/nostr/`** (`nips/`, `relay/`, `nip/`, `coax-nostr/`, examples, tools, `INVARIANTS.md`), and **`protocols/proto/`** (protobuf schemas, descriptors, `registry.json`, vendor schemas, checked by `./vendor/coax/coax/web/tool.sh wire-check` and `scripts/proto.sh check`) |
| `docs/` | Architecture ([docs/architecture/contexts.md](architecture/contexts.md)), OpenAgents Pro & Operators ([docs/pro/README.md](pro/README.md)), Recursive Self-Improvement as a Service ([docs/rsi/README.md](rsi/README.md), [MASTER_SPEC.md](rsi/MASTER_SPEC.md)), encryption & post-quantum specs ([docs/encryption/README.md](encryption/README.md), [05-implementation-reference.md](encryption/05-implementation-reference.md)), protocol spec ([docs/protocol/openagents-protocol-spec.md](protocol/openagents-protocol-spec.md)), cross-cutting invariants ([docs/INVARIANTS-CROSS-CUTTING.md](INVARIANTS-CROSS-CUTTING.md)), plans ([docs/plans/README.md](plans/README.md)), SHRINCS+ first-principles theory & benchmark postmortem ([docs/shrincs/README.md](shrincs/README.md)), active verification records, Lightning/Spark wallet, voice, desktop/coder specs, and the 4 repository books under **`docs/books/`** (`coder/`, `bitcoin/`, `nostr/`, `claude-code/`, plus `glossary.md` and `routes.json`; verify with `scripts/check-books.sh --check`) |
| `evals/` | Automated evaluation suites: `evals/session-history/` (read-only `ATIF-v1.8` trajectory ingest/mine/sanitize/friction pipeline; `evals/session-history/README.md`) and `evals/terminal-bench/` (`run-psionic-code-tb41.mjs`, Ch 247 splits, experiment ledger & lessons) |
| `scripts/` | Repo-wide entrypoints (`check.sh`, `proto.sh`, `join-pylon.sh`, `check-books.sh`, `check-book.py`, `publish-coax-book.py`, `bump-vendor.sh`, `tools-port.txt`, NIP sync) |
| `vendor/` | Git submodules resolved via `coax.toml` (`@coax/`, `@psionic/`): **`vendor/coax`** (public `OpenAgentsInc/coax`: compiler, stdlib, `vendor/coax/coax/web/tool.sh`, `vendor/coax/coax/remote/hooks`, Coax Book) and **`vendor/psionic`** (public `OpenAgentsInc/psionic`: pure-Coax ML/Metal/CUDA engine, Pylon mesh, Inkling/Ergo sidecars, Psionic Book; Desktop packages pinned GitHub Release binaries by default via `apps/desktop/script/stage-psionic.ts`) |
| `contexts.txt` | Bounded-context folder/file ownership and allowed-load table enforced by `./vendor/coax/coax/web/tool.sh layer-check` ([docs/architecture/contexts.md](architecture/contexts.md)) |
| `.agents/` | Antigravity & OpenAgents progressive-disclosure workspace customizations: `.agents/rules/` (always-on hygiene, glob-scoped Coax/Desktop/Darklit rules, model-decision git rules) and `.agents/skills/` (on-demand runbooks: `psionic-code-tbench-hillclimb`, `arxiv`, `coax-pitfalls`, `desktop-ship-verify`, `effect`, `session-handoff`, `tear`, `transcript-hillclimb`, `ui-sdk`) |

## Full Command Reference

```sh
# Apps, Root pnpm Workspace & Evals
pnpm install                                 # install all root workspace packages (@openagentsinc/*) and apps
pnpm check:packages && pnpm test:packages    # typecheck + test all shared packages (@openagentsinc/{shared,ui,agent,voice,effect-acp,effect-3d,wallet,worlds,workspace-sdk})
pnpm --dir apps/web verify                   # full apps/web/ gate (check, ui, arch, boundary, native-bridges, test, web/mobile builds)
pnpm --dir apps/web eval:ade                 # deterministic held-out 4-dimension ADE browser scorecard
pnpm --dir apps/psionic-code check           # Psionic Code TypeScript check
pnpm --dir apps/psionic-code test:local      # Psionic Code local-only profile unit tests
pnpm --dir apps/psionic-code test:cloud      # Psionic Code cloud + local profile unit tests
pnpm --dir apps/psionic-code verify:purity   # verify zero cloud/hosted imports leak into local bundle
pnpm check:gamebuilder && pnpm test:gamebuilder  # GameBuilder typecheck + unit tests
pnpm --dir apps/world-chess check && pnpm --dir apps/world-chess test  # World Chess typecheck + unit tests
pnpm --dir packages/effect-acp test          # standalone @openagentsinc/effect-acp build + ACP TCK conformance suite
pnpm --dir apps/desktop typecheck            # Electron main/preload/renderer TypeScript checks
pnpm --dir apps/desktop test                 # Electron desktop unit test suite
apps/desktop/build.sh --open                 # package & launch OpenAgents Desktop (--installer for DMG/NSIS/AppImage)
apps/ios/generate.sh                         # stage in-repo apps/web/ mobile WebUI + XcodeGen project
apps/ios/build.sh                            # iOS simulator build (full steps in apps/ios/README.md)
apps/ios/check.sh                            # verifies zero .wasm / Metal / legacy symbols in iOS app
apps/cli/build.sh                            # build openagents CLI binary
protocols/nostr/relay/build.sh               # build Coax Nostr relay
evals/session-history/run.sh friction        # transcript friction hillclimb scorecard

# Coax compiler, targeted tests, mutation & remote execution
vendor/coax/coax/build.sh                                                  # install published compiler in seconds (or COAX_MUTATION=0 vendor/coax/coax/build.sh)
./vendor/coax/coax/bin/coax test FILE                                      # run file's #test/#forall checks (--library, --list, --only SUBSTR)
./vendor/coax/coax/bin/coax mutate FILE --changed origin/main              # mutate #authority procedures changed since origin/main (--unit A, --jobs N, --shard I/N)
./vendor/coax/coax/bin/coax status --jobs                                  # shared build-worker budget
./vendor/coax/coax/bin/coax serve status                                   # resident compiler daemon (COAX_SERVE=0 disables)
./vendor/coax/coax/web/tool.sh suites --only PATH                          # run targeted Coax test suites
vendor/coax/coax/remote/remote.sh run -- ./vendor/coax/coax/bin/coax test FILE  # runs locally when Mac is idle, or on a remote build host under load

# Repository, Books, Protocol, TLS & Headless Browser Checks
scripts/check.sh                             # outside-contributor local check suite
scripts/check-books.sh --check               # fast book metadata, chapter registry, link & route check
scripts/proto.sh check                       # protobuf recovery, compatibility baseline, module & profile checks
./vendor/coax/coax/web/tool.sh layer-check   # bounded-context #load boundary check (contexts.txt)
./vendor/coax/coax/web/tool.sh wire-check    # wire shape & codec ownership check (protocols/proto/registry.json)
./vendor/coax/coax/web/tool.sh tools-check   # non-Coax script Firm-reason audit (scripts/tools-port.txt)
./vendor/coax/coax/web/tool.sh prepush --replay HEAD   # replay pre-push stale-snapshot, Agent:, and floor gates locally
vendor/coax/coax/tests/net/tls.sh [--public [URL]]     # native TLS verification suite
./vendor/coax/coax/web/tool.sh shot URL OUT.png 1280x720 --keep --eval JS
./vendor/coax/coax/web/tool.sh shot --compare A.png B.png
```
