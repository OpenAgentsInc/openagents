---
title: OpenAgents AGENTS.md — Canonical Agent Setup & Control Manual
description: Machine-executable Detect -> Act -> Verify router for setting up and steering OpenAgents Desktop, local Agent Q, Split/Cloud E2EE GPUs, Antigravity/Claude delegation, MCP, and Slack.
canonical: https://openagents.com/AGENTS.md
last-updated: 2026-12-07
---

# OpenAgents — `AGENTS.md`

Canonical setup and steering manual for coding agents (Antigravity, Claude Code, Codex, Cursor, Agent Q). Point an agent here to detect, configure, and steer OpenAgents without clicking through UI menus.

## Safety & Cost Rules (Read First)

1. **Two-Track Local-first (`$0.00`, zero auth):** **Local** is the default track — Agent Q (`agent-q/agent-q` on `psionic-qwen4-serve`), local projects, memory, audio transcripts, and PQ vault run offline with no account and no cloud credits. **Pro** is opt-in, billed in USD credits with consent-gated sync (`POST /api/sync/promote`). Never force login or paid cloud actions unless the user asks.
2. **Never leak secrets:** Never echo `bearerToken` from `~/.openagents/desktop-control.json`, `OA_DESKTOP_TOKEN`, or `oat1_` GPU tunnel invites into chat, logs, or commits. Pass `oat1_` invites via `--infer-invite-stdin` only.
3. **Confirm paid spend & browser auth:** Ask before provisioning paid cloud GPU VMs, invoking metered external APIs, or opening interactive OAuth login (`https://openagents.com/login`).
4. **Safe `agy` probes:** Prefix diagnostic `agy` CLI checks with `SSH_CONNECTION=1` so macOS `open` never hijacks the user's browser.

## 1. Detect Current State (Run First)

Install the standalone zero-dependency `oa-desktop` helper if not already on `PATH`:
```sh
mkdir -p ~/.openagents/bin && curl -fsSL https://openagents.com/oa-desktop.cjs -o ~/.openagents/bin/oa-desktop && chmod +x ~/.openagents/bin/oa-desktop
export PATH="$HOME/.openagents/bin:$PATH"
```

Run the single-shot read-only health & topology probe (never prints secrets):
```sh
oa-desktop doctor --json
```

- If `desktopRunning: true`, Desktop's loopback control plane is live at `~/.openagents/desktop-control.json` (`baseUrl`, `mcpUrl`, `openAiBaseUrl`).
- If `desktopRunning: false`, launch `OpenAgents.app` (macOS: `open -a OpenAgents`) or tell the user to install OpenAgents Desktop from `https://openagents.com`, then re-run `oa-desktop doctor --json`.

## 2. Quick Actions (`Detect -> Act -> Verify`)

| Goal | Command |
|---|---|
| Check local Agent Q + sidecar | `oa-desktop agent-q status --json` |
| Run a local `$0.00` turn | `oa-desktop agent-q run "<prompt>" --cwd "$PWD" --json` |
| List Tailscale GPU hosts | `oa-desktop agent-q hosts --infer --refresh --json` |
| Connect Tailscale GPU Brain + local Hands | `oa-desktop agent-q ui set-routing --inference-host <HOST> --exec-host local --cwd "$PWD" --json` |
| Connect zero-Tailscale Cloud GPU (`oat1_`) | `printf '%s\n' "$OA_INFER_INVITE" \| oa-desktop agent-q infer connect --infer-invite-stdin --json` |
| Check active inference route | `oa-desktop agent-q infer status --json` |
| List Antigravity & Claude delegates | `oa-desktop agent-q delegates --json` |
| Delegate isolated worktree patch | `oa-desktop agent-q delegate antigravity "<prompt>" --mode worktree_patch --cwd "$PWD" --json` |
| Validate Slack agent workspace | `pnpm --dir apps/web oa:slack check` |
| Calibrate & run an RSI loop | `openagents invoke openagents.rsi.calibrate --scope project --scope-id <PRJ_ID> --input '{"loop_id":"rsi_<ID>"}'` |

## 3. Focused Playbooks (Fetch Only What You Need)

| Playbook | Area | Read When... |
|---|---|---|
| [`/agents/local-q.md`](https://openagents.com/agents/local-q.md) | Local Agent Q & Desktop Control Plane | Detect/launch OpenAgents Desktop, local Qwen4 (`$0.00`, zero auth), `desktop-control.json`, `oa-desktop agent-q`, and `/v1/*` HTTP. |
| [`/agents/gpu-tunnels.md`](https://openagents.com/agents/gpu-tunnels.md) | Split Inference & Cloud GPU E2EE Tunnels | Decouple Brain (inference GPU) from Hands (tool repo) over Tailscale (`:47110`/`:47109`) or zero-Tailscale E2EE Cloud GPUs (`oat1_`). |
| [`/agents/delegation.md`](https://openagents.com/agents/delegation.md) | Sovereign External Delegation (Antigravity & Claude SDK) | Discover and delegate isolated worktree patches to Google Antigravity (`agy acp` warm pool) and Anthropic Claude Agent SDK. |
| [`/agents/mcp-and-handoff.md`](https://openagents.com/agents/mcp-and-handoff.md) | Zero-Secret MCP Gateway, Local Import & Workspace Handoff | Last-hop `/mcp/up/<serverId>` credential injection, local MCP discovery, `handoff.v1` git bundles, and `Edit from here` rewind. |
| [`/agents/slack.md`](https://openagents.com/agents/slack.md) | Team Slack Coding Agent Setup & Operations | Generate Slack App manifests, validate skills/personas, bind channels to split GPUs, and run `oa:slack` locally or in prod. |
| [`/agents/cloud.md`](https://openagents.com/agents/cloud.md) | Optional Cloud Sandboxes, Projects v2 & REST API v1 | Authenticate via OAuth 2.1 (`/auth.md`), run cloud Linux sandboxes, coordinate multi-repo Projects v2, and use `/api/v1/*`. |
| [`/agents/rsi.md`](https://openagents.com/agents/rsi.md) | Recursive Self-Improvement as a Service (OpenAgents RSI) | Turnkey `/rsi`, `oa-pro rsi`, MCP `rsi_*`, and `@openagentsinc/workspace-sdk` (`sdk.rsi.*` & `sdk.surgery.*`) over sealed `Dev / Confirm / Vault` benchmarks in Cloud USD Credits. |

## 4. Loopback Control Plane (`~/.openagents/desktop-control.json`)

Read `baseUrl` + `bearerToken` in code (`Authorization: Bearer <token>`) for direct control:
- `GET /v1/status` · `GET /v1/models` · `POST /v1/chat/completions` (OpenAI SSE)
- `GET /v1/agent-q/hosts` · `POST /v1/agent-q/hosts/qualify`
- `GET /v1/agent-q/infer/status` · `POST /v1/agent-q/infer/connect` · `POST /v1/agent-q/infer/disconnect`
- `GET /v1/agent-q/delegates` · `POST /v1/agent-q/delegate`
- `GET /v1/agent-q/sessions` · `POST /v1/agent-q/sessions` · `GET /v1/agent-q/ledger`
- `POST /v1/ui/control` · `POST /mcp/openagents` (local MCP)

## 5. Additional Machine Discovery

- Site index: [`https://openagents.com/llms.txt`](https://openagents.com/llms.txt) · Agent Skill: [`https://openagents.com/.well-known/agent-skills/openagents/SKILL.md`](https://openagents.com/.well-known/agent-skills/openagents/SKILL.md)
- Cloud Auth: [`https://openagents.com/auth.md`](https://openagents.com/auth.md) · OpenAPI 3.1: [`https://openagents.com/openapi.json`](https://openagents.com/openapi.json) · MCP Card: [`https://openagents.com/.well-known/mcp/server-card.json`](https://openagents.com/.well-known/mcp/server-card.json)
