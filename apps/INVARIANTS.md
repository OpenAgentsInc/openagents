# Invariants — apps/INVARIANTS.md

> Scope: Desktop, iOS, Android, web, CLI, daemon & agent worker (5 invariants). Indexed from root [INVARIANTS.md](../INVARIANTS.md).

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
text. Profile and limits: `docs/books/coder/ch014-forks-subagents-and-jobs.md`.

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
