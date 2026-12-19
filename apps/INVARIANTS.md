# Invariants — apps/INVARIANTS.md

> Scope: Psionic Code, Desktop, Web & sandbox worker (11 invariants). Indexed from root [INVARIANTS.md](../INVARIANTS.md).

## Session-history readers treat foreign conversations as bounded inert data

`evals/session-history/` readers (`runtime/local/session-history/claude-history.coax` and `runtime/local/session-history/atif-convert.coax`) parse foreign transcripts strictly as inert data. A recovered name or instruction never dispatches a tool or starts/resumes an engine. System/attachment payloads, thinking and signatures are not emitted; UUID/parent edges of unfamiliar records may bridge real messages without interpreting their payloads. Compaction/snips and parallel results determine the recoverable branch. Malformed input, missing parents, cycles, unavailable output and bounded omissions remain observable. Exhausted graph budgets and changing file snapshots cannot publish a silently partial branch. Pages have explicit boundaries and a decreasing earlier-page cursor.

Checks: `./vendor/coax/coax/bin/coax test runtime/local/session-history/claude-history.coax --library` and `evals/session-history/run.sh friction --limit 5`.

## OpenAgents sandbox worker mounts core tools and workspace awareness unconditionally on every normal turn

`PsionicEngine` (`packages/agent/src/psionic-engine/layers/webCloudSandbox.ts` and `apps/web/src/sandbox/opencode-worker-cli.ts`) mounts core workspace tools (`Read`, `Edit`, `Write`, `Bash`, `Glob`, `Grep`, `TodoWrite`, `WebFetch`) and working-directory git/repo context unconditionally on normal coding turns, running in isolated per-session sandboxes with zero legacy `.coax` worker binaries.

Checks: `pnpm --dir apps/web exec vitest run src/tests/OpenCodeWorkerCli.test.ts src/tests/OaWorkerHarness.test.ts`.

## Desktop & Agent local model onboarding enforces multi-GPU contention admission, zero-tensor GGUF preflight, and transactional switch rollback

OpenAgents Desktop (`apps/desktop/src/main/psionic/`) and `@openagentsinc/agent` (`packages/agent/src/sidecars/`) enforce hardware, checkpoint, memory, and runtime verification invariants across local Inkling 2 Mini and Qwen4-35B-A3B inference (`#14358`, `#14359`, `#14360`):

- **Schema v2 multi-GPU topology & live contention admission (`#14358`).** Hardware probing enumerates per-device VRAM (`vramFreeMB` vs `vramTotalMB`), promotes unified-memory CUDA hosts (e.g. Grace Blackwell `GB10`) to `0.75 * systemRamMB`, filters phantom `N/A` NPU rows and secondary integrated iGPUs when a discrete GPU is present, checks NVIDIA driver floors (`>= 535` standard, `>= 570` Blackwell SM 12+), and emits retryable `LM_HW_VRAM_CONTENTION` (`temporarilyBlocked: true`) with live `localModelReprobeHardware` recovery rather than permanently marking capable GPUs unsupported.
- **Zero-tensor GGUF v3 header inspection & architecture-exact memory estimation (`#14359`).** Local imports and Hugging Face `Range` preflights (`localModelPreflightHf`) parse GGUF v3 KV metadata within bounded header windows (`MAX_ARRAY_DEPTH = 64`), refusing non-chat artifacts (`vision_projector`, `lora_adapter`, `embedding`, `reranker`) with actionable routing guidance before downloading multi-gigabyte weights. Memory estimation (`estimateInferenceMemory`) separates CPU-mmap Per-Layer Embeddings (`pleMmapBytes`) from GPU-resident weights and prices hybrid Gated DeltaNet recurrent state + QSA compressed KV caches accurately across context tiers.
- **Turn-safe bootstrap hot-swap, post-load `P1–P6` receipts, & transactional rollback (`#14360`).** Instant-start bootstrap (`localModelStartBootstrap`) never interrupts an active inference stream (`isTurnActive() === true` holds at `awaiting_turn_settle` until turn completion before swapping servers). Post-load `P1–P6` capability qualification (`qualifyLocalModel`, `ModelProfileStore`) redacts credentials and local paths before persisting receipts to `~/.openagents/models/profiles.json`. Local Jinja chat-template hotfixes (`ChatTemplateOverrideIndex`) verify exact `SHA-256` digests with zero network I/O, and failed variant/custom GGUF activations roll back atomically to `localModelLastVerifiedSelection`.

Checks: `pnpm --dir packages/agent test`, `pnpm --dir packages/ui test`, and `pnpm --dir apps/desktop test`.

## Canonical `/AGENTS.md` Onboarding & Zero-Drift Agent Control Plane (`#14422`–`#14426`)

- **Concise router budget & playbook parity (`#14422`, `#14423`).** `GET /AGENTS.md` (case-insensitively serving `/agents.md`) stays strictly `<= 250` lines (`AGENTS_MD_MAX_LINES`), serves `200 text/markdown; charset=utf-8`, stays byte-identical to `apps/web/public/AGENTS.md`, and links only registered `200` playbooks under `/agents/*.md`. Every CLI command, `/v1/*` route, and `AGENT_SETUP_PROMPTS` path referenced in `/AGENTS.md` or `/agents/*.md` must resolve in code (`AgentDocsContract.test.ts`).
- **Zero-secret diagnostics & UI handoff hygiene (`#14424`, `#14425`).** `AGENT_SETUP_PROMPTS` short labels stay `<= 3` visible words (`AgentSetupAction`) and refuse secret-like substrings so minimal UI panels can offload operational depth to `/AGENTS.md` without increasing visible UI wordiness.

Checks: `pnpm --dir apps/web exec vitest run src/tests/AgentDocsContract.test.ts`, `pnpm --dir packages/shared test`, `pnpm --dir packages/ui test`, `pnpm --dir apps/web check:standalone`, and `pnpm audit:wordiness`.

## Multi-part conversation imports encrypt parts at rest, survive serverless calls, expire in 1 hour, and enforce single-import ACLs

Multi-part conversation uploads (`POST /api/v1/conversations/import/uploads`, `PUT /api/v1/conversations/import/uploads/:uploadId/parts/:index`, `POST /api/v1/conversations/import/uploads/:uploadId/complete`, and `DELETE /api/v1/conversations/import/uploads/:uploadId` in `apps/web/src/server/routes/conversationSyncRoutes.ts` and `apps/web/src/server/ConversationImportUploadStore.ts`) enforce the same security, encryption, and team ACL boundaries as single conversation imports:

- **Zero in-memory or local-disk state between serverless invocations.** In Convex mode, upload session metadata lives in `atifTraceUploads` (`externalSessionId = "conv_import_v1"`) and uploaded parts live in Convex File Storage referenced by `atifTraceUploadChunks`, envelope-encrypted at rest (`oa_v2:`) scoped to the uploading account.
- **Strict account isolation, 1-hour expiry, and bounded limits.** Unknown, foreign-account, or expired uploads (`expiresMs <= nowMs`, 1-hour TTL) fail closed with HTTP `404`. Each part is capped at `3,500,000` bytes (`413 part_too_large`), each upload is capped at `32` parts (`400`), and decoded content is capped at `64 MiB` (`413`).

Checks: `pnpm --dir apps/web exec vitest run src/tests/ImportContentEncoding.test.ts src/tests/ConversationImport.test.ts src/tests/TeamImportEncryptionAndAcl.test.ts src/tests/AgentDeviceAuthFlow.test.ts` and `pnpm --dir apps/web check:arch`.

## Submit button spinners, secret-keyed Psionic cache salts, and Stripe catalog checkout boundaries

- **Every submit and async action button disables and renders a loading spinner while in flight.** `ButtonOptions` requires `loading: boolean` whenever `type: "submit"`, `SubmitButton` requires `loading: boolean` unconditionally, and `auditSubmitButtonLoading` (`apps/web/scripts/check-ui-only.mjs`) statically enforces `loading:` across `apps/web/src/client/` and `packages/ui/src/`.
- **Secret-keyed Psionic tenant salts (`SEC-03`) & catalog Stripe IDs (`FIN-01`, `#14687`).** `resolvePsionicSaltSecret` derives tenant `X-Psionic-Cache-Salt` keys from `OA_PSIONIC_SALT_SECRET` (or `HMAC-SHA256(OA_SESSION_SECRET)` / a 256-bit CSPRNG process-ephemeral key, never a public constant), and `buildStripeCheckoutFormBody` binds preset top-ups (`$10/$25/$50/$100`) to `OA_STRIPE_PRICE_TOPUP_*_ID` and custom top-ups to `OA_STRIPE_PRODUCT_USD_CREDITS_ID`.

Checks: `pnpm --dir apps/web check:ui` and `pnpm --dir apps/web exec vitest run src/tests/CheckUiOnly.test.ts src/tests/ActivateDevicePage.play.test.ts src/tests/MeshRoutes.test.ts src/server/StripeCreditsAndMode.test.ts`.

## Psionic Code `/v1/responses` wire adapter preserves stateless `reasoning.encrypted_content` round-tripping and v0.2 local-bundle purity (`#14826`)

- **Zero-cloud-literal `/v1/responses` wire boundary (`apps/psionic-code/src/chat/responsesWire.ts`).** `provider.ts` delegates `/v1/responses` (`protocol: "openai-responses"`, `wireApi: "responses"`) request serialization, typed `response.*` SSE state-machine parsing (no `data: [DONE]` required), `custom` tool calls (`custom_tool_call` / `custom_tool_call_output`), tiered `cached_tokens_details` (`device`/`host`/`l3`) + `meta_info.num_retractions` extraction, and `/server_info` (`/props` fallback) discovery to `responsesWire.ts` with zero imports from `customProviders.ts` or `#capabilities/cloud` and strict `assertLocalPsionicEndpointUrl` loopback enforcement in `local-psionic` builds.
- **Stateless `store: false` multi-turn reasoning & custom-tool continuity.** Every `/v1/responses` turn requests `store: false` and `include: ["reasoning.encrypted_content"]`, captures `reasoning.id` and `reasoning.encrypted_content` from `response.output_item.done` / `response.completed`, propagates them through `turnLoop.ts` onto `ChatMessage`, and replays prior reasoning, `function_call`, and `custom_tool_call` items in `input` across multi-turn tool loops.

Checks: `pnpm --dir apps/psionic-code exec vitest run --config vitest.local.config.ts tests/responses-wire.test.ts`, `pnpm --dir apps/psionic-code exec vitest run --config vitest.cloud.config.ts tests/responses-wire.test.ts tests/custom-providers.test.ts`, and `pnpm --dir apps/psionic-code verify:purity`.

## Psionic Code typed `/server_info`, bounded `/health_generate` watchdog, tiered KV telemetry, and `max_new_tokens=0` subagent prefix seeding (`#14825`)

- **Typed `/server_info` discovery & loopback confinement (`apps/psionic-code/src/chat/localPsionic.ts`).** Sidecar and custom Psionic discovery queries `GET /server_info` (`PsionicServerInfoSchema`) first — reading `active_backend`, `capacities` (`kv_cache_tokens`, `qsa_slots`, `gdn_slots`, `prefix_slots`), `capabilities`, `model_defaults.applied`, and `cache_stats` — falling back to `GET /props` -> `GET /health` -> legacy `--help` scraping only when no live `/server_info` is available, while enforcing `assertLocalPsionicEndpointUrl` on every probe.
- **Bounded `/health_generate` forward-step watchdog & parallel subagent `max_new_tokens=0` seeding (`localPsionic.ts`, `provider.ts`, `subagent.ts`, `commandRegistry.ts`).** `probePsionicHealthGenerate` (`/status --check` and stalled-TTFT turn diagnostics) distinguishes `"healthy"`, `"busy"`, and `"wedged"` (`504`/timeout) GPU queues with actionable recovery guidance; `provider.ts` and `/status` + `/usage` surface tiered `cached_tokens_details` (`device`/`host`/`l3`) and `meta_info.num_retractions`; and fanning out `>= 2` parallel subagents against a shared `max_new_tokens_zero` / PQ4A endpoint issues strictly one bounded `max_tokens: 0` (`max_new_tokens: 0` / `max_output_tokens: 0`) prefill seed with `serializeOpenAiWireTools` before launching the subagents.

Checks: `pnpm --dir apps/psionic-code exec vitest run --config vitest.local.config.ts tests/server-info-and-seeding.test.ts`, `pnpm --dir apps/psionic-code exec vitest run --config vitest.cloud.config.ts tests/server-info-and-seeding.test.ts`, `pnpm --dir apps/psionic-code verify:purity`, and `pnpm --dir apps/psionic-code verify:cloud`.

## Psionic Code Trace Seller & OpenAgents Data Broker enforce strict `>= 0.5.0` zero-leakage gating, fail-closed secret scrubbing, and UUIDv5 Spark settlement

- **Zero v0.2 / v0.3 / v0.4 bundle or route leakage.** `#capabilities/trace-seller` resolves to `traceSeller.disabled.ts` (`import type` only, `0` bytes and `0` CLI/slash/tool surfaces) across `v0.2` (`local-psionic`), `v0.3` (`0.3.x` `cloud`), and `v0.4` (`0.4.x` `cloud`), verified on compiled binaries by `verify-local-bundle.ts` and `verify-cloud-bundle.ts`. Server routes `/api/v1/data-broker/*` (`dataBrokerRoutes.ts`) default to `404` unless `OA_DATA_BROKER_V04_ENABLED=1` and reject clients with `X-Psionic-Code-Version < 0.5.0` (`403 psionic_v05_required`).
- **Opt-in standing consent, dual secret tripwire, and idempotent Spark payouts.** `@openagentsinc/trace-seller` mounts its 7 tools only after explicit `/trace-seller enable` consent, scrubs provider tokens, checksummed 12/24-word BIP-39 mnemonics, emails, and user home paths before enforcing `scanAtifForSecrets` on both client and server (`422`), auto-signs `TraceSaleAgreementV1` (`kind: 31920`) only when `termsSha256` matches accepted consent, normalizes every Spark `TransferId` through deterministic RFC-4122 UUIDv5 (`normalizeSparkTransferId`), and requires interactive approval on `spark_wallet_withdraw`.

Checks: `pnpm --dir packages/shared exec vitest run tests/trace-broker.test.ts`, `pnpm --dir packages/trace-seller test`, `pnpm --dir apps/web exec vitest run src/tests/DataBrokerRoutes.test.ts`, `pnpm --dir apps/psionic-code test:v04`, and `pnpm --dir apps/psionic-code verify:cloud`.

## Psionic Code strict / `structural_tag` constrained tool calling, KV prefix identity, and zero-cloud-leakage workspace N-gram corpora (`#14824`)

- **KV-identical strict tool & `structural_tag` serialization (`apps/psionic-code/src/chat/provider.ts`, `responsesWire.ts`).** When targeting a Psionic endpoint advertising `capabilities.strict_tools === true` on `/server_info` (`/props` fallback) and not opted out via `PSIONIC_STRICT_TOOLS=0` or `preferences.json` (`strictTools: false`), `serializeOpenAiWireTools` (`/v1/chat/completions`) and `serializeResponsesTools` (`/v1/responses`) emit `strict: true` on eligible workspace & MCP tool schemas identically across `prewarmPsionicQwen4Prefix`, `seedPsionicPromptPrefix`, `requestNonStreamingChatTurn`, and `streamChatTurn` (preserving 100% L1 KV prefix-cache identity), suppress conflicting `strict` flags when `structural_tag` is active, and fall back cleanly on unsupported endpoints or HTTP `400`.
- **Dual-profile zero-cloud-leakage `WorkspaceCorpusManager` (`apps/psionic-code/src/chat/workspaceCorpusManager.ts`).** Bounded (`<= 64 KiB` / `<= 32k` tokens), SHA-256-deduplicated `read`/`grep`/`edit`/`write` excerpts and `git diff` hunks sync to `POST /v1/corpus/add` under session/worktree-scoped `psicode-<worktreeHash>-<sessionIdSlice>` IDs, remove cleanly via `POST /v1/corpus/remove` on `/clear`, worktree switch, and shutdown, back off exponentially on `409 corpus_load_in_progress`, and enforce `assertLocalPsionicEndpointUrl`, `isForbiddenCloudEndpointUrl`, and `isStrictLoopbackUrl` (never falling back to `/v1/workspace-context` on `404` for non-loopback URLs) across both `local-psionic` (v0.2) and `cloud` (v0.3) profiles.

Checks: `pnpm --dir apps/psionic-code exec vitest run --config vitest.local.config.ts tests/strict-tools-and-corpus.test.ts`, `pnpm --dir apps/psionic-code exec vitest run --config vitest.cloud.config.ts tests/strict-tools-and-corpus.test.ts`, `pnpm --dir apps/psionic-code verify:purity`, and `pnpm --dir apps/psionic-code verify:cloud`.

## Local Meta Muse Glimmer 1.5 (`local/muse-glimmer-1.5`) enforces 3-way single-slot Metal handoff, `#1` PQ4A default ordering, and constant-effort ATEM prefix caching (`#14847`)

- **3-port single-slot Metal/GPU handoff (`#14688`, `#14847`).** `ensureLocalPsionicServer` and `loadManagedLocalModel` stop any healthy sibling server across `[8093, 8095, 8096].filter(p => p !== spec.port)` before booting `local/pq4a` (`:8093`), `local/mistral-5-nano` (`:8095`), or `local/muse-glimmer-1.5` (`:8096`), and `resolveChatSelection` keeps `local/pq4a` ordered `#1` by default regardless of which sibling sidecar is warm.
- **Constant ATEM `reasoning_effort` across multi-round tool turns.** Because Muse Glimmer 1.5's ATEM `chat_template.jinja` renders `Reasoning strength: <N>.` inside `<|start|>system`, `turnLoop.ts` and `turnToolExecutor.ts` hold `effectiveEffort` constant across rounds (`auto -> "medium"`, `off -> "low"`) and replay `reasoning_content` verbatim so the target KV + SWA ring + DFlash-2 `B=16` prefix cache remains 100% intact across tool rounds.

Checks: `pnpm --dir apps/psionic-code exec vitest run --config vitest.local.config.ts tests/muse-glimmer-15.test.ts` and `pnpm --dir apps/psionic-code exec vitest run --config vitest.cloud.config.ts tests/muse-glimmer-15.test.ts`.
