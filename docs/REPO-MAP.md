# Repository Map & Build/Test Command Reference

Companion reference to [AGENTS.md](../AGENTS.md). Kept separate so root `AGENTS.md` stays comfortably inside every agent harness's rule budget (<24 KB in Antigravity).

## What is here

The repository was reset (the Nuke, `0b401561a0`, 2026-10-27). The old Rust, TypeScript and app workspaces are gone. Use history only to read them, with `git show 0b401561a0^:<path>`. Never restore them wholesale.

| Path | What |
| --- | --- |
| `apps/` | Shipped product applications sharing the root Effect/TS pnpm workspace (`packages/`): **`apps/psionic-code/`** (`@openagentsinc/psionic-code` — clean-room Effect v4 + `@opentui/core` terminal coding agent & ACP/session daemon (`psionic-code`) with `Zeratul`, Cloud + Local Psionic Metal modes, `/goal` & `/persistent` loops, subagents, MCP, and local-bundle purity gates; [apps/psionic-code/README.md](../apps/psionic-code/README.md)), **`apps/psionic-desktop/`** (`@openagentsinc/psionic-desktop` — Coalesce Tier-3 Pure-GPU native macOS Metal & Linux SDL3/OpenGL Psionic Code client built on 3-pass instanced slabs, `R8` glyph atlas, `#authority` Coax C11, `0.0%` idle CPU/GPU, and zero WebKit/Electron; [apps/psionic-desktop/README.md](../apps/psionic-desktop/README.md)), **`apps/psionic-mobile/`** (Coalesce iOS `18+` & Android `10+` app with dual-plane `psionic://shm/` bridge, 3-tier `PsionicService`, Fenix `OARP1` offline repo sandbox, and `120 Hz` on-device Metal/NEON voice; [docs/mobile/psionic-code-mobile-spec.md](mobile/psionic-code-mobile-spec.md)), **`apps/desktop/`** (cross-platform Electron OpenAgents Desktop client anchored on `PsionicEngine` + `@openagentsinc/agent`; [apps/desktop/README.md](../apps/desktop/README.md)), **`apps/web/`** (React-free `CoalescePage`/`@effect/ui` web SPA/SSR, Effect MCP 2026 server, `/explorer`, open sandbox runtime `Dockerfile.sandbox`, and ADE evals; [apps/web/README.md](../apps/web/README.md)), **`apps/effuse-site/`** (`https://effuse.openagents.com/` — standalone Effuse Effect v4 full-stack showcase & docs portal), and **`apps/coalesce-site/`** (`https://coalesce.openagents.com/` — Coalesce GPU, `#authority` Coax, 3-tier Psionic ML, & native bridge showcase + docs portal) |
| `packages/` | Shared MITNC-1.0 / MIT TypeScript / Effect v4 workspace packages under the universal **`@openagentsinc/*`** npm namespace: **`packages/effuse/`** & **`packages/effuse-cli/`** (`@openagentsinc/effuse` + `effuse` CLI — greenfield Effect `4.2.0` full-stack web, SQL, 5-table durable workflow, and AI framework with zero Coax/Psionic/Native deps; independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype in [docs/mobile/effect-native-audit.md](mobile/effect-native-audit.md)), **`packages/coalesce/`** & **`packages/coalesce-cli/`** (`@openagentsinc/coalesce` + `coalesce` CLI — Layer-2 GPU, `#authority` Coax, 3-tier `PsionicService` ML, and native bridge framework layered atop `@openagentsinc/effuse`), **`packages/shared/`** (`@openagentsinc/shared` — schemas, provider catalogs, turn decision router), **`packages/ui/`** (`@openagentsinc/ui` — shared `@effect/ui` component library, Darklit/Arcade/Psionic tokens, `<GpuCanvas>`, self-hosted `Psionic Sans` & `Psionic Mono` fonts), **`packages/storybook-effect-ui/`** (Storybook renderer for `@effect/ui`), **`packages/agent/`** (`@openagentsinc/agent` — `PsionicEngine`, `Zeratul`, workspace/MCP/sandbox tools, `70/20/10` clearing, `ComputeGovernor`, and BYOK/Psionic/Fireworks provider plugins), **`packages/voice/`** (`@openagentsinc/voice` — Gemini Live / realtime voice tools & screen), **`packages/effect-acp/`** (`@openagentsinc/effect-acp` — standalone Effect v4 ACP SDK), **`packages/wallet/`** (`@openagentsinc/wallet` — self-custodial Breez Spark `0.32.0` Bitcoin/Lightning/Spark L2 wallet), and **`packages/trace-seller/`** (`@openagentsinc/trace-seller` — opt-in Trace Seller MCP/CLI/skill plugin) |
| `runtime/` | OpenAgents product Coax library: `local/` (`openagents-swarm` BEP-52 v2 BitTorrent/PirateFace model pack seeder & installer built via `runtime/local/swarm-build.sh`, plus single-source `#authority` Coax mobile/desktop GPU UI kernels in `runtime/local/mobile/`; standalone Coax CLI/daemon/agent/pay/cloud runtimes archived in `OpenAgentsInc/coax-runtime`) |
| `protocols/` | Protocol specifications, schemas, examples, and relays: **`protocols/proto/`** (protobuf schemas, descriptors, `registry.json`, vendor schemas, checked by `./vendor/coax/coax/web/tool.sh wire-check` and `scripts/proto.sh check`) |
| `docs/` | [**The OpenAgents Master Plan**](master-plan/README.md) (`docs/master-plan/`), architecture ([docs/architecture/contexts.md](architecture/contexts.md)), Psionic & `Zeratul` specs ([docs/psionic/README.md](psionic/README.md)), Coalesce & Mobile specs ([docs/mobile/README.md](mobile/README.md), [coalesce-spec.md](mobile/coalesce-spec.md)), Earn & Bitcoin economy ([docs/earn/README.md](earn/README.md)), Design Bible ([docs/design/DESIGN-BIBLE.md](design/DESIGN-BIBLE.md)), OpenAgents Pro & Operators ([docs/pro/README.md](pro/README.md)), Recursive Self-Improvement as a Service ([docs/rsi/README.md](rsi/README.md)), cross-cutting invariants ([docs/INVARIANTS-CROSS-CUTTING.md](INVARIANTS-CROSS-CUTTING.md)), audits ([docs/audits/2026-12-28-convex-confect-to-effuse-coalesce-migration-audit.md](audits/2026-12-28-convex-confect-to-effuse-coalesce-migration-audit.md)), active verification records, and the repository books under **`docs/books/`** ([docs/books/README.md](books/README.md), `glossary.md`, `routes.json`; verify with `scripts/check-books.sh --check`) |
| `evals/` | Automated evaluation suites: `evals/terminal-bench/` (`run-psionic-code-tb41.mjs`, Ch 247 splits, experiment ledger & lessons), `evals/day-to-day/` (`DayToDay-24` Antigravity-replacement benchmark), `evals/real-repo/`, `evals/zealot-gate/` (System One cartridges & Web Gym), `evals/inference-bench/`, and `evals/session-history/` (`ATIF-v2.0` trajectory ingest/mine/sanitize/friction pipeline) |
| `scripts/` | Repo-wide entrypoints (`check.sh`, `proto.sh`, `join-pylon.sh`, `check-books.sh`, `check-book.py`, `bump-vendor.sh`, `tools-port.txt`) |
| `vendor/` | Git submodules resolved via `coax.toml` (`@coax/`, `@psionic/`): **`vendor/coax`** (public `OpenAgentsInc/coax`: compiler, stdlib, `vendor/coax/coax/web/tool.sh`, `vendor/coax/coax/remote/hooks`, Coax Book) and **`vendor/psionic`** (public `OpenAgentsInc/psionic`: pure-Coax ML/Metal/CUDA engine, Pylon mesh, Inkling/Ergo sidecars, Psionic Book; Desktop packages pinned GitHub Release binaries by default via `apps/desktop/script/stage-psionic.ts`) |
| `contexts.txt` | Bounded-context folder/file ownership and allowed-load table enforced by `./vendor/coax/coax/web/tool.sh layer-check` ([docs/architecture/contexts.md](architecture/contexts.md)) |
| `.agents/` | Antigravity & OpenAgents progressive-disclosure workspace customizations: `.agents/rules/` (always-on hygiene, glob-scoped Coax/Desktop/Darklit rules, model-decision git rules) and `.agents/skills/` (on-demand runbooks: `psionic-code-tbench-hillclimb`, `psionic-inference-hillclimb`, `arxiv`, `coax-pitfalls`, `desktop-ship-verify`, `effect`, `session-handoff`, `tear`, `transcript-hillclimb`, `ui-sdk`) |

## Full Command Reference

```sh
# Apps, Root pnpm Workspace & Evals
pnpm install                                 # install all root workspace packages (@openagentsinc/*) and apps
pnpm check:packages && pnpm test:packages    # typecheck + test all shared packages (@openagentsinc/*)
pnpm test:tear && pnpm test:tear:dst && pnpm test:tear:pins:check  # @anomaly/tear PBT, DST & pinned regressions
pnpm perf:psionic:check                      # monotonic instant-launch & 120Hz responsiveness ratchet guard
pnpm check:effuse-docs && pnpm check:coalesce-docs  # verify Effuse & Coalesce framework docs
pnpm --dir apps/psionic-desktop build        # build Coalesce Tier-3 Pure-GPU Desktop (macOS Metal / Linux SDL3+GL)
pnpm --dir apps/psionic-desktop self-test    # headless offscreen GPU render + synthetic interaction self-test
pnpm --dir apps/web verify                   # full apps/web/ gate (check, ui, arch, boundary, native-bridges, test, web/mobile builds)
pnpm --dir apps/web eval:ade                 # deterministic held-out 4-dimension ADE browser scorecard
pnpm --dir apps/psionic-code check           # Psionic Code TypeScript check
pnpm --dir apps/psionic-code test:local      # Psionic Code local-only profile unit tests
pnpm --dir apps/psionic-code test:cloud      # Psionic Code cloud + local profile unit tests
pnpm --dir apps/psionic-code verify:purity   # verify zero cloud/hosted imports leak into local bundle
pnpm --dir packages/effect-acp test          # standalone @openagentsinc/effect-acp build + ACP TCK conformance suite
pnpm --dir apps/desktop typecheck            # Electron main/preload/renderer TypeScript checks
pnpm --dir apps/desktop test                 # Electron desktop unit test suite
apps/desktop/build.sh --open                 # package & launch OpenAgents Desktop (--installer for DMG/NSIS/AppImage)
runtime/local/swarm-build.sh                 # build BEP-52 openagents-swarm model pack binary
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
