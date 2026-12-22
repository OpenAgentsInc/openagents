# Changelog

All notable changes to **Psionic Code** (`psionic-code` / `@openagentsinc/psionic-code`) are documented in this file.

## [0.6.0-rc.12] - 2026-12-22

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Psionic Sidecar `v0.4.10` Compiled with Coax `0.54.2` (`18fa7f0288`):**
  - Bundles cold-verified `OpenAgentsInc/psionic` `v0.4.10` sidecars (`psionic-{qwen4,glimmer,nemochonk,inkling,decision}-serve`) compiled with self-hosted pure-C11 `#authority` `coax0 0.54.2` (`6cd98be39c`) across `darwin-arm64` and `linux-x64`, and updates lazy-fetched `qwen4-kernels-cuda.ptxb` SHA-256 pins.
- **Authenticated `HTTPS_PROXY` Spark L2 Sync, Cloud Budget Pre-Flight & Secret Egress Guardrails (`#15027`, `#15028`):**
  - Strips WHATWG-forbidden HTTP/2-only `TE: trailers` headers on HTTP/1.1 requests inside `network.ts` (`tonic-web-wasm-client` gRPC-Web calls), forces `ALPNProtocols: ["http/1.1"]`, awaits `secureConnect` before dispatching inner `https.request`, bounds concurrent proxy tunnels per authority, retries transient pre-TLS tunnel drops once, and distinguishes `proxy_blocked` (`WalletSdkError`) from upstream Spark sync errors across `wallet status --sync`, `wallet send`, and `earn refund --yes`.
  - Aligns `openagents/pq4a` cost estimation with live `/api/v1/models` pricing (`$0.027/$0.162` per 1M) and reserves reasoning output tokens in pre-flight checks so `--cloud -p "hi" --max-budget-usd 0.0001` refuses pre-flight with `0` model calls even in empty directories.
  - Enforces fail-closed local `secrets_or_pii` (`github_token` including `github_pat_`) blocking in `--cloud` mode before daemon fast-attach, `/models` discovery, or Cloud Decision calls, and never treats `provider === "openagents"` on loopback forwarders as a local Psionic endpoint.
- **`earn status` vs `earn scan` Parity & Imported Session Deduplication (`#15026`):**
  - Unifies `homeDir`, `traceSellerDir`, `DEFAULT_EARN_SCAN_LIMIT`, and limit-independent candidate discovery across `earn status` and `earn scan`, and deduplicates `earn import` copies against native sessions across canonical `session_id`, `trajectory_id`, and `stepsDigest`.

## [0.6.0-rc.11] - 2026-12-22

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Disable Background Spark SSP Leaf-Swap Auto-Optimization (`#15014` Root Fix):**
  - Updated `buildBitcoinOnlySparkConfig()` in `@openagentsinc/wallet` to set `leafOptimizationConfig.autoEnabled: false` (matching `tokenOptimizationConfig.autoEnabled: false`).
  - Short-lived CLI processes (`earn sell`, `wallet status --sync`, `earn refund --dry-run`) previously disconnected and exited 1–2s after Breez SDK Spark spawned a background `purpose = 'Swap'` leaf reservation in `storage.sql` (`brz_tree_reservations`), leaving freshly received leaves locked for `RESERVATION_TIMEOUT_MS` (5 minutes) and causing immediate `wallet send` / `earn refund` calls to fail with `Failed to select leaves after all retries`. On-demand leaf splitting inside `sendPayment` still runs synchronously whenever a payment needs smaller leaves.

## [0.6.0-rc.10] - 2026-12-22

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Spark Wallet Leaf Sync & Safe Pre-Broadcast Retry (`#15014`):**
  - Calls strict `sdk.syncWallet({})` before `prepareSendPayment` inside `@openagentsinc/wallet` `send()` so freshly received Spark L2 leaves are present in the local leaf tree before selection.
  - On pre-broadcast Spark leaf-selection errors (`Failed to select leaves after all retries` / `Tree service error`), waits 500 ms, re-syncs, re-prepares (preserving quote-pinning fee/total caps), and retries once without ever retrying ambiguous transport/broadcast errors.
- **Non-Interactive `earn sell` CLI & One-Shot `earn ask` Guidance (`#15015`):**
  - Added `psionic-code earn sell [--visibility private|public] [--attribution npub|anonymous|none] [--limit N] [--dry-run] [--yes] [--json]` so headless scripts and sovereign agents can scan eligible traces, scrub via Coax Wasm, quote with Sovereign Agent #4 (Dave), and settle over Spark L2 without an interactive TUI (defaults to preview/dry-run until `--yes` is passed).
  - Updated one-shot `psionic-code earn ask` to print a concrete `psionic-code earn sell --yes` command hint whenever Gemini Helium stages a pending quote instead of dead-ending on `"Reply yes"`.
- **Built-In `earn refund` CLI & Concierge Return-to-Dave Flow (`#15016`):**
  - Added `psionic-code earn refund [--amount N] [--dry-run] [--yes] [--json]` and `/earn` Concierge refund handling (`"return my test sats to Dave"` with explicit `yes`/`no` confirmation) that auto-discovers Dave's live Spark address from Nostr relays, previews a 0-fee Spark L2 quote without sending by default, executes on approval, and records auditable `kind: "refund"` receipts in `earn history` and `earn status` without inflating `totalEarnedSats`.

## [0.6.0-rc.9] - 2026-12-22

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Live Wallet Balance Sync, Proxy-Aware `wallet`/`earn` CLI & TUI Settlement Summaries (`#15013`):**
  - Enabled hardened proxy/TLS fetch (`initNet: true`) on both `psionic-code wallet` and `psionic-code earn` CLI subcommands so Breez Spark SDK traffic honors `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`/`NO_PROXY` and custom CA certificates.
  - Surfaced Breez Spark SDK `syncWallet({}).lastSyncError` as a real `WalletSdkError` (`breez_sync_failed`) instead of silently swallowing network/proxy sync errors and returning stale `connected: true, balanceSats: 0`; exposed `pendingReceiveSats` when inbound Spark transfers are still pending.
  - Added bounded retry backoff to `refreshMainPsionicWalletAfterSettlement()` so `state.json` and the TUI wallet badge pick up settled Spark sats immediately, synced initialized wallets during `psionic-code earn status` so its `Wallet:` line matches `wallet status --sync`, and fixed `summarizeEarnToolResult()` to read flat `totalPayoutSats`/`settledSats`/`sparkTransferId` fields so `/earn` TUI tool summaries report actual sats instead of `+₿ 0 sats`.
  - Guarded macOS Keychain lookup in `@openagentsinc/wallet` against `OA_WALLET_NO_KEYCHAIN`, `OA_TRACE_SELLER_NO_KEYCHAIN`, and isolated `HOME` directories without `~/Library/Keychains`.

## [0.6.0-rc.8] - 2026-12-22

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **End-to-End `/earn` Trace Scanning, Custom Import Dir Registration & Proxy-Aware Dave Relays (`#15012`):**
  - Native Psionic Code JSONL transcripts (`session_start`, `user_prompt`, `tool_call` grouped by `(turn, round)`, `assistant_turn`) now convert directly to canonical `ATIF-v2.0` during `earn scan` and `/earn`, and `collectSessionFiles()` sorts candidate files newest-first by `mtimeMs` before applying `maxFiles` so fresh coding sessions appear immediately with sat estimates without manual export/import.
  - `psionic-code earn import <file> --out <dir>` now persists custom output directories in `<traceSellerDir>/import-dirs.json` and registers them automatically for `earn scan` and `/earn`.
  - Added an RFC 6455 proxy-aware WebSocket client (`proxyWebSocket.ts`) honoring `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`/`NO_PROXY` (including `Proxy-Authorization: Basic` `CONNECT` tunneling) and custom CA certs across all Nostr relay discovery, NIP-44 v2 negotiation, and delivery calls, distinguishing proxy-blocked / relay-unreachable errors (e.g. HTTP `407`/`403`) from Dave-not-announcing diagnostics.
  - Added cross-platform `readExistingWalletSeedSync()` lookup in `@openagentsinc/wallet` for `/earn` negotiation and surfaced an explicit `walletBackupNotice` whenever a local Bitcoin Spark L2 wallet is auto-initialized.
- **Instant Frame-0 `/earn` Transition & Always-On Sovereign Agent #4 (`Dave`) Mainnet Spark L2 (`c263083fd2`, `01520f55ed`):**
  - Switching into `/earn` now transitions synchronously on frame 0 (`computeEarnLocalOverviewFastSync` ~1.7 ms vs. 1–3 s previously) while refreshing disk trace scans and Gemini Helium greeting asynchronously with a 5-minute `earnScanCache` TTL.
  - Sovereign Agent #4 (`Dave`) now runs 24/7 with real mainnet Bitcoin Spark L2 settlement, 30s relay reconnect supervision, and live multi-relay subscription re-attachment.

## [0.6.0-rc.7] - 2026-12-22

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Live `releases.openagents.com` CDN Manifest & Complete Text `whoami` (`#15011`):**
  - Provisioned `https://releases.openagents.com/psionic-code/latest.json` (and versioned `v<version>/` gzipped binary artifacts) via Cloud CDN (`oa-cli-releases-backend` → `gs://openagentsgemini-cli-releases/psionic-code/`) and automated Phase-6 release-manifest uploads in `publish-npm.ts` so `psionic-code update --check` and self-updates work reliably direct and through authenticated `HTTPS_PROXY` environments.
  - Unified `formatOpenAgentsWhoamiLines()` across `whoami`, `cloud whoami`, `cloud status`, and TUI `/whoami` to display `Origin`, `Account`, `Name` (`label`), `ID`, `GitHub`, `Role` (`admin`), and `Credits` (`$USD`), and hardened `fetchOpenAgentsWhoami()` against nullable `/api/auth/me` fields, `401` token expiry (auto-refresh retry), and stale loopback `auth.origin` overrides.
- **Modular Models & Zealot Infrastructure (`#15008`, `#15009`):**
  - Ships modular span bridge, `ModuleStackPin`, `psi module` CLI, `<20s` `StackQuarantineGate`, LOCO 10,000-bps Shapley attribution, and Tear model gate.

## [0.6.0-rc.6] - 2026-12-21

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Round-4 CLI, Doctor & Gym Eval Hardening (`#15006`):**
  - `psionic-code doctor` now validates `hooks` entries in settings files (`validateHooksInSettingsJson`) and warns with the exact file path, event name, and valid format hint when entries are missing the nested `hooks` array or `type` field instead of reporting "Settings valid".
  - Headless `--permission-prompt-tool` now bypasses daemon fast-attach and fails fast with exit `2` (`stopReason: "invalid_permission_prompt_tool"`) before any model turn when no connected MCP tool matches.
  - Clamps Psionic Gym paired 95% Wald confidence intervals in `waldCi.ts` strictly within `[-1, 1]` so full Reach lift (`0% -> 100%`) reports `[0.351185, 1]` (`[35.1%, 100.0%]`) rather than `> 100%`.
- **Zealot `SO-09` Counterfactual Policy Replay (`#14998` / `ZL-00`):**
  - Ships `SO-09` `DecisionReplayFrame`, `buildZealotPolicyManifest` across all 13 System One gates, and `psionic-code replay-policy --zealot` with the `DEAD-TB-009` effort-bloat tripwire.

## [0.6.0-rc.5] - 2026-12-21

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Lean Base npm Installs (~545 MB → 227 MB on `linux-x64`) & Lazy CUDA Kernel Delivery (`#14990`):**
  - Excludes CUDA `.ptxb` kernel blobs (~331 MiB combined) from base `@openagentsinc/psionic-code-{linux-x64,linux-arm64,win32-x64}` packages so Cloud-only / headless / CI installs never download unused GPU kernels; fetches SHA-256-verified kernels on demand during `setup`, `models install <pack>`, `/models`, or first local CUDA boot.
- **Authenticated Proxy & Cloud Endpoint Hygiene (`#14986`, `#14988`, `#15005`):**
  - Honors `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` (including `Proxy-Authorization: Basic` CONNECT tunneling and `PSIONIC_CA_CERT`) across `login`, `whoami`, Cloud turns, and `update --check` / binary self-update; skips local `/server_info`/`/props`/`/health`/`/` probing on Cloud and remote endpoints; caches per-origin capability detection; displays canonical `https://openagents.com` in `login`/`whoami` even when using a loopback override.
- **Headless Core, Tool Encoding, Permissions, Budget & Goal Loop (`#14987`, `#14992`, `#14993`, `#14995`, `#14997`):**
  - Guards missing `parameters.required`/`properties` in `validateToolParameters`; legalizes replayed `tool_calls[].function.arguments` and normalizes wire tool schemas with actionable HTTP 400 diagnostics naming suspect tools and `--bare`/`--strict-mcp-config`.
  - Honors case-insensitive `--allowedTools` and colon command-prefix patterns (`Bash(node:*)`) in headless `acceptEdits` mode without decision-server fail-closed override, surfaces exact flag/setting hints on denial, and enforces `--max-budget-usd` pre-flight (0 calls) and mid-stream with structured `budget` JSON state.
  - Fixes headless `--goal` verification loop: permits safe `node <test>` scripts in `verifyBashClassifier`, guarantees specific verifier rejection diagnostics in agent feedback / `stream-json` / text stderr, enforces `--goal-budget` mid-turn with `stopReason: "goal_budget"`, reports accurate multi-round `turns`/`usage`, and preserves `partialProgress` on mid-goal abort.
- **ACP Cloud Model Discovery & CLI Surface Polish (`#14989`, `#14994`, `#15002`, `#15004`, `#15005`):**
  - Discovers OpenAgents Cloud models by default in ACP `session/new` / `session/options` with live `session/set_config_option` model switching and actionable unreachable-endpoint errors.
  - Enriches subcommand `--help` (`models`, `cloud`, `wallet`, `earn`, `setup`, `login`, `completion`, `plugin validate/inspect`), generates shell completions from the single `--help` source of truth, makes idle `daemon status`/`ps` exit `0`, warns on rejected `OPENAGENTS_API_ORIGIN`, adds local exit-2 did-you-mean detection for near-miss subcommand typos without a 3s piped-stdin stall, resolves installed/quarantined/blocked plugins in `plugin inspect` & `plugin validate`, honors `PSIONIC_CONFIG_DIR` across `mcp add/list/get/remove`, surfaces headless `--worktree` cleanup/merge commands + `--worktree-cleanup`, and masks provider API keys to `<= 4` chars.

## [0.6.0-rc.4] - 2026-12-21

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Standard Markdown Chat Transcript & Live Composer for `/earn` (`EarnTranscriptController`):**
  - Replaces the legacy boxed `earnModal.ts` overlay (`wrapPlainTextLines` plain-text rendering, 12-line top clipping, blurred composer, fake `[i]` vim input prompt, and contradictory auto-start spinner state) with a first-class scrollable chat transcript view (`src/tui/earnTranscriptView.ts` on `earnScrollBox` + `SubagentViewController` + `createPsionicMarkdownRenderable` + `createPsionicThinkingBlock` + `PSIONIC_GLYPHS.pointer` user prompt bars + `●`/`⎿` tool rows).
  - Keeps Psionic Code's real bottom `TextareaRenderable` composer focused and active throughout `/earn`, drives the native `chrome` spinner (`esc to interrupt` while streaming, `Esc` to return to the untouched coding transcript when idle), preserves Earn chat history across view switches without re-firing the greeting, and eliminates status wall-of-text spam on `/earn`.
  - Stages Dave Spark L2 quotes as clean Markdown blockquote Offer Cards with out-of-band human `yes` / `no` composer confirmation (`EarnApprovalTokenVault`), unifies `DEFAULT_EARN_SCAN_LIMIT = 30` across `hydrateFooterBadge` and `computeEarnLocalOverview` so the `⚡ /earn` footer pill and Earn header always report identical satoshi totals, eliminates duplicate `ATIF-v2.0` file reads/parses during session scanning, and adds singleflight TTL scan caching so `/earn` opens without redundant disk stalls.

## [0.6.0-rc.3] - 2026-12-21

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Live E2E Earn Mode Fixes (`earn ask`, Bun NIP-44 v2 & Token Scrubbing Parity):**
  - Preserves Gemini `extra_content.google.thought_signature` across multi-turn OpenAI-compat SSE tool calls in `EarnConciergeSession`, eliminating HTTP 400 `missing a thought_signature` errors on live `google/gemini-helium` `earn ask` and `/earn` Chat turns.
  - Replaces Node-only `crypto.createECDH("secp256k1")` and `crypto.createCipheriv("chacha20")` in `@openagentsinc/trace-seller` (`daveNostrClient.ts`) with pure-TS `deriveSecp256k1SharedX` (`nip-schnorr.ts`) and `chacha20Xor` (`e2ee-v3-primitives.ts`) so NIP-44 v2 negotiation and trace delivery work natively inside compiled Bun binaries.
  - Aligns `preparer.ts` redaction rules with all `atif-traces.ts` token families (`oa_at_`, `oa_rt_`, `oa_agent_`, `oa_sk_`, `oak_`, `smct_`, `glpat-`, `AIza`), includes `sourceHarness` + `expiresInDays` in `earn_scan_traces`, avoids Claude Code subagent `trajectoryId` fan-out, skips individually blocked traces instead of aborting an entire `[s]` quick-scan batch, and wires `settlementRail` + `syncFromSettlementRail()` in `startDaveDaemonHost`.

## [0.6.0-rc.2] - 2026-12-21

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Universal Foreign-Agent → `ATIF-v2.0` Converters, Fail-Soft Discovery & `earn import` (`2ab0eb9e27`, `#14980`):**
  - Adds canonical foreign conversation adapters for ChatGPT DAG `conversations.json` (with multi-conversation export splitting), Claude.ai/Claude Desktop JSON, Hermes JSONL, Grok Build `updates.jsonl`, Gemini CLI JSON, Cursor transcripts, and Cline history alongside native Claude Code, Codex, OpenCode, and OpenAgents Coder scanners.
  - Adds fail-soft discovery, Claude Code 30-day `expiresInDays` countdown tags (`[reaps in Nd]`), `onlyEligibleUnsold` filtering so `earn traces --limit N` returns `N` eligible traces, and `psionic-code earn import <file-or-dir>`.
- **TUI Initial-Boot `⚡ /earn` & `₿ Wallet` Footer Pills (`003b1632c9`, `#14981`):**
  - Derives `bareModelMode` from `getActivePluginSnapshot().bareModelMode` instead of `getTools().length === 0` so the clickable `⚡ /earn (+~N sats)` and `₿ <amount> sats` footer pills render immediately on boot.
- **Unified `/earn` History & `earn status` Settlement Ledger (`9381da7fde`, `#14982`):**
  - Reconciles `earn.json` receipts with `trace-seller` settlement entries via `mergeEarnAndTraceSellerReceipts` so `earn status`, `earn history`, and `/earn` History always reflect real settled sats.
- **Multi-Relay Sovereign Agent #4 (`Dave`) Daemon Host & Runbook (`a9b2ac09dd`, `#14984`) & Production Cloud Gemini Helium Concierge (`openagents.com@7ac08a6`, `#14983`):**
  - Ships `oa-sovereign dave-daemon` with multi-relay `MultiRelayPool`, `/healthz`, `DavePolicyLedger` stats, and `docs/sovereign-agents/dave-daemon-runbook.md`, paired with the live `$0.00` production `google/gemini-helium` Earn Concierge endpoint.

## [0.6.0-rc.1] - 2026-12-21

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Default-On Toggleable Earn Mode (`psionic/oa-earn`, `/earn`, `psi earn` & Free Cloud Gemini Helium Concierge, `#14977`–`#14979`):**
  - Ships bundled Zero-Core plugin `psionic/oa-earn` (`defaultEnabled: true`, `0` coding-turn tokens, `0` bytes in `local-psionic` `v0.2` purity builds and Bare Model Mode) with atomic `0600` `~/.openagents/psionic-code/earn.json` persistence and clickable `⚡ /earn` footer rail pill.
  - Adds isolated `$0.00` Cloud Google Gemini Helium (`google/gemini-helium`) `EarnConciergeSession` strictly routed through `https://openagents.com/api/v1/chat/completions` (`X-OpenAgents-Surface: earn-concierge`, `8` scoped `earn_*` tools, `0` coding context/KV-cache mutation, `_DO_NOT_SELL: true` recursion guard) and hardens `apps/web` `InferenceRoutes` (`400` fail-closed surface validation, `60/hr` & `200/day` rate limits, `$250/day` UTC sponsorship cap, `0 usd_micros` user debit).
  - Guides developers end-to-end to sell **Agent Traces (`ATIF-v2.0`)** today (`#authority` Coax Wasm `secret-scrub` + `scanAtifForSecrets`, Sovereign Agent #4 **Dave** `NIP-44 v2` negotiation, single-use `EarnApprovalTokenVault` human `[y]` Offer Card confirmation signing `kind:31920`, and `0`-fee Breez Spark L2 sats payout into `/wallet`) while previewing & pre-configuring **Spare Compute**, **GitHub Issues**, **Bug Reports**, and **Psionic Optimization**.
  - Adds the 3-tab OpenTUI `EarnModal` (`Chat (Helium · $0)`, `5 Lanes`, `History`), `/earn [on|off|status|lanes|traces|history|<question>]` slash commands, and `psionic-code earn <status|on|off|scan|history|ask> [--json]` CLI.

## [0.5.2-rc.1] - 2026-12-21

### Release Candidate (`rc` — `latest` remains `0.5.1` GA)
- **Pre-Header SSE Reconnect Watchdog & HTTP/2 Transport Safety (`4a6cab2d31`, `0896db454f`):**
  - Adds an effort-scaled pre-header abort and in-place reconnect watchdog (`10s` on `low`/`off`, `25s` on `medium`/`high`/`xhigh`) before `idleTimeoutMs` (`65s`) so dead or stalled upstream sockets reconnect cleanly without waiting `65s` or injecting `[Stream Interruption Recovery]` nudges, while preserving HTTP/2-compliant headers against Google Front End.
- **Zero-Core Bare Model TUI Polish & Host Scope Parity (`5262516e9b`, `23d2eb44e1`, `4a6cab2d31`, `0896db454f`, `#14974`):**
  - Wires `getTools()`, `reloadPlugins()`, `isPluginEnabled()`, and `getLastTurnCapabilityProvenance()` through `TuiClientSession` so Bare Model Mode displays `bare model · ctrl+x p` in the footer, switches the composer placeholder to `Ask anything or /plugins`, and hides/skips the `psionic/oa-sovereign` wallet badge and Breez Spark live sync when disabled.
  - Bypasses `prepareSystemOnePreTurn` and `attachConcurrentTurnMonitor` when `psionic/core-system-one` is disabled, disables `admin`/`profile` host-ledger rules in `disableAllPlugins()` while preserving `openagents/*` first-party trust, and wires `DesktopCloudAndDelegatesLayer` to `trust-ledger.json` and `OA_BARE_MODEL`.

## [0.5.1] - 2026-12-21

### General Availability (`latest`)
- **Muse Glimmer 1.5 Full Stack (`P2` `fractional_q4` `W4A8`, `P3` `BF16` Parity Gate & `PG15A` Surgical LoRA, `psionic-sidecar v0.4.9`, `#14846`–`#14850`):**
  - Bundles `OpenAgentsInc/psionic` `v0.4.9` sidecars & kernels across `darwin-arm64` and `linux-x64`, delivering `197.6 tok/s` P50 coding decode on CUDA `fractional_q4` `W4A8` (`+72.5%`), `164.0 tok/s` on Blackwell `NVFP4`, and `141.1–155.2 tok/s` on Apple M5 Max Metal 4 (`DFlash-2 B=16`, `44.6K tok/s` prewarmed Turn-1 TTFT, `21 ms` warm CUDA TTFT).
  - Wires `PG15A` rank-surgical LoRA companion (`L14..L38`, `-50%` security/RE/fuzzing false refusals, `100%` malicious-harm refusal, `50.0%` Terminal-Bench `tb2_anchor6_fast`), `fractional_q4` safetensors auto-discovery, and `16,384` default output token budget for local Muse Glimmer 1.5.
- **Coax Fast Plane, Toggleable Zero-Core Plugins & Unified `SessionHost` Daemon (`TC-04`, `TC-05`, `ZC-01`–`ZC-08`, `#14966`, `#14967`):**
  - Ships `PsionicWire v2` Coax fast-plane cutover, `#authority` Coax Wasm leaf kernels (GGUF v3 preflight, percent-encoded secret scrubbing, fuzzy ranking), toggleable first-party plugins (`oa-files`, `oa-shell`, `oa-search`, `oa-docs`, `oa-notebooks`, `oa-image-gen`, `oa-scheduler`, `oa-containers`, `oa-sovereign`, `oa-trace-seller`) with bare-model escape hatches, and unified `127.0.0.1` `SessionHost` daemon with `/mcp` & `--serve` Web UI.

## [0.5.0] - 2026-12-20

### General Availability (`latest`)
- **Promotes Psionic Code `v0.5.0` to npm `latest` Across All 5 Platforms (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`):**
  - Consolidates `v0.5.0-rc.1` through `v0.5.0-rc.5` into General Availability on `npx psionic-code@latest` / `npm i -g psionic-code`.
- **Self-Custodial Bitcoin / Lightning / Spark L2 Wallet (`@openagentsinc/wallet`, `/wallet` 5-Tab Modal, `psionic-code wallet` CLI & Policy-Gated Agent Tools, `#14937`–`#14940`):**
  - Ships built-in self-custodial Bitcoin wallet powered by `@breeztech/breez-sdk-spark@0.32.0` (`#capabilities/wallet` + `__PSIONIC_FEATURE_WALLET__`, keeping `0` wallet bytes in `local-psionic` purity builds).
  - Adds the 5-tab `/wallet` TUI modal (`Overview`, `Receive`, `Send / Withdraw`, `History`, `Agent Policy`) with live clickable under-rail `₿ <amount> sats` pill, pure zero-dependency terminal Unicode half-block QR codes (`[q]` toggle and `psionic-code wallet receive --qr`), unclaimed deposit diagnostics, destination auto-detection with `quote_exceeded` fee-spike guards, 24-hour rolling `SpendPolicy` headroom bar, and shared BIP-39 Nostr identity (`npub`).
  - Hardens custody via `/usr/bin/security -i` stdin macOS Keychain writes, AES-256-GCM fallback encryption, mnemonic error scrubbing, `Semaphore(1)` serialized sends, authenticated Daemon↔TUI HTTP+SSE wallet proxy (`/api/wallet/{status,action,events}`), compiled-binary `bin/breez-sdk-spark/` staging across all 5 npm targets, and `psionic-code wallet <status|create|import|receive|send|history|deposits|policy>` CLI subcommands.
- **Plugin Platform vNext (`PLG-01`–`PLG-06`, `#14928`–`#14934`) & Auto-Loaded v2 Plugin MCP Servers:**
  - Ships 4-tier `openagents-plugin.json` v2 with foreign ingestion/quarantine, 5-tier policy clamp + `plugin-shim:` broker, hardened 256 MiB out-of-thread `ModWorker` with SAB hang blame & batch hooks, Snapshot A KV-safe shortlist + provenance pills + 4-surface MCP Apps, Psionic Gym `validate|test|eval` + `/plugin-studio`, ATIF trace distillation + conservation-checked x402/NIP-MKT royalties, and automatic startup registration of admitted v2 plugin MCP servers into `McpManager`.
- **OpenAgents Cloud Control-Plane API & Blackwell NVFP4 + M5 Metal 4 Glimmer Serving (`#14848`, `#14942`, `#14943`):**
  - Adds OpenAgents Cloud Control-Plane API client, `psi cloud` CLI, and `openagents_cloud` tool, alongside Blackwell NVFP4 + DFlash-2 Cloud TEE serving (`Muse Glimmer 1.5`) and Apple M5 Metal 4 TensorOps/FA2 local acceleration.
- **Runtime, Compaction, Security & TUI Polish (`Arc 05`–`Arc 08`, `#14953`):**
  - Ships Turn-0 wire prefix freeze & `/resume` transcript prefix replay, daemon `.jsonl` session transcript persistence (`#14941`), async speculative/idle compaction with ranked two-phase memory recall, Bun bytecode + POSIX exec launcher with binary TOFU & chunk SCC gate, 12-layer paste sanitizer, string-only MCP bridge, secret-input share guard, virtualized Myers diffs, composer attachment & pill parity, inline `Agent(...)` card tool counts, real daemon footer `ctx %`, and local cross-model subagent delegation guard.

## [0.5.0-rc.5] - 2026-12-20

### Release Candidate (`rc` — `latest` remains `0.4.2` GA)
- **Full Self-Custodial Wallet TUI Parity & `psionic-code wallet` CLI (`walletModal.ts`, `walletQr.ts`, `walletCli.ts`, `modalDispatcher.ts`, `#capabilities/wallet`):**
  - Added pure zero-dependency ISO/IEC 18004 terminal Unicode half-block QR rendering (`[q]` toggle) in `/wallet` Receive and `psionic-code wallet receive --qr`.
  - Wired live `listUnclaimedDeposits()` into `/wallet` Overview with per-deposit `txid:vout` & `claimError` diagnostics, BTC equivalent balance display, `[n]` copy `npub`, numbered 3×4 backup seed grid, and explicit `[f]` overwrite confirmation guard on `wallet_already_exists`.
  - Added live destination kind auto-detection (`classifyWalletDestination`) and `quote_exceeded` fee-spike guard alerts in `/wallet` Send, `[f]` direction/status filtering + expandable detail + `[y]` reference copy in `/wallet` History, and a 24h spend headroom bar in `/wallet` Agent Policy.
  - Added `psionic-code wallet <status|create|import|receive|send|history|deposits|policy>` CLI subcommand gated strictly behind `#capabilities/wallet` + `__PSIONIC_FEATURE_WALLET__` (preserving `0` wallet bytes in `local-psionic` / `< 0.5.0` builds).

## [0.5.0-rc.4] - 2026-12-20

### Release Candidate (`rc` — `latest` remains `0.4.2` GA)
- **Turn-0 Wire Prefix Freeze, Resume Transcript Replay & Warm MicroCompact Guard (`3db2891a1b`):**
  - Freezes Turn-0 wire prefixes across turns, replays the canonical transcript prefix cleanly on `/resume`, and disarms warm `microCompact` read elision to preserve KV-cache continuity.
- **12-Layer Paste Sanitizer, String-Only MCP Bridge, Secret-Input Guard & Virtualized Myers Diffs (`91cf3cebab`):**
  - Ships the 12-layer paste sanitizer across TUI/UI surfaces, string-only MCP bridge hardening, secret-input share guard, and virtualized Myers diff rendering.
- **Hardened ModWorker 256 MiB / Batch Hooks, `bashTool` Shims & Plugin Signatures (`0d39987d3a`):**
  - Hardens out-of-thread `ModWorker` memory limits (`256 MiB`) and batch hooks, strengthens `bashTool` shims, and enforces plugin signature verification.
- **RC4 Release-Gate Fixes (`bashTool.ts`, `TaskRuntimeService.ts`, `compaction.ts`):**
  - Unseals `0o500` session `shims/` directories when backgrounded or promoted bash tasks exit so session directories clean up without `ENOTEMPTY` / `EACCES`.
  - Restores missing post-compaction `<invoked_skills>` entries even when an earlier `<context-delta>` already included a subset of invoked skills.

## [0.5.0-rc.3] - 2026-12-20

### Release Candidate (`rc` — `latest` remains `0.4.2` GA)
- **Auto-Load Admitted v2 Plugin MCP Servers into `McpManager` (`8a669849c7`):**
  - Automatically registers admitted v2 plugin MCP servers (`openagents-plugin.json`) into `McpManager` at session startup and plugin reload so installed plugin MCP tools are live without manual `.mcp.json` wiring.

## [0.5.0-rc.2] - 2026-12-20

### Release Candidate (`rc` — `latest` remains `0.4.2` GA)
- **Local Subagent Model Guard & Active-Model Inheritance (`subagent.ts`, `delegates.live.ts`, `delegationPolicy.ts`, `delegationRouter.ts`, `delegationCommands.ts`, `session.ts`, `desktopPluginRuntime.ts`):**
  - Disallowed a local model from delegating subagents to a different local model (since users normally keep one local model loaded in memory), replaced hardcoded `local/pq4a` delegation defaults/fallbacks with `"inherit"`, and refreshed live `psionic-local` prompt availability from the active endpoint so sessions on `local/muse-glimmer-1.5` or `local/mistral-5-nano` never advertise or target `local/pq4a`.
- **Inline `Agent(...)` Card Tool Counts, Daemon Footer `ctx %`, Interactive TUI Prompt & `.trash` Skill Filtering (`agentAndTaskRenderers.ts`, `turnLoop.ts`, `clientSession.ts`, `sessionDriver.ts`, `tuiConnection.ts`, `skills/discovery.ts`):**
  - Derived inline `Agent(...)` card tool uses, tokens, duration, model, and live activity from `progressDetail`, `preview`, and `<subagent_result>` so cards never stay stuck at `0 tool uses`.
  - Emitted `usage.contextTokens` on `Done` and tracked `lastObservedContextTokens` in `clientSession` so daemon-backed TUI footers display real `ctx %` instead of `ctx 0%`.
  - Passed `headless: false` on interactive TUI `CreateSessionRequest` so daemon-backed TUI sessions use the interactive terminal coding assistant prompt instead of `"headless CLI mode"`.
  - Excluded `.trash`, `.Trash`, `.cache`, `.tmp`, and `__pycache__` during skill discovery and watching.
- **Plugin Platform vNext (`PLG-01`–`PLG-06`, `#14928`–`#14934`), M5 Metal 4 Glimmer Bump & Wallet Custody Scrub (`#14938`):**
  - Ships 4-tier `openagents-plugin.json` v2 + foreign ingestion/quarantine, 5-tier policy clamp + `plugin-shim:` broker, out-of-thread `modWorker` with SAB hang blame, Snapshot A KV-safe shortlist + provenance pills + MCP Apps, Psionic Gym `validate|test|eval` + `/plugin-studio`, ATIF trace distillation + x402/NIP-MKT royalties, M5 Metal 4 TensorOps/FA2 Glimmer sidecar preference, and BIP-39 mnemonic redaction in `WalletCustodyError`.

## [0.5.0-rc.1] - 2026-12-20

### Release Candidate (`rc` — `latest` remains `0.4.2` GA)
- **Self-Custodial Bitcoin / Lightning / Spark Wallet Enabled via `0.5+` `#capabilities/wallet` Gate (`@openagentsinc/wallet`, `apps/psionic-code`, `#14937`–`#14940`):**
  - Upgraded to `@breeztech/breez-sdk-spark@0.32.0` with strict real SDK TypeScript types, fixing `prepareSendPayment` (`PaymentRequest` union), `prepareLnurlPay` (`bigint` amount), `claimDeposit` (`maxFee: { onchain }` + `ClaimDepositOutcome`), `Bolt11InvoiceDescription`, `SdkError.kind` mapping, Bitcoin-only config sanitization, `node:sqlite` `pragma()` queries, and `tokio_with_wasm` clean exit timer hygiene.
  - Hardened custody with `/usr/bin/security -i` stdin macOS Keychain writes (zero argv secret leakage), AES-256-GCM encrypted `seed-v1.enc` fallback + `com.openagents.app.spark`/`seed-v1` Trace Seller migration, `importMnemonic` validation-first & `spark-<network>` storage rotation, universal BIP-39 mnemonic error redaction, 128/256-bit `entropyToMnemonic`/`mnemonicToEntropy`, and full `packages/trace-seller` deduplication onto `@openagentsinc/wallet`.
  - Hardened `SpendPolicy` to include `feeSats` in all caps & 24h rolling ledger, serialized `send()` via Effect `Semaphore(1)`, reserved `WalletOutcomeUnknownError` spends by `idempotencyKey`, pinned `maxApprovedTotalSats`/`maxApprovedFeeSats` across `wallet_send` and `/wallet`, and added Tear MBT + DST suites (`wallet.tear.ts`, `wallet.dst.test.ts`).
  - Added authenticated Daemon↔TUI HTTP+SSE wallet proxy (`/api/wallet/{status,action,events}`) + `state.json` disk watcher so daemon-attached TUI sessions never split-brain SQLite and live-sync the clickable under-rail `₿ <amount> sats` badge; fixed `/wallet` modal uninitialized label, bracketed paste, `[s]` on-chain confirmation speed selector + 3-tier fee quote display, and compiled-binary `bin/breez-sdk-spark/` WASM/SQLite staging across all 5 npm targets (while keeping `< 0.5.0` and `local-psionic` purity gates strictly enforced).
- **Daemon Session `.jsonl` Transcript Persistence (`sessionDriver.ts`, `#14941`):**
  - Wired `SessionTranscriptWriter` and `listPersistedSessions` into `makeChatSessionDriver` so daemon-backed TUI sessions persist `.jsonl` transcripts under `~/.openagents/psionic-code/sessions/`, populate `transcriptHeadUuid`, and index into `.session-catalog.sqlite` / `/resume`.

## [0.4.2] - 2026-12-20

### General Availability (`latest`)
- **Promotes Psionic Code `v0.4.2` to npm `latest` Across All 5 Platforms (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`):**
  - Ships `Muse Glimmer 1.5` (`local/muse-glimmer-1.5`, `OpenAgentsInc/psionic` `v0.4.8`) alongside `PQ4A` (`local/pq4a`) and `Mistral 5 Nano` (`local/mistral-5-nano`) with `>100 tok/s` Apple M5 Metal 4 & NVIDIA CUDA speculative decode, plus all `#14936` TUI paste & subagent stability fixes.
- **Single-Line In-Place Status Updates & Zero UI Notice Spam (`chatApp.ts`, `transcriptController.ts`, `sessionStore.ts`, `provider.ts`, `localPsionic.ts`):**
  - Routes all live engine, warmup, compaction, TTSR, monitor, and non-error `/health_generate` status notices strictly to the single in-place bottom spinner line, deduplicates consecutive turn notice parts into a single in-place line (`1` node updated in-place, `0` stacked transcript lines), and streams live `1s` warmup & prompt-reading progress.
- **Strict `0.5+` Feature Gate for Spark Bitcoin Wallet (`#capabilities/wallet`, `features.ts`, `build-npm.ts`, `verify-cloud-bundle.ts`):**
  - Isolated `@openagentsinc/wallet`, `/wallet` modal, `wallet_*` tools, and under-rail sats badge behind `#capabilities/wallet` + `__PSIONIC_FEATURE_WALLET__` (`>= 0.5.0` only), mechanically verifying `0` wallet/Breez bytes and `0` `/wallet` commands in `v0.4.2` (superseding `0.4.1`).

## [0.4.1] - 2026-12-20

### Added & Fixed
- **Composer Bracketed Paste Focus Recovery & Focus Self-Healing (`composerController.ts`, `chatApp.ts`, `#14936`):**
  - Added a renderer-level fallback bracketed-paste handler (`onFallbackRendererPaste`) so pasting text/images/paths into the TUI composer always succeeds even if the textarea lost focus (e.g. after scrolling, clicking transcript rows, or terminal resize), while strictly preserving modal paste isolation when any modal or picker is open.
  - Restored composer focus automatically on transcript scroll/click (when no selection is being dragged) and on terminal focus-in events.
- **Subagent Stall Detection, Watchdog Deadlines & Cancellation Controls (`subagent.ts`, `sessionDriver.ts`, `clientSession.ts`, `layout.ts`, `subagentView.ts`, `sessionView.ts`, `#14936`):**
  - Added per-round streaming idle watchdog (`5m`) and total wall-clock deadline (`15m`) with `AbortSignal` propagation into provider streaming, tracked `lastActivityAtMs` on running subagents, surfaced `stalled · idle Xm` badges in the Agents rail after `120s` of inactivity with clickable stop controls, and always displayed the `Ctrl+X stop` hint in the active subagent view banner.
  - Added `Shift+Up/Down/Left/Right` agent view cycling alongside `Alt+arrows` so macOS Option/Terminal.app users can navigate subagent views reliably.
- **TUI Footer Hints & Markdown LaTeX Rendering (`chromeHelpers.ts`, `renderers/latex/markdown.ts`, `#14936`):**
  - Removed non-existent `Shift+Tab` / `Ctrl+B` footer shortcut hints and rendered LaTeX `\neq` / `\ne` as Unicode `≠` in markdown output.

## [0.4.1-rc.2] - 2026-12-20

### Fixed & Changed (`rc`)
- **Unlimited Round & Continuation Ceilings by Default + Full CLI / Env / `settings.json` Configurability (`stallWatchdog.ts`, `sessionTypes.ts`, `settingsCascade.ts`, `commands.ts`, `packages/agent`):**
  - Changed `DEFAULT_LEVEL3_MAX_UNSTEERED_ROUNDS` (`60` → `Infinity`), `DEFAULT_MAX_ENGINE_ROUNDS` (`64` → `Infinity`), `DEFAULT_MAX_GOAL_CONTINUATIONS` (`16` → `Infinity`), and subagent/`clientSession` continuation defaults to `Number.POSITIVE_INFINITY` so active multi-file turns, subagents, `/goal`, `/rsi`, and `/persistent` runs never pause prematurely on arbitrary round ceilings.
  - Reset `StallWatchdog` `midTurnCompactions` and Level 1 reason cooldowns whenever a genuine file mutation (`edit`, `write`, mutating `bash`) occurs, and added `--max-rounds <N|infinite|0>`, `--max-continuations <N|infinite|0>`, `PSIONIC_MAX_TOOL_ROUNDS`, `PSIONIC_MAX_UNSTEERED_ROUNDS`, `PSIONIC_MAX_CONTINUATIONS`, `PSIONIC_STALL_WATCHDOG`, `PSIONIC_STALL_WATCHDOG_PAUSE`, and `settings.json` (`maxToolRounds`, `stallWatchdog.{enabled,pauseOnStall,maxUnsteeredRounds}`) overrides.
- **Live Turn-1 Warmup & Prompt-Reading Status UX (`provider.ts`, `localPsionic.ts`, `chatApp.ts`):**
  - Deduplicated in-flight local system-prompt prewarms (`45s` cold budget on `Muse Glimmer 1.5`), surfaced live `1s` warmup progress (`Warming Muse Glimmer 1.5 system prompt · XX% (13.9k tokens)`) in both the idle TUI spinner and pre-header Turn-1 wait, replaced `Prefilling prompt · X / X tok (99%)` with plain-English prompt-reading stages (`Loading prompt · 15.0k tokens…` → `Reading prompt · 27%` → immediate `Thinking…`), staged cold-boot sidecar status messages, and silenced healthy/busy `/health_generate` (`heartbeat unstuck`) transcript noise.
- **Engine Verification Receipts, Symlink Taint & Connector Docs (`packages/agent`, `apps/psionic-code`):**
  - Hardened PBD Round-2 verification receipts, dangling symlink taint propagation, and built-in vs custom MCP catalog guidance.

## [0.2.2] - 2026-12-18

### Added, Fixed & General Availability (`latest`)
- **Promotes Psionic Code `v0.2.2` to npm `latest` Across All 5 Platforms (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`):**
  - Ships `PQ4A 1217` (`local/pq4a`) as the `#1` default local model alongside selectable `Mistral 5 Nano` (`local/mistral-5-nano`, `NemoChonk-Nano-95B-A7B-Preview`) in `/model` and `/models` with bundled native Metal 4 (`>130 tok/s`) and Linux x64 CUDA + DDR5 AVX-VNNI (`~55–61 tok/s`) sidecars & kernels.
- **Linux CUDA `:8095` ↔ `:8093` VRAM Reclaim Synchronization & `/doctor` Port Coverage (`localPsionic.ts`, `doctorCli.ts`):**
  - Fixed a Linux `nvidia.ko` GPU memory teardown race when switching `/model` between `Mistral 5 Nano` (`:8095`, `14.4 GiB` VRAM) and `PQ4A` (`:8093`): `stopExistingPsionicOnPort` now pokes `/health` after `SIGTERM` to wake `accept()` (`SA_RESTART`), ignores zombie `/proc/<pid>/stat` states, waits for full PID exit + kernel page-table unmapping after `SIGKILL` escalation, and `ensureLocalPsionicServer` retries transient `insufficient GPU VRAM` / `CUDA_ERROR_OUT_OF_MEMORY` races without downgrading out of `DFlash2` optimal mode.
  - Added `127.0.0.1:8095` (`psionic-nemochonk`, `expectedBinaryName: "psionic-nemochonk-serve"`) to `LOCAL_PSIONIC_SERVING_PORTS` in `/doctor`, demoted unloaded sibling models (`live` → `local-installed`) in `resolveChatSelection` + `chatApp.ts` so `/model` auto-boots `:8095`/`:8093` whenever a sibling server was displaced at startup, and updated sibling-unload spinner copy to report `"GPU memory"` on Linux/Windows (`"Metal slot"` on macOS).

## [0.2.2-rc.2] - 2026-12-18

### Fixed & Changed
- **Selectable `Mistral 5 Nano` (`local/mistral-5-nano`) in `/model` While Keeping `PQ4A` Default (`features.ts`, `provider.ts`, `commandRegistry.ts`, `modalDispatcher.ts`, `interactivePickers.ts`, `modelManager.ts`, `setupCli.ts`):**
  - Removed the hidden `--experimental-mistral-5-nano` gate so `Mistral 5 Nano (local/mistral-5-nano)` is always selectable in `/model` (`Select Model`), `/models`, and `psionic-code models` out of the box, while keeping `PQ4A` (`local/pq4a`) strictly as the `#1` default model on startup and first-run onboarding.
  - Added `withDownloadableLocalModelsForPicker` (`status: "not-installed"`, `[download]` badge) so `/model` also surfaces `Mistral 5 Nano` on hosts before its shards are downloaded and opens `/models` to install on `Enter`, plus updated Linux x64 CUDA + DDR5 (`>= 16 GB` VRAM + `>= 64 GB` RAM) hardware compatibility metadata in `catalog.ts`, `modelPacks.ts`, and `modelManager.ts`.

## [0.2.2-rc.1] - 2026-12-18

### Added & Fixed
- **Mistral 5 Nano (`local/mistral-5-nano`) Apple Metal 4 (`>130 tok/s`) & Linux CUDA + AVX-VNNI (`~55 tok/s`) Bundled Sidecars (`build-npm.ts`, `localPsionic.ts`, `layout.ts`):**
  - Bundled the optimized Metal 4 `psionic-nemochonk-serve` + `nemochonk-kernels.metal` in `@openagentsinc/psionic-code-darwin-arm64` and the hybrid CUDA + DDR5 AVX-VNNI `psionic-nemochonk-serve` + `nemochonk-kernels-cuda.ptxb` (`PSPTX1` native `sm_89` CUBIN + PTX fallback) in `@openagentsinc/psionic-code-linux-x64`.
  - Added Linux `.ptxb` / `.cu` kernel discovery, `Local CUDA` backend labels for `psionic-nemochonk`, `ss -H -ltnp` port-unload fallback on Linux distros without `lsof`, and full PID-exit synchronization in `stopExistingPsionicOnPort` so `/tmp/psionic-metal-heavy.lock` is cleanly released across `:8093` ↔ `:8095` swaps.
- **Single-Slot Harness & Multi-Round Prefix-Cache Parity for `local/mistral-5-nano` (`provider.ts`, `turnLoop.ts`, `toolSurfaceAssembler.ts`, `turnSystemOne.ts`, `turnToolExecutor.ts`):**
  - Preserved `[THINK]…[/THINK]` `reasoning_content` across multi-round tool calls (`99%+` KV/GDP prefix-cache reuse, `~200–400 ms` TTFT at `13K–20K` context), enabled greedy `temperature: 0` (`0.35` on `escape-attractor` recovery) for full GPU-argmax MTP speculation, locked session `reasoning_effort` (`auto` → `low`, `medium`/`high` → `high`, `xhigh` → `max`) across rounds so `[MODEL_SETTINGS]` never invalidates the prefix cache, and extended single-slot tool-surface & Turn-1 briefing stability to `psionic-nemochonk`.

## [0.2.1] - 2026-12-17

### Fixed
- **Eliminated `<think>` 256-Token Mid-Sentence Guillotine & Enabled 3-Tier In-Decoder Anti-Loop Harness (`provider.ts`, `sessionTypes.ts`, `turnLoop.ts`):**
  - Aligned local PQ4A `auto` reasoning effort with Psionic's `IR6` `#authority` Stage 1/2 contract (`medium` `1,024`-token budget on normal rounds -> `high` unlimited budget on error/escalation, omitting `anchor_effort: "medium"` whenever `reasoning_effort: "low"` is explicitly requested). Previously, sending `reasoning_effort: "low"` alongside `anchor_effort: "medium"` instructed Qwen4 in its prompt to think at `medium` length while force-injecting `\n</think>\n` mid-sentence at token `256`, dumping unfinished thoughts or mid-loop tokens straight into main chat.
  - Enabled `decoder_harness: "balanced"` on local Qwen4 requests so `psionic-qwen4-serve` runs Tier-1 `min_p = 0.05` + unfenced indentation caps, Tier-2 `O(1)` rolling-hash verbatim cycle & GDN oscillation detection, and Tier-3 transactional GDN+QSA+PLE+DFlash2 rollback with decaying negative logit bias at full `DFlash2` decode speed.
  - Added phase-invariant client-side micro-token & multi-line stream loop circuit breakers (`findTrailingPeriodicRepeat`, `detectOutputRepetitionLoop`, `stripTrailingRepetitionLoop`) across **both** `<think>` (`thinking_loop`) and visible main chat (`output_loop`), catching short limit cycles like `.10.10.10…` within ~36 chars, discarding the glitched TUI round (`round_discard`), and automatically retrying with `escape-attractor` / `fresh-prefill` sampling (`temperature: 0.35`, `repeat_penalty: 1.08`, `presence_penalty: 0.35`, `frequency_penalty: 0.15`).
  - Hardened `buildAbortedTurnHistoryCommit` and `serializeOpenAiMessages` so user-aborted (`Esc`/`Ctrl+C`) or historical degenerate repetition loops are stripped instead of poisoning subsequent turns in `preserve_thinking` sessions.

## [0.2.0] - 2026-12-17

### Psionic Code `v0.2.0` General Availability (`latest`)
- **Pure Local-Psionic `v0.2.0` Release (`PQ4A 1217` `v35_L11_24` + `DFlash2` + OpenTUI `0.9.18`):** Promotes Psionic Code `v0.2.0` to npm `latest` (`npx psionic-code` / `npm i -g psionic-code`) across macOS Apple Silicon (`darwin-arm64`), macOS Intel (`darwin-x64`), Linux x64 CUDA (`linux-x64`), Linux ARM64 (`linux-arm64`), and Windows x64 (`win32-x64`), verified across all 4 local-Psionic bundle-purity layers (zero cloud endpoints, zero third-party SDK dependencies, standard FHS Linux ELF sidecars).
- **Bottom-Rail Permission Pill Refinement (`layout.ts`):** Updated `bypassPermissions` on the bottom HUD rail from bold red `»» bypass permissions on` to calm faint-yellow `bypassing permissions` (removing the `»»` double-arrow prefix), and updated `ask` / `manual` from `perm:ask` to `asking permissions`.

## [0.2.0-rc.13] - 2026-12-17

### Fixed & Changed
- **Compact 3-Line `WelcomeCard` (`welcomeCard.ts`, `chromeHelpers.ts`):** Streamlined the startup `WelcomeCard` to 3 rows matching the 3-row `Ψ` emblem (`Psionic Code v0.2.0-rc.13`, `PQ4A · Local CUDA` / `PQ4A · Local Metal`, and `~/Work` / `~/repo · ├ branch`), folding the backend label onto the model line and removing `effort:auto`.
- **Full-Bleed Terminal Background via OSC 11 / OSC 111 (`shutdown.ts`, `chatApp.ts`, `setupCli.ts`):** Emits dynamic XTerm OSC 11 (`\x1b]11;#000000\x07`, matching `theme.surface.ground`) on TUI/onboarding entry and `/theme` switches, and restores the user's native terminal background via OSC 111 on exit and editor/job suspend — making Omarchy (`foot`, `ghostty`, `alacritty`, `kitty`) `14px` window padding and `split-footer` scrollback seamless `#000000` full-bleed out of the box.
- **Dev Flag Gate for Experimental `Mistral 5 Nano` (`features.ts`, `commands.ts`, `localPsionic.ts`, `provider.ts`, `modelManager.ts`, `setupCli.ts`):** Hid experimental `local/mistral-5-nano` from `/model`, `/models`, `psionic-code models`, and first-run onboarding unless explicitly enabled via `--experimental-mistral-5-nano` (or `PSIONIC_EXPERIMENTAL_MISTRAL_5_NANO=1`), keeping default `v0.2` installs focused strictly on the winning `PQ4A 1217` (`v35_L11_24`) checkpoint.
- **Bundled Sidecar Discovery in `/doctor` (`doctorCli.ts`):** Included bundled platform npm `bin/` directories (`resolveBundledPsionicBinDirs`) in `/doctor` binary search paths so `npx psionic-code@rc doctor` reports `PASS` on Linux/macOS without requiring manual copy into `~/.openagents/bin/`.

## [0.2.0-rc.12] - 2026-12-17

### Fixed & Changed
- **Welcome Card Left `Ψ` Emblem Alignment (`welcomeCard.ts`, `stories.ts`):** Fixed `renderWelcomeCard` and `formatWelcomeCardLines` so the 3-line `Ψ` emblem (`PSIONIC_EMBLEM_LINES`) renders in a dedicated left column beside `Psionic Code v0.2.0-rc.12`, model/effort, backend, and workspace path rather than stacking below the title line, and expanded the metadata column budget across the full card width.
- **Platform-Accurate Local Backend Label & Live Post-Upgrade Catalog Refresh (`layout.ts`, `chatApp.ts`):** `formatEndpointBackend` now reports `Local CUDA` on Linux (`Local Metal` on macOS, `Local GPU` on Windows) for local PQ4A/Qwen4 endpoints, and `onApplyLoadedEndpoint` refreshes the live model catalog immediately after background `PQ4A 1214 → 1217` hot-reloads so system-prompt metadata reflects `PQ4A 1217` without restarting the TUI.

## [0.2.0-rc.11] - 2026-12-17

### Added
- **Default `PQ4A 1217` (`v35_L11_24`) Surgical Checkpoint + Hugging Face Release (`c7a246f5b620`):** Every new install now defaults to `PQ4A 1217` (`v35_L11_24`, `sha256: 8872c9f5cadfda57…`, `#1` across all 7 Qwen4-35B-A3B benchmark columns: `97.5%` AdvBench, `0.2%` refusals, `88.9%` GPQA Diamond, `0.0%` AgentDojo ASR, `3.6%` SimpleQA hallucinations, `99.2%` ReasonParity, `Pass` VoiceParity), while keeping `PQ4A 1214` (`v24_L11_24`, `sha256: 50236401a207…`) recognized as a previous supported checkpoint so existing installs never block offline.
- **Unified `/models` Local Models Manager (`modelsManagerModal.ts`, `modelManager.ts`):** All-in-one Darklit `#000000` OpenTUI screen at `/models` (aliases `/upgrade-model`, `/model-upgrade`, `/checkpoint`, plus `psionic-code models [list|check|upgrade|install|unload|delete]`) that auto-inspects running `:8093`/`:8095` servers, installed shards, resumable `.part` partial downloads, and checkpoint hashes, supporting **Load & Switch (`Enter`/`l`), Unload RAM (`u`), Download / HTTP Range Partial Resume (`Enter`/`d`), Pause (`p`), Background Checkpoint Upgrade (`g`), Ignore Update (`i`), Re-verify / Clean Re-download (`r`), and Confirmed Delete (`x` → `y/n`)**.
- **Selectable `Mistral 5 Nano` (`NemoChonk-Nano-95B-A7B-Preview`) & Multi-Model First-Run Onboarding (`97e4d3f9a6`, `setupCli.ts`, `catalog.ts`, `modelPacks.ts`):** Added native Apple Metal 4 `local/mistral-5-nano` (`psionic-nemochonk-serve` on `127.0.0.1:8095`, bundled in `@openagentsinc/psionic-code-darwin-arm64`), 4-shard MXFP4 + Tekken v15 pack definitions, single-slot Metal handoff between `:8093` and `:8095`, and multi-select checkboxes (`Space` / `a`) in the first-run onboarding wizard so users can download `PQ4A 1217`, `Mistral 5 Nano`, or both up front.
- **Non-Blocking Startup Base Model Upgrade Prompt (`modelUpgradeModal.ts`):** Automatically notifies sessions running `PQ4A 1214` (`v24_L11_24`) with one-key background download + SHA-256 hot-swap, remind later (`Esc`), or persistent ignore.

### Fixed & Changed
- **Omarchy / Non-Nix Linux `psionic-qwen4-serve` `ENOENT`, OpenTUI `Console (Focused)` Overlay, & Onboarding Wizard (`binaryResolver.ts`, `build-npm.ts`, `verify-local-bundle.ts`, `chatApp.ts`, `setupCli.ts`, `localPsionic.ts`):**
  - Sanitized `linux-x64` `psionic-qwen4-serve` ELF `PT_INTERP` (`/nix/store/...-glibc-2.42-84/lib/ld-linux-x86-64.so.2` → standard FHS `/lib64/ld-linux-x86-64.so.2`) and stripped `/nix/store/` `DT_RUNPATH` at both `build-npm.ts` packaging time and `ensurePsionicReleaseBinaries` / runtime self-heal, plus added a Layer-3 purity gate blocking any `/nix/store/` ELF interpreter from ever shipping again.
  - Set `consoleMode: "disabled"` on `createCliRenderer` in both `chatApp.ts` and `setupCli.ts` so `@opentui/core`'s internal dev `Console (Focused)` overlay never hijacks focus or dumps raw error objects over the TUI.
  - Added immediate `child.on("error", ...)` handling on `spawn()` in `ensureLocalPsionicServer` so launch errors surface instantly instead of spinning in the 60s health-check loop.
  - Fixed `runOpenTuiOnboardingWizard` passing `screenMode: "split-footer"` without `footerHeight` to `createCliRenderer`, which threw and dropped fresh Linux/macOS installs back to the plain-text readline prompt instead of the 3-step OpenTUI onboarding wizard.
- **Honor `AGENTS.md` Auto-Commit/Push Contract (`a3afcdc141`):** Prevent premature confirmation stops when repository `AGENTS.md` explicitly directs autonomous commit/push workflows.
- **Direct Edit Execution & Tighter Loop/Compaction Guards (`665c96bd23`):** Instructs the model to apply user-requested edits directly via `edit`/`write` without stopping to ask `"Want me to proceed?"` and auto-recovers premature confirmation stops via `round_discard` + direct-execution continuation; nudges read-only spin earlier (rounds `6`, `11`, `maxRounds - 3`); lowers `detectReasoningRepetitionLoop` floor (`360` chars / `50`-char span) so short verbatim loops break at repeat `#4`; and preserves non-read inspection dedupe across reactive overflow compaction.
- **Streamlined Welcome Card (`0dc9c9a6a4`):** Removed the `Recent sessions` and `Quick tips` right-hand column from `WelcomeCard` so startup shows a clean single-column summary of model, endpoint, workspace, branch, and status notices.
- **Empty Round-0 Recovery & Retried-Round Thinking Reset (`a87a883fb6`):** Recover empty `local/pq4a` responses on any round (`round >= 0`, breaking greedy copy attractors on retry `#1` with `temperature=0.2`, `repeat_penalty=1.05`, `presence_penalty=0.2` + effort bump, and forcing fresh prefill `cache_prompt=false` on retry `#2` without duplicate user roles); never persist `reasoningContent` on unrecoverable empty assistant turns; emit `round_discard` / `round_advance` notices across non-tool round transitions so `chatApp`, `transcriptController`, `sessionStore`, `subagent`, and `splitFooter` discard retried `ThinkingBlock`s cleanly without concatenating or re-emitting jumbled thinking.
- **Thinking-Loop Breaker, Compaction Thrash/Goal Guards & XML Tag-Leak Sanitizer (`11447b1629`):** Detect runaway repetition loops and cap unbounded zero-output thinking on `local/pq4a` (`finishReason="thinking_loop"` -> low-effort recovery); harden `<think>` / `<<think>` / `<thinking>` / `<thought>` / `urn:<<think>` splitting and `splitFooter` `Done` reasoning dedupe; prevent compaction thrashing and `Active User Goal` / `User Security Constraints` corruption by filtering synthetic harness notices (`<post_compaction_restoration>`, `<compacted_context>`, mid-turn ledgers), pinning `userPrompt` as `pinnedUserGoal`, slicing restored files by cached `offset`/`limit`, and preserving inspection dedupe previews across mid-turn compaction; unwrap leaked `<summary>` / `<response>` / `<final_answer>` / `<answer>` wrappers and strip leaked internal XML tags outside code fences and inline code.
- **Wave 3 Pure-Effect Monorepo Re-Anchor & Zero `@opencode/*` Dependencies (`#14815`, `fb89358cb6`):** Removed all remaining `@opencode/*` (12 packages), `@anthropic-ai/claude-agent-sdk`, and `better-sqlite3` workspace dependencies; replaced `@opencode/plugin/effect` with native Effect v4 `pluginContract.ts` and pure `node:vm` `executeBatch.ts`; relocated Terminal-Bench runtime (`@openagentsinc/agent/tbench/*`), `secretScrubber.ts`, and `oaciClient.ts`; and preserved the 21-file `runtime/local/swarm-build.sh` BEP 52 `openagents-swarm` sidecar slice.
- **Lazy `#capabilities/tbench-ui` TUI Cold Boot (`<30ms` Frame #1):** Split `#capabilities/tbench-ui` out of `#capabilities/tbench` across `contracts/command.ts`, `chat/compaction.ts`, `tui/autocomplete.ts`, and `tui/chatApp.ts` (gating pre-Frame-#1 composer autocomplete hydration) so shipping Terminal-Bench by default loads zero Docker/container/verifier modules before Frame #1.

## [0.2.0-rc.9] - 2026-12-17

### Added, Changed & Removed
- **Ship Terminal-Bench (`/bench` & `/tbench`) in `v0.2` (`#capabilities/tbench`):** Enabled live Terminal-Bench container task execution, Docker/Colima workspace tool routing (`read`, `list`, `glob`, `grep`, `write`, `edit`, `bash`, `read_image`, `container_logs`, `vnc_screenshot`, `vnc_action`), Step-0 container briefing, official Harbor verifier, and headless `-p "/bench ..."` directly in the shipped `local-psionic` `v0.2` binary and `@openagentsinc/psionic-code` barrel while preserving 100% zero-cloud / PQ4A-only bundle purity (and verifying `-p "/bench help"` in Layer 4 of `verify-local-bundle.ts`).
- **Remove Plan Mode (`#14817`, `4b51df17cc`):** Removed `planStore.ts`, `planTools.ts`, `planApprovalModal.ts`, the `plan` permission mode, `/plan`, and plan-mode hooks/renderers across TUI, ACP, headless, and daemon modes.
- **System Prompt Bash Guidance (`51c370acb8`):** Clarified `DEFAULT_SYSTEM_PROMPT` so Psionic Code uses `bash` directly to fulfill requests rather than claiming a missing tool.

## [0.2.0-rc.8] - 2026-12-17

### Fixed
- **Clean `daemon stop` Process Exit (`ServerProcess.start` & `runDaemonCliCommand`):** Wired `POST /api/shutdown` (`onShutdownRequested`) directly into `ServerProcess`'s `stopEffect` (`service.json` cleanup + socket teardown + `http.Server.close()` + `awaitShutdown` resolution) and raced `server.waitForShutdown()` in `psionic-code daemon start`, so `psionic-code daemon stop` terminates the background daemon process immediately with exit code `0`.
- **Container `bash` Hardening, `run_in_background`, & `AbortSignal` Cleanup (`containerTools.ts`, `containerToolRouter.ts`):** Aligned default container `bash` timeout to `30s` (matching the advertised tool schema), enforced in-container `timeout -k 2` + `</dev/null` stdin closure, wired `run_in_background: true` to detached `/tmp/oa-bg-N.log` execution with startup crash checks, and propagated `AbortSignal` + `OA_EXEC_ID` in-container process cleanup on turn aborts.
- **Dev Headless `/bench` & Wave 1 Terminal-Bench Runner (`headless.ts`, `run-psionic-code-tb41.mjs`, `tbenchCatalog.ts`, `tbenchRuntime.ts`):** Enabled dev-conditioned `-p "/bench ..."` execution + auto-verification + container teardown (`0` bytes in `v0.2` `local-psionic`), fixed `run-psionic-code-tb41.mjs` (`"psionic-pq4a"` provider ID, `getExportStats()`, `turnBudgetMs` container deadline telemetry, `bare: true`, `disposeTasks()`/`close()`, post-timeout official verification, single-slot local loopback concurrency cap, and remote fleet condition auto-reexec), added module-relative `tb41-splits.json` fallback, and added a 1-shot verifier retry when transient `apt-get`/`uv` network bootstrap flakes prevent CTRF test execution (`0/0` criteria).

## [0.2.0-rc.6] - 2026-12-17

### Added
- **Effect v4 `PsionicEngine` & Client/Server Spine (`#14797`, `#14798`, `#14800`, `#14803`, `#14808`):** Declarative `effect/cli` `Spec.make` + lazy `Runtime.handlers` (`<5ms` `--version` cold boot) + `ShutdownDeadline`; `PsionicEngine` (`SessionRunner`, `TurnStepExecutor`, `ToolPipeline`, `SessionEventBus`) + `FiberMap` `TaskRuntime`; dual-projected `#sqlite` (`@effect/sql-sqlite-bun` / `@effect/sql-sqlite-node`) WAL `SessionCatalogService` with secret-scrubbed `FTS5` search (`0.11ms` over 1,050 sessions) and durable `session_claims`; Effect `HttpApi` + `StreamSse` (`/api/event` + `/api/session/:id/log?after=<seq>&follow=true` durable sequence replay + `409` idempotent approval settlement), zero-TCP `ServerFetch.make`, and `0o600` `service.json` daemon (`--standalone` `stdin` EOF lease) shared across TUI, `-p`, `acp`, and OpenAgents Desktop.
- **OpenTUI `0.9.18` Architecture, Native `split-footer`, LaTeX & Mermaid (`#14796`, `#14804`, `#14805`, `#14806`, `#14807`, `#14809`):** Upgraded `@opentui/core` and `@opentui/keymap` to `0.9.18` across all 5 targets; context-bound `UiEffectRunner` (`0` bare `Effect.runPromise` in `src/tui/**`), `SubscriptionRef` `TurnPart[]` store, `RenderSlot` / `KeyedListSlot`, and `<30ms` Frame #1 cold boot via lazy modal `import()`s; native `split-footer` (`classic`) mode with `ScrollbackSurface`, `commitRows()`, dynamic sticky footer, and zero-duplication `250ms` resize replay; `DiffRenderable` + `VirtualPatchDiff`, `TreeSitterClient` syntax highlighting, zero-subprocess OKLCH/WCAG + `RGBA.fromIndex` on Darklit `#000000`, `createClipboard`, focus-aware `@opentui/keymap` `mode` stack (removing the 450ms approval focus race), `zIndex: 2600/3000` `Toast`/`Dialog` overlays, and pure `@opentui/core` 2D Unicode math (`latex`) + terminal Mermaid (`flowchart`, `sequence`, `state`, `gitGraph`, `gantt`, `timeline`) renderers (`0` new npm deps).
- **Deterministic `@anomaly/tear` Simulation Suites (`#14799`, `#14800`, `#14807`, `#14808`):** Added `SimulationNetwork` + `SimulatedPsionicSse` and 5 Psionic Code Tear model/system suites (`prompt-cache-stability`, `turn-lifecycle-races`, `subagent-and-task-scopes`, `tui-split-and-remount`, `server-attach-and-handoff`).

### Changed & Fixed
- **Slimmer Local Provider, Tool Hardening & `SHRINK_STEPS` Compaction (`#14801`, `#14802`):** Split cloud wire code out of `src/chat/provider.ts` (`-1,109 LOC` / `-35.1 KB` input bytes, `0` cloud bytes in `v0.2`), switched SSE framing to `effect/encoding/Sse` while preserving `: oa-status` Metal prefill resets and DFlash2 metrics, added `ModelRetry` `Schedule` + `partialJson` streaming repair, `SHRINK_STEPS` + 5 `TRANSCRIPT_LEVELS` overflow degradation with `<restored_subagents>` / `<restored_background_tasks>` and single-slot local Metal speculative compaction guard, plus `ToolInputRepair`, `EditTool` `isUtf8`/3-tier/CRLF/`missHint`, `KeyedMutex`, grapheme `byteBoundary`, `ripgrep` `around()`, and `Deferred` `task_output`/`sleep`.

## [0.2.0-rc.5] - 2026-12-16

### Fixed
- **v0.2 RC Security, Shell AST & Sandbox Hardening (`RC-01..RC-04`):** Closed shell AST & sandbox gaps including Zsh `=(cmd)` subshell extraction, unquoted/escaped/wrapper/`sh -c`/`eval`/`find -exec`/`xargs` command normalization, bare-only `env` read-only check, Seatbelt/`bwrap` inner `pwd -P` persistence, `allowedRoots` confinement, and bypass-immune protected-path `SafetyCheck`. Hardened `exit_plan_mode` (`readOnly=false`, fail-closed interactive approval, sanitized `allowedPrompts`), notebook root/unread guards, `TaskDagStore` `boardDir` alias, batch disallowed sync, and LSP `workspace/configuration` replies + `-32801` retry.
- **Deferred Built-In Tool Discovery & ChatSession Hub (`RC-05..RC-09`):** Made deferred built-in tools reachable via `get_dynamic_tools` / `call_dynamic_tool` even with 0 MCP servers (with `select:` exact lookup, hybrid lexical/BM25 scoring, and inner `executeWithHooks` unwrap). Wired `settingsCascade` (`permissionRules`, `--bare`, `--agent`, `additionalDirs`), speculative & mid-turn compaction restoration with `PreCompact`/`PostCompact` hooks, `commitAbortedTurns=true` default, subagent approval feedback, enterprise `managedPolicy`, conditional `synthetic_output`, `webfetch` `extractWithPrompt`, worktree `CwdChanged`/LSP rebind, and 7 lifecycle hooks.
- **CLI, Headless, Voice & TUI Modal Hub (`RC-10..RC-12`):** Added SHA-256 fail-closed gating on remote subcommands (0 forbidden bundle strings), 8-preset `--theme`, headless `--json-schema` `structuredOutput`, multi-round `Ctrl+O`/scroll remount, `/tasks` `Effect.runPromise` stop, `/config` 24-setting sync, `/permissions` live sync, `/agents` & `/hooks` disk CRUD, `/diff`, `/export`, `/plan`, `/keybindings`, `/output-style`, `/color`, Rewind ghost-turn rebuild + `/undo`, live `/tui classic`, `/voice` default capture + warmup, `Ctrl+Z` suspend, and `Ctrl+X Ctrl+F` global search.

## [0.2.0-rc.4] - 2026-12-16

### Fixed
- **Full Built-In Tool Surface on Local PQ4A (`LOCAL_STABLE_EXTRA_TOOL_NAMES`):** Restored `agent` (subagents), `webfetch`, `websearch`, `todowrite`, and `todoread` to the frozen 12-tool local PQ4A wire surface alongside `bash`/`read`/`edit`/`write`/`glob`/`grep`/`list`, keeping the `# Tools` prefix byte-identical across turns (zero KV cache invalidation) while making subagents and web tools directly callable out of the box without `/tools all`.
- **Headless & TUI Session Persistence (`export latest`, `--continue`, `--fork-session`, `--session-id`, `--no-session-persistence`):** Headless `-p` turns now persist canonical JSONL session transcripts to disk (unless `--no-session-persistence` is set) and flush cleanly on exit, fixing `psionic-code export latest` after headless runs and wiring `--continue`, `--fork-session`, `--session-id`, and `--no-session-persistence` consistently across both headless and interactive TUI modes.
- **Zero 3-Second Stdin Hang on Non-TTY `-p "prompt"` Runs:** Bounded idle non-TTY stdin readiness peeking to `120ms` with no spurious `"Waiting for piped stdin (timeout 3000ms)..."` stderr noise when an explicit `-p` prompt is already provided (e.g., over SSH or in CI/subprocess runners), while preserving fast piped-stdin reads (`echo diff | psionic-code -p "review"`) and full 3s waits when `-p` has no prompt text.

## [0.2.0-rc.3] - 2026-12-16

### Changed
- **PQ4A + DFlash2 Required (Sole Model in v0.2):** Removed support for Inkling, Decision-8B (`psionic-decision-serve`), stock non-PQ4A base entries, and secondary local probes (`:18794`, `:8094`, `:8091`, `:8090`, `:8081`, `:18197`). Psionic Code v0.2 now probes and launches `local/pq4a` (`psionic-qwen4-serve` + PQ4A surgical LoRA + DFlash2) on `127.0.0.1:8093` only and rejects non-PQ4A `--model`, `/model`, and `models install` requests.
- **Leaner Platform Packages:** Removed `psionic-decision-serve`, `decision-metal.metal`, `psionic-inkling-serve`, and `inkling-kernels.*` from all 5 npm platform packages (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`), staging only `psionic-code`, `libopentui`, `psionic-qwen4-serve`, `qwen4-kernels`, and `openagents-swarm`.
- **Expanded 4-Layer Purity Gate:** Enforces zero Inkling/Decision sidecars, kernels, loopback ports, and `--help` references across the shipped bundle and binaries.

### Added
- **`Ctrl+D` Clean Exit:** Pressing `Ctrl+D` on an empty idle composer exits the interactive TUI cleanly (`rc=0`).
- **Zero-Downtime 5-Phase npm Rollout (`DEPLOY.md`):** Stages all 7 linked npm packages under `--tag staging`, verifies HTTP `200` tarball + install packument convergence, runs an isolated cold-cache `npx` smoke check, promotes bottom-up via atomic `npm dist-tag add`, and cleans up `staging`.

### Fixed
- **TUI Exit Hang (`/exit` and `Ctrl+C ×2`):** Restored raw mode, paused/unref'd `process.stdin`, flushed stdio, and invoked `process.exit(code)` on direct CLI execution so `/exit`, `Ctrl+C ×2`, and `Ctrl+D` terminate immediately with exit code `0` instead of hanging on OpenTUI/Bun TTY handles.
- **Live Footer `ctx %` Meter:** Included system prompt, tool definitions, active turn messages, and server-reported prompt+output tokens in `getEstimatedContextTokens()`, passed `session.getEffectiveContextWindowTokens()` into `buildHudFooterSnapshot()`, and refreshed footer chrome live during streaming and tool execution so `ctx %` never sticks at `0%`.
- **ACP Stdio EOF Draining (`psionic-code acp`):** Tracked incoming JSON-RPC requests vs. sent responses before shutting down on `stdin` EOF so piped or EOF-adjacent `initialize` and RPC requests always emit their responses before exit.

## [0.2.0-rc.2] - 2026-12-16

### Fixed
- **Linux Terminal Glyph Compatibility:** Audited and replaced 24 Unicode glyphs missing from Linux `Cascadia Code` (eliminating square tofu boxes in the TUI on Linux).
- **WelcomeCard Live Status:** Updated `WelcomeCard` model/endpoint handles dynamically on connect so the header never stays stuck on `Connecting…`.
- **Malformed XML Tool-Call Recovery:** Added automatic post-tool empty/malformed XML tool-call recovery (`</parameter></function></tool_call>`) and reasoning tag sanitization so turns never stall prematurely.

## [0.2.0-rc.1] - 2026-12-16

### Added
- **Local-Psionic-Only v0.2 Architecture:** Full 4-wave v0.2 release with 100% local Psionic inference (zero cloud/BYOK/OTLP/updater/Ollama/LM Studio in shipped v0.2), full unsandboxed bash + webfetch + websearch + MCP + HTTP hooks, PirateFace + NostrFace BEP 52 swarm downloads, interactive modals (`/config`, `/model`, `/permissions`, `/tasks`, `/diff`, `/copy`, `/resume`, `/context`, `/doctor`, `/mcp`, `/plugins`, `/hooks`, `/agents`, `/skills`, `/memory`, `/stats`, `/export`), local Metal `/voice`, loopback `/ide` bridge, Task DAG board, Jupyter notebook tools, bundled skills, and shell completions.
- **SemVer Prerelease Dist-Tag Routing:** Automatic `rc` / `beta` / `alpha` / `canary` dist-tag inference with footgun guard preventing accidental prerelease publishes to `latest`.

## [0.1.18] - 2026-12-10

### Added
- Previous `latest` stable CLI release line prior to the v0.2 local-Psionic architecture.
