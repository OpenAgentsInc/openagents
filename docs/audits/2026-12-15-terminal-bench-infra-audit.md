# Terminal-Bench Infrastructure Audit

**Date:** 2026-12-15  
**HEAD Audited:** `e16b76d3bf` (`origin/main`)  
**Companion Historical Audit:** [`2026-11-21-terminal-bench-audit.md`](2026-11-21-terminal-bench-audit.md) (forensic history of Eras 1–5 and 534 pre-Nuke commits through `424345b388`)  
**Scope:** Complete code-verified inventory, architecture map, test-coverage review, and gap/integrity audit of every Terminal-Bench, Harbor, and ATIF-v1.8 evaluation component currently tracked on `origin/main` across `packages/`, `apps/`, `evals/`, `runtime/`, `protocols/`, `scripts/`, `docs/`, and `.agents/`.

---

## 1. Executive Summary

Between the [`2026-11-21` audit](2026-11-21-terminal-bench-audit.md) (when zero active Terminal-Bench runner existed post-Nuke) and `2026-12-15` (`e16b76d3bf`), OpenAgents built a substantial **Era 6 Terminal-Bench stack** spanning TypeScript/Effect v4 (`@openagentsinc/agent`, `@openagentsinc/shared`, `@openagentsinc/ui`), Electron Desktop (`apps/desktop`), Web (`apps/web`), Psionic Code CLI/TUI (`apps/psionic-code`), Python Harbor adapters (`evals/terminal-bench`), RSI-as-a-Service presets, and a formal Agent Q scientific hillclimbing framework (`docs/agent-q/` + `.agents/skills/agent-q-tbench-hillclimb/`).

### Headline Verdict

- **Interactive single-task `/tbench` (and `/bench`) practice is mature, cross-platform, and well-tested.** `packages/agent/src/q/tbench/` + `containerToolRouter.ts` cleanly discover/sync `harbor-framework/terminal-bench` (`TB 4.1` + `TB 2.0`), auto-detect Docker/OrbStack/Rancher/Colima/Lima (including Colima auto-boot and Docker Desktop `credsStore` workaround), route tools (`shell`/`bash`, `read`, `write`, `edit`, `glob`, `grep`) transparently into live containers, enforce `/tests` & `/solution` anti-leak guards, and run clean snapshot verifiers (`same` and `separate` `tests/Dockerfile`) across **OpenAgents Desktop**, **`oa-desktop` CLI**, **HTTP `/v1/agent-q/tbench/*`**, and **Psionic Code TUI**.
- **Automated batch hillclimbing for Agent Q is currently split-brained and missing its checked-in runner.** The scientific spec (`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`), sealed splits (`tb41-splits.json`), Wald SPRT library (`tb-sprt-calibration.ts`, 1,147 LOC), experiment ledger, and RSI dogfood preset all exist—yet the actual paired `ABBA` batch runner referenced in receipts (`tb41_runner.mjs`) and the RSI preset's `evals/tbench/run-canary-json.sh` **do not exist in the repository**, `tb-sprt-calibration.ts` has **zero production callers**, and `evals/terminal-bench/run_tb41_subset.sh` only drives `antigravity-cli` and `flawed_agent:FlawedAgent` (not Agent Q).
- **Several concrete integrity, drift, and orphan-code defects require cleanup:**

| Severity | ID | Finding | Location |
| :---: | :---: | :--- | :--- |
| **P0** | **TB-01** | **No checked-in Agent Q batch TB 4.1 runner (`tb41_runner.mjs` missing).** Dec 7 hillclimbing cycles (`exp-20261207-*`) and `evals/fastpath-bench/stats.mjs` cite `tb41_runner.mjs`, and `rsiLoopState.ts` cites `evals/tbench/run-canary-json.sh`; neither file exists in git. | `apps/web/src/server/rsiLoopState.ts:828`, `docs/agent-q/lessons/tbench-lessons-log.md:88`, `evals/fastpath-bench/stats.mjs:151` |
| **P0** | **TB-02** | **Ch 247 blind-split exposure in default `/tbench` autocomplete & no runtime split firewall.** `BUILTIN_TBENCH_AUTOCOMPLETE_TASKS` surfaces 4 `tb41_vault` slugs (`atrx-vep-crispr`, `batched-eval-parity`, `bun-sourcemap-leak`, `cargo-flight-dispatch`), 1 `tb41_confirm` slug (`cad-model`), 1 non-v4.1.0 slug (`coq-block-bound`), and 4 `tb2_vault10_holdout` slugs (`fix-git`, `regex-log`, `git-multibranch`, `openssl-selfsigned-cert`). Neither `tbenchCatalog.ts` nor `tbenchCoordinator.ts` warns or blocks blind/vault tasks. | `packages/shared/src/composer-tbench.ts:397-504`, `packages/agent/src/q/tbench/tbenchCoordinator.ts:519-541` |
| **P1** | **TB-03** | **RSI `agent-q-tbench` preset has a broken `benchCmd` and fabricated/stale `baselineScoreBps`.** Preset declares `benchCmd: "evals/tbench/run-canary-json.sh"` (missing) and `baselineScoreBps: 5_690` (`56.9%`), whereas `tb41-scorecard.md` records Champion #0 at `0/23` (`0.0%`) on `tb41_dev`, `0/13` (`0.0%`) on `tb41_confirm`, and `4/12` (`33.3%`) on `tb2_anchor12_dev`. | `apps/web/src/server/rsiLoopState.ts:805-829`, `docs/agent-q/baselines/tb41-scorecard.md:17` |
| **P1** | **TB-04** | **`RsiManagedTemplateScorer` `harbor_separate` does not invoke Harbor or Docker.** `RsiBenchmarkSynthesizer.ts` emits a non-existent `harbor-verify --environment-mode separate` command, which `RsiManagedTemplateScorer.ts` replaces with a host-side `/bin/sh -c` `cp -R` + `git apply` run inside `/tmp/oa-rsi-harbor-*` (zero container isolation). | `apps/web/src/server/RsiBenchmarkSynthesizer.ts:993`, `apps/web/src/server/RsiManagedTemplateScorer.ts:481-619` |
| **P1** | **TB-05** | **Orphaned Coax Harbor adapter & policies in `evals/terminal-bench/`.** `openagents_coax_agent.py`'s primary `tbench-run agent-loop` path targets the deleted `coder/tui/tbench-run.coax` binary, and all 5 `evals/terminal-bench/policies/*.json` (`tbench-policy.v1`) files have zero active code readers. | `evals/terminal-bench/harbor_adapter/openagents_coax_agent.py:1,330-349`, `evals/terminal-bench/policies/*.json` |
| **P1** | **TB-06** | **Stale Cycle 4 hillclimb ledger after `#14486`/`#14487` fixes landed.** `DEAD-TB-008` (2026-12-07) blocked TB 4.1 on `agentQProviderPlugin.ts`'s `cappedAttemptBySession` sync-delete bug and read-only spin; both `#14486` (`2610e39ec3`) and `#14487` (`b365fd7a3c`) shipped on `origin/main`, but no post-fix TB 4.1 receipt has been run or appended to `experiment_ledger.jsonl` / `tb41-scorecard.md`. | `packages/agent/src/agentQProviderPlugin.ts:1176-1203`, `docs/agent-q/baselines/experiment_ledger.jsonl`, `docs/agent-q/baselines/tb41-scorecard.md` |
| **P1** | **TB-07** | **1,147-LOC Wald SPRT & ReAnchor calibration library is completely unwired.** `packages/shared/src/tb-sprt-calibration.ts` (`#14609 D5`) is exported and unit-tested, but zero runners or services call it. | `packages/shared/src/tb-sprt-calibration.ts` |
| **P2** | **TB-08** | **Runtime edge cases in `tbenchCatalog.ts`, `tbenchRuntime.ts`, and `containerToolRouter.ts`.** (1) `[environment] gpus` is not parsed and `--gpus` is never passed; (2) `verifierTimeoutSec` is hard-clamped to `<= 360 s`; (3) `passed = reward >= 1 \|\| (reward >= 0.999 && !execVer.timedOut)` marks `reward >= 1` as pass even on timeout; (4) `wrapContainerShellInvocation` creates unbounded `exec-*.sh` files in `launcherDir` per shell call. | `packages/agent/src/q/tbench/tbenchCatalog.ts:396-406`, `tbenchRuntime.ts:1154,1218`, `containerToolRouter.ts:247` |
| **P2** | **TB-09** | **Code duplication between `packages/agent` and `apps/psionic-code`.** `apps/psionic-code/src/tools/containerTools.ts` (714 LOC) and `src/chat/tbench.ts` (582 LOC) re-implement Docker exec, env setup, host mirror sync, glob regexes, and markdown formatting alongside `@openagentsinc/agent`. | `apps/psionic-code/src/tools/containerTools.ts`, `apps/psionic-code/src/chat/tbench.ts` |
| **P2** | **TB-10** | **Unresolved Nov 21 audit items still on `origin/main`.** `evals/executor-h7-qual.coax` still uses synthetic constant-input `"Terminal-Bench-style"` micro-checks; `build_flawed_linux.sh` hardcodes `arm64`; `openagents_coax_agent.py` `agy://` bridge hardcodes timestamp `"2026-11-21T00:00:00Z"`; `HELDOUT_TBENCH_IDS` in `run-q6-docker-ab.mjs` drifted from `tb41-splits.json`; `NIP-EVAL.md`, `NIP-XP.md`, and `docs/transcripts/README.md` still carry dead `bench/terminal-bench/` links. | `evals/executor-h7-qual.coax:312-340`, `evals/terminal-bench/build_flawed_linux.sh:49-56`, `evals/symbolic-grid-ood/run-q6-docker-ab.mjs:51-74`, `protocols/nostr/nips/openagents/NIP-{EVAL,XP}.md`, `docs/transcripts/README.md:329,388,864` |

---

## 2. End-to-End Architecture Map

```mermaid
flowchart TB
    subgraph Surfaces["User & Programmatic Entrypoints"]
        WEB["OpenAgents Desktop UI\nComposer /tbench + mentionPopover\n(apps/web/src/client + packages/ui)"]
        CLI["oa-desktop agent-q tbench\n(apps/web/src/standalone/oa-desktop/agent-q.ts)"]
        HTTP["Programmatic HTTP API\nGET /v1/agent-q/tbench/{tasks,sessions}\n(programmaticHttpRouter.ts)"]
        SMOKE["Packaged Electron Smoke + MP4\nOA_SMOKE_TBENCH=1\n(agentQTBenchSmokeE2E.ts)"]
        PSIONIC["Psionic Code CLI / TUI\n/bench & /tbench\n(apps/psionic-code)"]
        HARBOR["Harbor CLI Batch Wrapper\nrun_tb41_subset.sh + summarize_tb41.py\n(evals/terminal-bench/)"]
    end

    subgraph Shared["Shared Contracts (packages/shared)"]
        PARSE["composer-tbench.ts\nparseTBenchSlashCommand +\nBUILTIN_TBENCH_AUTOCOMPLETE_TASKS"]
        SPRT["tb-sprt-calibration.ts\nWald SPRT + ReAnchor\n(UNWIRED - tests only)"]
        ATIF_S["atif-traces.ts\nATIF-v1.8 validation & redaction"]
    end

    subgraph Core["Native Effect/TS Runtime (packages/agent/src/q/tbench + sandbox)"]
        COORD["TBenchPracticeCoordinator\n5-phase live transcript streaming"]
        CAT["tbenchCatalog.ts\n~/.openagents/tbench/terminal-bench\ntask.toml parser + canary strip"]
        RT["tbenchRuntime.ts\nDocker/Colima auto-boot, image cache,\ncontainer spawn, clean snapshot verifier"]
        ROUTER["containerToolRouter.ts\nOpenCode tool proxy + shell wrapper\n(/tests & /solution blocked)"]
    end

    subgraph External["External Harbor Adapters (evals/terminal-bench/harbor_adapter)"]
        FLAWED["flawed_agent.py\nStatic Linux musl oa-worker.coax\n(arm64-only build script)"]
        COAXA["openagents_coax_agent.py\n1) agy:// localhost /exec bridge (LIVE)\n2) tbench-run Coax loop (ORPHANED)"]
    end

    subgraph Governance["Hillclimbing Governance & RSI"]
        SPEC["docs/agent-q/\nTERMINAL_BENCH_HILLCLIMBING_SPEC.md\nsplits/tb41-splits.json (51 TB4.1 + 22 TB2)\nexperiment_ledger.jsonl + tbench-lessons-log.md"]
        SKILL[".agents/skills/agent-q-tbench-hillclimb/SKILL.md"]
        RSI["apps/web/src/server/\nrsiLoopState.ts (BROKEN benchCmd)\nRsiManagedTemplateScorer.ts (host /bin/sh)"]
    end

    WEB --> PARSE
    CLI --> HTTP
    WEB --> COORD
    HTTP --> COORD
    SMOKE --> WEB
    COORD --> CAT & RT & ROUTER
    PSIONIC --> PARSE & CAT & RT
    HARBOR --> FLAWED
    COAXA -. "orphaned policies/*.json" .-> HARBOR
    SPEC -. "missing tb41_runner.mjs" .-> COORD
    RSI -. "missing evals/tbench/run-canary-json.sh" .-> SPEC
```

### Subsystem Status Matrix

| # | Subsystem | Primary Paths | LOC (approx.) | Current Health |
| :---: | :--- | :--- | ---: | :--- |
| 1 | **Native Agent Q `/tbench` Runtime** | `packages/agent/src/q/tbench/*`, `packages/agent/src/sandbox/containerToolRouter.ts` | ~3,770 | **Production-wired & healthy** (minor edge cases: `TB-08`) |
| 2 | **Shared Slash Parser & Autocomplete** | `packages/shared/src/composer-tbench.ts` | 715 | **Production-wired** (blind-split leak in fallback list: `TB-02`) |
| 3 | **Wald SPRT & ReAnchor Calibration** | `packages/shared/src/tb-sprt-calibration.ts` | 1,147 | **Implemented & unit-tested, 0 prod callers** (`TB-07`) |
| 4 | **Desktop UI, IPC, HTTP/CLI & E2E Video** | `apps/desktop/src/main/{desktop,ipc/*,smoke/agentQTBenchSmokeE2E}.ts`, `apps/web/src/client/*`, `packages/ui/src/ai/*`, `apps/web/src/standalone/oa-desktop/agent-q.ts` | ~1,400+ | **Production-wired & E2E-tested** |
| 5 | **Psionic Code CLI/TUI `/bench`** | `apps/psionic-code/src/{chat/tbench,tools/containerTools}.ts`, `src/tui/*` | ~1,350 | **Production-wired** (duplicates container tool plumbing: `TB-09`) |
| 6 | **Harbor Python Adapters & Policies** | `evals/terminal-bench/*` | ~1,150 | **Mixed / partially orphaned** (`TB-05`, `TB-10`) |
| 7 | **Hillclimbing Spec, Splits & Ledgers** | `docs/agent-q/{TERMINAL_BENCH_HILLCLIMBING_SPEC.md,splits/tb41-splits.json,baselines/*,lessons/tbench-lessons-log.md}`, `.agents/skills/agent-q-tbench-hillclimb/` | ~1,400 | **Spec complete; batch runner missing & Cycle 4 stale** (`TB-01`, `TB-06`) |
| 8 | **RSI Loop & Managed Template Scorer** | `apps/web/src/server/{rsiLoopState,RsiBenchmarkMiner,RsiBenchmarkSynthesizer,RsiManagedTemplateScorer}.ts`, `scripts/gcp-rsi-capacity-hunter/profiles.ts` | ~300 (TB slice) | **Drifted / non-Dockerized** (`TB-03`, `TB-04`) |
| 9 | **ATIF-v1.8, gBench & Nostr NIPs** | `runtime/agent/observe/atif-convert.coax`, `runtime/gbench/policy.coax`, `apps/web/confect/tables/atifTraces.ts`, `protocols/nostr/nips/openagents/NIP-{ATIF,EVAL,XP}.md` | ~2,300+ | **ATIF & gBench policy healthy; NIP docs stale** (`TB-10`) |

---

## 3. Subsystem-by-Subsystem Deep Audit

### 3.1 Native Effect/TS Agent Q `/tbench` Runtime (`packages/agent/`)

The canonical live container practice runtime lives in `packages/agent/src/q/tbench/` and `packages/agent/src/sandbox/containerToolRouter.ts`:

| File | Lines | Responsibility |
| :--- | ---: | :--- |
| [`packages/agent/src/q/tbench/index.ts`](../../packages/agent/src/q/tbench/index.ts) | 5 | Barrel export for types, catalog, runtime, coordinator. |
| [`packages/agent/src/q/tbench/tbenchTypes.ts`](../../packages/agent/src/q/tbench/tbenchTypes.ts) | 110 | Contracts: `TBenchSuiteId` (`tb4 \| tb2 \| custom`), `TBenchTaskDescriptor`, `TBenchRuntimeInfo`, `TBenchVerificationResult`, `TBenchActiveContainerSession`, `TBenchProgressCallbacks`. |
| [`packages/agent/src/q/tbench/tbenchCatalog.ts`](../../packages/agent/src/q/tbench/tbenchCatalog.ts) | 898 | Zero-dependency Harbor `task.toml` parser (`parseHarborTaskToml`), benchmark canary comment stripping (`stripTBenchCanaryComments`), portable suite root discovery (`TBENCH_DIR`, `TB41_TASKS_DIR`, `TB_TASKS_DIR`, `TB2_TASKS_DIR`, `~/.openagents/tbench/terminal-bench/{tasks,legacy}`, `~/.openagents/tbench/tasks`), fuzzy resolution (`resolveTBenchTask`), and atomic shallow clone/update from `https://github.com/harbor-framework/terminal-bench.git` (`ensureTBenchCatalogSynced`, coalesced via `inFlightSyncByDir`, opt-out via `TBENCH_NO_AUTO_SYNC=1`, overrides via `TBENCH_REPO_URL` / `TBENCH_REPO_REF`). |
| [`packages/agent/src/q/tbench/tbenchRuntime.ts`](../../packages/agent/src/q/tbench/tbenchRuntime.ts) | 1,284 | Effect-native streaming subprocess execution (`runStreamingCommandEffect`), cross-platform Docker socket discovery (`$DOCKER_HOST`, Docker Desktop, OrbStack, Rancher Desktop, rootless Docker/Podman `$XDG_RUNTIME_DIR`, `/var/run/docker.sock`, all `~/.colima/*/docker.sock` ranked `default` -> `openagents` -> alphabetical, `~/.lima/*/sock/docker.sock`), automatic `colima start` boot on macOS, `ensureColimaSafeDockerConfigDir()` workaround preventing `docker-credential-desktop` hangs, SHA-256 content-hashed image build/pull caching (`oa-tbench/<slug>:<hash12>`), container launch with CPU/memory limits + `/tests`/`/solution` scrub + initial `/app` host mirror copy, and clean-snapshot official verifier execution (`verifyTBenchContainerSession`) supporting both `same` (via `docker commit` ephemeral snapshot) and `separate` (`tests/Dockerfile` + declared `artifacts` staging) plus `reward.txt`/`reward.json`/`ctrf.json` parsing. |
| [`packages/agent/src/q/tbench/tbenchCoordinator.ts`](../../packages/agent/src/q/tbench/tbenchCoordinator.ts) | 726 | `TBenchPracticeCoordinator`: per-conversation session map (`sessionsByConv`), 15s catalog cache, 5-stage live progress streaming (`[tbench 1/5]` Resolve -> `[tbench 2/5]` Runtime -> `[tbench 3/5]` Image -> `[tbench 4/5]` Container Boot -> `[tbench 5/5]` Agent Q turn + `[tbench verify]`), automatic `AGENT_Q_MODEL_OPTION_ID` selection, `suppressEndedEvent` / `consumeHeldEndedEvent` chaining so post-turn verifier output renders inside the same assistant turn, and `<context_delta>` verifier receipt injection for follow-up coaching turns. |
| [`packages/agent/src/sandbox/containerToolRouter.ts`](../../packages/agent/src/sandbox/containerToolRouter.ts) | 746 | Transparent container tool proxy: `wrapContainerShellInvocation` (hooks OpenCode `ctx.shell.hook("create.before")` in [`oaWorkerHarnessPlugin.ts:612`](../../packages/agent/src/oaWorkerHarnessPlugin.ts#L612) without mutating display commands) and `buildContainerProxiedTools` (`__oa_container_{read,write,edit,glob,grep}__` registered in [`plugin/toolRegistration.ts:688`](../../packages/agent/src/plugin/toolRegistration.ts#L688) and swapped in [`plugin/toolHooks.ts:775-780`](../../packages/agent/src/plugin/toolHooks.ts#L775-L780)). Translates host-mirror paths to container POSIX paths, syncs writes back to `hostMirrorDir` for Step-0, and blocks `/tests` and `/solution` (`isForbiddenTBenchContainerPath`). |
| [`packages/agent/src/agentEnvConfig.ts`](../../packages/agent/src/agentEnvConfig.ts) | lines 72–97 | Effect `Config` reader `tbenchRuntimeEnvConfig` (`PATH`, `DOCKER_HOST`, `XDG_RUNTIME_DIR`). |
| [`packages/agent/src/OpenAgentsEngine.ts`](../../packages/agent/src/OpenAgentsEngine.ts) | lines 401–415 | `bindConversationContainer` / `unbindConversationContainer` / `getConversationContainer` session bindings. |

#### Audited Edge Cases & Gaps (`TB-08`)

1. **No GPU resource parsing or passthrough:** `tbenchCatalog.ts:396-406` parses `cpus` (clamped `1..8`) and `memory_mb` (clamped `512..16384`), but ignores `[environment] gpus` and `gpu_types`. `tbenchRuntime.ts:834-854` never passes `--gpus` and never flags `gpus = 1` tasks (`jax-speedrun-gpu`, `math-eval-grader`) as `skipped_gpu_required` on macOS/CPU-only hosts.
2. **Hard 360s verifier timeout clamp:** `tbenchRuntime.ts:1154` clamps `task.verifierTimeoutSec` to `Math.min(Math.max(60, task.verifierTimeoutSec), 360) * 1000`, silently truncating any TB 4.1 task whose verifier legitimately needs `> 6 min` (`task.toml` defaults to `600 s`).
3. **Timeout pass-status precedence bug:** `tbenchRuntime.ts:1218` computes `const passed = reward >= 1 || (reward >= 0.999 && !execVer.timedOut)`. Because `!execVer.timedOut` only gates the second branch, a verifier that writes `1` and hangs until timeout still reports `passed: true`.
4. **Unbounded launcher script accumulation:** `containerToolRouter.ts:247,274` writes a new `exec-${tag}.sh` file into `binding.launcherDir` on every single shell tool call and never deletes it during the session (nor does `stopTBenchContainerSession` remove `trialDir` under `~/.openagents/tbench/trials/`).
5. **No Ch 247 split awareness:** Neither `tbenchCatalog.ts` nor `tbenchCoordinator.ts` reads `docs/agent-q/splits/tb41-splits.json`, so an interactive user or autonomous agent can accidentally run `/tbench cad-model` (`tb41_confirm`) or `/tbench atrx-vep-crispr` (`tb41_vault`) and view sealed prompts/containers with zero warning.
6. **Graded vs. interactive mode conflation risk:** `tbenchCoordinator.ts:474-479,669-674` queues `<context_delta>[Terminal-Bench Verifier Receipt]...` into the conversation after verification. That is helpful for interactive coaching, so any future batch runner built on `TBenchPracticeCoordinator` must ensure strictly single-turn `Pass@1` evaluation with Judge Channel-Break (never reusing a conversation after verifier feedback).

---

### 3.2 Shared Slash Command Parser, Autocomplete & Statistical Calibration (`packages/shared/`)

| File | Lines | Responsibility & Audit Notes |
| :--- | ---: | :--- |
| [`packages/shared/src/composer-tbench.ts`](../../packages/shared/src/composer-tbench.ts) | 715 | Canonical parser `parseTBenchSlashCommand` supporting `/tbench`, `/bench`, `/tb`, `/terminal-bench` with subcommands `run`, `load`, `random`, `list`, `sync`, `verify`, `status`, `reset`, `stop`, `help` and flags `--load-only`/`--no-run`/`--container-only`, `--no-verify`/`--skip-verify`, `--rebuild`/`--build`, `--pull`, `--tb4`/`--tb41`, `--tb2`/`--legacy`, `--suite[=...]`, plus multiline `extraPrompt`. Also exports `ComposerTBenchTaskOption` (`Effect.Schema`), `detectTBenchArgTrigger`, `buildTBenchArgPopoverItems`, `BUILTIN_TBENCH_SUBCOMMAND_OPTIONS`, and `BUILTIN_TBENCH_AUTOCOMPLETE_TASKS`. |
| [`packages/shared/src/tb-sprt-calibration.ts`](../../packages/shared/src/tb-sprt-calibration.ts) | 1,147 | Browser+Node-safe implementation (`#14609 D5`, `openagents.tb41.sprt.calibration.v1`) of: (1) Exact Wald SPRT (`computeWaldSprtBoundaries`, `createWaldSprtTracker`, `stepWaldSprt`, `evaluatePairedSweepWithSprt`, reducing to `n10 - n01 >= 3` for canonical `theta0=0.25, theta1=0.75, alpha=0.05, beta=0.10`); (2) Exact one-sided McNemar p-value (`computeExactMcNemarOneSidedP`); (3) Stage-1 fast-judge cutoff `tau` (`judge.cascade.confidence`) calibration via `fitBinnedCalibrationMap` + `fitReAnchor` on a SHA-256 group-grouped 80/20 split (`calibrateTbFastJudgeTauWithReAnchor`); and (4) deterministic SplitMix64 Monte Carlo simulator (`simulateTbSprtMonteCarlo`). **Finding `TB-07`:** Zero non-test callers anywhere in the repository (`git grep tb-sprt-calibration` hits only `packages/shared/src/index.ts` and `tb-sprt-calibration.test.ts`). |
| [`packages/shared/src/electron-bridge.ts`](../../packages/shared/src/electron-bridge.ts) | line 444 | Declares `"tbenchListTasks"` in the Electron IDE RPC method union. |

#### Critical Finding `TB-02`: Blind/Vault Holdout Slugs Inside `BUILTIN_TBENCH_AUTOCOMPLETE_TASKS`

Cross-checking [`packages/shared/src/composer-tbench.ts:397-504`](../../packages/shared/src/composer-tbench.ts#L397-L504) against the sealed partition in [`docs/agent-q/splits/tb41-splits.json`](../agent-q/splits/tb41-splits.json) reveals that the built-in fallback autocomplete list actively promotes sealed holdout tasks:

| Built-In Autocomplete Slug | Suite | Actual Split in `tb41-splits.json` | Ch 247 Exposure Status |
| :--- | :---: | :--- | :--- |
| `atrx-vep-crispr` | `tb4` | **`tb41_vault`** | **SEALED HOLDOUT (leak risk)** |
| `batched-eval-parity` | `tb4` | **`tb41_vault`** | **SEALED HOLDOUT (leak risk)** |
| `bun-sourcemap-leak` | `tb4` | **`tb41_vault`** | **SEALED HOLDOUT (leak risk)** |
| `cad-model` | `tb4` | **`tb41_confirm`** | **BLIND GATE (leak risk)** |
| `cargo-flight-dispatch` | `tb4` | **`tb41_vault`** | **SEALED HOLDOUT (leak risk)** |
| `coq-block-bound` | `tb4` | *Not in v4.1.0 `tb41-splits.json`* | Stale / pre-v4.1.0 slug |
| `fix-git`, `regex-log`, `git-multibranch`, `openssl-selfsigned-cert` | `tb2` | **`tb2_vault10_holdout`** | **SEALED TB2 HOLDOUT** |
| `html-js-filter` | `tb2` *(listed as `tb2`)* | `tb41_dev` *(TB 4.1)*; TB 2.0 slug is `filter-js-from-html` | Suite/slug mismatch |
| `db-wal-recovery`, `sqlite-with-gcov`, `nginx-request-logging` | `tb2` | `tb2_anchor12_dev` | Safe dev anchor |

*Note:* The default task in `agentQTBenchSmokeE2E.ts:262` (`"fix-git"`) and the quick-start hints in `tbenchCoordinator.ts:132` and `apps/psionic-code/src/chat/tbench.ts:120` also suggest `fix-git` and `regex-log` (both in `tb2_vault10_holdout`). Replacing all fallback/example/smoke slugs with `tb41_dev` (`payments-pipeline-fix`, `vf2-speedup-networkx`, `html-js-filter`, `freecad-impeller`) and `tb2_anchor12_dev` (`db-wal-recovery`, `nginx-request-logging`, `sqlite-with-gcov`) eliminates accidental holdout burning.

---

### 3.3 Desktop IPC, Web UI, Programmatic Control & Packaged E2E (`apps/desktop/`, `apps/web/`, `packages/ui/`)

The Desktop + Web UI integration is complete end-to-end:

1. **Composer & Autocomplete (`packages/ui/` + `apps/web/src/client/`):**
   - [`packages/ui/src/ai/OAComposer.ts:1186,1765`](../../packages/ui/src/ai/OAComposer.ts#L1186) and [`packages/ui/src/ai/composer/mentionPopover.ts:125-245`](../../packages/ui/src/ai/composer/mentionPopover.ts#L125-L245) implement a two-stage autocomplete flow: typing `/tbench` opens the slash popover; pressing `Tab` inserts `/tbench ` and immediately transitions to `data-trigger-kind="tbench-arg"` (`Terminal-Bench runs (N)`).
   - [`apps/web/src/client/app/subscriptions.ts:1237,1374`](../../apps/web/src/client/app/subscriptions.ts#L1237) hydrates `model.tbenchTasks` from Electron `ideGetState` and live `tbench_catalog` push events via `AppMsg.TBenchCatalogReceived`.
   - [`apps/web/src/client/app/update/authAndConversationHandlers.ts:282-290,362,409`](../../apps/web/src/client/app/update/authAndConversationHandlers.ts#L282-L290) intercepts `/tbench` commands, refuses cleanly on non-Desktop web hosts (`"Terminal-Bench container practice (/tbench) is only available in OpenAgents Desktop."`), formats initial phase status via `formatInitialTBenchStatus`, and dispatches `runTBenchSlashCmd` (`method: "tbenchCommand"` in [`delegateCommands.ts:265-290`](../../apps/web/src/client/app/delegateCommands.ts#L265-L290)).
2. **Electron Main Process IPC (`apps/desktop/src/main/`):**
   - [`apps/desktop/src/main/ipc/desktopMessageRouter.ts:330-367,447-469`](../../apps/desktop/src/main/ipc/desktopMessageRouter.ts#L330-L367) handles both explicit `tbenchCommand` and plain `submit` messages matching `parseTBenchSlashCommand`: auto-unlocks `localOnlyMode`, switches `selectedModel` to `"agent-q/agent-q"`, syncs prefs/UI, and invokes `rt.agentQControl.tbench.executeSlashCommand`.
   - [`apps/desktop/src/main/ipc/session.ts:152-168,404-416`](../../apps/desktop/src/main/ipc/session.ts#L152-L168) warms the catalog asynchronously on `ideGetState` and serves on-demand `tbenchListTasks`.
   - [`apps/desktop/src/main/desktop.ts:154,592,618`](../../apps/desktop/src/main/desktop.ts#L154) disposes all active containers on app quit (`rt.agentQControl.tbench.disposeAll()`), reports `activeTBenchContainers` in runtime diagnostics, and pushes `tbench_catalog` updates over `windowBus`.
3. **Programmatic Control Surface (`packages/agent/` + `oa-desktop`):**
   - [`packages/agent/src/q/programmaticControl.ts:276,407-429,1012-1015`](../../packages/agent/src/q/programmaticControl.ts#L407-L429) owns `AgentQControlCoordinator.tbench` and routes `/tbench` prompts sent through any programmatic turn (`runTurn` / `streamTurn` / OpenAI `/v1/chat/completions` / MCP) directly to `TBenchPracticeCoordinator`.
   - [`packages/agent/src/q/programmaticHttpRouter.ts:909-931`](../../packages/agent/src/q/programmaticHttpRouter.ts#L909-L931) exposes `GET /v1/agent-q/tbench/tasks?suite=&filter=` and `GET /v1/agent-q/tbench/sessions`.
   - [`apps/web/src/standalone/oa-desktop/agent-q.ts:128,491-498`](../../apps/web/src/standalone/oa-desktop/agent-q.ts#L491) provides `oa-desktop agent-q tbench [task|random|list|verify|status|reset|stop] [--session ID] [--stream] [--headless|--sync-ui] [--json]` (also bundled in `apps/web/public/oa-desktop.cjs`).
4. **Packaged Electron Smoke & Video Recorder (`apps/desktop/src/main/smoke/`):**
   - [`apps/desktop/src/main/smoke/agentQTBenchSmokeE2E.ts`](../../apps/desktop/src/main/smoke/agentQTBenchSmokeE2E.ts) (857 LOC), wired via `smokeEnv.ts` (`OA_SMOKE_TBENCH`, `OA_SMOKE_TBENCH_TASK`, `OA_SMOKE_TBENCH_VIDEO_PATH`) and `desktopSmokeRunner.ts:938`, exercises the real packaged `BrowserWindow`: unlocks Local Mode, types `/tbench`, verifies slash popover, presses `Tab` to open `tbench-arg`, filters & `Tab`-completes `<taskSlug>`, submits, waits for all 5 `[tbench 1/5]`..`[tbench 4/5]` + `[tbench verify]` stages and real container tool calls, verifies model switched to Agent Q, runs `/tbench status` and `/tbench stop`, asserts `activeContainersAfterStop === 0`, and optionally encodes a 1440×900 15fps H.264 MP4 + PNG keyframes via `ffmpeg`.

---

### 3.4 Psionic Code CLI/TUI `/bench` & `/tbench` Stack (`apps/psionic-code/`)

Landed in `dfb65aba87`, `apps/psionic-code` brings live Docker Terminal-Bench practice to the standalone terminal agent:

| File | Lines | Responsibility |
| :--- | ---: | :--- |
| [`apps/psionic-code/src/chat/tbench.ts`](../../apps/psionic-code/src/chat/tbench.ts) | 582 | `PsionicTBenchController` (single-session port of `TBenchPracticeCoordinator` reusing `tbenchCatalog.ts`, `tbenchRuntime.ts`, and `composer-tbench.ts`). Returns discriminated `PsionicTBenchActionResult` (`markdown \| run-turn \| error`) and `tbench:<slug>` footer badge. |
| [`apps/psionic-code/src/tools/containerTools.ts`](../../apps/psionic-code/src/tools/containerTools.ts) | 714 | `wrapWorkspaceToolsForContainer` wrapping 8 tools (`read`, `list`, `glob`, `grep`, `write`, `edit`, `bash`, `env_info`) via `docker exec` with `isForbiddenTBenchContainerPath` (`/tests`, `/solution`) and `resolveContainerPosixPath` imported from `@openagentsinc/agent`. |
| [`apps/psionic-code/src/chat/session.ts`](../../apps/psionic-code/src/chat/session.ts) | lines 308, 1588, 2190 | Parses `/bench` and `/tbench` into `{ kind: "tbench", rawCommand }`. |
| [`apps/psionic-code/src/tui/{autocomplete,chatApp,layout}.ts`](../../apps/psionic-code/src/tui/chatApp.ts) | — | Wires `detectTBenchArgTrigger` + `buildTBenchArgPopoverItems` into TUI Mode 0 autocomplete, renders live progress callbacks + footer `tbenchBadge`, triggers `verifyActiveSession` post-turn when `shouldAutoVerify`, and cleans up active containers on TUI exit (`chatApp.ts:1237`). |
| [`apps/psionic-code/src/chat/atif.ts`](../../apps/psionic-code/src/chat/atif.ts) | — | Exports sessions as validated, secret-redacted Harbor `ATIF-v1.8` (`.atif.json` or `.atif.jsonl`) via `@openagentsinc/shared/atif-traces.ts`. |

**Audit Note (`TB-09`):** `apps/psionic-code/src/tools/containerTools.ts` duplicates `execInContainer`, `buildDockerEnv`, `syncHostMirror`, `globToRegExp`, and the 5 container file tool implementations already present in `packages/agent/src/sandbox/containerToolRouter.ts`, while `src/chat/tbench.ts` duplicates the markdown formatters and command state machine from `tbenchCoordinator.ts`. Extracting shared container-op primitives and markdown formatters into `@openagentsinc/agent` would eliminate ~600 LOC of drift-prone duplication. (Also note `containerTools.ts:182` omits `{a,b}` brace expansion that `containerToolRouter.ts:299` supports, and `containerTools.ts:57` omits `tbenchRuntime.ts`'s Colima `credsStore` workaround.)

---

### 3.5 External Harbor Adapters, Policies & Shell Runners (`evals/terminal-bench/`)

| File | Lines | Purpose | Audited Status |
| :--- | ---: | :--- | :--- |
| [`evals/terminal-bench/run_tb41_subset.sh`](../../evals/terminal-bench/run_tb41_subset.sh) | 89 | Invokes host `harbor run` on `TB 4.1` subsets (`~/.openagents/tbench/terminal-bench/tasks`, default `gemini-4-neon`, `effort=high`, `timeout_mult=0.02083333` = 600s, `conc=2`). | **Partially live, limited scope:** Only accepts `antigravity` (`--agent antigravity-cli`) or `flawed` (`--agent flawed_agent:FlawedAgent`). Does **not** support Agent Q, does **not** pin upstream commit `4070d6cef56a7d20cb5dc98d5e10ada88a6b9440` (uses unpinned `git clone --depth 1`), and has no GPU mutex or Ch 247 split guard. |
| [`evals/terminal-bench/summarize_tb41.py`](../../evals/terminal-bench/summarize_tb41.py) | 95 | Compares Harbor job directories (`result.json` rewards, wall time, input tokens, exceptions) in a side-by-side table. | **Healthy utility.** Referenced in `TERMINAL_BENCH_HILLCLIMBING_SPEC.md:477`. Does not compute paired McNemar / cluster bootstrap stats. |
| [`evals/terminal-bench/harbor_adapter/flawed_agent.py`](../../evals/terminal-bench/harbor_adapter/flawed_agent.py) | 424 | Harbor `BaseInstalledAgent` (`openagents-flawed` v0.8.0) uploading static Linux `flawedworker` (`oa-worker.coax`) + optional static `curl` / `cacert.pem` into `/opt/flawed/bin`, piping a JSON request via FIFO, parsing `/logs/agent/flawed-wire.jsonl` into `AgentContext` + `ATIF-v1.8` `trajectory.json`. | **Functional when binary is prebuilt, but drifted:** Hardcodes `GEMINI_API_KEY` + `FLAWED_BACKEND=gemini`; line 1 comment cites retired `coder/tui/flawedworker.coax`; depends on `build_flawed_linux.sh`. |
| [`evals/terminal-bench/build_flawed_linux.sh`](../../evals/terminal-bench/build_flawed_linux.sh) | 64 | Compiles `runtime/agent/runtime/oa-worker.coax` + `entropy.coax` to C via `vendor/coax/coax/bin/coax` and cross-compiles a static musl binary in `alpine:3.21`. | **Architecture-limited & submodule-dependent:** Hardcodes output name `flawedworker-linux-arm64` (never builds `amd64` even though `flawed_agent.py:130` checks `uname -m` for `x86_64`/`amd64`), and requires an initialized `vendor/coax` submodule with `coax/platform/*.c`. |
| [`evals/terminal-bench/harbor_adapter/openagents_coax_agent.py`](../../evals/terminal-bench/harbor_adapter/openagents_coax_agent.py) | 440 | Harbor `BaseAgent` (`openagents-coax`) with two execution paths: (1) `endpoint.startswith("agy://")` host-bridged `agy` CLI over an authenticated loopback `/exec` HTTP server (`./tbox`); (2) Coax `tbench-run agent-loop` stdin/stdout JSON bridge. | **Half-orphaned (`TB-05`):** Path (2) requires the `tbench-run` binary from **retired/deleted** `coder/tui/tbench-run.coax` and `coax/lib/tbench/`—it cannot run from this repo. Path (1) (`agy://`) is self-contained, but hardcodes `"timestamp": "2026-11-21T00:00:00Z"` on every ATIF step (lines 205, 262, 271) and `"version": "1.5.13"` (line 280), and leaves `SSH_CONNECTION` unset when spawning `agy`. |
| `evals/terminal-bench/policies/*.json` *(removed in §7)* | 5 files (~2 KB) | `tbench-policy.v1` JSON profiles (`antigravity`, `baseline-microcoder`, `executor-hybrid-v1`, `llamacpp-microcoder`, `microcoder-v2-executor`). | **Orphaned (`TB-05`):** Zero code files on `origin/main` read `evals/terminal-bench/policies/` or parse `tbench-policy.v1`; all 4 local policies target retired `inkling-2-mini` / `tassadar-v2` from the deleted Coax `GymTerminalBenchView.swift` stack. |

---

### 3.6 Scientific Hillclimbing Framework, Splits, Ledgers & Skills (`docs/agent-q/` + `.agents/`)

OpenAgents has a rigorous, well-documented frontier-lab experimentation specification for Agent Q on Terminal-Bench:

| Artifact | Purpose & Verified State |
| :--- | :--- |
| [`docs/agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) (493 lines) | Canonical standard: 4 scientific counter-laws, 5 architectural levers (`L1`–`L5`), Ch 247 3-split exposure matrix + One-Way Burn Rule, Day-0 `Null=0.0`/`Oracle=1.0` + `request-dump-sample.json` wire audit, 5-rung funnel (`R0` `<45s` -> `R0.5` `q-agentic-eval` -> `R1` `Canary-8` SPRT -> `R2` `Dev-24` + `--disable-plugin` ablation -> `R3` blind `Confirm-15 × 3` Ch 274 4-Gate Quarantine -> `R4` `Vault-12`), exact McNemar + $B=10{,}000$ task-cluster bootstrap, `F1`–`F10` `first_bad_seq` autopsy taxonomy, 5-role 24/7 swarm (`Auditor`, `Proposer`, `Runner`, `Judge`, `Archivist`), queue-age-preserving GPU mutex, and 3-tier artifact storage (`docs/agent-q/` -> `~/.openagents/tbench/runs/` -> `gs://openagents-bench-artifacts/`). |
| [`.agents/skills/agent-q-tbench-hillclimb/SKILL.md`](../../.agents/skills/agent-q-tbench-hillclimb/SKILL.md) (31 lines) | Concise agent skill enforcing Read-Before-Claim, 3-split firewall, 5-rung funnel + GPU mutex, and logging both wins and rolled-back negatives. |
| [`docs/agent-q/splits/tb41-splits.json`](../agent-q/splits/tb41-splits.json) (653 lines) | Sealed `openagents.agent-q.tbench-splits.v1` pinned to `v4.1.0` (`4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`): **51 TB 4.1 tasks** with individual SHA-256 digests (`tb41_dev`: 24 incl. `tb41_dev_canary8`: 8; `tb41_confirm`: 15; `tb41_vault`: 12; `gpus=1`: `math-eval-grader` in Dev, `jax-speedrun-gpu` in Vault), **22 TB 2.0 anchor/holdout tasks** (`tb2_anchor12_dev`: 12; `tb2_vault10_holdout`: 10), and **5 `burnedToInSample` records** from Era 4 (`ks-solver-cpp`, `react-lead-form`, `gsea-proteomics`, `session-window-debug`, `freecad-platform-drawing`). |
| [`docs/agent-q/baselines/experiment_ledger.jsonl`](../agent-q/baselines/experiment_ledger.jsonl) (10 lines) | Append-only ledger: 6 pre-TB41 Q1–Q6 phase rows (`2026-12-06`) + **4 TB 4.1 v2 receipts (`2026-12-07`, `coderos-4080` RTX 4080 16GB CUDA `IQ2_XS` + `mtp4`)**: Champion #0 baseline (`0/23` Dev, `4/12` TB2), Cycle 1 `L3` container router isolated (rejected R1, `DEAD-TB-006`), Cycle 2 `L3` + clock @ 240s (rejected R1, `DEAD-TB-007`), Cycle 3 `L3` bounded container spine @ 420s (`3/12 -> 7/12` `+33.3pp` TB2, `-41.7pp` leave-one-out ablation, quarantined at R3 `tb41_confirm` `0/13 × 3`, `DEAD-TB-008`). |
| [`docs/agent-q/baselines/tb41-scorecard.md`](../agent-q/baselines/tb41-scorecard.md) (36 lines) | Live Champion progression table + 7-domain Dev breakdown (properly obeys the blind-split anti-spoiler rule). |
| [`docs/agent-q/lessons/tbench-lessons-log.md`](../agent-q/lessons/tbench-lessons-log.md) (115 lines) | 7 confirmed laws (`LAW-TB-001`..`007`) and 8 falsified anti-patterns (`DEAD-TB-001`..`008`). |
| [`evals/symbolic-grid-ood/run-q6-docker-ab.mjs`](../../evals/symbolic-grid-ood/run-q6-docker-ab.mjs) + [`q6-docker-25task-ab-receipt.md`](../agent-q/baselines/q6-docker-25task-ab-receipt.md) | 25-task synthetic Ch 247-clean Docker paired A/B (`25/25`, mean turns `6.16 -> 2.08`). Uses `~/.openagents/tbench/q6-ab-scratch`, but its hardcoded `HELDOUT_TBENCH_IDS` (22 slugs, lines 51–74) drifted from `tb41-splits.json`: it includes non-v4.1.0 slugs `coq-block-bound` and `fp8-rmsnorm-gemm` while omitting `freecad-spring-clip`, `music-harmony`, and all 15 `tb41_confirm` slugs. |
| [`evals/fastpath-bench/stats.mjs`](../../evals/fastpath-bench/stats.mjs) (lines 150–191) | Implements `acquireGpuLock` writing `openagents.agent-q.gpu-lock.v1` (registered in `protocols/proto/registry.json:3326`), explicitly documented as *"compatible with `tb41_runner.mjs`"*. |

#### Critical Gaps (`TB-01` & `TB-06`)

1. **`tb41_runner.mjs` was never committed to the repository (`TB-01`).** While `DEAD-TB-007`, `evals/fastpath-bench/stats.mjs:151`, and `protocols/proto/registry.json:3326` all reference `tb41_runner.mjs` (the script used on `coderos-4080` on 2026-12-07 to run `Null`/`Oracle` calibration, paired `ABBA` sweeps, `[TAP]` wire dumps, and `--blind` `tb41_confirm`), no such script exists anywhere in git. Any agent trying to run Rung 1–3 sweeps today must either reconstruct the batch harness from scratch or invoke single tasks sequentially via `oa-desktop agent-q tbench`.
2. **Post-`DEAD-TB-008` fixes landed without closing the loop (`TB-06`).** `DEAD-TB-008` identified `agentQProviderPlugin.ts`'s synchronous `cappedAttemptBySession.delete(sid)` in `http.response` and premature `finish_reason="stop"` cancellation as Cycle 4 Priority #1. Both [`2610e39ec3`](../../packages/agent/src/agentQProviderPlugin.ts#L1176-L1203) (`#14486`, moving `delete(sid)` into `onCleanFinish` + adding `continueAfterCap`) and `b365fd7a3c` (`#14487`, hard read-only spin ceiling + repeat escape) have already shipped on `origin/main`—yet `experiment_ledger.jsonl` and `tb41-scorecard.md` remain frozen at `2026-12-07`, still listing Cycle 4's `agentQProviderPlugin.ts:996` bug as unfixed next work.

---

### 3.7 RSI-as-a-Service, ATIF-v1.8 Persistence, gBench & Nostr Protocols

| Component | Path | Audited Reality |
| :--- | :--- | :--- |
| **RSI Dogfood Preset (`rsi:agent-q-tbench`)** | [`apps/web/src/server/rsiLoopState.ts:803-829`](../../apps/web/src/server/rsiLoopState.ts#L803-L829), [`rsiLoopDogfoodSpecs.ts:1486`](../../apps/web/src/server/rsiLoopDogfoodSpecs.ts#L1486), [`scripts/gcp-rsi-capacity-hunter/profiles.ts:10`](../../scripts/gcp-rsi-capacity-hunter/profiles.ts#L10) | Bootstraps the `agent-q-tbench` RSI loop (`$250` monthly cap, levers `L-A`/`L-B`/`L-C`/`L-E`/`L-F`, `refinery_auto_merge`). **Defects (`TB-03`):** `benchCmd: "evals/tbench/run-canary-json.sh"` points to a non-existent directory/script, and `baselineScoreBps: 5_690` (`56.9%`) does not match any verified Agent Q TB 4.1 baseline (`0.0%` on `tb41_dev`/`tb41_confirm`, `33.3%` on `tb2_anchor12_dev`). |
| **RSI `T2_pr_replay_harbor` Scorer** | [`apps/web/src/server/RsiBenchmarkMiner.ts:9,353`](../../apps/web/src/server/RsiBenchmarkMiner.ts#L353), [`RsiBenchmarkSynthesizer.ts:963-995`](../../apps/web/src/server/RsiBenchmarkSynthesizer.ts#L963-L995), [`RsiManagedTemplateScorer.ts:481-619`](../../apps/web/src/server/RsiManagedTemplateScorer.ts#L481-L619) | Mines merged PRs into `T2_pr_replay_harbor` specs with `scorerKind: "harbor_separate"`. **Defect (`TB-04`):** `RsiBenchmarkSynthesizer` records `executable: "/usr/bin/env", args: ["harbor-verify", "--environment-mode", "separate"]` (a non-existent binary), while `RsiManagedTemplateScorer` intercepts `harbor_separate` and runs `cp -R` + `git apply` + `testCmd` directly on the host via `/bin/sh -c` in `/tmp/oa-rsi-harbor-<uuid>` without Docker or Harbor. |
| **gBench `#authority` Policy** | [`runtime/gbench/policy.coax`](../../runtime/gbench/policy.coax) (568 lines) | Healthy `#authority` Coax policy enforcing `scaffold_id` comparability locks, dataset license/canary distillation gates (`W3.2`), Wilson intervals, and two-arm hillclimb verdicts (`GB_GATE_*`). (Standalone Coax policy; not yet connected to the TS `tbench` runtime.) |
| **Canonical `ATIF-v1.8` Stack** | [`runtime/agent/observe/atif-convert.coax`](../../runtime/agent/observe/atif-convert.coax) (1,553 lines), [`packages/shared/src/atif-traces.ts`](../../packages/shared/src/atif-traces.ts), [`apps/web/confect/tables/atifTraces.ts`](../../apps/web/confect/tables/atifTraces.ts), `apps/cli/traces*.coax`, `apps/psionic-code/src/chat/atif.ts`, `scripts/mac/disk-janitor.sh` | **Healthy & unified across Coax, TypeScript, and Convex.** Converts 5 agent sources (Claude Code, Codex, OpenAgents Desktop, Antigravity, OpenCode) into SHA-256-hashed Harbor `ATIF-v1.8` `.atif.jsonl` logs with `#authority` PII/secret redaction, persisted in Convex `atifTraces`/`atifTraceUploads`/`atifTraceUploadChunks` and protected by `disk-janitor.sh`. |
| **Nostr Benchmark NIPs** | [`protocols/nostr/nips/openagents/NIP-ATIF.md`](../../protocols/nostr/nips/openagents/NIP-ATIF.md), [`NIP-EVAL.md`](../../protocols/nostr/nips/openagents/NIP-EVAL.md), [`NIP-XP.md`](../../protocols/nostr/nips/openagents/NIP-XP.md) | `NIP-ATIF.md` references Harbor RFC 0001 cleanly; `NIP-EVAL.md:274` and `NIP-XP.md:140,237` still cite deleted `bench/terminal-bench/` paths. |

---

## 4. Automated Test Coverage Inventory

Across the monorepo, **6 test / smoke files (`2,043` LOC)** directly cover Terminal-Bench infrastructure:

| Test File | LOC | What Is Verified | What Is NOT Covered |
| :--- | ---: | :--- | :--- |
| [`packages/agent/test/tbenchPractice.test.ts`](../../packages/agent/test/tbenchPractice.test.ts) | 236 | Slash parsing (`/tbench`, `/tb`, `/terminal-bench`), `task.toml` parsing, canary stripping, catalog resolution, container path translation, `/tests` & `/solution` blocking, HTTP `/v1/agent-q/tbench/tasks` & `/tbench list`. | Live `docker build`/`run`/`commit`/`verify` lifecycle, `separate` verifier artifact staging, `ctrf.json`/`reward.json` parsing edge cases. |
| [`packages/agent/tests/tbench-catalog-and-runtime.test.ts`](../../packages/agent/tests/tbench-catalog-and-runtime.test.ts) | 208 | Portable `~/.openagents/tbench` root resolution (`OPENAGENTS_HOME`, `TBENCH_DIR`, no personal paths), atomic clone/update via `ensureTBenchCatalogSynced` against a local bare git repo, cross-platform Docker/OrbStack/Rancher/Colima/Lima socket discovery. | Colima auto-start path, `credsStore` Docker config isolation, `TBENCH_NO_AUTO_SYNC=1`. |
| [`packages/shared/src/tb-sprt-calibration.test.ts`](../../packages/shared/src/tb-sprt-calibration.test.ts) | 275 | Exact Wald SPRT boundaries (`n10 - n01 >= 3`), exact one-sided McNemar p-values, early futility bailout, 4,000-sweep SplitMix64 Monte Carlo `falseRejectionRate <= 0.05`, ReAnchor + `BinnedCalibrationMapV1` `tau` fitting and Pareto savings. | End-to-end integration with any live TB runner (none calls it). |
| [`apps/web/src/tests/ComposerTBenchSlash.test.ts`](../../apps/web/src/tests/ComposerTBenchSlash.test.ts) | 321 | Prompt-start `/tbench` slash autocomplete (and mid-sentence hiding), `tbench-arg` popover trigger & suite ranking across `/tbench`, `/tb`, `/terminal-bench`, `/tbench load`, `parseLeadingSlashCommand` normalization, `formatInitialTBenchStatus`. | Blind-split contamination check on `BUILTIN_TBENCH_AUTOCOMPLETE_TASKS`. |
| [`apps/psionic-code/tests/tbench.test.ts`](../../apps/psionic-code/tests/tbench.test.ts) | 146 | `/bench` & `/tbench` parity, `ChatSession.handleInput` routing, footer `tbench:<slug>` badge, TUI autocomplete, `help`/`status`/`stop`, `/tests` & `/solution` blocking. | Live container tool execution (`read`/`write`/`edit`/`bash`/`glob`/`grep`) and post-turn verifier hook. |
| [`apps/desktop/src/main/smoke/agentQTBenchSmokeE2E.ts`](../../apps/desktop/src/main/smoke/agentQTBenchSmokeE2E.ts) | 857 | Full packaged Electron live E2E: Local Mode unlock -> `/tbench` popover -> `Tab` catalog popover -> filter & `Tab` complete -> live container boot + Agent Q tool execution + official verifier + `/tbench status` + `/tbench stop` + container cleanup + optional 1440×900 H.264 MP4 video. | Requires live local Docker/Colima + `psionic-qwen4-serve` (manual/release gate, not run in unit `pnpm test`). |

**Untested Areas:** `evals/terminal-bench/` (`flawed_agent.py`, `openagents_coax_agent.py`, `summarize_tb41.py`, `run_tb41_subset.sh`, `build_flawed_linux.sh`) has **zero automated tests**; `verifyTBenchContainerSession` (`same` and `separate` verifier modes) and `parseCtrfCriteria` have no unit tests; and no test validates that `docs/agent-q/splits/tb41-splits.json`, `BUILTIN_TBENCH_AUTOCOMPLETE_TASKS`, and `HELDOUT_TBENCH_IDS` stay in sync.

---

## 5. Reconciliation With the `2026-11-21` Audit

| Finding From `2026-11-21-terminal-bench-audit.md` | Status on `2026-12-15` (`e16b76d3bf`) | Details |
| :--- | :---: | :--- |
| Zero post-Nuke Terminal-Bench runner | **Resolved (interactive) / Open (batch)** | Native `/tbench` container runtime & verifier shipped in `packages/agent` + `apps/desktop` + `apps/psionic-code`; Harbor adapters added in `evals/terminal-bench/`; checked-in Agent Q batch runner still missing (`TB-01`). |
| Synthetic `"Terminal-Bench-style"` checks in `executor-h7-qual.coax` | **Still Open (`TB-10`)** | Moved to [`evals/executor-h7-qual.coax`](../../evals/executor-h7-qual.coax); lines 312–340 & 422 still run constant-input `mc_exec_check_{schema,dep,budget,diff}` micro-checks labelled `"Terminal-Bench-style"`. |
| Stale `.gitignore:66` `/bench/terminal-bench/...` | **Resolved** | Removed from `.gitignore`. |
| Stale `docs/coder/desktop-evals-spec.md` citing `bench/terminal-bench/` | **Partially Resolved** | Updated to `evals/terminal-bench/` (lines 33, 49), though line 33 still mentions deleted `coax/lib/microcoder/tools_smoke.sh`. |
| Stale `NIP-ATIF.md` citing deleted Rust crates | **Resolved** | `protocols/nostr/nips/openagents/NIP-ATIF.md` cleaned up. |
| Stale `NIP-EVAL.md`, `NIP-XP.md`, and `docs/transcripts/README.md` dead links | **Still Open (`TB-10`)** | `NIP-EVAL.md:274`, `NIP-XP.md:140,237`, and `docs/transcripts/README.md:329,388,864` still point to deleted `bench/terminal-bench/` / `../terminal-bench/README.md` / `../gym.md`. |

---

## 6. Prioritized Remediation Roadmap

### P0 — Restore Scientific & Batch Execution Integrity

1. **Check in the canonical Agent Q TB 4.1 batch runner (`evals/terminal-bench/run-agent-q-tb41.mjs` or `.ts`):**
   - Reuse `@openagentsinc/agent/q/tbench/*`, `evals/fastpath-bench/stats.mjs` (`openagents.agent-q.gpu-lock.v1`), and **`@openagentsinc/shared/tb-sprt-calibration.ts`** (`evaluatePairedSweepWithSprt`, `computeExactMcNemarOneSidedP`).
   - Enforce `tb41-splits.json` commit pin (`4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`), SHA-256 digest check, Day-0 `Null`/`Oracle` calibration, `request-dump-sample.json` wire audit, paired `ABBA` interleaving, `--blind` enforcement on `tb41_confirm` / `tb41_vault`, `--disable-plugin` ablation, and machine-readable JSON output for `rsi:agent-q-tbench`.
2. **Plug the Ch 247 blind-split leak (`TB-02`):**
   - Replace all `tb41_vault`, `tb41_confirm`, `tb2_vault10_holdout`, and non-v4.1.0 slugs in `BUILTIN_TBENCH_AUTOCOMPLETE_TASKS` (`packages/shared/src/composer-tbench.ts`), `agentQTBenchSmokeE2E.ts`, and quick-start help text with strictly `tb41_dev` / `tb2_anchor12_dev` tasks.
   - Add a split-guard check in `tbenchCatalog.ts` / `tbenchCoordinator.ts` (reading `tb41-splits.json` when present) that tags split membership and refuses interactive `/tbench` execution of `tb41_confirm` or `tb41_vault` unless an explicit `--allow-sealed-holdout` operator flag is passed.
   - Add a unit test pinning `BUILTIN_TBENCH_AUTOCOMPLETE_TASKS` and `run-q6-docker-ab.mjs` `HELDOUT_TBENCH_IDS` against `docs/agent-q/splits/tb41-splits.json`.

### P1 — Reconcile RSI, Harbor Adapters & Cycle 4 Receipts

3. **Fix `rsi:agent-q-tbench` preset & `harbor_separate` scorer (`TB-03`, `TB-04`):**
   - Point `rsiLoopState.ts:828` `benchCmd` at the real checked-in Agent Q Canary-8 JSON runner and set `baselineScoreBps` to the true verified Champion receipt (never an unverified `5_690` bps).
   - Either execute `RsiManagedTemplateScorer.ts`'s `harbor_separate` mode inside an actual isolated Docker container (reusing `tbenchRuntime.ts`), or rename the scorer kind honestly to `isolated_tmp_git_replay` until containerized.
4. **Execute and record Cycle 4 on `origin/main` (`TB-06`):**
   - Run a calibrated paired `ABBA` sweep on `coderos-4080` / `m5max-128gb-metal4` measuring the shipped `#14486` (`thinkingCap.ts` + `onCleanFinish`) and `#14487` (read-only spin ceiling) fixes, and append the receipt to `docs/agent-q/baselines/experiment_ledger.jsonl`, `tb41-scorecard.md`, and `tbench-lessons-log.md`.
5. **Clean up orphaned `evals/terminal-bench/` files (`TB-05`):**
   - Remove the dead `tbench-run` Coax branch from `openagents_coax_agent.py` (or replace it with an `AgentQControlCoordinator` / `oa-desktop` bridge so Harbor can drive Agent Q directly), delete or archive the 5 unused `evals/terminal-bench/policies/*.json` files, fix the hardcoded `"2026-11-21T00:00:00Z"` timestamp in the `agy://` bridge, and parameterize `build_flawed_linux.sh` for both `arm64` and `amd64`.

### P2 — Runtime Hardening, Deduplication & Doc Hygiene

6. **Fix `tbenchRuntime.ts` / `tbenchCatalog.ts` / `containerToolRouter.ts` edge cases (`TB-08`):**
   - Parse `[environment] gpus` and route `--gpus all` (or emit `skipped_gpu_required` on non-CUDA hosts).
   - Raise/honor `task.verifierTimeoutSec` instead of clamping at `360 s`.
   - Fix `passed = !execVer.timedOut && reward >= 0.999` in `tbenchRuntime.ts:1218`.
   - Clean up per-command `exec-*.sh` launcher scripts (or reuse one static wrapper script per container binding) and prune old `~/.openagents/tbench/trials/` directories on stop.
7. **Deduplicate `apps/psionic-code` container tools (`TB-09`):**
   - Move shared `execInContainer`, `buildDockerEnv` (including Colima `credsStore` isolation), `syncHostMirror`, and container file ops into `@openagentsinc/agent/sandbox/containerToolRouter.ts` so Desktop and Psionic Code share one implementation.
8. **Close remaining `2026-11-21` audit cleanups (`TB-10`):**
   - Relabel `evals/executor-h7-qual.coax` buckets so synthetic Class-E micro-checks are not described as Terminal-Bench tasks, and fix stale `bench/terminal-bench/` references in `NIP-EVAL.md`, `NIP-XP.md`, and `docs/transcripts/README.md`.

---

## 7. Remediation Implementation Receipt (`2026-12-15`)

Following this audit, the remediation roadmap and 51-way parallel GCP Terminal-Bench fleet stack were implemented in the follow-up commit on `origin/main`:

| ID | Status | Implemented Artifacts |
| :---: | :---: | :--- |
| **TB-01** | **Resolved** | Added [`packages/agent/src/q/tbench/tbenchBatchRunner.ts`](../../packages/agent/src/q/tbench/tbenchBatchRunner.ts), [`evals/terminal-bench/run-agent-q-tb41.mjs`](../../evals/terminal-bench/run-agent-q-tb41.mjs), [`evals/terminal-bench/run-canary-json.sh`](../../evals/terminal-bench/run-canary-json.sh), and full GCP 51-way parallel fleet infra under [`scripts/gcp-tbench-fleet/`](../../scripts/gcp-tbench-fleet/README.md) (`fleet.ts`, `bake-images.sh`, `worker-startup.sh`, `dispatch-sweep.sh`). |
| **TB-02** | **Resolved** | Replaced all sealed holdout/stale slugs in `BUILTIN_TBENCH_AUTOCOMPLETE_TASKS` (`packages/shared/src/composer-tbench.ts`), `tbenchCoordinator.ts`, `apps/psionic-code/src/chat/tbench.ts`, and `agentQTBenchSmokeE2E.ts` with strictly `tb41_dev` / `tb2_anchor12_dev` tasks; added `--allow-sealed-holdout` + Ch 247 split firewall enforcement in `tbenchCatalog.ts`, `tbenchCoordinator.ts`, and `apps/psionic-code/src/chat/tbench.ts`; synced `evals/symbolic-grid-ood/run-q6-docker-ab.mjs` `HELDOUT_TBENCH_IDS` directly to `docs/agent-q/splits/tb41-splits.json`. |
| **TB-03** | **Resolved** | Updated `apps/web/src/server/rsiLoopState.ts` `rsi:agent-q-tbench` `benchCmd` to `evals/terminal-bench/run-canary-json.sh` and `baselineScoreBps` to `0` (matching Champion #0's verified TB 4.1 receipt). |
| **TB-04** | **Resolved** | Updated `apps/web/src/server/RsiManagedTemplateScorer.ts` `harbor_separate` to support real `docker run --rm --network none` isolation (`OA_RSI_HARBOR_DOCKER=1`) and report truthful `harbor_docker_isolated` (`0 \| 1`) telemetry in every receipt. |
| **TB-05** | **Resolved** | Deleted the 5 orphaned `evals/terminal-bench/policies/*.json` files; fixed hardcoded timestamp & `SSH_CONNECTION=1` + updated legacy `tbench-run` error in `openagents_coax_agent.py`; parameterized `build_flawed_linux.sh` for both `arm64` and `amd64` and fixed `flawed_agent.py` header path. |
| **TB-06** | **Tracked (Hardware Sweep Pending)** | `#14486` and `#14487` fixes are live on `origin/main`; Cycle 4 live GPU sweep can now execute directly via `evals/terminal-bench/run-agent-q-tb41.mjs` / `scripts/gcp-tbench-fleet/dispatch-sweep.sh` once images are pre-baked on `openagentsgemini`. |
| **TB-07** | **Resolved** | Wired `@openagentsinc/shared/tb-sprt-calibration.ts` (`createWaldSprtTracker`, `stepWaldSprt`, `computeExactMcNemarOneSidedP`) directly into `LiveTBenchSprtController` inside `tbenchBatchRunner.ts` and `run-agent-q-tb41.mjs`. |
| **TB-08** | **Resolved** | Added `[environment] gpus` / `gpu_types` parsing, host NVIDIA runtime probing + `--gpus all` / `TBenchGpuRequiredError` (`skipped_gpu_required`), raised verifier timeout cap to `3600 s`, fixed `passed = !execVer.timedOut && reward >= 0.999`, cleaned up `trialDir` on stop, and deduplicated per-`(containerName, containerCwd)` shell launcher scripts in `containerToolRouter.ts`. |
| **TB-09** | **Resolved** | Exported shared `execDockerPipe`, `buildContainerDockerEnv` (with Colima `credsStore` isolation), `syncContainerMirrorIfUnderWorkdir`, and `globPatternToRegExp` from `@openagentsinc/agent/sandbox/containerToolRouter.ts` and refactored `apps/psionic-code/src/tools/containerTools.ts` (`-144` LOC duplication). |
| **TB-10** | **Resolved** | Updated stale links in `NIP-EVAL.md`, `NIP-XP.md`, and `docs/transcripts/README.md`, and clarified synthetic Class-E micro-check comments in `evals/executor-h7-qual.coax`. |
| **TB-11** | **Tracked (Follow-Up)** | **11 of 51 TB 4.1 tasks** (`ctr-optimization`, `cumulative-layout-shift`, `freight-dispatch-shift`, `heat-pump-warranty`, `intrastat-meldung`, `kv-live-surgery`, `legacy-utility-triage`, `live-database-cutover`, `medical-claims-processing`, `nextjs-performance`, `payments-pipeline-fix`) ship multi-service `environment/docker-compose.yaml` + `[[verifier.collect]]` sidecars. The remaining **40 of 51 TB 4.1 tasks** are single-container `Dockerfile` tasks verified natively by `tbenchRuntime.ts`; multi-service tasks require a `docker compose` runtime branch (or Harbor Compose driver) before full 51-task scoring. |

---

## 8. Live GCP Parallel E2E Verification Receipt (`2026-12-15`, `8522e4bd6b`)

Verified end-to-end on GCP project `openagentsgemini` (`us-central1-a`) using real TB `v4.1.0` (`4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`) task containers and `separate` verifiers:

1. **Artifact Registry image bake (`bake-images.sh`, `c3d-highcpu-60` Spot, 7m23s, auto-deleted):**
   - Built and pushed 8 real TB `v4.1.0` images to `us-central1-docker.pkg.dev/openagentsgemini/openagents/tbench/`:
     - `env-{html-js-filter,interleaved-vigenere,payments-pipeline-fix,vf2-speedup-networkx}:v4.1.0`
     - `verifier-{html-js-filter,interleaved-vigenere,payments-pipeline-fix,vf2-speedup-networkx}:v4.1.0`
2. **2-worker parallel distributed Day-0 calibration (`oa-tb-e2e2212-w1` & `oa-tb-e2e2212-w2`, `2× c3d-highcpu-60` Spot, `--max-run-duration=2400s --instance-termination-action=DELETE`, `trap` auto-deleted):**
   - **Provision + bootstrap:** 10 s GCE create; workers ready in 110 s & 164 s (Node 24, `pnpm@12.14.0`, pinned `v4.1.0` checkout, runner self-test).
   - **Cold Artifact Registry pull (`--mode calibrate-null`, 3 single-container tasks):** **`Pass@1 = 0.0%` (`0/3`)**, `3` active, `0` infra faults, **53 s** wall time, `meanTSetupSec = 14.92 s`.
   - **Warm Docker cache (`--mode calibrate-oracle`, 3 single-container tasks):** **`Pass@1 = 100.0%` (`3/3`)**, `3` active, `0` infra faults, **`meanTSetupSec = 0.309 s`**, `L(pi) = 42` (`html-js-filter` Playwright Chromium separate verifier PASS, `interleaved-vigenere` separate verifier PASS, `vf2-speedup-networkx` compiled Cython/C extension + geomean speedup separate verifier PASS).
3. **Production defects caught & fixed by live E2E (`6e4c770581`, `ec6833a8b0`, `5cf36c2f83`, `8522e4bd6b`):**
   - Upgraded `worker-startup.sh` from Node 22/`pnpm@10` to Node 24 + `pnpm@12.14.0` (matching `package.json` `engines`/`packageManager`) and added a pre-ready runner smoke test.
   - Fixed silent remote-shard error swallowing in `run-agent-q-tb41.mjs` (now surfaces stderr/stdout, passes `--worker-id`, and synthesizes `infra_fault` records for any missing shard trials).
   - Added `-c safe.directory=*` and system `safe.directory` for non-root `gcloud compute ssh` verification of root-cloned `/opt/openagents-tbench/terminal-bench`.
   - Fixed `calibrate-oracle` to mount the full `solution/` directory at `/solution` (instead of copying only `solve.sh`) and fail loudly on non-zero exit codes.
   - Fixed separate-verifier trailing-slash directory artifact double-nesting in `tbenchRuntime.ts` (`resolveSeparateVerifierArtifactCopySpec`: `artifacts = ["/app/"]` now populates `/app/*` instead of `/app/app/*`), covered by unit tests in `packages/agent/tests/tbench-batch-and-fleet.test.ts` (8/8 passing).


