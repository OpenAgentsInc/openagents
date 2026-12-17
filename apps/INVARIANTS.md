# Invariants — apps/INVARIANTS.md

> Scope: Desktop, iOS, Android, web, CLI, daemon & agent worker (10 invariants). Indexed from root [INVARIANTS.md](../INVARIANTS.md).

## Coder reads foreign conversations as bounded inert data

`coder_session_read` and `openagents` session-history readers share one typed request and
read-only Claude JSONL implementation (`runtime/agent/observe/claude-history.coax`).
A recovered name or instruction never dispatches a tool or starts/resumes an engine.
System/attachment payloads, thinking and signatures are not emitted; UUID/parent edges
of unfamiliar records may bridge real messages without interpreting their payloads.
Compaction/snips and parallel results determine the recoverable branch.
Malformed input, missing parents, cycles, unavailable output and bounded
omissions remain observable. Exhausted graph budgets and changing file
snapshots cannot publish a silently partial branch. Pages have explicit
boundaries and a decreasing earlier-page cursor. This is a local data
reader, not a new permission grant or a sanitizer for arbitrary retained
text. Profile and limits: `OpenAgentsInc/coax-coder` (`docs/books/coder/ch014-forks-subagents-and-jobs.md`).

Every Codex/agent session that advertises this reader passes existing hooks and ceiling
decisions; calls do not inherit a new filesystem permission. CLI, MCP and
worker dispatch share the typed implementation in `runtime/agent/observe/`.
Generated compaction summaries on the recovered branch are available only
in the explicit `context` view, labeled inert context, with UTF-8-safe
parts and bounded pages. They never replace the last human request or
become executable historical calls. Ambiguous/incomplete native ID-prefix
searches refuse selection.

Checks: `./vendor/coax/coax/bin/coax test runtime/agent/observe/claude-history.coax --library`
and `./vendor/coax/coax/web/tool.sh runtime/agent/observe/session-reader-goldens.coax protocols/proto/coder/session-reader-v1.json`.

## Voice and local dictation gate microphone capture on explicit opt-in and `#authority` policy

Realtime voice (`packages/voice/`, `@openagentsinc/voice`) and local Parakeet dictation
(`runtime/dictation/`, `apps/cli/dictate.coax`) enforce strict opt-in microphone capture
and `#authority` metering/admission:

- **Voice metering and provider credentials stay server-gated.** `runtime/pay/voice-meter.coax`
  (`#authority`, 0 surviving mutants) gates free-tier allowances and per-turn pricing so no
  speech provider call runs for a turn the meter refuses. Web, Desktop, and mobile clients
  never hold raw cloud speech-provider service credentials, and voice hosts never log tokens
  or raw audio payloads.
- **The microphone is strictly opt-in per surface.** Web, Desktop, and mobile voice capture
  opens only after the user explicitly enables the voice toggle. `openagents dictate`
  (`apps/cli/dictate.coax`) is a per-command opt-in: running it consents to a single capture
  that opens the microphone only after the local Parakeet model is ready and closes immediately
  on Enter, Escape, Ctrl-C, `--seconds`, or the 60-second cap. It emits the final text (or one
  JSON line/stream via `runtime/local/dictation-wire.coax`) and never auto-sends, pastes, or
  writes raw audio to disk.
- **Dictation policy, device identity, and text transforms are `#authority`.**
  `runtime/dictation/dictation-policy.coax` (`#authority`) gates readiness/consent, 450 ms
  pre-roll, 300 ms minimum hold, 200 ms tail, the 60-second capture cap, silence refusal, and
  current-ticket publication. `runtime/dictation/asr-cut.coax` and `runtime/dictation/voice.coax`
  plan at most three complete non-overlapping Parakeet slices cut at quiet pause boundaries
  within the model's 20.47 s window (#12694). `runtime/dictation/dictation-device.coax` admits
  exact selected/default CoreAudio UID identity and supported sample rates/channels — a missing
  named input never silently falls back to another microphone, and device changes invalidate
  in-flight capture. `runtime/dictation/dictation-text.coax` (`#authority`) and
  `vendor/psionic/psionic/lib/parakeet/vocab.coax` (`#authority`) rewrite words only within
  strict bounds (never altering digits, never interpreting words as shell/editor commands,
  preserving `raw_text`, and emitting no control byte other than `"new line"`'s `\n`). CLI
  argument, duration, key, and exit-code admission live in `#authority` `apps/cli/dictate-rules.coax`.

Checks: `./vendor/coax/coax/bin/coax test runtime/dictation/dictation-policy.coax --library`,
`./vendor/coax/coax/bin/coax test runtime/dictation/dictation-text.coax --library`,
`./vendor/coax/coax/bin/coax test runtime/pay/voice-meter.coax --library`,
`./vendor/coax/coax/bin/coax test apps/cli/dictate-rules.coax --library`,
and `./vendor/coax/coax/bin/coax mutate <each> --changed origin/main` (0 survivors).

## OpenAgents sandbox worker mounts core tools and workspace awareness unconditionally on every normal turn

`runtime/agent/runtime/oa-worker.coax` never strips the 8 core tools (`Read`, `Edit`, `Write`, `Bash`,
`Glob`, `Grep`, `TodoWrite`, `WebFetch`) or the `Working directory:` workspace context based
on heuristic keyword matching or message-text classification (`fww_turn_no_tools` returns
`true` strictly for explicit `force_wrapup_once` wrap-up turns). Optional heavy tool packs
(`Coax*` compiler-intel tools, `Wallet*`, `OpenAgentsCli`) remain conditionally mounted by
workspace/environment availability, while conversational restraint is handled via system-prompt
guidance rather than tool lobotomy. Auto-mode System One routing (`fww_route_auto_plan_ex`)
always receives the detected enclosing git repository name (`fww_detect_repo_name`, resolving
linked worktree `.git` pointer files) so natural-language workspace prompts inside a repo are
never misrouted as non-repo general chat.

Checks: `./vendor/coax/coax/bin/coax test runtime/agent/runtime/oa-worker.coax --library`.

## Resident `openagents-host` daemon owns scheduled tasks, wake catch-up, run receipts, and persistent webhook dedupe

Scheduled task evaluation, wake/misfire catch-up, timezone offset handling, overlap gating, and
signed HMAC-SHA256 webhook replay deduplication are `#authority` policies in
`runtime/agent/desktop/scheduled.coax` (`sched_eval_due`, `sched_epoch_to_parts`, `sched_receipt_*`)
and `runtime/agent/desktop/webhook-auth.coax` (`sched_webhook_admit`, `sched_dedup_serialize`,
`sched_dedup_load_text`), both mutated to zero surviving mutants. The resident
`openagents-host` daemon (`apps/daemon/host.coax`, `apps/daemon/host-scheduled.coax`) evaluates
`~/.openagents/coder/scheduled-tasks.jsonl` and `~/.openagents/desktop/scheduled-tasks.json`,
enforcing configurable wake catch-up (`misfire_window_min`, default 15 minutes),
`skip_if_running` overlap protection, at-most-once execution via the durable
append-only receipts ledger (`~/.openagents/coder/scheduled-runs.jsonl` keyed by `(task_id, slot_min)`),
and atomic webhook deduplication persistence (`~/.openagents/coder/webhook-dedup.jsonl` via
`fs_replace_durable`) reloaded across restarts.

Checks: `./vendor/coax/coax/bin/coax test runtime/agent/desktop/scheduled.coax`,
`./vendor/coax/coax/bin/coax mutate runtime/agent/desktop/scheduled.coax --changed origin/main`,
`./vendor/coax/coax/bin/coax test runtime/agent/desktop/webhook-auth.coax`,
`./vendor/coax/coax/bin/coax mutate runtime/agent/desktop/webhook-auth.coax --changed origin/main`,
`./vendor/coax/coax/bin/coax test apps/daemon/host.coax`, and `apps/daemon/host.coax sched-selftest`.

## Desktop & Agent local model onboarding enforces multi-GPU contention admission, zero-tensor GGUF preflight, and transactional switch rollback

OpenAgents Desktop (`apps/desktop/src/main/psionic/`) and `@openagentsinc/agent`
(`packages/agent/src/sidecars/`) enforce hardware, checkpoint, memory, and runtime verification
invariants across local Inkling 2 Mini and Qwen4-35B-A3B inference (`#14358`, `#14359`, `#14360`):

- **Schema v2 multi-GPU topology & live contention admission (`#14358`).** Hardware probing
  enumerates per-device VRAM (`vramFreeMB` vs `vramTotalMB`), promotes unified-memory CUDA hosts
  (e.g. Grace Blackwell `GB10`) to `0.75 * systemRamMB`, filters phantom `N/A` NPU rows and
  secondary integrated iGPUs when a discrete GPU is present, checks NVIDIA driver floors
  (`>= 535` standard, `>= 570` Blackwell SM 12+), and emits retryable `LM_HW_VRAM_CONTENTION`
  (`temporarilyBlocked: true`) with live `localModelReprobeHardware` recovery rather than
  permanently marking capable GPUs unsupported.
- **Zero-tensor GGUF v3 header inspection & architecture-exact memory estimation (`#14359`).**
  Local imports and Hugging Face `Range` preflights (`localModelPreflightHf`) parse GGUF v3 KV
  metadata within bounded header windows (`MAX_ARRAY_DEPTH = 64`), refusing non-chat artifacts
  (`vision_projector`, `lora_adapter`, `embedding`, `reranker`) with actionable routing guidance
  before downloading multi-gigabyte weights. Memory estimation (`estimateInferenceMemory`)
  separates CPU-mmap Per-Layer Embeddings (`pleMmapBytes`) from GPU-resident weights and prices
  hybrid Gated DeltaNet recurrent state + QSA compressed KV caches accurately across context tiers.
- **Turn-safe bootstrap hot-swap, post-load `P1–P6` receipts, & transactional rollback (`#14360`).**
  Instant-start bootstrap (`localModelStartBootstrap`) never interrupts an active inference stream
  (`isTurnActive() === true` holds at `awaiting_turn_settle` until turn completion before swapping
  servers). Post-load `P1–P6` capability qualification (`qualifyLocalModel`, `ModelProfileStore`)
  redacts credentials and local paths before persisting receipts to `~/.openagents/models/profiles.json`.
  Local Jinja chat-template hotfixes (`ChatTemplateOverrideIndex`) verify exact `SHA-256` digests
  with zero network I/O, and failed variant/custom GGUF activations roll back atomically to
  `localModelLastVerifiedSelection`.

Checks: `pnpm --dir packages/agent test`, `pnpm --dir packages/ui test`, and
`pnpm --dir apps/desktop test`.

## Agent Q Split Inference & Execution Security & Isolation (`#14388`–`#14394`)

OpenAgents Desktop (`apps/desktop/`), `@openagentsinc/agent` (`packages/agent/src/q/`),
`@openagentsinc/shared`, `@openagentsinc/ui`, and `openagents-host` (`apps/daemon/host-infer.coax`,
`apps/daemon/host-workspace.coax`, `apps/daemon/host_grants.coax`,
`runtime/agent/q_split_routing.coax`, `runtime/agent/workspace/tools_policy.coax`) enforce
strict orthogonal decoupling between **inference (`Brain`)** and **tool execution (`Tools`)**:

- **Zero-exposure Tailscale-only inference gateway & least-privilege `HA_INFER` grant (`#14389`, `#14390`).**
  `psionic-qwen4-serve` binds loopback (`127.0.0.1`) or explicit local Tailscale only, and the
  `openagents-host` inference gateway (`:47110`) binds strictly to `100.64.0.0/10` /
  `fd7a:115c:a1e0::/48` (never `0.0.0.0` or LAN interfaces), requiring same-owner untagged
  `tailscale whois` admission, per-request `HMAC-SHA256` signatures with `±60 s` replay window,
  and a dedicated `HA_INFER` `NIP-HOST` grant that NEVER confers filesystem, shell, or workspace
  execution rights. `resolvePsionicQwen4Endpoint` rejects public, RFC1918 LAN, link-local, and
  cloud-metadata URLs (SSRF fail-closed). Mid-stream grant revocation (`forget` / epoch bump)
  aborts active remote SSE streams within `<= 150 ms` and returns HTTP `403`.
- **Zero-cloud discovery, zero local GPU boot on remote inference, & never silent paid fallback (`#14391`, `#14394`).**
  Connected inference hosts are discovered zero-cloud via Tier-1 `tailscale status --json`
  (works signed out in `localOnlyMode: true`). When a conversation's inference target resolves to
  a remote Tailscale host, Desktop bypasses the local `Qwen4LocalSupervisor` mutex completely
  (`0 MB` local Mac GPU VRAM consumed), forwards scrubbed `/v1/workspace-context` (`<= 64 KiB`)
  and session-isolated `X-OA-Session-Key` headers (preserving intra-epoch `Snapshot B` prompt
  cache hits with `0` cross-session bleed), and sends `POST /v1/infer/cancel` on mid-turn `steer`.
  If the remote Tailscale stream drops mid-turn, partial output never corrupts the local repo or
  silently falls back to a paid cloud model (`failoverPolicy`: `ask` | `fail_closed` | `fallback_local`).
- **Default secret egress scrubbing (`#14391`, `#14394`).**
  Before any prompt, tool output, or `/v1/workspace-context` payload crosses Tailscale to a remote
  inference host, `QSecretEgressPolicy = "scrub_secrets"` (default) masks `.env` credentials, API
  keys, bearer tokens, and PEM private keys (`scrubSplitEgressText`), guaranteeing zero raw secret
  bytes leave the execution host on the wire.
- **Confined remote execution world (`#14392`).**
  Remote `FsRead`/`FsWrite`/`FsEdit`/`FsGlob`/`FsGrep` and detached resumable `ExecStart`/`ExecPoll`
  RPCs (`:47109`) reject `infer_only` grants, canonicalize paths via `fs_realpath` inside granted
  `workspaceRoots` (failing closed with `path_refused` on symlink escapes and `..` traversal),
  and emit `<context_delta kind="execution_host_changed">` + fresh `StepZeroProbe` when switching
  execution hosts so system facts always reflect the execution machine's true OS and workspace.
- **Zero single-host UI clutter & USD-only `$0.00` presentation (`#14393`).**
  `@effect/ui` Composer Brain/Tools pills stay completely hidden when no connected Tailscale peer
  exists and local routing is active, render `$0.00` only (zero Bitcoin/Lightning/sats/Wallet
  branding leaks in v1.0 UI), and maintain full programmatic parity across `AgentQClient`,
  `oa-desktop agent-q`, `/v1/*` REST+SSE, OpenAI `/v1/chat/completions`, and `/mcp/openagents`.

Checks: `./vendor/coax/coax/bin/coax mutate runtime/agent/q_split_routing.coax`,
`apps/daemon/host_grants.coax`, `runtime/agent/workspace/tools_policy.coax` (`0` surviving mutants),
`pnpm check:packages && pnpm test:packages`, `pnpm --dir apps/desktop test`,
`pnpm --dir apps/web verify`, and `OA_SMOKE_EXIT=1 OA_SMOKE_SPLIT_ROUTING=1` against packaged
`OpenAgents.app`.

### Canonical `/AGENTS.md` Onboarding & Zero-Drift Agent Control Plane (`#14422`–`#14426`)

- **Concise router budget & playbook parity (`#14422`, `#14423`).**
  `GET /AGENTS.md` (case-insensitively serving `/agents.md`) stays strictly `<= 250` lines
  (`AGENTS_MD_MAX_LINES`), serves `200 text/markdown; charset=utf-8`, stays byte-identical to
  `apps/web/public/AGENTS.md`, and links only registered `200` playbooks under `/agents/*.md`.
  Every `oa-desktop` subcommand, `/v1/*` loopback control route, and `AGENT_SETUP_PROMPTS` path
  referenced in `/AGENTS.md` or `/agents/*.md` must resolve in code (`AgentDocsContract.test.ts`).
- **Zero-secret diagnostics & UI handoff hygiene (`#14423`, `#14424`, `#14425`).**
  `oa-desktop doctor --json` returns deterministic JSON in both offline and running states,
  reports only `tokenPresent: boolean`, and NEVER prints `bearerToken` or `oat1_` invite secrets.
  `AGENT_SETUP_PROMPTS` short labels stay `<= 3` visible words (`AgentSetupAction`) and refuse
  secret-like substrings so minimal UI panels can offload operational depth to `/AGENTS.md`
  without increasing visible UI wordiness.

Checks: `pnpm --dir apps/web exec vitest run src/tests/AgentDocsContract.test.ts`,
`pnpm --dir packages/shared test`, `pnpm --dir packages/ui test`,
`pnpm --dir apps/web check:standalone`, and `pnpm audit:wordiness`.

## Uniform Workspace Action Bus, Non-Transitive Workload Boundaries & Zero-Secret Autonomous Execution (`#14467`–`#14472`)

OpenAgents Web (`apps/web/src/server/`, `apps/web/src/mcp/`, `apps/web/src/sandbox/`,
`apps/web/src/standalone/`), `openagents` CLI (`apps/cli/rpc.coax`, `apps/cli/rpc-rules.coax`),
`@openagentsinc/shared` (`action-catalog.ts`, `workload-governance.ts`, `autonomous-substrate.ts`,
`workspace-database.ts`, `workspace-functions.ts`), and `#authority` policies
(`runtime/cloud/workspace-action-policy.coax`, `runtime/cloud/workload-boundary-policy.coax`,
`runtime/cloud/workflow-cutoff-policy.coax`, `runtime/cloud/workspace-database-policy.coax`,
`runtime/cloud/workspace-function-schedule-policy.coax`, `runtime/cloud/agent-proxy-policy.coax`)
enforce uniform action admission, non-transitive workload authority, and zero-secret execution:

- **Single versioned action bus, `view` vs `read` secret redaction, & CAS/idempotency (`#14467`).**
  `POST /api/v1/invoke`, `GET /api/v1/invoke` (`no_side_effects` only, `<= 8,192` UTF-8 bytes),
  `GET /api/v1/catalog/export?catalog=full|scoped`, and MCP (`invoke_workspace_action` +
  `read_openagents_docs`) share a single canonical `ActionDescriptor` catalog and 7-tier effect
  lattice (`view < read < use < write < create < manage < grant`, `#authority`
  `workspace-action-policy.coax`). `view`-only callers receive structural metadata with secrets
  and configuration payloads stripped (`row_access = "view_redacted"`); mutations require CAS
  `expected_revision` or replay-safe `options.idempotency_key` (`409 conflict` on payload drift).
- **Non-transitive workload boundaries, `forbid` precedence, `oa_collab1` keys, & approval replay (`#14468`).**
  Every action call evaluates the 4-condition gate (`permit` AND zero matching `forbid` AND
  principal boundary AND credential boundary, `#authority` `workload-boundary-policy.coax`).
  Matching `forbid` rules suppress `grant_required` `policy_ids` escalation hints so agents do not
  nag humans for blocked actions. `visibility = "protected"` resources (benchmark holdouts, sealed
  judges) fail closed (`404`) even for workspace admins unless explicitly granted by the resource
  owner. Accountless collaborator keys (`oa_collab1.<id>.<secret>`) store only `SHA-256` digests,
  require explicit expiry and scope/action bindings, and work directly across `/api/v1/invoke` and
  `/mcp` with zero WorkOS signup. `k-of-n` approval requests (`openagents.access_request.*`)
  re-verify live `forbid`/permit rules on `resume` and consume the approval atomically once.
- **Zero-compute `wait` workflows, sealed outbound credential proxy, & 4-tripwire USD cutoffs (`#14469`).**
  Custom pub/sub events (`<= 64 KiB`, 30-day `idempotency_key` dedupe, delivery loop depth `< 8`)
  and 4-level JSON-pointer subscriptions resume parked `wait` workflow runs without holding live
  sandbox VMs. Outbound credential rules (`openagents.egress_policy.*`) seal secrets at rest with
  `AES-256-GCM` (`ProviderVaultCrypto`) and inject `Authorization` headers strictly outside the
  guest (`/api/v1/egress-proxy`, `/api/internal/sandbox/egress-proxy`, `/local/egress-proxy`),
  blocking browser `Sec-Fetch-Site` requests, domain collisions, and unapproved mutating HTTP
  methods. The zero-LLM 4-tripwire USD cutoff guard (`#authority` `workflow-cutoff-policy.coax`,
  USD microdollars only) enforces credit events, balance floors, per-tag monthly USD caps (`70%` /
  `85%` soft tiers, `100%` hard cutoff), and 3-strike lane failure streaks, automatically pausing
  tagged subscriptions and halting further workflow/event dispatch (`429 cutoff_active`).
- **ACID SQLite WAL persistence, reactive USD `CreditLedger` events, & deterministic `rpc` CLIs (`#14470`).**
  `substrateSqliteStore.ts` (`OPENAGENTS_SUBSTRATE_DB_PATH` / `OPENAGENTS_SUBSTRATE_PERSIST=1`)
  persists tags, idempotency envelopes, `oa_collab1` SHA-256 digests, `forbid` rules, approvals,
  events, subscriptions, parked `wait` workflow runs, cutoff counters, and AES-256-GCM sealed
  egress ciphertexts across cold server restarts with zero plaintext secrets on disk.
  `CreditLedgerService` balance transitions emit `billing.credit_low`, `billing.credit_exhausted`,
  and `billing.credit_topped_up` (`#authority` `apps/cli/rpc-rules.coax`), while `openagents rpc`
  and `oa-pro rpc` enforce `--preview`, `<= 8,192` B `--get`, and exit codes `0/2/3/4/5`.
- **3-tier isolated workspace SQL databases (`openagents.database.*`, `#14471`).**
  `#authority` `workspace-database-policy.coax` separates `query` (`read`, single `SELECT` /
  `WITH ... SELECT` / `EXPLAIN` opened via `SQLITE_OPEN_READONLY` + `PRAGMA query_only = ON`),
  `execute` (`use`, `1..100` parameterized DML statements in an atomic `BEGIN IMMEDIATE`
  transaction), and `migrate` (`manage`, CAS `expected_schema_version` recorded in
  `_oa_migrations`), refusing `ATTACH`, `PRAGMA`, `LOAD_EXTENSION`, and exposing zero filesystem
  paths or connection strings.
- **Sanitized serverless functions, conserve-aware `RRULE` schedules, & calibrated `model.decide` (`#14472`).**
  `#authority` `workspace-function-schedule-policy.coax` governs immutable content-addressed
  `nodejs24` / `python3` revisions, sync (`<= 60s`) and background (`<= 1,740s`) deadlines, and
  `<= 300s` run-scoped `OA_WORKLOAD_TOKEN`s with zero inherited caller privileges and all host
  `process.env` secrets stripped. `openagents.schedule.*` emits `schedule.due` events (doubling
  intervals automatically under `soft_tier_85_conserve` and halting under hard cutoffs), and
  `openagents.model.decide` evaluates `1..25` structured `boolean | choice | score | box`
  questions with explicit per-question `refusal`.
- **Unified hybrid machines, `45s` slice heartbeats, Shutdown Dance, & timeout disk salvage (`openagents.machine.*`, `#14494`).**
  `#authority` `workspace-machine-policy.coax` governs `cloud_sandbox | byo_host | gpu_worker`
  profiles, `sha256:` image digests, `<= 120s` sanitized `exec` (zero host secrets), atomic
  `apply_patch` rollback, `45s` `run.pid` Shutdown Dance (`409 machine_busy` unless `force: true`),
  and automatic `<= 16 MiB` workspace disk salvage (`openagents.machine.get_salvage`) on command
  timeout.
- **Multi-route workspace websites & public leak-scanner gate (`openagents.website.*`, `#14495`).**
  `#authority` `workspace-website-policy.coax` governs `/sites/:siteSlug/*` longest-prefix routing
  across `static`, `function`, and `machine_file` targets under `authenticated`, `access_code`
  (constant-time SHA-256), and `public` (`X-Robots-Tag: noindex, nofollow` by default) modes,
  blocking any `public` static or dynamic payload containing API secrets, bearer tokens, or
  unredacted internal `acct_`/`ses_`/`fnrun_` IDs (`422 public_leak_detected`).
- **Unified versioned knowledge tree & 24-bin mergeable latency histograms (`openagents.file.*`, `openagents.kb.search`, `openagents.telemetry.*`, `#14496`).**
  `#authority` `workspace-knowledge-telemetry-policy.coax` isolates `/private/users/<id>/...` (`404`
  fail-closed to all other accounts including admins), enforces single-writer `<= 1,740s`
  `version_lease` holds (`409 lease_held`) and immutable `{ function_id, run_id }` provenance,
  performs ACL-before-rank `openagents.kb.search`, and folds cross-hop execution spans (`2xx/3xx` vs
  `4xx` vs `5xx`) into 5-minute 24-bin log2 histograms for `< 5 ms` `P50`/`P90`/`P95` rollups.
- **Darklit Project Automations & Resources inspector (`#14497`).**
  `GET /api/projects/:projectId/substrate-overview` and `ProjectAutomationsInspector.ts` surface
  project-scoped `RRULE` schedules (with 1-click CAS `Pause` / `Resume` / `Run`), serverless
  functions, parked `wait` workflows, SQL databases, machines, `/sites/:slug` websites, 24-bin
  `P95` / `5xx` telemetry, and USD tag-cutoff spend (`$X.XX` USD credits only) inside Darklit.
- **Dogfood Wave P2: Two-Hop Release Refinery & Deploy-Triggered Docs Maintainer (`openagents.dogfood.*`, `#14498`).**
  `#authority` `dogfood-refinery-policy.coax` enforces SHA-256 spec-pinning, unprivileged Hop-1
  verification (`0` push secrets), independent cross-principal review (`reviewer != author`), and
  24-bin post-deploy telemetry verdicts (`healthy | degraded_warn | rollback_required`), while
  `docs_preflight_and_sync` short-circuits in `0` LLM calls on unchanged tree hashes, stages
  lease-fenced `/workspace/docs/...` updates on clean drift, and escalates ambiguous/book-check
  failures via `InteractionService`.
- **Cloud Agent Session Action Bus (`openagents.agent_session.*`, `#14527`).**
  `#authority` `workspace-session-policy.coax` enforces CAS `expected_waiting_revision` (`409`
  `revision_conflict`) across two-lane waiting queues (`up_now` priority steering vs `up_next`
  follow-ups, `<= 32` items), reply-point conversation branching (`fork` at `reply_seq`, depth
  `<= 64`) without mutating parent turns, `<= 768 KiB` (`786,432` bytes) history pages with exact
  `omitted_updates` accounting, `protected` holdout `404` invisibility, and USD spend-cutoff
  preflight on `agent_session.send`.
- **Sealed Remote MCP Connection Proxy (`openagents.connection.mcp.*`, `#14528`).**
  `#authority` `workspace-mcp-proxy-policy.coax` enforces HTTPS/SSRF endpoint admission, tool
  allowlist/denylist boundaries, dynamic `readOnlyHint`/`destructiveHint` effect mapping (`read` vs
  `use` vs `manage`), pre-send `inputSchema` JSON Schema validation (`422 invalid_tool_arguments`
  with `0` upstream network calls on schema mismatch), and host-sealed `McpCredentialVault` token
  injection with zero plaintext/ciphertext credential exposure to guest callers.
- **Deterministic Offline Workspace SDK Codegen (`openagents sdk generate`, `oa-pro sdk generate`, `#14529`).**
  `#authority` `apps/cli/sdk-rules.coax` enforces target language (`ts | py`), source conflict
  disambiguation (`--catalog` vs `--origin`), `--confine-cwd` output path traversal rejection, and
  deterministic SHA-256 + byte-equality `--check` drift exit codes (`0` fresh, `1` drift, `2` usage)
  over zero-dependency TypeScript and Python `3.11+` clients synthesized from `/api/v1/catalog/export`.
- **Live Architecture Schematics, Blueprint Publishing & Three-Way Skill Sync (`openagents.arch.*`, `openagents.skill.*`, `openagents sync skills`, `openagents arch describe`, `#14530`).**
  `#authority` `workspace-arch-and-skills-policy.coax` enforces content-addressed three-way skill
  sync resolution (`in_sync | push_local | pull_remote | conflict_diverged` halting safely with exit
  `5` until `--force-local` / `--force-remote`), bundle hygiene & secret/host-path rejection (`422`
  `skill_secret_detected` / `skill_path_escape`), automatic `/workspace/skills/<slug>/SKILL.md`
  indexing into `openagents.kb.search`, byte-deterministic Darklit orthogonal schematic SVGs with
  `>= 16px` node box gutters, and leak-gated `/sites/<atlas>/ext/<system>` blueprint publishing with
  `"Copy prompt for OpenAgents"` starter specs (`422 protected_leak_detected` / `public_leak_detected`).
- **Autonomous Fleet, Pylon & Daily `ATIF-v1.8` Reliability Triage (`openagents.dogfood.reliability_*`, `#14531`).**
  `#authority` `dogfood-reliability-policy.coax` governs fleet/machine/Pylon heartbeat health
  classification (`healthy | degraded | quarantine_node | escalate_incident`), cooldown-deduplicated
  `InteractionService` paging (suppressing duplicate alerts unless severity upgrades), and USD-only
  `ATIF-v1.8` daily friction regression gates (`pass | warn | regression_alert` over 7-day rolling SQL
  baselines) published to leak-gated `/sites/reliability-<scope>/scorecard` routes under
  `system:fleet-reliability`.
- **Autonomous Multi-Agent Support Ops & Weekly Playbook Distillation (`openagents.dogfood.support_*`, `#14532`).**
  `#authority` `dogfood-support-policy.coax` enforces idempotent `(source, external_event_id)`
  receipt deduplication, bot-self rejection (`422 bot_self_rejected`), `<= 6` consecutive auto-reply
  loop caps, `>= 8,000` bps confidence + zero billing/security sensitivity routing (`auto_reply` vs
  `escalate_human` via `InteractionService`), SQL `feedback_clusters` rollups, and lease-fenced +
  `expected_revision` CAS distillation of verified resolved threads into
  `/workspace/docs/SUPPORT_PLAYBOOK.md` (`system:support-ops`).
- **Batched Cloud Browser Execution, Live Headless CDP, Single-Writer Profile Leases & Recorded Replay (`openagents.browser.*`, `#14533`, `#14558`).**
  `#authority` `workspace-browser-policy.coax` enforces single-writer profile leases (`5,000..900,000`
  ms TTL, `409 profile_in_use` on concurrent contenders), `1..50`-step `eN`-referenced batches with
  zero-password rejection (`422 password_field_rejected`) and exact `paused_at_index` `ApprovalCard`
  halts before unapproved `write` steps, and `$0.00` zero-LLM `record_recipe` / `replay_recipe`
  execution with `422 dom_drift_detected` + `browser.dom_drift` event emission on landmark drift.
  `#authority` `workspace-browser-cdp-policy.coax` and `WorkspaceBrowserCdpRunner` confine live
  headless Chromium CDP navigations/frames strictly to granted `https://` origins, bound `e1..eN`
  accessibility snapshot tables (`<= 500`), and enforce host-only cookie-domain isolation on
  `restoreSnapshotForOrigin`.
- **Self-Driving `SubstrateSchedulerDaemon`, SQLite WAL Single-Leader Lease & Live Dogfood Wiring (`#14557`).**
  `#authority` `substrate-scheduler-leader-policy.coax` governs single-leader lease acquisition,
  same-holder renewal, stale-leader failover with monotonic fencing epochs (`substrate_leader_leases`),
  bounded exponential tick backoff + deterministic jitter, and USD spend-cutoff circuit breaking.
  `SubstrateSchedulerDaemon` (`Layer.effectDiscard` + `Effect.forkScoped`) drives due `RRULE`
  schedules, feeds live `DesktopHostHub` + `WorkspaceMachineService` heartbeats into
  `openagents.dogfood.reliability_probe_fleet`, and bridges inbound `SlackAgentService` Effect
  `PubSub` threads into `openagents.dogfood.support_ingest_thread`.

Checks: `./vendor/coax/coax/bin/coax mutate apps/cli/rpc-rules.coax`, `apps/cli/sdk-rules.coax`,
`runtime/cloud/workspace-action-policy.coax`, `runtime/cloud/workload-boundary-policy.coax`,
`runtime/cloud/workflow-cutoff-policy.coax`, `runtime/cloud/workspace-database-policy.coax`,
`runtime/cloud/workspace-function-schedule-policy.coax`, `runtime/cloud/workspace-machine-policy.coax`,
`runtime/cloud/workspace-website-policy.coax`, `runtime/cloud/workspace-knowledge-telemetry-policy.coax`,
`runtime/cloud/dogfood-refinery-policy.coax`, `runtime/cloud/workspace-session-policy.coax`,
`runtime/cloud/workspace-mcp-proxy-policy.coax`, `runtime/cloud/workspace-arch-and-skills-policy.coax`,
`runtime/cloud/dogfood-reliability-policy.coax`, `runtime/cloud/dogfood-support-policy.coax`,
`runtime/cloud/workspace-browser-policy.coax`, `runtime/cloud/workspace-browser-cdp-policy.coax`,
`runtime/cloud/substrate-scheduler-leader-policy.coax` (`0` surviving mutants), and
`pnpm --dir apps/web exec vitest run src/tests/ActionInvokeFoundation.test.ts src/tests/WorkloadGovernanceFoundation.test.ts src/tests/AutonomousSubstrateFoundation.test.ts src/tests/SubstratePersistenceAndCliFoundation.test.ts src/tests/WorkspaceDatabaseFoundation.test.ts src/tests/WorkspaceFunctionsScheduleDecide.test.ts src/tests/WorkspaceMachineFoundation.test.ts src/tests/WorkspaceWebsiteFoundation.test.ts src/tests/WorkspaceKnowledgeAndTelemetryFoundation.test.ts src/tests/ProjectAutomationsInspector.play.test.ts src/tests/DogfoodWaveP2Foundation.test.ts src/tests/WorkspaceSessionFoundation.test.ts src/tests/WorkspaceMcpConnectionFoundation.test.ts src/tests/WorkspaceSdkCodegenFoundation.test.ts src/tests/WorkspaceArchAndSkillsFoundation.test.ts src/tests/DogfoodReliabilityFoundation.test.ts src/tests/DogfoodSupportOpsFoundation.test.ts src/tests/WorkspaceBrowserFoundation.test.ts`.

## Multi-part conversation imports encrypt parts at rest, survive serverless calls, expire in 1 hour, and enforce single-import ACLs

Multi-part conversation uploads (`POST /api/v1/conversations/import/uploads`,
`PUT /api/v1/conversations/import/uploads/:uploadId/parts/:index`,
`POST /api/v1/conversations/import/uploads/:uploadId/complete`, and
`DELETE /api/v1/conversations/import/uploads/:uploadId` in
`apps/web/src/server/routes/conversationSyncRoutes.ts` and
`apps/web/src/server/ConversationImportUploadStore.ts`) enforce the same security,
encryption, and team/project ACL boundaries as single conversation imports:

- **Zero in-memory or local-disk state between serverless invocations.** In Convex mode,
  upload session metadata lives in `atifTraceUploads` (`externalSessionId = "conv_import_v1"`)
  and uploaded parts live in Convex File Storage referenced by `atifTraceUploadChunks`.
  All parts and start metadata are envelope-encrypted at rest (`oa_v2:`) scoped to the
  uploading account (`tenantScope = "account"`, `tableName = "conversationImportUploads"`).
- **Strict account isolation, 1-hour expiry, and cleanup.** Unknown, foreign-account, or
  expired uploads (`expiresMs <= nowMs`, 1-hour TTL) fail closed with HTTP `404`. Parts
  are joined in `0..partCount-1` order before `decodeImportContent` (missing part indices
  fail with HTTP `409 Conflict`, keeping uploaded parts intact for retry), and all upload
  records and parts are deleted immediately on successful completion or `DELETE` abort.
- **Bounded limits and team/project ACL parity.** Each part is capped at `3,500,000` bytes
  (`413 part_too_large`), each upload is capped at `32` parts (`400`), and decoded content
  is capped at `64 MiB` (`MAX_DECODED_IMPORT_CONTENT_BYTES` / `MAX_CONVERSATION_IMPORT_BYTES`,
  `413`). Completion validates team/project membership via `validateImportTargetScope` and
  routes through `importConversationFromRaw` (or `previewConversationImportOnServer` on
  `dryRun: true`) so `access: "team" | "private" | "people"` behaves identically to
  `POST /api/v1/conversations/import`.

Checks: `pnpm --dir apps/web exec vitest run src/tests/ImportContentEncoding.test.ts src/tests/ConversationImport.test.ts src/tests/TeamImportEncryptionAndAcl.test.ts src/tests/AgentDeviceAuthFlow.test.ts` and `pnpm --dir apps/web check:arch`.

## Every submit and async action button disables and renders a loading spinner while in flight

Across `@openagentsinc/ui` (`packages/ui/src/Button.ts`) and OpenAgents Web/Desktop/Mobile clients (`apps/web/src/client/`), every form submit button (`type: "submit"` / `SubmitButton`) and async action button MUST bind its in-flight loading state (`loading: boolean`, or render `LoadingIndicator`/`RingGlyph`) so clicking immediately disables the button, sets `aria-busy="true"` / `data-loading`, prevents duplicate submissions, and displays a visible spinner:

- **Type-level enforcement.** `ButtonOptions` requires `loading: boolean` whenever `type: "submit"`, and `SubmitButton` requires `loading: boolean` unconditionally. Setting `loading: true` on `Button` automatically disables the native `<button>`, suppresses `onClick`, sets `aria-disabled="true"` / `aria-busy="true"` / `data-loading=""`, dims the button (`opacity: 0.72`, `cursor: progress`), and renders `.oa-btn-working` (`LoadingIndicator`).
- **Global static AST enforcement.** `auditSubmitButtonLoading` in `apps/web/scripts/check-ui-only.mjs` scans all files under `apps/web/src/client/` and `packages/ui/src/` (excluding tests and showcase) and fails `pnpm --dir apps/web check:ui` on any submit button, busy-ellipsis button, or primary/danger async action button missing `loading:` (unless explicitly annotated `// ui-allow-no-spinner: <reason>` for non-submitting UI triggers).
- **Hydration-safe `/activate` consent flow.** `ActivateDevicePage` keeps `Approve` disabled until initial device lookup resolves, defaults to `"All workspaces (Personal default)"` with explicit copy clarifying that approved `oa_mcp1.*` tokens can access personal and all member team/project scopes, and shows button-level spinners on `Verify`, `Approve`, and `Deny`.

Checks: `pnpm --dir apps/web check:ui`, `pnpm --dir apps/web exec vitest run src/tests/CheckUiOnly.test.ts src/tests/ActivateDevicePage.play.test.ts`, and `pnpm --dir packages/ui check && pnpm --dir packages/ui test`.

## W4 Tassadar rollouts, Stripe catalog checkout, and Psionic cache salts fail closed on unauthenticated or self-attested inputs

`OO-15` rollout admission (`runtime/agent/tassadar-rollout-policy.coax` `#authority` `tr_admit_rollout_settlement_auth` and `tr_admit_validator_attestation`, `apps/web/src/server/lib/tassadarTraceFactory.ts`, `apps/web/src/server/MeshService.ts`, `apps/web/src/server/routes/meshRoutes.ts`), Stripe USD-credit top-up checkout (`apps/web/src/server/routes/stripeCreditsRoutes.ts`), and Psionic prefix-affinity routing (`apps/web/src/server/lib/inferenceUpstreamDispatch.ts`, `apps/web/src/server/routes/inferenceRoutes.ts`, `apps/web/src/server/routes/voiceClusterRoutes.ts`) enforce these hard boundaries (`#14687`):

- **Buyer-authorized rollout debits only (`SEC-01`).** `POST /api/mesh/v1/rollouts/submit` verifies that `callerAccountId === lease.workerAccountId` and reserves an active buyer-authorized grant (`POST /api/mesh/v1/rollouts/fund`) whenever `buyerAccountId !== lease.workerAccountId` strictly before any `ADMIT` or `PA_VERDICT_STRIKE` `settleSwarmTurn` ledger mutation. Strikes that occur before validator verification (`self_validated`, `verifier_failed`) never trigger referee bounty settlement.
- **Two-party validator ownership & BIP-340 Schnorr attestation (`SEC-02`).** In addition to distinct `(accountId, deviceId, pubkey)` and a verified `kind: 31934` BIP-340 Schnorr signature over `rollouts_digest_sha256`, production `MeshService` rollout submission requires either a prior second-principal attestation via `POST /api/mesh/v1/rollouts/validate` or a healthy registered Swarm Pylon owned by `validatorAccountId` matching `(validatorDeviceId, validatorPubkey)` — blocking single-party throwaway keypair self-signing.
- **Secret-keyed Psionic tenant salts (`SEC-03`) & catalog Stripe IDs (`FIN-01`).** `resolvePsionicSaltSecret` derives tenant `X-Psionic-Cache-Salt` keys from `OA_PSIONIC_SALT_SECRET` (or `HMAC-SHA256(OA_SESSION_SECRET)` / a 256-bit CSPRNG process-ephemeral key, never a public constant), and `buildStripeCheckoutFormBody` binds preset top-ups (`$10/$25/$50/$100`) to `OA_STRIPE_PRICE_TOPUP_*_ID` and custom top-ups to `OA_STRIPE_PRODUCT_USD_CREDITS_ID`.

Checks: `./vendor/coax/coax/bin/coax test runtime/agent/tassadar-rollout-policy.coax --library`, `./vendor/coax/coax/bin/coax mutate runtime/agent/tassadar-rollout-policy.coax --changed origin/main`, and `pnpm --dir apps/web exec vitest run src/server/lib/tassadarTraceFactory.test.ts src/tests/MeshRoutes.test.ts src/server/StripeCreditsAndMode.test.ts`.
