/**
 * Canonical agent-executable onboarding router (`GET /AGENTS.md`) and focused
 * workflow playbooks (`GET /agents/<slug>.md`).
 *
 * Design rules:
 *  - `/AGENTS.md` stays <= 250 lines: a tight Detect -> Act -> Verify router so
 *    external agents never waste context loading unrelated subsystems.
 *  - Every workflow is CLI/JSON/HTTP-first (no "click Settings -> Tab 3" walls).
 *  - Explicit safety & cost boundaries: local Agent Q is $0.00 zero-auth; never
 *    echo bearer tokens or `oat1_` invites; ask before paid cloud spend.
 */

export const AGENTS_MD_MAX_LINES = 250
export const AGENTS_DOCS_LAST_UPDATED = "2026-12-07"

const cleanOrigin = (origin: string): string =>
  origin.trim().replace(/\/+$/, "") || "https://openagents.com"

export type AgentPlaybookSlug =
  | "local-q"
  | "gpu-tunnels"
  | "delegation"
  | "mcp-and-handoff"
  | "slack"
  | "cloud"
  | "rsi"

export interface AgentPlaybookEntry {
  readonly slug: AgentPlaybookSlug
  readonly path: `/agents/${AgentPlaybookSlug}.md`
  readonly title: string
  readonly summary: string
  readonly body: (origin: string) => string
}

const withFrontmatter = (
  meta: {
    readonly title: string
    readonly description: string
    readonly canonical: string
  },
  body: string
): string =>
  [
    "---",
    `title: ${meta.title}`,
    `description: ${meta.description}`,
    `canonical: ${meta.canonical}`,
    `last-updated: ${AGENTS_DOCS_LAST_UPDATED}`,
    "---",
    "",
    body.trim(),
    ""
  ].join("\n")

export const AGENT_PLAYBOOKS: ReadonlyArray<AgentPlaybookEntry> = [
  {
    slug: "local-q",
    path: "/agents/local-q.md",
    title: "Local Agent Q & Desktop Control Plane",
    summary:
      "Detect/launch OpenAgents Desktop, local Qwen4 (`$0.00`, zero auth), `desktop-control.json`, `oa-desktop agent-q`, and `/v1/*` HTTP.",
    body: (origin) => {
      const o = cleanOrigin(origin)
      return `# Local Agent Q & Desktop Control Plane

Run local coding turns with Agent Q (\`agent-q/agent-q\`, \`$0.00\`, zero cloud auth) and steer OpenAgents Desktop via CLI, HTTP, or MCP.

## 1. Detect

\`\`\`sh
oa-desktop doctor --json
\`\`\`

OpenAgents Desktop writes a \`0600\` loopback discovery file at \`~/.openagents/desktop-control.json\` containing \`baseUrl\`, \`mcpUrl\`, \`openAiBaseUrl\`, \`bearerToken\`, \`pid\`, \`activeCwd\`, and \`selectedModel\`.
- Override path with \`OPENAGENTS_DESKTOP_CONTROL_FILE\` or \`--control-file PATH\`.
- **Never** print \`bearerToken\` into chat, logs, or commits.

## 2. Act

### Run a local coding turn (headless or synced to Desktop UI)
\`\`\`sh
oa-desktop agent-q status --json
oa-desktop agent-q run "Inspect git status and run unit tests" --cwd "$PWD" --json
oa-desktop agent-q run "Fix failing tests" --cwd "$PWD" --sync-ui --stream
\`\`\`

### Steer, inspect, or interrupt an active session
\`\`\`sh
oa-desktop agent-q sessions --json
oa-desktop agent-q steer "Focus on tests/auth.test.ts first" --session <SESSION_ID> --json
oa-desktop agent-q interrupt --session <SESSION_ID> --json
oa-desktop agent-q ledger --session <SESSION_ID> --json
\`\`\`

### Control the live Desktop UI
\`\`\`sh
oa-desktop agent-q ui select-model agent-q/agent-q --json
oa-desktop agent-q ui set-cwd "$PWD" --json
oa-desktop agent-q ui new-chat --json
oa-desktop agent-q ui focus --json
\`\`\`

### Loopback HTTP & OpenAI-Compatible API
Read \`baseUrl\` and \`bearerToken\` from \`~/.openagents/desktop-control.json\` in code (never echo the token):
- \`GET /v1/status\` — Desktop, sidecar (\`max_slots\`, \`mtp_ready\`), and routing health
- \`GET /v1/models\` — Available local & delegated models
- \`POST /v1/chat/completions\` — OpenAI-compatible streaming SSE chat endpoint
- \`GET /v1/agent-q/sessions\` / \`POST /v1/agent-q/sessions\` — List or create sessions
- \`POST /v1/ui/control\` — Live UI control (\`select-model\`, \`set-cwd\`, \`set-routing\`, \`new-chat\`, \`focus\`)
- \`POST /mcp/openagents\` — Local Streamable HTTP MCP control plane

## 3. Verify

Confirm \`oa-desktop agent-q status --json\` reports \`ok: true\` and \`selectedModel: "agent-q/agent-q"\` (or your chosen model).

Back to router: [\`${o}/AGENTS.md\`](${o}/AGENTS.md)
`
    }
  },
  {
    slug: "gpu-tunnels",
    path: "/agents/gpu-tunnels.md",
    title: "Split Inference & Cloud GPU E2EE Tunnels",
    summary:
      "Decouple Brain (inference GPU) from Hands (tool repo) over Tailscale (`:47110`/`:47109`) or zero-Tailscale E2EE Cloud GPUs (`oat1_`).",
    body: (origin) => {
      const o = cleanOrigin(origin)
      return `# Split Inference & Cloud GPU E2EE Tunnels

Agent Q decouples **Brain** (inference GPU) from **Hands** (workspace tool execution). Stream inference from a Tailscale workstation or an ephemeral Cloud GPU while executing tools in the user's local repo (or vice versa).

## Safety Rules
- **Never** print or log an \`oat1_\` invite token; always pass it via \`--infer-invite-stdin\`.
- Confirm with the user before provisioning any paid cloud GPU VM.

## 1. Detect Current Route & Hosts

\`\`\`sh
oa-desktop agent-q infer status --json
oa-desktop agent-q hosts --infer --refresh --json
\`\`\`

## 2. Option A — Tailscale GPU Workstation (Private Tailnet)

Qualify a discovered Tailscale host (e.g. a Linux RTX 4080 box running \`openagents-host\` on \`:47110\`):
\`\`\`sh
oa-desktop agent-q hosts --qualify <HOST_LABEL_OR_ID> --json
\`\`\`

Route Brain to the remote GPU while keeping Hands local in \`$PWD\`:
\`\`\`sh
oa-desktop agent-q ui set-routing --inference-host <HOST_LABEL_OR_ID> --exec-host local --cwd "$PWD" --json
\`\`\`

Or set routing per turn:
\`\`\`sh
oa-desktop agent-q run "Run tests and fix failures" --inference-host <HOST_LABEL_OR_ID> --exec-host local --cwd "$PWD" --json
\`\`\`

## 3. Option B — Zero-Tailscale Cloud GPU E2EE Tunnel (\`oat1_\`)

On any ephemeral Linux CUDA VM (GCP Spot RTX PRO 6000, RunPod, Lambda, Vast.ai — zero Tailscale, zero inbound firewall ports), the user or provisioning script runs the signed bootstrapper:
\`\`\`sh
curl -fsSL https://tunnel.openagents.com/gpu | sh -s -- --model qwen4-35b-a3b-q4km --zdr --ttl 4h
\`\`\`
That prints a single-use \`oat1_...\` Claim-and-Pin E2EE invite (X25519 + HKDF-SHA256 + ChaCha20-Poly1305, optional P2P Direct-UDP hole-punch + Confidential Computing attestation).

Connect Desktop to the cloud GPU without exposing the invite in argv:
\`\`\`sh
printf '%s\\n' "$OA_INFER_INVITE" | oa-desktop agent-q infer connect --infer-invite-stdin --json
\`\`\`

Disconnect and return to local inference:
\`\`\`sh
oa-desktop agent-q infer disconnect --json
\`\`\`

In-chat slash commands (Desktop/Web): \`/infer status\`, \`/infer connect\`, \`/infer local\`, \`/infer disconnect\`, \`/exec local\`.

## 4. Verify

Run \`oa-desktop agent-q infer status --json\` (or \`GET /v1/agent-q/infer/status\`) and verify \`inferenceTarget\` matches the remote host/tunnel and \`executionTarget\` matches the intended workspace host.

Back to router: [\`${o}/AGENTS.md\`](${o}/AGENTS.md)
`
    }
  },
  {
    slug: "delegation",
    path: "/agents/delegation.md",
    title: "Sovereign External Delegation (Antigravity & Claude SDK)",
    summary:
      "Discover and delegate isolated worktree patches to Google Antigravity (`agy acp` warm pool) and Anthropic Claude Agent SDK.",
    body: (origin) => {
      const o = cleanOrigin(origin)
      return `# Sovereign External Delegation (Antigravity & Claude SDK)

Agent Q can stay the local \`$0.00\` orchestrator (with \`0\` KV-prefix invalidations) and delegate targeted tasks to **Google Antigravity** (\`agy acp\` warm pool) or **Anthropic Claude Agent SDK** inside confined dirty-tree worktrees verified by Class-E \`oa-exec-diff-verify\`.

## Safety Rules
- Always set \`SSH_CONNECTION=1\` when running diagnostic \`agy\` CLI commands so macOS \`open\` does not hijack the browser.
- Default to \`--mode worktree_patch\` (or \`read_only\`) so candidate edits are verified before 3-way landing.
- Confirm before incurring metered external API cost with Claude if the user has not requested it.

## 1. Detect Available Delegates

\`\`\`sh
oa-desktop agent-q delegates --json
\`\`\`

Check \`GET /v1/agent-q/delegates\` via the control server for discovered \`agy\` and \`claude\` versions and warm-pool readiness.

## 2. Act — Delegate a Task

### Delegate to Google Antigravity (\`agy\`)
\`\`\`sh
oa-desktop agent-q delegate antigravity "Refactor parser error recovery" \\
  --mode worktree_patch \\
  --verify "pnpm test" \\
  --cwd "$PWD" \\
  --json
\`\`\`

### Delegate to Claude Agent SDK (\`claude\`)
\`\`\`sh
oa-desktop agent-q delegate claude "Audit SQL query parameterization in src/db/" \\
  --mode read_only \\
  --cwd "$PWD" \\
  --json
\`\`\`

### In-chat slash commands
- \`/agy <prompt>\` — Delegate directly to Google Antigravity
- \`/claude <prompt>\` — Delegate directly to Claude Agent SDK

### Direct HTTP API
- \`GET /v1/agent-q/delegates\` — List discovered external delegates
- \`POST /v1/agent-q/delegate\` — Execute a bounded delegation turn (\`provider\`, \`prompt\`, \`mode\`, \`verify\`, \`cwd\`)

## 3. Verify

Confirm the JSON response includes \`ok: true\`, a non-empty verification result (when \`--verify\` is provided), and clean patch application or read-only report without leaving stray worktrees.

Back to router: [\`${o}/AGENTS.md\`](${o}/AGENTS.md)
`
    }
  },
  {
    slug: "mcp-and-handoff",
    path: "/agents/mcp-and-handoff.md",
    title: "Zero-Secret MCP Gateway, Local Import & Workspace Handoff",
    summary:
      "Last-hop `/mcp/up/<serverId>` credential injection, local MCP discovery, `handoff.v1` git bundles, and `Edit from here` rewind.",
    body: (origin) => {
      const o = cleanOrigin(origin)
      return `# Zero-Secret MCP Gateway, Local Import & Workspace Handoff

OpenAgents injects MCP credentials only at the last hop (\`/mcp/up/<serverId>\`) with \`< 10 ms\` SSE revocation so neither models nor sandboxes see raw tokens.

## 1. Detect Local MCP & Desktop Control Plane

\`\`\`sh
oa-desktop doctor --json
\`\`\`

Desktop exposes its local Streamable HTTP MCP control server at the \`mcpUrl\` inside \`~/.openagents/desktop-control.json\` (default \`http://127.0.0.1:<port>/mcp/openagents\`).
- Local MCP configs from Claude, Antigravity/Gemini, Cursor (JSONC), and Codex (TOML) are discoverable read-only by Desktop with \`\${VAR:-secret}\` scrubbing before import.

## 2. Act — Cloud & Local MCP Surfaces

- **Local Desktop MCP:** Connect to \`mcpUrl\` from \`~/.openagents/desktop-control.json\` with \`Authorization: Bearer <bearerToken>\` (read in code; never print token).
- **Hosted Control Plane MCP (\`2026-07-28\`):** \`POST ${o}/mcp\` (OAuth 2.1 + RFC 9728 discovery at \`${o}/.well-known/oauth-protected-resource\`).
- **Progressive Gateway MCP (5 constant-size tools):** \`POST ${o}/mcp/gateway\` (\`skills\`, \`search\`, \`describe\`, \`call\`, \`execute\`).

## 3. Act — Isolated Worktrees & Cross-Host Handoff

Create or inspect isolated per-thread git worktrees on a connected desktop host:
\`\`\`sh
oa-desktop worktree ensure --repo OWNER/REPO --branch feat/fix --thread <THREAD_ID> --json
oa-desktop worktree list --thread <THREAD_ID> --json
oa-desktop worktree status --thread <THREAD_ID> --json
oa-desktop worktree remove --thread <THREAD_ID> --json
\`\`\`

- **Portable Handoff (\`openagents.workspace.handoff.v1\`):** Bundles git commits, index, and dirty worktree state when moving a session between hosts or environments.
- **Rewind (\`Edit from here\`):** Rewinds both file checkpoints (FIFO \`checkpointLane\`) and Agent Q's \`QSymbolicStateLedger\` together.

## 4. Verify

- Confirm \`oa-desktop worktree status --thread <THREAD_ID> --json\` returns clean branch/path state.
- Confirm \`${o}/.well-known/mcp/server-card.json\` returns \`200\` when integrating external MCP clients.

Back to router: [\`${o}/AGENTS.md\`](${o}/AGENTS.md)
`
    }
  },
  {
    slug: "slack",
    path: "/agents/slack.md",
    title: "Team Slack Coding Agent Setup & Operations",
    summary:
      "Generate Slack App manifests, validate skills/personas, bind channels to split GPUs, and run `oa:slack` locally or in prod.",
    body: (origin) => {
      const o = cleanOrigin(origin)
      return `# Team Slack Coding Agent Setup & Operations

Deploy OpenAgents in Slack with \`#authority\` Action Review, multiplayer teammate holds (\`"hold off"\` / \`"lift hold"\`), Draft-PR-only git guards, \`0\`-token thread Watches & Automations, zero-secret placeholder proxy, and per-channel \`(inferenceTarget, executionTarget)\` split bindings.

## 1. Detect & Validate Workspace

From an OpenAgents repo checkout (or workspace with \`SOUL.md\` / \`WORLD.md\` / skills):
\`\`\`sh
pnpm --dir apps/web oa:slack check
\`\`\`

## 2. Act — Generate Manifest, Warm Snapshots, or Test Locally

### Generate a ready-to-paste Slack App Manifest (Socket Mode or HTTP webhooks)
\`\`\`sh
pnpm --dir apps/web oa:slack manifest
pnpm --dir apps/web oa:slack manifest --http
\`\`\`
*Human 1-step handoff:* Installing a new Slack app into a workspace requires a Slack workspace admin to paste the generated YAML at \`https://api.slack.com/apps\` and complete OAuth install.

### Run a Slack-free local chat smoke against your persona & skills
\`\`\`sh
pnpm --dir apps/web oa:slack chat -p "Summarize repo health"
\`\`\`

### Warm content-addressed \`node24\` workspace snapshots
\`\`\`sh
pnpm --dir apps/web oa:slack snapshot create
\`\`\`

## 3. Verify

- Confirm \`pnpm --dir apps/web oa:slack check\` exits \`0\` with \`Validation passed\`.
- In production, verify Slack operations and per-channel bindings at \`${o}/teams?tab=slack\`.

Back to router: [\`${o}/AGENTS.md\`](${o}/AGENTS.md)
`
    }
  },
  {
    slug: "cloud",
    path: "/agents/cloud.md",
    title: "Optional Cloud Sandboxes, Projects v2 & REST API v1",
    summary:
      "Authenticate via OAuth 2.1 (`/auth.md`), run cloud Linux sandboxes, coordinate multi-repo Projects v2, and use `/api/v1/*`.",
    body: (origin) => {
      const o = cleanOrigin(origin)
      return `# Optional Cloud Sandboxes, Projects v2 & REST API v1

Local Agent Q requires **zero account and costs \`$0.00\`**. Use the hosted control plane at \`${o}\` when the user wants isolated cloud Linux sandboxes, multi-device sync (Web/iOS/Android/Desktop), or multi-repo Projects v2.

## 1. Detect Auth & Discovery Endpoints

\`\`\`sh
curl -fsSL ${o}/.well-known/oauth-authorization-server
curl -fsSL ${o}/.well-known/oauth-protected-resource/api/v1
\`\`\`

Read [\`${o}/auth.md\`](${o}/auth.md) for the full OAuth 2.1 / Bearer token walkthrough.
*Human 1-step handoff:* Initial account creation or browser OAuth consent requires the user to sign in at \`${o}/login\`.

## 2. Act — Inspect Connected Hosts, Chats & API

With \`OA_DESKTOP_TOKEN\` (or \`~/.openagents/desktop-bridge/bridge.env\`):
\`\`\`sh
oa-desktop hosts --json
oa-desktop exec --host <LABEL_OR_ID> --cwd "$PWD" -- git status
oa-desktop chats list --source all --limit 10 --json
\`\`\`

For typed REST integrations:
- OpenAPI 3.1 spec: \`${o}/openapi.json\`
- REST API index: \`${o}/api/llms.txt\`
- Control Plane MCP: \`POST ${o}/mcp\`
- Natural-language docs search: \`GET ${o}/ask?query=...\`

## 3. Verify

Confirm \`oa-desktop hosts --json\` returns \`200\` with the user's connected host records, or \`curl -fsSL ${o}/openapi.json\` returns valid OpenAPI 3.1 JSON.

Back to router: [\`${o}/AGENTS.md\`](${o}/AGENTS.md)
`
    }
  },
  {
    slug: "rsi",
    path: "/agents/rsi.md",
    title: "Recursive Self-Improvement as a Service (OpenAgents RSI)",
    summary:
      "Turnkey `/rsi`, `oa-pro rsi`, MCP `rsi_*`, and `@openagentsinc/workspace-sdk` (`sdk.rsi.*` & `sdk.surgery.*`) over sealed `Dev / Confirm / Vault` benchmarks in Cloud USD Credits.",
    body: (origin) => {
      const o = cleanOrigin(origin)
      return `# Recursive Self-Improvement as a Service (OpenAgents RSI)

Run calibrated 5-rung autonomous hillclimbing loops across repositories, coding agents, support/ops playbooks, company operators, browser workflows, and sovereign Psionic LoRAs, metered strictly in Cloud USD Credits (\`1 USD = 1_000_000\` USD-micros).

## Safety & Spend Rules
- **USD credits only:** All RSI budgets, cycle estimates, and ledgers use Cloud USD Credits (\`monthly_cap_usd_micros\`) with a protected \`$5.00\` (\`5000000\` USD-micros) account reserve floor kept untouched for interactive chat.
- **Confirm before paid shifts:** Present the Day-Zero calibration receipt and monthly USD cap before arming \`openagents.rsi.start\` / \`oa-pro rsi start\`.
- **Sealed holdouts & zero raw secrets:** Never read \`Confirm\` or \`Vault\` holdout splits from \`proposer\` or \`explorer\` principals (\`403 Forbidden\`), and never inject raw GitHub/API tokens into candidate sandboxes.

## 1. Detect — Check Cloud USD Credits, Tag Spend & Existing Loops

\`\`\`sh
oa-pro rsi status --json
openagents invoke openagents.billing.summarize_tag_usage \\
  --scope project --scope-id <PROJECT_ID> \\
  --input '{"tag":"rsi:<slug>"}'
\`\`\`

Optional local \`$0.00\` Rung 0-2 host check:
\`\`\`sh
oa-desktop doctor --json
\`\`\`

## 2. Act — Four Launched Control Surfaces

### Surface A — In-Chat Deterministic \`/rsi\` Slash Commands
\`\`\`text
/rsi [<goal> | status | pause | resume | run-shift | cap $<usd>]
\`\`\`
- \`/rsi Improve checkout p95 latency\` — Synthesizes benchmark, persists \`StoredRsiLoopRecord.autonomousMutatorSpec\`, and runs Day-Zero calibration.
- \`/rsi run-shift\` — Runs one bounded autonomous shift (\`L-D\` \`ReAnchor\` 5-fold group-CV, \`L-A..L-C\` patches, or \`L-F\` LoRA auto-forge) and emits a promotion or dead-end card.
- \`/rsi status\` · \`/rsi pause\` · \`/rsi resume\` · \`/rsi cap $30\` — Deterministic zero-LLM loop controls.

### Surface B — Terminal CLI (\`oa-pro rsi <onboard|calibrate|start|run-shift|status|pause|resume|cap|scorecard>\`)
\`\`\`sh
oa-pro rsi onboard --goal "Improve checkout p95 latency" --template T1_repo_performance \\
  --repo acme/checkout-service --golden "pnpm test" --bench "pnpm bench:json" \\
  --cap-usd 40 --workspace "$PWD" --json
oa-pro rsi calibrate --loop rsi_<LOOP_ID> --real-scorer --workspace "$PWD" --json
oa-pro rsi start     --loop rsi_<LOOP_ID> --json
oa-pro rsi run-shift --loop rsi_<LOOP_ID> --workspace "$PWD" --json
oa-pro rsi status    --loop rsi_<LOOP_ID> --json
oa-pro rsi cap       --loop rsi_<LOOP_ID> --usd 50 --json
oa-pro rsi pause     --loop rsi_<LOOP_ID> --json
oa-pro rsi resume    --loop rsi_<LOOP_ID> --json
oa-pro rsi scorecard --loop rsi_<LOOP_ID> --json
\`\`\`

### Surface C — MCP Tools (\`openagents-mcp\` & \`OpenAgentsEngine\` \`'rsi'\` Namespace)
Seven first-class MCP tools exposed on \`openagents-mcp\` (\`tools/list\` & \`tools/call\`) and \`OpenAgentsEngine\` (\`'rsi'\` toolset):
- \`rsi_onboard\` — Synthesize sealed \`Dev / Confirm (403) / Vault\` benchmark + create USD-capped loop
- \`rsi_start\` — Arm autonomous overnight shifts after Day-Zero calibration passes
- \`rsi_run_shift\` — Trigger an immediate bounded 5-rung shift with DSE 6-invariant verification
- \`rsi_status\` — Inspect champion score, calibration receipt, USD spend, and promoted wins
- \`rsi_pause\` / \`rsi_resume\` — Pause or resume shifts without losing ledger state
- \`rsi_set_cap\` — Adjust monthly Cloud USD Credit cap (\`monthly_cap_usd_micros\`)

### Surface D — TypeScript & Python \`@openagentsinc/workspace-sdk\` (\`sdk.rsi.*\` & \`sdk.surgery.*\`)
\`\`\`ts
// TypeScript (@openagentsinc/workspace-sdk)
const bench = await sdk.rsi.synthesizeBenchmark({ slug: "checkout-latency", template: "T1_repo_performance", ... })
const loop = await sdk.rsi.createLoop({ slug: "checkout-latency", benchmark_id: bench.benchmark_id, monthly_cap_usd_micros: 40_000_000 })
await sdk.rsi.calibrate({ loop_id: loop.loop.loop_id })
await sdk.rsi.start({ loop_id: loop.loop.loop_id })
const shift = await sdk.rsi.runShift({ loop_id: loop.loop.loop_id })
const jobs = await sdk.surgery.listJobs({})
\`\`\`
\`\`\`python
# Python (workspace_client.py — sdk.rsi.* & sdk.surgery.*)
loop = sdk.rsi.create_loop({"slug": "checkout-latency", "benchmark_id": bench["benchmark_id"], "monthly_cap_usd_micros": 40_000_000})
sdk.rsi.calibrate({"loop_id": loop["loop"]["loop_id"]})
sdk.rsi.run_shift({"loop_id": loop["loop"]["loop_id"]})
\`\`\`

### Underlying Action Bus (\`POST ${o}/api/v1/invoke\`)
Direct actions for \`T1_repo_performance\`..\`T6_custom_scorer\` (\`openagents.rsi.score.v1\`):
\`\`\`sh
openagents invoke openagents.rsi.synthesize_benchmark --scope project --scope-id <PROJECT_ID> --input '{"slug":"checkout-latency","template":"T1_repo_performance","repo_slug":"acme/checkout-service","golden_test_cmd":"pnpm test","bench_cmd":"pnpm bench:json","direction":"minimize","unit_label":"p95_ms"}'
openagents invoke openagents.rsi.create_loop          --scope project --scope-id <PROJECT_ID> --input '{"slug":"checkout-latency","benchmark_id":"rsib_<BENCHMARK_ID>","monthly_cap_usd_micros":40000000,"min_account_floor_usd_micros":5000000}'
openagents invoke openagents.rsi.calibrate            --scope project --scope-id <PROJECT_ID> --input '{"loop_id":"rsi_<LOOP_ID>"}'
openagents invoke openagents.rsi.start                --scope project --scope-id <PROJECT_ID> --input '{"loop_id":"rsi_<LOOP_ID>"}'
openagents invoke openagents.rsi.ledger               --scope project --scope-id <PROJECT_ID> --input '{"loop_id":"rsi_<LOOP_ID>"}'
\`\`\`
Read \`/workspace/rsi/<slug>/lessons.md\` before proposing new hypotheses so falsified dead ends are never repeated.

## 3. Verify

- Confirm \`openagents.rsi.calibrate\` (or \`oa-pro rsi calibrate\`) returns \`admitted: true\`, \`reason: "ok"\`, \`nullProbeCaughtFailure: true\`, \`confirmProtected403Verified: true\`, and \`baselineRepeatabilityCvBps <= maxRepeatabilityCvBps\`.
- Confirm \`openagents.rsi.status\` / \`oa-pro rsi status\` reports \`status: "active"\` and \`openagents.billing.summarize_tag_usage\` stays within \`monthly_cap_usd_micros\` with the \`$5.00\` account reserve floor intact.

Back to router: [\`${o}/AGENTS.md\`](${o}/AGENTS.md)
`
    }
  }
]

export const findAgentPlaybook = (slug: string): AgentPlaybookEntry | undefined =>
  AGENT_PLAYBOOKS.find((p) => p.slug === slug)

export const buildAgentPlaybookMd = (slug: AgentPlaybookSlug, origin: string): string => {
  const o = cleanOrigin(origin)
  const entry = findAgentPlaybook(slug)
  if (!entry) {
    throw new Error(`Unknown agent playbook: ${slug}`)
  }
  return withFrontmatter(
    {
      title: `OpenAgents Agent Playbook — ${entry.title}`,
      description: entry.summary,
      canonical: `${o}${entry.path}`
    },
    entry.body(o)
  )
}

/**
 * Canonical root agent router served at `GET /AGENTS.md` (and `/agents.md`).
 * Strictly kept <= 250 lines (`AGENTS_MD_MAX_LINES`) for lean context usage.
 */
export const buildAgentsMd = (origin: string): string => {
  const o = cleanOrigin(origin)
  const playbookRows = AGENT_PLAYBOOKS.map(
    (p) => `| [\`${p.path}\`](${o}${p.path}) | ${p.title} | ${p.summary} |`
  ).join("\n")

  return withFrontmatter(
    {
      title: "OpenAgents AGENTS.md — Canonical Agent Setup & Control Manual",
      description:
        "Machine-executable Detect -> Act -> Verify router for setting up and steering OpenAgents Desktop, local Agent Q, Split/Cloud E2EE GPUs, Antigravity/Claude delegation, MCP, and Slack.",
      canonical: `${o}/AGENTS.md`
    },
    `# OpenAgents — \`AGENTS.md\`

Canonical setup and steering manual for coding agents (Antigravity, Claude Code, Codex, Cursor, Agent Q). Point an agent here to detect, configure, and steer OpenAgents without clicking through UI menus.

## Safety & Cost Rules (Read First)

1. **Two-Track Local-first (\`$0.00\`, zero auth):** **Local** is the default track — Agent Q (\`agent-q/agent-q\` on \`psionic-qwen4-serve\`), local projects, memory, audio transcripts, and PQ vault run offline with no account and no cloud credits. **Pro** is opt-in, billed in USD credits with consent-gated sync (\`POST /api/sync/promote\`). Never force login or paid cloud actions unless the user asks.
2. **Never leak secrets:** Never echo \`bearerToken\` from \`~/.openagents/desktop-control.json\`, \`OA_DESKTOP_TOKEN\`, or \`oat1_\` GPU tunnel invites into chat, logs, or commits. Pass \`oat1_\` invites via \`--infer-invite-stdin\` only.
3. **Confirm paid spend & browser auth:** Ask before provisioning paid cloud GPU VMs, invoking metered external APIs, or opening interactive OAuth login (\`${o}/login\`).
4. **Safe \`agy\` probes:** Prefix diagnostic \`agy\` CLI checks with \`SSH_CONNECTION=1\` so macOS \`open\` never hijacks the user's browser.

## 1. Detect Current State (Run First)

Install the standalone zero-dependency \`oa-desktop\` helper if not already on \`PATH\`:
\`\`\`sh
mkdir -p ~/.openagents/bin && curl -fsSL ${o}/oa-desktop.cjs -o ~/.openagents/bin/oa-desktop && chmod +x ~/.openagents/bin/oa-desktop
export PATH="$HOME/.openagents/bin:$PATH"
\`\`\`

Run the single-shot read-only health & topology probe (never prints secrets):
\`\`\`sh
oa-desktop doctor --json
\`\`\`

- If \`desktopRunning: true\`, Desktop's loopback control plane is live at \`~/.openagents/desktop-control.json\` (\`baseUrl\`, \`mcpUrl\`, \`openAiBaseUrl\`).
- If \`desktopRunning: false\`, launch \`OpenAgents.app\` (macOS: \`open -a OpenAgents\`) or tell the user to install OpenAgents Desktop from \`${o}\`, then re-run \`oa-desktop doctor --json\`.

## 2. Quick Actions (\`Detect -> Act -> Verify\`)

| Goal | Command |
|---|---|
| Check local Agent Q + sidecar | \`oa-desktop agent-q status --json\` |
| Run a local \`$0.00\` turn | \`oa-desktop agent-q run "<prompt>" --cwd "$PWD" --json\` |
| List Tailscale GPU hosts | \`oa-desktop agent-q hosts --infer --refresh --json\` |
| Connect Tailscale GPU Brain + local Hands | \`oa-desktop agent-q ui set-routing --inference-host <HOST> --exec-host local --cwd "$PWD" --json\` |
| Connect zero-Tailscale Cloud GPU (\`oat1_\`) | \`printf '%s\\n' "$OA_INFER_INVITE" \\| oa-desktop agent-q infer connect --infer-invite-stdin --json\` |
| Check active inference route | \`oa-desktop agent-q infer status --json\` |
| List Antigravity & Claude delegates | \`oa-desktop agent-q delegates --json\` |
| Delegate isolated worktree patch | \`oa-desktop agent-q delegate antigravity "<prompt>" --mode worktree_patch --cwd "$PWD" --json\` |
| Validate Slack agent workspace | \`pnpm --dir apps/web oa:slack check\` |
| Calibrate & run an RSI loop | \`openagents invoke openagents.rsi.calibrate --scope project --scope-id <PRJ_ID> --input '{"loop_id":"rsi_<ID>"}'\` |

## 3. Focused Playbooks (Fetch Only What You Need)

| Playbook | Area | Read When... |
|---|---|---|
${playbookRows}

## 4. Loopback Control Plane (\`~/.openagents/desktop-control.json\`)

Read \`baseUrl\` + \`bearerToken\` in code (\`Authorization: Bearer <token>\`) for direct control:
- \`GET /v1/status\` · \`GET /v1/models\` · \`POST /v1/chat/completions\` (OpenAI SSE)
- \`GET /v1/agent-q/hosts\` · \`POST /v1/agent-q/hosts/qualify\`
- \`GET /v1/agent-q/infer/status\` · \`POST /v1/agent-q/infer/connect\` · \`POST /v1/agent-q/infer/disconnect\`
- \`GET /v1/agent-q/delegates\` · \`POST /v1/agent-q/delegate\`
- \`GET /v1/agent-q/sessions\` · \`POST /v1/agent-q/sessions\` · \`GET /v1/agent-q/ledger\`
- \`POST /v1/ui/control\` · \`POST /mcp/openagents\` (local MCP)

## 5. Additional Machine Discovery

- Site index: [\`${o}/llms.txt\`](${o}/llms.txt) · Agent Skill: [\`${o}/.well-known/agent-skills/openagents/SKILL.md\`](${o}/.well-known/agent-skills/openagents/SKILL.md)
- Cloud Auth: [\`${o}/auth.md\`](${o}/auth.md) · OpenAPI 3.1: [\`${o}/openapi.json\`](${o}/openapi.json) · MCP Card: [\`${o}/.well-known/mcp/server-card.json\`](${o}/.well-known/mcp/server-card.json)
`
  )
}

export const renderAgentsMdRouter = buildAgentsMd
