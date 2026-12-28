# OpenAgents & Psionic Code Plugin System (`v2`)

This directory (`docs/plugins/`) is the canonical engineering reference for the **shipped OpenAgents & Psionic Code Plugin System** across `@openagentsinc/shared`, `@openagentsinc/agent`, `apps/psionic-code`, `apps/desktop`, and `apps/web`.

---

## 1. Design Thesis

The plugin system reconciles three goals that normally pull against each other:

1. **One Calm Entrypoint with Million-Package Test-Time Reach** — Psionic Code boots with a lean, fast core (`read`, `write`, `edit`, `bash`, plus workspace navigation) and a frozen Turn-0 prompt prefix (`Snapshot A`). Extra capabilities—from local first-party tool packs to thousands of community skills, MCP servers, and sandboxed mods—are shortlisted at test time in `<200ms` by the System One router (`Jev` / `Olmicro`) and hydrated **in-history** (`select_tools`) without busting prompt caches.
2. **Strict Separation of Authority (`Install ≠ Enable ≠ Grant ≠ Admit`)** — Discovering a skill or cloning an untrusted repository executes **zero** code. Every capability passes through content-addressed verification (`releaseDigest`), 4-tier manifest clamping (`openagents.plugin.manifest.v2`), per-capability quarantine approval (`.psionic-pending-hook-trust-<sha256>`), secretless last-hop credential/CLI brokering, and out-of-thread isolate confinement (`ModWorkerSupervisor`).
3. **Empirical Verification Before Routing or Settlement** — Publishing a package creates a *candidate*, not a trusted default. Promotion into `psionic-defaults` and monetization over `x402` / `NIP-MKT` require reproducible two-arm (`with` vs. `without`) correctness lift in **Psionic Gym (`ext-eval-v2`)**, backed by RFC 8785 JCS conservation-checked receipts (`price_msat === author_msat + dep_msat + platform_msat`).

---

## 2. Five-Layer Architecture

```mermaid
flowchart TD
    L1["Layer 1: Packaging, 4-Tier Manifest & Foreign Ingestion<br/>openagents.plugin.manifest.v2 • ~/.openagents/plugins/blobs/sha256<br/>Ed25519 Root-of-Trust • .psionic-pending-hook-trust Quarantine<br/>Data-Only Ingestion of 7 External Ecosystem Formats"]

    L2["Layer 2: Tier-2 Policy Clamping & Secretless Last-Hop Brokers<br/>5-Tier Permission Clamp (Tier 2: ASK/DENY only, never ALLOW host tools)<br/>SessionNonceSecretVault (⟦secret:nonce:name⟧) + LastHopCredentialProxy<br/>/mcp/up/plugin Loopback + PluginAccountBroker (DPoP + id-jag)<br/>PluginCliShimBroker (50B RPC stubs + binaryPins TOFU)"]

    L3["Layer 3: Out-of-Thread ModWorker, Code Mode, KV-Safe Routing & UI<br/>ModWorkerSupervisor (256 MiB, SAB <250ms Hang Blame, Opaque HandleIds)<br/>execute_batch (V.Taint Preflight + RollbackToolRegistry LIFO Undo)<br/>Frozen Snapshot A + Jev Shortlist + In-History select_tools<br/>PluginTuiSlotRegistry (<=64 KiB) + OOP oa-mcp-app:// SIGKILL Watchdog"]

    L4["Layer 4: Psionic Gym (ext-eval-v2), /plugin-studio & ATIF Distillation<br/>psi plugin validate | test | eval --ablation with-without<br/>Paired 95% Wald CIs across Reach, Restraint & Safety<br/>3-Trainer Checks (Dispute Payout Parity) + 2nd-Suite Validation<br/>/plugin-studio + Memory Skill Drafts + Dave ATIF (3198) Trace Synthesizer"]

    L5["Layer 5: Clearing, Transitive Royalties & P2P Swarms<br/>usd_micros UI Credits <-> NIP-X402 & NIP-MKT (3188 pay-to-decrypt)<br/>openagents.capability.receipt.v1 (author + dep + platform conservation)<br/>Hamilton BigInt DAG Fan-Out -> author-royalty.v1 -> capability.payout.v1<br/>Blossom + Coax BEP-52 / NIP-35 Swarms + Live Kind 3185 Kill-Switch"]

    L1 --> L2 --> L3 --> L4 --> L5
```

---

## 3. Reading Guide

| Document | Scope |
|---|---|
| **[01-manifest-tiers-and-authoring.md](./01-manifest-tiers-and-authoring.md)** | `openagents.plugin.manifest.v2` schema, the 4 trust tiers, all 10 capability slots, authoring Tier-2 `activate($)` mods & Tier-3 `Plugin.define` engine plugins, quarantine keys, Ed25519 signing, and data-only foreign directory ingestion. |
| **[02-runtime-sandboxes-brokers-and-routing.md](./02-runtime-sandboxes-brokers-and-routing.md)** | `ModWorkerSupervisor` (`256 MiB` isolate, `SharedArrayBuffer` hang blame, opaque `HandleId`s), `execute_batch` (`V.Taint` + LIFO rollback), `SessionNonceSecretVault` + `LastHopCredentialProxy`, `PluginCliShimBroker` + `binaryPins` TOFU, `DPoP`/`id-jag` OAuth, KV-safe `Snapshot A` routing, TUI slots, and OOP `oa-mcp-app://` sandboxing. |
| **[03-psionic-gym-evals-and-royalty-clearing.md](./03-psionic-gym-evals-and-royalty-clearing.md)** | `psi plugin validate \| test \| eval`, `ext-eval-v2` Reach/Restraint/Safety scoring, Wald 95% CIs, dispute payout parity, `/plugin-studio` & `ATIF` trace distillation, Nostr wire kinds (`3184`–`3198`), conservation-checked royalty sweeping, and Blossom/BEP-52 distribution. |
| **[04-zero-core-all-plugins-audit.md](./04-zero-core-all-plugins-audit.md)** | Shipped architecture & audit reference for **Zero-Core ("Bare Model") Mode** (`ZC-01`–`ZC-08`, Epic `#14974`): all 20 bundled `first-party-effect` `psionic/*` plugins, toggleable tools, 85+ slash commands, system-prompt contributors, per-turn injections, and permanent host escape hatches (`Ctrl+X P`, `/plugins`, `/exit`, `Settings › Extensions`). |
| **[05-budgeted-specialized-agents-and-issue-closer-spec.md](./05-budgeted-specialized-agents-and-issue-closer-spec.md)** | Reference architecture & `IC-1`–`IC-4` spec for **Budgeted Specialized Agent Plugins on `Zeratul`** (`openagents/issue-closer`): `PluginManifestV2` composition, monotonic cross-worker `RunBudgetLedger` (`$500` cap + `70%`/`85%`/`100%` cutoffs), hybrid `local/pq4a` + `Neon`/`Carbon` routing, durable Effuse `Workflow` fan-out, and 6-lever RSI / Psionic Gym training. |
| **[06-daytoday-zeratul-dev-plugins-spec.md](./06-daytoday-zeratul-dev-plugins-spec.md)** | Desktop-first (`apps/psionic-desktop` + `apps/psionic-code`) implementation spec (`DD-1`–`DD-4`) for the optional **`psionic/oa-daytoday-dev`** suite (`oa-daytoday-dev`, `oa-issue-closer`, `oa-chat-forensics`, `oa-fleet-ops`) tailored directly to **`DayToDay-24`** & Antigravity migration, with `$0` `ReAnchor` profiles (`frugal`/`balanced`/`max-speed`) and live published-GA cost chips. |

---

## 4. The Four Trust Tiers & Four-Step Authority Ladder

### 4.1 Trust Tiers (`PluginTrustTier`)

Every manifest declares an explicit `trustTier` validated by `assertCapabilitiesFitTrustTier`:

| Tier | `trustTier` | Permitted Capability Slots | Execution & Authority Boundary |
|---|---|---|---|
| **Tier 0** | `"data"` | `skills`, `commands`, `agents`, `evalSuites` | **Zero processes or code.** Pure Markdown/JSON data scanned by `SkillScan` (NFKC + bidi/tag strip) and `#22558` subagent privilege-field stripping. |
| **Tier 1** | `"declarative"` | Tier 0 + `hooks`, `mcpServers`, `lspServers`, `cliShims`, `uiApps` | Out-of-process / brokered protocols only. Clamped at **Policy Tier 2** (`ASK`/`DENY` only; can never `ALLOW` host tools), quarantined on hash change, and scrubbed of raw host secrets. |
| **Tier 2** | `"sandboxed-mod"` | Tier 1 + `mods` (`activate($)`) | Runs out-of-main-thread inside `ModWorkerSupervisor` (`256 MiB` heap cap, `0` `node:fs`/`net`/`child_process`/`process.env`, `<250ms` `SharedArrayBuffer` hang eviction, opaque per-invocation `HandleId`s). |
| **Tier 3** | `"first-party-effect"` | In-process `Plugin.define({ id, effect })` | Compiled into `@openagentsinc/agent` / host binaries with typed Effect v4 `Layer`/`Scope` lifecycle (`oaWorkerHarnessPlugin`, `psionicProviderPlugin`, `neonProviderPlugin`, etc.). |

### 4.2 Four-Step Authority Lifecycle (`TRUST_LIFECYCLE_STEPS`)

1. **`install`** — Verifies content-addressed `releaseDigest` (and Ed25519 root-of-trust signature for remote/first-party origins) into `~/.openagents/plugins/blobs/<sha256>/`. Plugin remains **disabled** unless `--enable` is passed, and executable slots (`hook`, `mcp`, `mod`, `cli-shim`) receive `.psionic-pending-hook-trust-<sha256>` quarantine markers.
2. **`enable`** — Marks `(pluginId, scope)` active in `trustStore.ts` (`managed` > `user` > `workspace` precedence; untrusted workspaces cannot auto-enable executable plugins).
3. **`grant`** — User explicitly approves quarantined capabilities (`psi plugin approve <ns>/<name>:<kind>:<id>`) and optional spend/account/host grants (`PluginGrantRecord`, defaulting to `$0` spend).
4. **`admit`** — At turn time, `Jev` / `DynamicToolRegistry` shortlists and discloses only the capabilities relevant to the task, pinned to the session's `NIP-RUN` (`kind:3187`) version lock so upstream updates never mutate code mid-session.

---

## 5. Curated `psionic-defaults` First-Party Plugins

To keep Psionic Code's cold-start graph and Turn-0 tool catalog lean (`TC-05`, `ZC-07`, `ZC-08`), seven specialized tool groups ship as decoupled `sandboxed-mod` packages under `apps/psionic-code/plugins/first-party/` (`src/cli.ts` imports `0` plugin source modules at boot, and `local-psionic` dead-code-eliminates `psionic/oa-trace-seller` via `__PSIONIC_FEATURE_TRACE_SELLER__`):

| Plugin ID | Directory | Registered Tools | Bundled Skill & Commands |
|---|---|---|---|
| `psionic/oa-image-gen` | `plugins/first-party/oa-image-gen/` | `generate_image` | `skills/image-gen/SKILL.md` |
| `psionic/oa-notebooks` | `plugins/first-party/oa-notebooks/` | `notebook_read`, `notebook_edit` | `skills/notebooks/SKILL.md` |
| `psionic/oa-pdf` | `plugins/first-party/oa-pdf/` | `read_pdf` | `skills/pdf-reader/SKILL.md` |
| `psionic/oa-scheduler` | `plugins/first-party/oa-scheduler/` | `cron_create`, `cron_list`, `cron_delete`, `sleep` | `skills/scheduler/SKILL.md` |
| `psionic/oa-containers` | `plugins/first-party/oa-containers/` | `container_logs`, `read_image`, `vnc_screenshot`, `vnc_action` | `skills/container-ops/SKILL.md` |
| `psionic/oa-sovereign` | `plugins/first-party/oa-sovereign/` | `sovereign_relay_health`, `sovereign_discover_agents`, `sovereign_consult_agent`, `sovereign_spawn_agent`, `sovereign_x402_quote` | `skills/sovereign-agents/SKILL.md`, `/sovereign`, `/spawn-agent`, `/consult-trio` |
| `psionic/oa-trace-seller` | `plugins/first-party/oa-trace-seller/` | `dave_discover`, `dave_negotiate`, `dave_sell`, `trace_seller_status`, `trace_seller_scan`, `trace_seller_prepare`, `trace_seller_estimate`, `trace_seller_sell`, `spark_wallet_status`, `spark_wallet_withdraw` | `skills/sell-traces/SKILL.md`, `/dave`, `/broker`, `/sell-traces`, `/trace-seller` |

Every first-party package ships a full production layout (`openagents-plugin.json`, `config.schema.json`, `mods/index.js`, `skills/*/SKILL.md`, `smoke.json`, `tests/contracts.json`, and `eval/suite.json`).

---

## 6. Shipped Codebase Map

| Package / App | Key Paths | Responsibility |
|---|---|---|
| **`@openagentsinc/shared`** | `packages/shared/src/plugin-vnext.ts`<br/>`packages/shared/src/plugin-vnext-nostr.ts`<br/>`packages/shared/src/mcp-apps.ts` | Browser/Worker/Node-pure Effect `Schema` contracts, RFC 8785 JCS canonicalization, `openagents.plugin.manifest.v2`, Nostr wire codecs (`3184`–`3198`), conservation checks, and string-only MCP App bridge frames. |
| **`@openagentsinc/agent`** | `packages/agent/src/engine/pluginContract.ts`<br/>`packages/agent/src/plugin/{modWorker,modWorkerEntry,vmHardening,sabHangWatchdog,opaqueHandles,rollbackRegistry,dynamicCapabilityDisclosure,revocationSubscriber,swarmFetcher}.ts`<br/>`packages/agent/src/sandbox/{pluginCliShim,pluginAccountBroker,oauthDpopIdJag,binaryPins,hostShellSandbox}.ts`<br/>`packages/agent/src/clearing/{capabilityReceipt,authorRoyaltySweeper,x402Broker,nipMktCodec}.ts` | Tier-3 `Plugin.define` contract, out-of-thread Tier-2 `ModWorkerSupervisor`, `execute_batch` `V.Taint` + LIFO rollback, `Snapshot A` dynamic disclosure, `plugin-shim:` + `DPoP`/`id-jag` OAuth brokers, `acceptProgramBinaryPin` TOFU, Blossom/BEP-52 `swarmFetcher`, `kind:3185` kill-switch polling, and conservation-checked royalty sweeping. |
| **`apps/psionic-code`** | `apps/psionic-code/src/plugins/{manifest,blobStore,reconciler,quarantine,trustStore,foreignAdapters,skillScan,namespaceResolver,mcpLoader,sessionRuntime,sessionCredentialVault,defaultCatalog,cliController,capCli}.ts`<br/>`apps/psionic-code/src/plugins/eval/{extEvalV2,waldCi,skillsGuardV19,smokeTest,promotionGate,runner,studio}.ts`<br/>`apps/psionic-code/src/tui/{pluginSlots,pluginsControlCenter}.ts`<br/>`apps/psionic-code/plugins/first-party/*` | `psi plugin` & `psi cap` CLIs, 4-tier reconciler, 7-format foreign ingestion, `SessionNonceSecretVault` + `LastHopCredentialProxy`, Psionic Gym (`validate \| test \| eval`), `/plugin-studio`, declarative TUI slots (`<= 64 KiB` / `<= 256` nodes), and the 5 `psionic-defaults` packages. |
| **`apps/desktop`** | `apps/desktop/src/main/mcp/{mcpAppProtocol,mcpAppWatchdog}.ts`<br/>`apps/desktop/src/main/artifacts/{artifactProtocol,artifactScrubber}.ts`<br/>`apps/desktop/src/main/vm/coworkOpenCodePlugin.ts` | Out-of-process `oa-mcp-app://` & `oa-artifact://` protocols (`Connection-Allowlist: ()`, 128-bit CSPRNG nonces), `<250ms` focus-theft & unactivated-keystroke `SIGKILL` watchdog, and Desktop VM plugin runtime. |
| **`apps/web` & `@openagentsinc/ui`** | `packages/ui/src/ai/{McpAppFrame,HtmlRenderFrame}.ts`<br/>`apps/web/src/mcp/{OAuthExtensions,GatewayClearingHelpers}.ts`<br/>`apps/web/src/server/routes/pluginClearingRoutes.ts`<br/>`apps/web/plugin.json` | 4-surface (`inline`, `panel`, `sidebar`, `fullscreen`) sandboxed UI frames, OOP Desktop registration, OAuth `DPoP`/`id-jag` routes, and HTTP clearing endpoints. |

---

## 7. CLI & Interactive Surface Quick Reference

```bash
# Inspect installed, foreign-ingested, and available psionic-defaults plugins
psi plugin list [--json]
psi plugin inspect <namespace>/<name> [--json]

# Install, enable/disable, approve quarantined capabilities, or remove
psi plugin install <path-or-default-id> [--enable] [--origin local|remote]
psi plugin approve <namespace>/<name>:<hook|mcp|mod|cli-shim>:<capabilityId>
psi plugin enable <namespace>/<name> [--scope user|workspace]
psi plugin disable <namespace>/<name>
psi plugin disable --all          # Enter Bare Model Mode (0 tools, 0 system prompt, 0 non-kernel slash commands)
psi plugin enable --all           # Enable all installed & bundled plugins
psi plugin reset-defaults         # Restore default psionic/* core plugin enablement
psi plugin remove <namespace>/<name>

# Pin or inspect custom CLI executables (TOFU SHA-256 + realpath + inode)
psi plugin accept-program <name> [executable-path]
psi plugin list-programs [--json]

# Psionic Gym: static lint, sandbox smoke tests, and two-arm marginal evals
psi plugin validate <path> [--json]
psi plugin test <path> [--json]
psi plugin eval <path> --ablation with-without [--suite <file>] [--json]

# Invoke or inspect sandboxed Tier-2 capability projections from CLI or child shells
psi cap list [--namespace <ns>] [--json]
psi cap schema <namespace> <fn>
psi cap <namespace> <fn> --json '{"key":"value"}'
```

Inside interactive Psionic Code sessions:
- **`/plugins`** — Opens the TUI **Extension Control Center** (`pluginsControlCenter.ts`) showing `<namespace>/<name>`, trust tier, `~N tok` startup estimate, quarantine state, and toggle/approve actions.
- **`/plugin-studio`** — Conversational plugin scaffolding, Reach/Restraint suite generation, and candidate skill-draft review (`~/.psionic/plugin-studio/drafts/`).
