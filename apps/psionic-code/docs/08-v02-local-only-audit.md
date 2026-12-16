# 08 — Psionic Code v0.2 Strict Local-Only Audit & Feature-Flag Architecture

> **Canonical Baseline Audited:** `origin/main` @ `ac8e56b9f7` (`apps/psionic-code/`: 127 source files, 48 test files + transitive import closure of 98 files in `@openagentsinc/agent` & `@openagentsinc/shared` and 11 files in `@openagentsinc/effect-acp`)
> **Bundler Verified Against:** Bun `1.4.0` (`bun build --compile`)
> **Audit Date:** 2026-12-16
> **Release Mandate** *(v0.1.x already shipped with cloud code; v0.2 is the strict local-only release, with cloud features preserved in-tree for v0.3+)*:
> 1. **Zero cloud code shipped in v0.2:** the compiled v0.2 binary / npm artifact physically contains **0 bytes** of cloud auth, cloud inference, BYOK gateway, remote-control, self-hosted runner, OTLP telemetry, web-search/fetch, or self-updater code (dead-code eliminated at build time and verified by an automated 4-layer purity gate).
> 2. **Zero outbound server calls at runtime:** everything stays strictly on the user's device (`127.0.0.1` / `::1` / `localhost` loopback IPC, local Unix sockets, and stdio only), enforced by a process-wide 6-layer runtime loopback guard plus network-denied bash host sandboxing.
> 3. **Preserve 100% of v0.3 code in-tree:** do **not** delete cloud, auth, remote, OTLP, or web-tool source files from the repository — isolate them cleanly behind compile-time feature flags + `#capabilities/cloud` subpath imports so `tsc --noEmit` and `test:cloud` keep v0.3 green while `build:npm` and `test:local` ship and verify pure local-only v0.2.

---

## 1. Executive Summary & Local-Only Scorecard

| Audited Dimension | Total | Keep Pure Local | Modify / Localize / Loopback-Pin | Gate / Exclude from v0.2 Bundle |
| :--- | ---: | ---: | ---: | ---: |
| **Outbound Network, Socket & Subprocess Surfaces** (`NET-01..44`) | **44** | **8** *(pure loopback/stdio)* | **9** *(3 critical loopback-bypass fixes + 6 installer/runtime splits)* | **27** *(14 Cat-1 Cloud + 13 Cat-2 External Web/BYOK)* |
| **Built-in Slash Commands** (`contracts/command.ts`) | **51** | **35** | **11** | **5** (`/login`, `/logout`, `/whoami`, `/provider`, `/remote-control`) |
| **CLI Subcommands & Entry Modes** (`src/cli.ts`) | **22** | **12** | **4** | **6** (`login`, `logout`, `whoami`, `provider`, `update`, `self-hosted-runner`) |
| **CLI Flags** (`src/cli.ts`) | **64** | **39** | **6** | **19** |
| **Environment Variables** (`src/**/*.ts`) | **70** | **40** | **10** *(loopback-only)* | **20** *(ignored in v0.2)* |
| **TUI Chrome, Pickers, Onboarding & Defaults** | **14** | **4** | **9** | **1** *(auth/cloud action handlers)* |
| **Core Runtime, Tool & Service Modules** (`src/{auth,chat,systemone,tools,mcp,hooks,plugins,remote,daemon,proxy,policy,telemetry,runtime,modes}/`) | **82** | **46** | **25** | **11** *(auth, remote/*, proxy/*, otel, webSearchTool, authCli, updateCli)* |

### 1.1 Thirteen Hidden Network Leakage Traps Found in `origin/main`

> [!CAUTION]
> Every single leak below exists in `origin/main` (`ac8e56b9f7`) and would silently violate "nothing calls to any servers" if we merely hid `/login` and `--cloud`.

1. **Boot-Time Cloud Token Refresh & Model Catalog Probe (`NET-01`, `NET-07`):** `cli.ts:273`, `chatApp.ts:336`, and `provider.ts:742, 1112` default `executionMode` to `"auto"`. If `~/.openagents/psionic-code/auth.json`, `~/.openagents/cli/tokens/default`, or `OPENAGENTS_TOKEN` exists, **every boot** silently calls `POST https://openagents.com/api/auth/refresh` and `GET https://openagents.com/api/v1/models`.
2. **Boot-Time BYOK & Custom Provider `/models` Probes (`NET-15`, `NET-16`):** Any `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `FIREWORKS_API_KEY`, or `OPENCODE_API_KEY` in the shell, or any remote entry in `providers.json`, is automatically discovered and probed on boot.
3. **Keyless `websearch` Leakage to `https://mcp.exa.ai/mcp` (`NET-18`):** `ChatSession` registers `websearch` on every depth-0 session (`session.ts:1296`). Even with **zero API keys configured**, `webSearchTool.ts:171` silently falls back to keyless `POST https://mcp.exa.ai/mcp`, leaking user queries to a third-party server on the first search tool call.
4. **Default-Enabled `webfetch` Outbound DNS + HTTP (`NET-17`):** `ChatSession` registers `webfetch` by default (`session.ts:1284`), issuing `dns.lookup()` + public HTTP `GET` with `User-Agent: PsionicCode/0.1 (+https://openagents.com)`. (`webfetch` explicitly blocks localhost — it is public-internet-only.)
5. **Silent Runtime Auto-Download of 86.3 MB PQ4A LoRA (`NET-28`):** Booting or selecting `local/pq4a` calls `ensureLocalPsionicServer()` → `ensureLoraFileOnDisk()` (`localPsionic.ts:435-501`), which **automatically runs `PsionicModelStore` (PirateFace REST, NostrFace WebSockets, 6 public BitTorrent trackers, `openagents-swarm` P2P) and falls back to `https://huggingface.co/...`** — and **crashes offline boot** even when stock `local/psionic-qwen4-35b-a3b` is already on disk!
6. **Silent Runtime Auto-Upgrade of `psionic-qwen4-serve` from GitHub Releases (`NET-29`):** Inside `ensureLocalPsionicServer()` (`localPsionic.ts:761-781`), if `~/.openagents/bin/psionic-qwen4-serve --help` lacks `--dflash2`, it silently invokes `ensurePsionicReleaseBinaries()` → `GET https://github.com/OpenAgentsInc/psionic/releases/download/...` (stalling offline boot on DNS/TLS timeouts).
7. **Silent End-of-Turn OTLP Telemetry Exfiltration (`NET-12`):** `LazyOtlpExporter` (`telemetry/otel.ts:251, 261-268`) activates automatically whenever `OTEL_EXPORTER_OTLP_ENDPOINT` is present in the user's shell environment and the workspace is trusted (`optedIn !== false` defaults `undefined` to `true`), silently POSTing traces & metrics at the end of every turn (`session.ts:5975`).
8. **Tier-1 Remote Managed Policy Fetch (`NET-13`):** `policy/managedPolicy.ts:511-662` issues an outbound HTTP `GET` if `PSIONIC_MANAGED_POLICY_URL` is present in the environment.
9. **Three Loopback Remote-Redirect Bypasses (`NET-35`, `NET-38`, `NET-39`):**
   - `--base-url`, `PSIONIC_BASE_URL`, `OA_PSIONIC_QWEN4_URL`, `OA_PSIONIC_ERGO_LOCAL_URL`, and `OA_PSIONIC_ERGO_URL` have **zero loopback validation** (`provider.ts:1114-1157`).
   - `/decision url <URL>`, `OA_PSIONIC_DECISION_URL`, and `PSIONIC_DECISION_URL` accept arbitrary remote `http(s)://` URLs with **zero loopback validation** (`decisionGate.ts:649-666`, `systemOneDecision.ts:272-296`).
   - `PsionicDaemonClient` connects to `options.url` (`daemon/client.ts:50, 80, 273`) without verifying `isLoopbackBaseUrl(options.url)` even if `state.json` was tampered with.
10. **Lifecycle HTTP Hooks & Plugin Sneak-Through (`NET-20`, `plugins/loader.ts:492-583`):** Any user/project/plugin `settings.json` or `plugin.json` declaring a `"type": "http"` hook silently executes `dns.lookup` + outbound `POST` on lifecycle events; plugins can also declare remote `transport: "http"` MCP servers.
11. **Remote HTTP/SSE MCP Servers + OAuth Discovered from Other Agent Configs (`NET-19`):** `McpManager` discovers `.mcp.json`, `.cursor/mcp.json`, and other local agent configs; connecting to an HTTP server triggers remote JSON-RPC and OAuth 2.1 PKCE/DCR/token refresh.
12. **Silent Cloud Model Escalation, Fallback URLs & Bogus Cloud Pricing (`chatApp.ts`, `session.ts`, `costLedger.ts`):**
    - `chatApp.ts:2705, 2887` hardcode `baseUrl: "https://openagents.com/api/v1"` in fallback unconnected `ChatSession`.
    - `session.ts:6124-6143, 7087, 7395-7416` escalate stalled turns to `google/gemini-4-neon` (`hybrid-delegate`), and `session.ts:1611-1627` + `subagent.ts:1785` advertise OpenAgents Cloud `neon`/`carbon` inside the system prompt and `agent` tool schema.
    - `costLedger.ts:29-37` (`LOCAL_PROVIDERS`) omits `psionic-pq4a`, `psionic-qwen4`, `psionic-inkling`, `psionic-ergo`, `psionic-serve`, `psionic-pylon`, causing local turns to fall through to `$1.00/$4.00` cloud pricing!
13. **`bash` Tool Host Sandbox Does Not Block Outbound Network (`hostShellSandbox.ts`):** `hostShellSandboxEnabled` defaults to **`false`** (`session.ts:1060-1064`), and even when enabled, macOS Seatbelt (`L505-550`) uses `(allow default)` with **no `(deny network*)`** and Linux `bwrap` (`L567-576`) omits **`--unshare-net`**.

---

## 2. Exhaustive Outbound Network & Server Call Forensics (`NET-01` .. `NET-44`)

### 2.1 Category 1 — OpenAgents Cloud & Proprietary Server Calls (14 Surfaces — DCE-Exclude / Gate)

| ID | File & Line(s) | Call / Hostname / Mechanism | Trigger | v0.2 Action | Exact Guard |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `NET-01` | `src/auth/openagentsAuth.ts:25, 120-132, 236-253, 315-352` | `POST https://openagents.com/api/auth/refresh` (and `OPENAGENTS_API_ORIGIN`) | Boot / auto / 401 | **DCE-exclude** | Exclude `openagentsAuth.ts` via `#capabilities/cloud` |
| `NET-02` | `src/auth/openagentsAuth.ts:370-427` | `GET https://openagents.com/api/auth/me` (account & credits) | `whoami` / `/whoami` | **DCE-exclude** | Gate command & module |
| `NET-03` | `src/auth/openagentsAuth.ts:18, 26, 200-218, 444-618` | `GET .../workos/config`, browser `open` to `https://api.workos.com/user_management/authorize`, `POST .../workos/exchange` | `login` / `/login` / `setup` | **DCE-exclude** | Gate command & module |
| `NET-04` | `src/auth/openagentsAuth.ts:623-703` | `POST .../workos/magic/start` & `.../magic/verify` | `login --email` / `/login email` | **DCE-exclude** | Gate command & module |
| `NET-05` | `src/auth/openagentsAuth.ts:708-787` | `GET .../api/auth/me` & `POST .../api/auth/revoke` | `login --api-key` / `logout` | **DCE-exclude** | Gate command & module |
| `NET-06` | `src/modes/authCli.ts:23-148`, `src/cli.ts:1571-1587`, `src/tui/chatApp.ts:2261-2364, 2451` | CLI/TUI login/logout/whoami wrappers | User command | **DCE-exclude** | Guard dynamic `import()` under `__PSIONIC_FEATURE_CLOUD__` |
| `NET-07` | `src/chat/provider.ts:408-425, 799-841, 2841-2871`; `src/tui/chatApp.ts:2705, 2887` | `GET https://openagents.com/api/v1/models`, `POST .../chat/completions`, 401 token refresh, hardcoded fallback `baseUrl` | Boot / auto / turn | **DCE-exclude** | Lock `mode = "local"`, move cloud discovery to `cloud.live.ts`, replace `chatApp.ts` fallback URL with `127.0.0.1:8093/v1` |
| `NET-08` | `src/chat/rsiMode.ts:904-1006, 1490-1590`; `src/chat/session.ts:1321`; `src/tui/chatApp.ts:2805, 3331` | `POST https://openagents.com/api/v1/invoke` (`rsi_cloud` tool, `--rsi-cloud`, `/rsi cloud`) | Built-in tool / cmd | **DCE-exclude** | Split into `src/chat/rsiCloud.ts`; do not register `rsi_cloud` |
| `NET-09` | `src/remote/{transport.ts,remoteControl.ts}`; `src/chat/session.ts:3879-3915`; `src/chat/commandRegistry.ts:1743-1771` | `POST uploadUrl` (`ResilientRemoteBridge` / `RemoteControlBridge`) | `/remote-control` | **DCE-exclude** | Gate `src/remote/*` behind `__PSIONIC_FEATURE_REMOTE__` |
| `NET-10` | `src/remote/runner.ts:135-445`; `src/cli.ts:1715-1726` | `POST ${coordinatorUrl}/v1/runners/{poll,events,complete}` | `self-hosted-runner` | **DCE-exclude** | Gate subcommand behind `__PSIONIC_FEATURE_REMOTE__` |
| `NET-11` | `src/modes/updateCli.ts:35-36, 194-336`; `src/cli.ts:1553-1566` | `GET https://releases.openagents.com/psionic-code/latest.json` + asset download | `update` | **DCE-exclude** | Gate subcommand behind `__PSIONIC_FEATURE_UPDATER__` |
| `NET-12` | `src/telemetry/otel.ts:233-364`; `src/chat/session.ts:1098-1105, 5943-5975` | `POST ${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/{traces,metrics}` | **Auto (every turn)** if env var set | **DCE-exclude** | Return no-op exporter from `cloud.disabled.ts`; ignore `OTEL_EXPORTER_OTLP_ENDPOINT` |
| `NET-13` | `src/policy/managedPolicy.ts:499-600` | Tier-1 Remote Managed Policy `GET ${PSIONIC_MANAGED_POLICY_URL}` | Auto / env | **Flag-disable** | Disable Tier-1 HTTP fetch when `!__PSIONIC_FEATURE_CLOUD__` (keep Tiers 2–4 local MDM/files) |
| `NET-14` | `packages/agent/src/providers/systemOneDecision.ts:315-327`; `src/chat/decisionGate.ts:80-87, 658-665` | `POST ${cloudOrigin}/api/v1/systemone` cloud fallback | Config | **Flag-disable** | Hard-pin `allowCloudFallback = false`; never pass `cloudOrigin`/`cloudApiKey` |

### 2.2 Category 2 — Third-Party Cloud APIs, BYOK & External Web Access (13 Surfaces — Gate / Loopback-Pin)

| ID | File & Line(s) | Call / Hostname / Mechanism | Trigger | v0.2 Action | Exact Guard |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `NET-15` | `src/chat/provider.ts:843-895, 988-1006, 2788` | BYOK env keys: `api.anthropic.com`, `api.openai.com`, `openrouter.ai`, `api.fireworks.ai`, `opencode.ai/inference` | Boot / auto if env key set | **DCE-exclude** | Move into `cloud.live.ts`; ignore cloud API key env vars |
| `NET-16` | `src/chat/customProviders.ts:50-146, 224-545`; `src/chat/provider.ts:897-986`; `src/cli.ts:1659-1665` | Custom providers (`providers.json`, presets `opencode`/`opencode-go`/`fireworks`, arbitrary URLs) | Boot / `/provider` | **DCE-exclude** *(or loopback-only)* | Gate `/provider` behind `__PSIONIC_FEATURE_CLOUD__` (and enforce `isLoopbackBaseUrl()` on any local `providers.json` entries read) |
| `NET-17` | `src/tools/extraTools.ts:6, 395-485, 518-664`; `src/chat/session.ts:1283-1285` | `webfetch` tool: outbound `dns.lookup()` + public HTTP(S) `GET` (explicitly blocks localhost) | Built-in tool | **DCE-exclude** | Split `extraTools.ts` → `todoTools.ts` + `webFetchTool.ts`; omit `webfetch` when `!__PSIONIC_FEATURE_WEB_TOOLS__` |
| `NET-18` | `src/tools/webSearchTool.ts:150-277, 362-506`; `src/chat/session.ts:1295-1297` | `websearch`: `api.exa.ai`, **keyless `mcp.exa.ai/mcp`**, `api.tavily.com`, `api.parallel.ai`, `api.firecrawl.dev` | Built-in tool (**zero keys needed!**) | **DCE-exclude** | Omit `websearch` when `!__PSIONIC_FEATURE_WEB_TOOLS__` (also drops `@opencode/plugin` + `@opencode/schema` from bundle!) |
| `NET-19` | `src/mcp/client.ts:540-820, 1008-1185, 1385-1565`; `packages/agent/src/mcp/{mcpGatewayHelpers,mcpTypes}.ts` | Remote HTTP/SSE MCP + OAuth 2.1 PKCE/DCR/token refresh (`mcp.linear.app`, `api.githubcopilot.com/mcp/`, etc.) | `/mcp`, `--mcp`, plugins | **Loopback-pin + Gate OAuth** | Allow `stdio` (and loopback `127.0.0.1`/`localhost` HTTP); hard-reject non-loopback URLs; dynamically import `mcpGatewayHelpers.ts` only under `__PSIONIC_FEATURE_WEB_TOOLS__` |
| `NET-20` | `src/hooks/runner.ts:162, 490-624`; `src/plugins/loader.ts:492-506` | `type: "http"` lifecycle webhook hooks (`dns.lookup` + public `POST`) | Auto on hook events | **Flag-disable** | Fail closed on `backend === "http"` in both `plugins/loader.ts` and `hooks/runner.ts` when `!__PSIONIC_FEATURE_WEB_TOOLS__` |
| `NET-21` | `src/hooks/runner.ts:670-760` | `type: "prompt"` lifecycle hooks (`POST ${endpoint.baseUrl}/chat/completions`) | Auto on hook events | **Loopback-pin** | Assert `isLoopbackBaseUrl(endpoint.baseUrl)` |
| `NET-22` | `src/chat/subagentSummary.ts:224-269, 380-490` | Subagent summary inference (currently falls back to Cloud Carbon!) | Auto during subagent | **Loopback-pin** | Remove Cloud Carbon branch; assert `isLoopbackBaseUrl(endpoint.baseUrl)` |
| `NET-23` | `src/proxy/egressProxy.ts:487-774` | `ZeroSecretEgressProxy` forwarding HTTP/HTTPS & raw TCP `CONNECT` externally | Library / opt-in | **DCE-exclude** | Gate `src/proxy/` behind `__PSIONIC_FEATURE_REMOTE__` |
| `NET-24` | `src/runtime/network.ts:550-680` | `createHardenedFetch()` corporate `HTTP_PROXY`/`HTTPS_PROXY` tunnel + mTLS | Helper | **Loopback-pin** | Keep `ensureLoopbackNoProxy()` (critical for local servers!); gate remote proxy tunnel helpers |
| `NET-25` | `src/chat/tbench.ts:422-498, 736-745`; `packages/agent/src/q/tbench/{tbenchCatalog,tbenchRuntime}.ts` | `/bench sync` (`git clone/fetch https://github.com/harbor-framework/terminal-bench.git`) & `docker pull` | `/bench sync`, `/bench run` | **Flag-disable** | Disable auto-sync, `/bench sync`, and `docker pull` in strict offline v0.2 (require pre-synced local catalog & local images) |
| `NET-26` | `packages/agent/src/tools/githubTools.ts` *(transitive via `systemone/toolSurface.ts:14` → `dynamicTools.ts`)* | `fetch("https://api.github.com/...")` (currently dead/uncalled, imported only for 2 string constants!) | Dead transitive import | **DCE-exclude** | Inline `GET_DYNAMIC_TOOLS_NAME` / `CALL_DYNAMIC_TOOL_NAME` in `toolSurface.ts` to sever `githubTools.ts` completely |
| `NET-27` | `packages/effect-acp/src/transports/{http,ws}.ts` *(transitive barrel import in `modes/acp.ts:40`)* | ACP client HTTP/WS transports (uncalled; `acp.ts` uses stdio only) | Unreachable barrel | **Tree-shake** | Import stdio/rpc subpaths or confirm metafile drops `http.ts` & `ws.ts` |

### 2.3 Category 3 — Artifact / Model / Binary Downloads (6 Surfaces — Block at Runtime!)

> [!IMPORTANT]
> **Runtime vs. Explicit Model Setup Distinction:** `NET-28` and `NET-29` fire **automatically during normal runtime model boot** (`ensureLocalPsionicServer`) and MUST be removed from runtime paths unconditionally. For `NET-30..33` (`psionic-code setup` / `models install`), see **Scope Decision #1 (§7)**: either ship v0.2 100% air-gapped (users bring local weights / sidecars bundled in npm optionalDeps) OR scope downloads strictly to an explicit user-invoked installer command (`models install`) with zero P2P/cloud fallback.

| ID | File & Line(s) | Call / Hostname / Mechanism | Trigger | v0.2 Action | Exact Guard |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `NET-28` | `src/chat/localPsionic.ts:38-41, 435-501, 742-749` | **Runtime auto-download** of 86.3 MB PQ4A LoRA via `PsionicModelStore` (P2P + HF) & direct `fetch("https://huggingface.co/OpenAgents/psionic-qwen4-abliterated/...")` | **Auto on `local/pq4a` boot!** | **BLOCK at runtime** | Only list `local/pq4a` when `pq4aLoraPresent === true` (or fall back to stock `local/psionic-qwen4-35b-a3b`); zero network I/O in `ensureLocalPsionicServer()` |
| `NET-29` | `src/chat/localPsionic.ts:761-781` → `packages/agent/src/sidecars/binaryResolver.ts:26-31, 149-221` | **Runtime auto-upgrade** of `psionic-qwen4-serve` from `https://github.com/OpenAgentsInc/psionic/releases/download/...` when `--help` lacks `--dflash2` | **Auto on Qwen4/PQ4A boot!** | **BLOCK at runtime** | Remove `ensurePsionicReleaseBinaries()` call from `ensureLocalPsionicServer()`; use bundled/local binary only |
| `NET-30` | `src/modes/setupCli.ts:210-377, 383-639`; `src/cli.ts:1644-1658, 1792-1818` | First-run onboarding wizard + `setup` / `models install` (downloads packs & binaries, offers Cloud skip, writes `swarmSeeding: true`) | Boot (empty models) & user cmd | **Split offline vs explicit install** | Remove Cloud skip & `swarmSeeding: true`; skip wizard when any loopback server is already running; never auto-download on boot |
| `NET-31` | `packages/agent/src/sidecars/{store,storeIo,ggufInspector,catalog}.ts` | `PsionicModelStore` HTTP Range fetches from `https://huggingface.co/...` | `downloadLocalModelPack` & `NET-28` | **Gate to explicit installer** | Never instantiate `PsionicModelStore` on chat/headless/ACP/daemon runtime paths |
| `NET-32` | `packages/agent/src/sidecars/{piratefaceClient,nostrfaceClient}.ts` | PirateFace (`https://pirateface.co`), NostrFace (`wss://relay[2].nostrface.co`), 6 public BitTorrent trackers | Inside `PsionicModelStore` | **Gate / Disable P2P** | Sever from all runtime paths; optionally disable P2P trackers completely in v0.2 |
| `NET-33` | `packages/agent/src/sidecars/{swarmSeedManager,swarmOperations}.ts` | Spawns `openagents-swarm` P2P binary (UDP/TCP DHT, trackers, peer mesh) | Model download | **Gate to explicit installer** | Never spawn `openagents-swarm` during runtime; stop persisting `swarmSeeding: true` |

### 2.4 Category 4 — Pure Loopback Local IPC (11 Surfaces — Keep + Harden)

| ID | File & Line(s) | Mechanism | Trigger | v0.2 Action | Exact Guard |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `NET-34` | `src/chat/provider.ts:332-355, 750-797, 1009-1088` | Hardcoded `127.0.0.1` probes (`:8093` Qwen4/PQ4A, `:18794` Inkling, `:8091` Ergo, `:8090`, `:8081`, `:18197` Pylon, `:11434` Ollama, `:1234` LM Studio; recommend adding `:8080` llama.cpp & `:8000` vLLM) | Boot / auto | **Allow** | Already hardcoded `127.0.0.1` |
| `NET-35` | `src/chat/provider.ts:1114-1157, 1320-1326, 2788`; `src/cli.ts:1217` | `--base-url`, `PSIONIC_BASE_URL`, `OA_PSIONIC_*_URL` (**ZERO loopback check today!**) | Boot / CLI / env | **Loopback-pin (CRITICAL)** | Enforce `isStrictLoopbackUrl(url)` (`http://` + `127.0.0.1`/`localhost`/`::1`, no userinfo) |
| `NET-36` | `src/chat/localPsionic.ts:360-413, 613-616, 731-850, 959-1020` | Spawns local `psionic-qwen4-serve` (`:8093`), `psionic-inkling-serve` (`:18794`), `psionic-decision-serve` (`:8094`) on `127.0.0.1` | Boot / auto | **Allow** *(after fixing `NET-28`/`29`)* | Validate `OA_PSIONIC_DECISION_PORT` is `1..65535` |
| `NET-37` | `src/chat/provider.ts:3433-3525`; `packages/agent/src/providers/qwen4WorkspaceContext.ts` | Local Qwen4 `/v1/prefix-prewarm` & `/v1/workspace-context` (`allowRemote: false` default) | Auto | **Allow** | Assert `allowRemote: true` is never passed |
| `NET-38` | `src/chat/decisionGate.ts:649-666, 1244`; `packages/agent/src/providers/systemOneDecision.ts:190-371` | `/decision url`, `OA_PSIONIC_DECISION_URL`, `PSIONIC_DECISION_URL` (**ZERO loopback check today!**) | Boot / cmd / env | **Loopback-pin (CRITICAL)** | Enforce `isStrictLoopbackUrl()` before calling `resolveDecisionEndpoint()` |
| `NET-39` | `src/daemon/{server,client}.ts` | Loopback `127.0.0.1` session daemon with `0o600` token (`client.ts` skips `options.url` host check!) | `daemon`, `ps`, `attach`, `logs`, `stop`, `rm` | **Loopback-pin** | Enforce `isStrictLoopbackUrl()` in `readDaemonStateFile()` AND `PsionicDaemonClient` constructor; lock `server.ts:432` default mode to `"local"` |
| `NET-40` | `src/mcp/client.ts:866`; `src/modes/mcpServer.ts` | Stdio MCP client & inverted stdio MCP server (`mcp serve`) | User cmd | **Allow** | Pure stdin/stdout pipes |
| `NET-41` | `src/modes/acp.ts` | Bidirectional stdio ACP JSON-RPC 2.0 server (`acp`) | User cmd | **Allow** | Force `mode = "local"`, `cloudAuth = undefined` |
| `NET-42` | `src/tools/lspTools.ts`; `packages/agent/src/lspNamespace.ts` | Local stdio LSP / `coax check` | Tool | **Allow** | Pure local process |
| `NET-43` | `src/inspector/{vite.config,data,app}.ts` | Inspector dev server bound strictly to `127.0.0.1:4389` | Dev cmd | **Allow** | Already loopback-pinned |
| `NET-44` | `src/tools/containerTools.ts:1569, 1687` | Local `docker exec` + container VNC socket | Tool (container) | **Loopback-pin** | Restrict VNC host to loopback/container-local |

### 2.5 Transitive Workspace Package Verification
- **`@openagentsinc/agent`** (35 direct imports → 62 transitive files): 6 network-bearing clusters audited above (`systemOneDecision.ts`, `binaryResolver.ts`, `sidecars/store*` + PirateFace/NostrFace/Swarm, `mcpGatewayHelpers.ts`/`mcpTypes.ts`, `tbenchCatalog`/`tbenchRuntime`, and dead transitive `githubTools.ts` via `dynamicTools.ts`). All other 24 files (`gitCheckpointer`, `lspNamespace`, `verifiedMemory`, `fileStateCache`, `executeBatch`, `workspaceTools`, `secretScrub`, `harness/*`, etc.) are **100% pure local**.
- **`@openagentsinc/shared`** (7 direct → 36 transitive files): **ZERO** runtime network calls (`fetch`/`http`/`net`/`tls`/`dns`/`WebSocket`); embedded URLs are pure metadata/schema constants only.
- **`@openagentsinc/effect-acp`** (1 barrel → 11 files): `transports/http.ts` & `ws.ts` are unused by stdio `acp.ts`; verify bundler tree-shakes them out of `v02-metafile.json`.

---
## 3. User-Facing Surfaces v0.2 Action Matrix (Commands, CLI, Env Vars & TUI)

### 3.1 Built-In Slash Commands (All 51 Commands in `src/contracts/command.ts`)

Because `CommandRegistry.formatHelp()` and `src/tui/autocomplete.ts` derive dynamically from registered descriptors, excluding gated commands when `!__PSIONIC_FEATURE_CLOUD__` automatically hides them from `/help`, `/` autocomplete, and `parseSlashCommand`.

| Action | Count | Exact Commands & Required v0.2 Changes |
| :--- | ---: | :--- |
| **Gate / Disable in v0.2** | **5** | **`/login`**, **`/logout`**, **`/whoami`**, **`/provider`** (`/providers`), **`/remote-control`** — exclude from `BUILTIN_COMMANDS`, `promptQueue.ts` immediate allowlists, and `chatApp.ts` action handlers. |
| **Modify / Localize** | **11** | **`/model`** (strip Cloud & Custom BYOK sections, `resolveKnownCloudModel`, and `/login` copy); **`/mode`** (lock execution mode to `local`; scope `/mode` strictly to permission modes); **`/config`** (remove `executionMode: auto\|cloud\|local` toggle; localize `reasoningEffort` description); **`/status`** (remove `Account:` row & `account` description; show `Mode: local`); **`/usage`** (remove `Estimated USD` / `$0.00` columns; show token, prompt-cache & local throughput breakdown); **`/agents`** (remove `neon\|carbon` cloud subagent lines, system-prompt cloud advertisement `session.ts:1611`, and `agent` tool schema cloud examples `subagent.ts:1785`); **`/rsi`** (strip `--cloud`, `--cap`, `cap` subcommand, `rsi_cloud` tool, and USD reserve-floor copy; keep local `--budget <tokens>` & 3-split Dev/Confirm/Vault loop); **`/decision`** (pin `/decision url` to loopback; hard-lock `allowCloudFallback = false`); **`/effort`** (change description to `"local models"`); **`/mcp`** (allow `stdio` + loopback HTTP only; block remote HTTP/SSE & OAuth PKCE); **`/bench`** (disable silent Cloud Neon escalation `session.ts:6124, 7087`; gate `/bench sync` & `docker pull` in strict offline mode). |
| **Keep Pure Local** | **35** | `/help`, `/resume`, `/sessions`, `/fork`, `/compact`, `/find`, `/diff`, `/export`, `/theme`, `/vim`, `/tui`, `/harness`, `/memory`, `/codemode`, `/tools`, `/coordinator`, `/skills`, `/reload-plugins`, `/output-style`, `/goal`, `/persistent`, `/todos`, `/tasks`, `/cron`, `/workflows`, `/permissions`, `/hooks`, `/sandbox`, `/trust`, `/checkpoint`, `/checkpoints`, `/rewind`, `/log`, `/clear`, `/exit`. |

### 3.2 CLI Subcommands, Flags & Environment Variables (`src/cli.ts`)

- **CLI Subcommands — Gate / Disable in v0.2 (6):** `login`, `logout`, `whoami`, `provider` (`providers`), `update`, `self-hosted-runner` (remove from `formatHelp()`, return exit code `2` with `"<cmd> is not included in Psionic Code v0.2 (local-only build)."`).
- **CLI Subcommands — Modify / Localize (4):** default TUI (default `mode = "local"`), `-p`/`--print` (lock `mode = "local"`, gate `--rsi-cloud`/`--rsi-cap`/`--max-budget-usd`), `acp` (lock `mode = "local"`, `cloudAuth = undefined`), `setup` / `models` (strip Cloud escape hatch, persist `mode: "local"`, replace Cloud login fallback errors with local hardware/loopback guidance).
- **CLI Subcommands — Keep Pure Local (12):** `resume`, `export`, `replay-policy`, `mcp serve`, `daemon`, `ps`, `attach`, `logs`, `stop`, `respawn`, `rm`, `--version`/`--help`.
- **CLI Flags — Gate / Disable in v0.2 (19):** `--cloud`, `--mode` (reject `cloud`/`auto`; optionally allow `--mode local` as no-op), `--rsi-cap`, `--rsi-cloud`, `--max-budget-usd`, `--email`, `--provider`, `--api-key`, `--no-browser`, `--url`/`--coordinator-url`, `--token`, `--runner-mode`, `--poll-ms`, `--once`, and `update`-scoped `--check`/`--version V`/`--release-url`.
- **CLI Flags — Modify / Localize (6):** `--local` (no-op default), `-m`/`--model` (update `--help` examples to `local/pq4a, local/psionic-inkling-2-mini`), `--subagent-model` (`local/pq4a, inherit`), `--base-url` (enforce `isStrictLoopbackUrl()`), `--effort` (drop `"cloud &"`), `--mcp` (local `stdio` / loopback only).
- **CLI Flags — Keep Pure Local (39):** `--server`, `--standalone`, `--daemon-dir`, `--daemon-port`, `--since-seq`, `--limit`, `--harness`, `--subagent-effort`, `--theme`, `--fullscreen`, `--classic`/`--split-footer`, `--goal`, `--goal-budget`, `--rsi`, `--rsi-bench`, `--max-continuations`, `--persistent`, `--coordinator`, `--policy`, `--trust-workspace`, `--system`, `-p`/`--print`/`--headless`, `--output-format`, `--json`, `--json-schema`, `--max-turns`, `--cwd`, `--perm`/`--permission-mode`, `--resume`, `-o`/`--output`, `-f`/`--format`, `--atif`, `--jsonl`, `--md`, `--no-redact`, `--force`, `--traces`, `--export-lora`, `--export-nip-opt`, `--bare`, `-v`/`-h`.
- **Environment Variables — Ignored in v0.2 (20):** `OPENAGENTS_TOKEN`, `OPENAGENTS_API_KEY`, `OPENAGENTS_API_ORIGIN`, `OPENAGENTS_BASE_URL`, `OA_CONTROL_PLANE_ORIGIN`, `OA_API_ORIGIN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `FIREWORKS_API_KEY`, `OPENCODE_API_KEY`, `PSIONIC_API_KEY`, `OA_PSIONIC_ERGO_API_KEY`, `PSIONIC_RUNNER_URL`, `PSIONIC_RUNNER_TOKEN`, `PSIONIC_UPDATE_MANIFEST_URL`, `PSIONIC_MANAGED_POLICY_URL`, `PSIONIC_MANAGED_POLICY_TOKEN`, `PSIONIC_FORCE_REMOTE_SETTINGS_REFRESH`, `OTEL_EXPORTER_OTLP_ENDPOINT` (+ `OTEL_EXPORTER_OTLP_HEADERS`/`OTEL_SERVICE_NAME`).
- **Environment Variables — Loopback-Pinned in v0.2 (10):** `PSIONIC_BASE_URL`, `OA_PSIONIC_QWEN4_URL`, `OA_PSIONIC_ERGO_LOCAL_URL`, `OA_PSIONIC_ERGO_URL`, `OA_PSIONIC_DECISION_URL`, `PSIONIC_DECISION_URL` (plus keep `NO_PROXY` loopback protection in `ensureLoopbackNoProxy()`).

### 3.3 TUI Chrome, HUD, Pickers & Preferences Defaults

| Surface | Exact File & Line(s) | v0.2 Local-Only Fix |
| :--- | :--- | :--- |
| **Unconnected fallback `ChatSession`** | `src/tui/chatApp.ts:2702-2707, 2884-2889` | Replace hardcoded `"https://openagents.com/api/v1"` with `"http://127.0.0.1:8093/v1"`. |
| **Header & connection error prompts** | `chatApp.ts:2242-2246, 2925-2928`; `provider.ts:1299` | Replace `"Run /login for OpenAgents Cloud..."` with `"No local Psionic server found. Run 'psionic-code setup' or point --base-url http://127.0.0.1:<port>/v1."` |
| **Footer HUD & Cost Ledger** | `interactivePickers.ts:1192-1278`; `telemetry/costLedger.ts:29-49, 302-318` | Add `p.startsWith("psionic-")` & `"llamacpp"` to `LOCAL_PROVIDERS`; in v0.2 omit `~$Y.YY` / `Estimated USD` completely and show `PQ4A · local · cache 84% · ~48.2 tok/s`. |
| **`/model`, `/config`, `/mcp` pickers** | `interactivePickers.ts:293-627`; `autocomplete.ts:291-356` | Filter `/model` & `/model ` popover to local models only; remove `executionMode` row from `/config`; restrict `/mcp` to `stdio` + loopback and localize empty-state hint. |
| **First-run onboarding (`setupCli.ts`)** | `modes/setupCli.ts:63-72, 210-258, 356, 414-549, 619-622` | Banner → `"Psionic Local Coding Agent"`; remove Cloud skip (`[3]`/`s`), `runCloudSetupStep`, and `hasByokEnvKey`; persist `mode: "local"` (never `"auto"`); skip wizard whenever any live loopback server is already listening. |
| **Stale `preferences.json` coercion** | `chat/preferences.ts:20, 53`; `chat/subagent.ts:752-787` | Coerce saved `mode: "auto"\|"cloud"` → `"local"`, ignore saved remote `baseUrl`/`provider`, and sanitize stale cloud `subagentModel` (e.g. `"neon"`) back to `"inherit"` with a non-fatal warning so `agent(...)` never hard-fails! |

---

## 4. Core Runtime, Tools & Offline Boot Behavior

### 4.1 Built-In Tools in v0.2 Local-Only
- **Excluded / Not Registered (3):** `webfetch` (`extraTools.ts`), `websearch` (`webSearchTool.ts` — closes keyless `mcp.exa.ai` leak!), and `rsi_cloud` (`rsiMode.ts`).
- **Kept & Hardened (1):** `bash` (`packages/agent/src/tools/workspaceTools.ts` + `hostShellSandbox.ts`): enable host shell sandbox **by default** in v0.2 (`session.ts:1060-1064`) AND add **network-deny default** to `hostShellSandbox.ts` — macOS Seatbelt `(deny network*)` + `(allow network* (local ip "localhost:*"))` and Linux `bwrap --unshare-net` (with explicit user override if local dev commands intentionally require LAN/web).
- **Kept Pure Local (All Others):** `read`, `write`, `edit`, `list`, `glob`, `grep`, `env_info`, `todowrite`, `todoread`, `read_pdf`, `lsp`, `agent` (local models only), `send_message`, `list_agents`, `task_stop`, `cron_create`/`list`/`delete`, `sleep`, `workflow`, `execute_batch`, `skill`, `get_dynamic_tools`/`call_dynamic_tool`, `get_goal`/`create_goal`/`update_goal`, `rsi_loop_state`/`rsi_record_experiment`/`rsi_update_loop`, and container/VNC tools (when container bound).

### 4.2 Offline Boot & Local Server Auto-Discovery
1. **Psionic Native Metal/CUDA Servers (Primary):** Auto-discover running servers on `127.0.0.1` (`:8093` Qwen4/PQ4A, `:18794` Inkling, `:8091` Ergo, `:8090`, `:8081`, `:18197` Pylon) and auto-boot installed on-disk packs from `~/.openagents/models/` + bundled sidecars **without ever issuing network downloads** (`NET-28` & `NET-29` removed from `ensureLocalPsionicServer()`).
2. **Offline PQ4A LoRA Fallback:** If Qwen4 base GGUF is installed on disk without `adapter_model.safetensors`, boot stock `local/psionic-qwen4-35b-a3b` cleanly instead of crashing on a Hugging Face download.
3. **Localhost OpenAI-Compatible Servers:** Keep Ollama (`127.0.0.1:11434/v1`) and LM Studio (`127.0.0.1:1234/v1`) probes, and add **llama.cpp (`127.0.0.1:8080/v1`)** and **vLLM (`127.0.0.1:8000/v1`)** to `OTHER_LOCAL_PROBES` (`provider.ts:350`) so any local inference server works zero-config offline.
4. **System One (`src/systemone/*` + `decisionGate.ts`):** Works 100% offline already — if `psionic-decision-serve` (`127.0.0.1:8094`) is installed, it runs locally; if absent, every gate degrades gracefully to deterministic local heuristics with `allowCloudFallback` hard-pinned to `false`. Strip `cloud_standard`/`cloud_frontier` tiers from `router.ts` (keeping `detectSecretsOrPii` + `local_fast`/`local_deep` profiling) and downgrade `hybrid-delegate` → `full-local` in `containerTactics.ts`.

---

## 5. Compile-Time DCE, Feature-Flag & Runtime Loopback Guard Architecture

### 5.1 Empirically Verified Bun `1.4.0` DCE Rules (Why Naive Feature Flags Leak!)
Controlled `Bun.build()` tests against the workspace's Bun `1.4.0` proved three traps that silently defeat dead-code elimination:
1. **Indirect `export const FEATURE_CLOUD = false` in `src/features.ts` FAILS cross-module DCE** — Bun keeps the imported cloud module and all its string literals.
2. **Dotted `--define FEATURES.cloud=false` FAILS DCE** on imported objects because the bundler renames imported bindings.
3. **Static `import { fn } from "./cloud.ts"` LEAKS** even inside `if (false)` because Effect `Schema.Struct(...)` / `new Set(...)` top-level declarations are side-effectful.

**Two Proven Zero-Byte DCE Patterns (Verified 0 bytes + 0 `metafile.inputs` in Bun `1.4.0`):**
- **Pattern A (Async seams — CLI subcommands, TUI handlers, onboarding):** Direct global ambient `--define` wrapping dynamic `import()`:
  ```ts
  if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
    const { runLoginCli } = await import("./modes/authCli.ts")
    return await runLoginCli(parsed)
  }
  ```
- **Pattern B (Synchronous seams — `ChatSession`, `CommandRegistry`, `provider.ts`):** Package subpath `"imports"` + `--conditions`:
  ```json
  // apps/psionic-code/package.json
  "imports": {
    "#capabilities/cloud": {
      "psionic-cloud": "./src/capabilities/cloud.live.ts",
      "default": "./src/capabilities/cloud.disabled.ts"
    }
  }
  ```
  Works identically across **Bun `1.4.0` (`bun build --conditions=psionic-cloud`)**, **Node 24**, **Vitest (`resolve.conditions`)**, and **TypeScript (`moduleResolution: "Bundler"`)**. `cloud.disabled.ts` uses `import type` ONLY (zero runtime imports of any cloud/remote/web/otel/updater file) and returns `undefined`/no-op stubs; `cloud.live.ts` wires every v0.3 implementation cleanly.

### 5.2 Ambient Feature Flags (`src/features.d.ts` + `src/features.ts`) & Module Splits
```ts
// apps/psionic-code/src/features.d.ts
declare const __PSIONIC_BUILD_PROFILE__: "local-only" | "cloud" | undefined
declare const __PSIONIC_FEATURE_CLOUD__: boolean | undefined      // OpenAgents Gateway, WorkOS auth, BYOK, custom remote providers, Cloud RSI
declare const __PSIONIC_FEATURE_WEB_TOOLS__: boolean | undefined  // webfetch, websearch, HTTP hooks, remote HTTP MCP OAuth
declare const __PSIONIC_FEATURE_REMOTE__: boolean | undefined     // remote-control bridge, self-hosted-runner, egress proxy
declare const __PSIONIC_FEATURE_OTEL__: boolean | undefined       // OTLP HTTP telemetry export
declare const __PSIONIC_FEATURE_UPDATER__: boolean | undefined    // releases.openagents.com self-updater
```
All flags default to **`false` (`local-only`)** when undefined (fail-closed!).

**Three surgical module splits to sever mixed local/cloud static edges without deleting a single line of v0.3 code:**
1. `src/tools/extraTools.ts` → `src/tools/todoTools.ts` (pure local) + `src/tools/webFetchTool.ts` (network); keep `extraTools.ts` as a v0.3 re-export shim.
2. `src/runtime/loopback.ts` → extract pure `isStrictLoopbackHost()` / `isStrictLoopbackUrl()` out of `src/chat/customProviders.ts`.
3. `src/chat/rsiCloud.ts` → extract `invokeOpenAgentsRsiAction()` + `rsi_cloud` tool out of `src/chat/rsiMode.ts` (severing `openagentsAuth.ts` from local RSI).
4. Split `src/index.ts` (pure local exports only) vs `src/index.cloud.ts` (exported as `"./cloud"` in `package.json`, re-exporting `src/index.ts` + all v0.3 cloud/remote/otel/updater/web-tool modules for `test:cloud`).
5. Inline `GET_DYNAMIC_TOOLS_NAME` / `CALL_DYNAMIC_TOOL_NAME` in `src/systemone/toolSurface.ts` to sever dead transitive `packages/agent/src/tools/githubTools.ts`.

### 5.3 Build & Test Profile Matrix

| Profile | Command | Flags / Conditions | Result |
| :--- | :--- | :--- | :--- |
| **`local-only` (DEFAULT v0.2)** | `pnpm --dir apps/psionic-code build:npm` / `test:local` | All `__PSIONIC_FEATURE_*__=false`, default condition (`cloud.disabled.ts`) | Ships **0-byte cloud-free v0.2 binaries**; runs local test suite + loopback guard tests + 4-layer purity verification |
| **`cloud` (v0.3 preserved)** | `pnpm --dir apps/psionic-code test:cloud` *(or `build:npm --profile cloud`)* | All `__PSIONIC_FEATURE_*__=true`, `--conditions=psionic-cloud` (`cloud.live.ts`) | Keeps all 48 test files (including all 23 v0.3 cloud/auth/remote/otel/updater/websearch tests) continuously green |
| **Typecheck (Both Profiles)** | `pnpm --dir apps/psionic-code check` | `tsc --noEmit` | Typechecks BOTH `cloud.disabled.ts` and `cloud.live.ts` + every preserved v0.3 file |

### 5.4 Six-Layer Runtime Defense-in-Depth Loopback Guard (`src/runtime/localOnlyGuard.ts`)
Installed at the very top of `main()` in `src/cli.ts` and `src/daemon/server.ts` whenever `!__PSIONIC_FEATURE_CLOUD__` (`{ lock: true }` freezing patched globals in production so no plugin or dependency can unpatch them):
1. **Strict loopback predicate:** canonicalizes via `new URL()`, allows ONLY `localhost`, `::1`, `::ffff:127.0.0.1`, and dotted-quad `127.0.0.0/8` (rejecting `0.0.0.0`, `[::]`, octal/hex tricks, `localhost.evil.com`, `127.0.0.1.nip.io`).
2. **`globalThis.fetch`:** enforces loopback host AND forces `redirect: "manual"` internally (up to 5 hops), re-validating every `Location` header so a local service cannot 302-bounce traffic to a remote host.
3. **`globalThis.WebSocket`:** enforces `ws:`/`wss:` + strict loopback host.
4. **`node:http` & `node:https` (`request`/`get`):** allows local Unix `socketPath`; enforces strict loopback on all TCP hosts.
5. **`node:net` (`Socket.prototype.connect`, `connect`, `createConnection`) & `node:tls` (`connect`):** lowest-level TCP/TLS trap allowing Unix IPC paths (`opts.path`) and strict loopback TCP only.
6. **`node:dgram` (`send`/`connect`) & `Bun.connect`:** blocks non-loopback UDP and Bun native TCP sockets.

Any violation throws `LocalOnlyNetworkBlockedError` (`code: "PSIONIC_LOCAL_ONLY_NETWORK_BLOCKED"`).

### 5.5 Four-Layer Automated Bundle Purity Gate (`scripts/verify-local-bundle.ts`)
Wired directly into `scripts/build-npm.ts` (fails build non-zero on any leak; writes `dist/npm/purity-receipt.json`) and enforced by `scripts/publish-npm.ts` (refuses publish without a passing receipt matching `package.json` version):
1. **Layer 1 — Bun Metafile Graph Audit (`v02-metafile.json`):** Asserts **0** forbidden files in `metafile.inputs` (`openagentsAuth.ts`, `authCli.ts`, `updateCli.ts`, `src/remote/`, `src/proxy/`, `otel.ts`, `webSearchTool.ts`, `webFetchTool.ts`, `customProviders.ts`, `rsiCloud.ts`, `cloud.live.ts`, `webSearchPlugin.ts`, `mcpGatewayHelpers.ts`, `githubTools.ts`, `@opencode/plugin`, `@opencode/schema`).
2. **Layer 2 — Plain-JS Bundle String Scan (`v02-inspect.js`):** Asserts **0** case-insensitive occurrences of `api.openagents.com`, `openagents.com/api`, `staging.openagents.com`, `releases.openagents.com`, `api.workos.com`, `workos`, `openagentsAuth`, `runLoginCli`, `updateCli`, `RemoteControlBridge`, `self-hosted-runner`, `egressProxy`, `api.anthropic.com`, `api.openai.com`, `openrouter.ai`, `api.fireworks.ai`, `opencode.ai/inference`, `api.exa.ai`, `mcp.exa.ai`, `api.tavily.com`, `api.firecrawl.dev`, `api.parallel.ai`, `mcp.linear.app`, `LazyOtlpExporter`, `OTEL_EXPORTER_OTLP_ENDPOINT`.
3. **Layer 3 — Compiled Native Binary Byte Scan (`dist/npm/psionic-code-*/bin/psionic-code[.exe]`):** Scans raw executable `Buffer` for the exact same forbidden literals to prove `--compile` matched JS DCE.
4. **Layer 4 — Compiled Host Binary Live Smoke Test:** Runs the compiled binary confirming `--version` exits `0`, `--help` has 0 mentions of `login`/`--cloud`/`update`/`self-hosted-runner`, `login` and `--cloud` exit `2`, and `-p "hi" --base-url https://api.openai.com/v1` fails closed with zero packets sent.

---

## 6. Re-Scoping the Round-2 Parity Roadmap (`07-round-2-parity-gap-analysis.md`) for v0.2 Local-Only

How all **32 Round-2 issues (`R2-01`..`R2-32`)** map onto **v0.2 (Strict Local-Only)** vs. **v0.3 (Cloud Enabled)**:

| v0.2 Disposition | Count | Round-2 Issue IDs & Exact Local-Only Adjustments |
| :--- | ---: | :--- |
| **NEW P0 Prerequisite (`R2-00`)** | **1** | **`R2-00` [P0] — v0.2 Local-Only Feature-Flag Boundary, Bun DCE Split, 6-Layer Loopback Guard, Network-Denied Bash Sandbox & 4-Layer Bundle Purity Gate** *(lands FIRST before Wave 1/2 release packaging!)* |
| **Keep Full Scope in v0.2 (Pure Local)** | **21** | `R2-02` (Persistent Bash/AST/Host Image Read/Grep), `R2-03` (Real Myers+Word Inline Diffs), `R2-06` (Bidirectional NDJSON/Auto-Print/Headless Slash), `R2-07` (Composer/Vim/`!bash`), `R2-08` (Terminal Shell/Selection/OSC 0/9/9;4/Context Meter), `R2-09` (Streaming Bash/Collapsed Read-Search/`Ctrl+O`/Toasts), `R2-10` (Modal Stack/Approval Feedback/Trust/Rewind/Plan/`AskUserQuestion`), `R2-11` (`/context`/`/doctor`/`/init` — `/doctor` checks local Metal/Decision/ripgrep/sandbox only), `R2-12` (3-tab `/config`, `/model` effort slider, `/permissions` 5-tab), `R2-13` (`/tasks`, `/diff`, `/copy`, `/resume`), `R2-14` (`?` overlay, `/help`, `/keybindings`), `R2-16` (HUD badges, Sticky Header, `Ctrl+Z`, OSC 8 links), `R2-17` (Stdio JSON-RPC LSP + plugin `lspServers`), `R2-21` (Full Vim/Kill-Ring/Atomic Pills/Drag-and-Drop/JSONL History), `R2-25` (Local IDE Lockfile WS Bridge on `127.0.0.1` only), `R2-26` (Themes/OSC 11/Responsive Layout), `R2-27` (Ghost Text/Global Search/History Modal), `R2-28` (Task DAG/Teams/NotebookEdit/Glob/SyntheticOutput), `R2-31` (Long-tail local cmds/a11y — omit `/desktop` cloud & `/session` QR), `R2-32` (Long-tail local tools/polish — omit `remote_trigger`) |
| **Adapt / Shrink for v0.2 Local-Only** | **9** | **`R2-01`:** failover targets secondary **local** loopback server (e.g. `:8093` → `:18794`) instead of cloud.<br>**`R2-04`:** omit `--fallback-model` cloud routing; pin `--base-url` to loopback; keep all local CLI flags (`-c`, `-r`, `--permission-mode`, `--allowedTools`, `--append-system-prompt`, `--add-dir`, `-w`, `-d`).<br>**`R2-05`:** `mcp add/list/remove` & `--mcp-config` allow `stdio` + loopback HTTP only.<br>**`R2-15`:** `/cost` shows local token/cache/duration/LOC (no USD); `/review` & `/security-review` operate on local `git diff`/`git log` (no `gh` API calls in offline mode).<br>**`R2-18`:** MCP resources/prompts/elicitation over `stdio`/loopback only (gate OAuth 2.1 to v0.3).<br>**`R2-19`:** keep `enter_worktree`/`exit_worktree` & `task_output` in v0.2; **defer `WebFetch` & `WebSearch` upgrades to v0.3**.<br>**`R2-20`:** keep Microcompact, mid-turn attachments, `agent`/async hooks & local events in v0.2 (keep `type: "http"` hooks gated to v0.3).<br>**`R2-22`:** keep local `--plugin-dir`, `plugin validate|list|enable|disable`, `--bare`, env overrides & local OpenTUI onboarding; **defer remote marketplace downloads to v0.3**.<br>**`R2-23`:** keep local modals (`/hooks`, `/agents`, `/skills`, `/memory`, `/sandbox`, `/team`, `/export`, safety guards); **defer `/login`, `/remote-control` QR & online marketplace tabs to v0.3**.<br>**`R2-24`:** terminal `/voice` uses **100% local Metal Whisper/Parakeet** (`runtime/dictation/`) with zero cloud STT fallback.<br>**`R2-29`:** keep local LLM auto-memory synthesis, skill hot-reload, local tool renderers; omit `WebFetch`/`WebSearch` renderers in v0.2.<br>**`R2-30`:** keep `/stats`, `/tag`, `/branch`, `/clear`, `/effort`, `/terminal-setup`, `completion`, `--bg`, `--tmux`; **defer `/pr-comments`, `ssh`, `auth status`, `remote-control` CLI, `install`, `--sdk-url` to v0.3**. |
| **Defer Entirely to v0.3 (Cloud)** | **0 full issues** *(features cleanly isolated inside adapted issues above)* | All OpenAgents Cloud auth/billing, BYOK gateways, `webfetch`/`websearch`, remote HTTP MCP OAuth, `type: "http"` hooks, remote-control bridge, self-hosted runner, OTLP exporter, self-updater, and online plugin marketplace stay intact in-tree under `--conditions=psionic-cloud` for v0.3. |

---

## 7. Concrete Scope Decisions Needed Before Implementing `R2-00`

1. **One-Time Model Pack Installation (`NET-30..33`):** How should v0.2 users obtain local model weights?
   - **Option A (Strictest Air-Gap):** `psionic-code` itself makes **zero** external network calls even in `setup`/`models install`; users bring local GGUF/safetensors files (`~/.openagents/models/`), pre-bundled installer packs, or an already-running local server (`psionic-qwen4-serve`, Ollama, llama.cpp, LM Studio, vLLM).
   - **Option B (Zero-Runtime-Network + Explicit Opt-In Download):** Normal runtime (TUI, `-p`, ACP, MCP serve, daemon) is 100% air-gapped & loopback-locked, while an explicit user-invoked `psionic-code models install <pack>` command temporarily permits HTTPS downloads from pinned Hugging Face / GitHub Release URLs (still disabling P2P trackers & cloud auth).
2. **`bash` Tool Sandbox Network Default (`hostShellSandbox.ts`):** Should v0.2 enable the OS shell sandbox with **outbound network denied by default** (macOS Seatbelt `(deny network*)` + localhost allow; Linux `bwrap --unshare-net`) so even LLM-run `bash` commands cannot call external servers unless the user explicitly disables it? *(Recommended: **Yes**, with a clear `/sandbox` toggle for local `npm`/`cargo` installs when desired.)*
3. **Localhost Third-Party Inference Servers:** Confirm auto-probing Ollama (`:11434`), LM Studio (`:1234`), llama.cpp (`:8080`), and vLLM (`:8000`) on `127.0.0.1` alongside native Psionic Metal servers (`:8093`, `:18794`, `:8094`), while strictly blocking all non-loopback `--base-url` targets in v0.2.
4. **`/bench` (`tbench.ts`) in v0.2:** Keep `/bench` in local-only mode (local Docker + pre-synced catalog, disabling `/bench sync` GitHub fetch and `docker pull`), or gate `/bench` out of the v0.2 consumer binary entirely?
