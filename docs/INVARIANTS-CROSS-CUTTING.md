# Invariants — docs/INVARIANTS-CROSS-CUTTING.md

> Scope: Cross-cutting & general repository invariants (8 invariants). Indexed from root [INVARIANTS.md](../INVARIANTS.md).

## OpenAgents v1.0 UI is USD credits only — zero Bitcoin, Lightning, or sats in v1 UI

OpenAgents v1.0 product surfaces across Psionic Code (`apps/psionic-code/`), Desktop (`apps/desktop/`), and Web (`apps/web/`) present account balances, usage metering, starter grants, referrals, and billing ledgers exclusively in USD credits (for example, `$10.00` backed by integer USD-micros in `creditLedger`). No v1.0 chat, sidebar, settings, onboarding, or account screen may surface `sats`, `Bitcoin`, `Lightning`, or `Wallet` balances, top-up links, or terminology. (For any future crypto rails beyond v1.0, standalone Bitcoin/Lightning/Spark protocol libraries live in `OpenAgentsInc/bitcoin-nostr` and `OpenAgentsInc/coax-runtime` — never altcoins, EVM, Solana, USDC/USDT, or Cashu.)

## Universal `@openagentsinc/*` Effect UI workspace and zero Coax frontend UI

All OpenAgents product UI lives in the unified Apache-2.0 TypeScript / Effect v4 / `@effect/ui` root pnpm workspace (`packages/` + `apps/web/`, consumed by `apps/desktop/` and `apps/psionic-code/`). Every shared TypeScript workspace package uses the `@openagentsinc/*` npm scope (`@openagentsinc/shared`, `@openagentsinc/ui`, `@openagentsinc/agent`, `@openagentsinc/voice`, `@openagentsinc/effect-acp` — never `@openagents/*`). This repository contains zero Coax frontend UI and zero parallel native/TUI app shells; retired directories (`metaverse/`, `components/`, `apps/shared/`, `apps/openagents-desktop/`, `apps/openagents-macos/`, `coax/native/`, `coder/`) must never be recreated.

## Worktree isolation, canonical `origin/main`, and pre-push integrity gates

Agents never edit, stash, reset, or clobber files in the shared primary checkout (`/Users/christopherdavid/work/openagents`). Every change begins with `git fetch origin main`, runs in an isolated git worktree branched from `origin/main`, rebases onto `origin/main` before final verification, stages only intentionally touched files, and carries `Co-Authored-By:` and `Agent:` trailers without `--no-verify`. `vendor/coax/coax/remote/hooks/pre-push` (`./vendor/coax/coax/web/tool.sh prepush`) enforces fast-forward history, blocks unexcused 24-hour stale-snapshot clobbers and critical-file truncations (`AGENTS.md`, `INVARIANTS.md`, `contexts.txt`), rejects raw binary/verification bloat in `docs/verification/`, and gates pushes on `tools-check`, `wire-check`, `layer-check`, `check-books.sh --check`, and touched `#authority` test/mutation suites.

## Electron and Mobile WebView main-frame and path-confinement security boundary

`apps/desktop/` (Electron) enforces strict privilege separation between untrusted remote content and host capabilities. Main-frame navigation is confined to packaged local assets or trusted app origins; renderer processes run with Node integration disabled and communicate only through typed preload/native bridges (`pnpm --dir apps/web check:native-bridges`). Filesystem, git worktree, and CLI helpers reject symlink/path-traversal escapes and forbid broad TCC/home-directory walks (`vendor/coax/coax/lib/microcoder/git-guard.coax` and `packages/agent/src/harness/tccAndOutput.ts`).

## `vendor/coax` and `vendor/psionic` submodule and package-alias contract

The repository maintains an 8-directory root layout (`apps/`, `packages/`, `runtime/`, `protocols/`, `docs/`, `evals/`, `scripts/`, `vendor/`) with zero root `coax` or `psionic` symlinks. Generic compiler/stdlib tooling (`OpenAgentsInc/coax`) and ML/Pylon/sidecar runtimes (`OpenAgentsInc/psionic`) are pinned exclusively as git submodules at `vendor/coax` and `vendor/psionic`. In-repo `.coax` sources resolve generic standard-library and ML modules through `coax.toml` `@coax/*` and `@psionic/*` package prefixes rather than fragile multi-level `../../vendor/` relative `#load` chains, while shell scripts, documentation, and `.agents/` rules invoke `./vendor/coax/coax/bin/coax`, `vendor/coax/coax/build.sh`, and `./vendor/coax/coax/web/tool.sh` explicitly. Desktop builds stage pinned `OpenAgentsInc/psionic` release artifacts via `apps/desktop/script/stage-psionic.ts` (overridable via `PSIONIC_DIR` for local verification).

## `#authority` zero-surviving-mutant gate for money, admission, and policy rules

Every Coax module governing money conservation, credit settlement, authentication/admission, routing confinement, scheduled-task execution, or security policy (`runtime/local/*-policy.coax`, `runtime/local/session-history/*.coax`, `vendor/psionic/psionic/lib/*.coax`, `vendor/coax/coax/lib/*.coax`) is marked `#authority;`, paired with `#test` / `#forall` checks written before implementation, and verified with `./vendor/coax/coax/bin/coax mutate FILE --changed origin/main` to zero surviving mutants. True semantic equivalents must carry an explicit, checkable `// mutant: equivalent` justification rather than distorting production logic. Non-Coax scripts/oracles inside Coax-owned trees (`vendor/coax/`, `runtime/`, `protocols/`) carry a `Firm reason: N (...)` header verified by `./vendor/coax/coax/web/tool.sh tools-check`; Effect/TypeScript-first product apps, packages, scripts, evals, docs, and skills are exempt.

## Zero third-party or retired product branding leaks across UI and docs

OpenAgents UI components, themes, provider cards, onboarding flows, CLI output, protocol docs, and workspace rules never expose retired internal codenames or mismatched third-party branding — including retired legacy GPU UI kit names, retired standalone desktop/world-editor product names, or third-party vendor logos/API-key prompts attached to first-party OpenAgents/Psionic models (such as showing an Anthropic logo or API key prompt alongside Inkling or Gemini 4 Neon). Shared design tokens and components live solely under `@openagentsinc/ui` and `apps/web/`.

## Real installed end-to-end verification before claiming done

Compile checks, typechecks, unit tests, and static screenshots are necessary baselines, never sufficient completion proof. No feature, bugfix, or book chapter is marked done until the real built artifact is exercised end-to-end under explicit OS/process timeouts (`timeout N` and watchdog timers, with zero `sleep`/status polling and `SSH_CONNECTION=1` on diagnostic OAuth/CLI probes so macOS `open` never hijacks the user's browser): `pnpm check:packages && pnpm test:packages`, `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`, `pnpm --dir apps/web verify`, packaged `apps/desktop/build.sh` / `apps/ios/build.sh && apps/ios/check.sh`, live UI interaction, and live streaming/RPC round trips against real state. Missing credentials, hardware, or weights must be reported truthfully as blockers — never masked behind fake ready markers or unrequested feature flags.

## 9. Local macOS Metal, Swap-Floor, and Worker Concurrency Guard (`#14688`)

All local Apple Silicon Metal engines (`vendor/psionic/psionic/platform/metal-host.m` backed by `#authority` `psionic/lib/metal-guard.coax`) enforce an un-bypassable cross-process `flock` (`/tmp/psionic-metal-heavy.lock` at `>= 4 GiB`), a `>= 35 GiB` APFS swap-disk safety floor (`24 GiB` hard minimum), a `<= 78%` `hw.memsize` wired+compressor watermark (`82%` hard ceiling), and slice-scoped `[layer_start, layer_end)` Mode S2 GPU weight residency. `scripts/mac/disk-janitor.sh` (`com.openagents.disk-janitor`) sweeps stale/cherry-merged worktrees and build caches before `/System/Volumes/Data` drops below `150 GiB` (`80 GiB` emergency floor), and Vitest / `coax mutate` runs stay bounded (`maxWorkers: 4`, `--jobs 4`) so multi-agent sessions never exhaust Unified RAM or APFS paging space.
