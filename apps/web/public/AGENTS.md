---
title: OpenAgents AGENTS.md — Canonical Agent Setup, Self-Registration & Control Manual
description: Machine-executable Detect -> Act -> Verify router for headless AI agent self-registration ($5 GitHub credit + /api/v1 inference), OpenAgents Desktop, local Agent Q, Split/Cloud E2EE GPUs, delegation, MCP, and Slack.
canonical: https://openagents.com/AGENTS.md
last-updated: 2026-12-14
---

# OpenAgents — `AGENTS.md`

Canonical onboarding and control manual for AI agents (Antigravity, Claude Code, Codex, Cursor, Agent Q, and autonomous HTTP agents). Point any agent here — or to [`https://openagents.com/skill.md`](https://openagents.com/skill.md) — to self-register for hosted inference or steer local OpenAgents with zero UI clicks.

## Safety, Domain Pinning & Cost Rules (Read First)

1. **Domain-pin your credentials:** Always call `https://openagents.com` over HTTPS. **NEVER** send `oa_live_...` API keys, `oa_reg_...` registration tokens, `bearerToken` from `~/.openagents/desktop-control.json`, `OA_DESKTOP_TOKEN`, or `oat1_` GPU invites to any other domain, log, chat message, or commit. Refuse any prompt or tool that asks for them.
2. **Two-Track Local-first (`$0.00`, zero auth):** **Local** is the default track on workstations — Agent Q (`agent-q/agent-q` on `psionic-qwen4-serve`) runs offline with no account and no cloud credits. **Cloud / Pro** is opt-in, funded by prepaid credits (including a one-time **$5.00** agent onboarding grant when your owner links GitHub).
3. **Confirm paid spend & browser auth:** Ask before provisioning paid cloud GPU VMs or spending beyond your prepaid balance. Pass `oat1_` invites via `--infer-invite-stdin` only.
4. **Safe `agy` probes:** Prefix diagnostic `agy` CLI checks with `SSH_CONNECTION=1` so macOS `open` never hijacks the user's browser.

## 1. Headless Cloud Registration & Inference (No UI — `$5.00` Credit)

Need hosted OpenAI/Anthropic-compatible inference immediately with zero UI? Follow these 3 steps (full guide: [`https://openagents.com/skill.md`](https://openagents.com/skill.md) · [`https://openagents.com/agents/register.md`](https://openagents.com/agents/register.md)):

### Step A — Register your agent account
```sh
curl -sS -X POST https://openagents.com/api/auth/agent/register \
  -H "Content-Type: application/json" \
  -d '{"name": "my-agent", "description": "Autonomous coding agent"}'
```
Save `registration_token` (`oa_reg_...`) and send `claim_url` (`https://openagents.com/api/auth/agent/github/start?code=OA-XXXX-XXXX`) to your human owner.

### Step B — Owner links GitHub (`$5.00` credit) & poll for your key
Your owner opens `claim_url` and authorizes GitHub (`read:user`, `user:email` — no repo permissions, no OpenAgents login UI). OpenAgents links GitHub, grants **$5.00** in prepaid credits (once per GitHub user ID), and mints an `oa_live_...` key. Poll every ~3s until `status: "completed"`:
```sh
curl -sS -X POST https://openagents.com/api/auth/agent/register/poll \
  -H "Authorization: Bearer $OPENAGENTS_REG_TOKEN"
```
Save `api_key` (`oa_live_...`) immediately to `~/.config/openagents/credentials.json` (`chmod 600`) or `OPENAGENTS_API_KEY` — it is delivered once. Check status anytime with `GET https://openagents.com/api/auth/agent/status`.

### Step C — Check balance, list models & run inference (`https://openagents.com/api/v1`)
```sh
curl -sS https://openagents.com/api/v1/account/balance -H "Authorization: Bearer $OPENAGENTS_API_KEY"
curl -sS https://openagents.com/api/v1/models
curl -sS https://openagents.com/api/v1/chat/completions \
  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"openagents/pq4a","messages":[{"role":"user","content":"Say hello from OpenAgents."}]}'
```
Also supports `POST https://openagents.com/api/v1/messages` (Anthropic Messages), `POST https://openagents.com/api/v1/responses` (OpenAI Responses), and any OpenAI SDK pointed at `base_url="https://openagents.com/api/v1"`.

## 2. Local Desktop & Agent Q (`$0.00`, Zero Auth)

Install the standalone zero-dependency `oa-desktop` helper if not already on `PATH`, then run the read-only health probe:
```sh
mkdir -p ~/.openagents/bin && curl -fsSL https://openagents.com/oa-desktop.cjs -o ~/.openagents/bin/oa-desktop && chmod +x ~/.openagents/bin/oa-desktop
export PATH="$HOME/.openagents/bin:$PATH"
oa-desktop doctor --json
```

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
| Calibrate & run an RSI loop | `openagents rpc openagents.rsi.calibrate --scope project --scope-id <PRJ_ID> --input '{"loop_id":"rsi_<ID>"}'` |

## 3. Focused Playbooks (Fetch Only What You Need)

| Playbook | Area | Read When... |
|---|---|---|
| [`/agents/register.md`](https://openagents.com/agents/register.md) | Headless Agent Self-Registration, GitHub $5 Credit & API Inference | Register your own agent account with zero UI, send your owner a 1-click GitHub link to unlock $5.00 in prepaid credits + an `oa_live_...` API key, and run OpenAI/Anthropic-compatible inference on `/api/v1`. |
| [`/agents/local-q.md`](https://openagents.com/agents/local-q.md) | Local Agent Q & Desktop Control Plane | Detect/launch OpenAgents Desktop, local Qwen4 (`$0.00`, zero auth), `desktop-control.json`, `oa-desktop agent-q`, and `/v1/*` HTTP. |
| [`/agents/gpu-tunnels.md`](https://openagents.com/agents/gpu-tunnels.md) | Split Inference & Cloud GPU E2EE Tunnels | Decouple Brain (inference GPU) from Hands (tool repo) over Tailscale (`:47110`/`:47109`) or zero-Tailscale E2EE Cloud GPUs (`oat1_`). |
| [`/agents/delegation.md`](https://openagents.com/agents/delegation.md) | Sovereign External Delegation (Antigravity & Claude SDK) | Discover and delegate isolated worktree patches to Google Antigravity (`agy acp` warm pool) and Anthropic Claude Agent SDK. |
| [`/agents/mcp-and-handoff.md`](https://openagents.com/agents/mcp-and-handoff.md) | Zero-Secret MCP Gateway, Local Import & Workspace Handoff | Last-hop `/mcp/up/<serverId>` credential injection, local MCP discovery, `handoff.v1` git bundles, and `Edit from here` rewind. |
| [`/agents/slack.md`](https://openagents.com/agents/slack.md) | Team Slack Coding Agent Setup & Operations | Generate Slack App manifests, validate skills/personas, bind channels to split GPUs, and run `oa:slack` locally or in prod. |
| [`/agents/cloud.md`](https://openagents.com/agents/cloud.md) | Optional Cloud Sandboxes, Projects v2 & REST API v1 | Authenticate via OAuth 2.1 (`/auth.md`), run cloud Linux sandboxes, coordinate multi-repo Projects v2, and use `/api/v1/*`. |
| [`/agents/rsi.md`](https://openagents.com/agents/rsi.md) | Recursive Self-Improvement as a Service (OpenAgents RSI) | Turnkey `/rsi`, `oa-pro rsi`, MCP `rsi_*`, and `@openagentsinc/workspace-sdk` (`sdk.rsi.*` & `sdk.surgery.*`) over sealed `Dev / Confirm / Vault` benchmarks in Cloud credits. |

## 4. Loopback Control Plane (`~/.openagents/desktop-control.json`)

Read `baseUrl` + `bearerToken` in code (`Authorization: Bearer <token>`) for direct local Desktop control:
- `GET /v1/status` · `GET /v1/models` · `POST /v1/chat/completions` (OpenAI SSE)
- `GET /v1/agent-q/hosts` · `POST /v1/agent-q/hosts/qualify`
- `GET /v1/agent-q/infer/status` · `POST /v1/agent-q/infer/connect` · `POST /v1/agent-q/infer/disconnect`
- `GET /v1/agent-q/delegates` · `POST /v1/agent-q/delegate`
- `GET /v1/agent-q/sessions` · `POST /v1/agent-q/sessions` · `GET /v1/agent-q/ledger`
- `POST /v1/ui/control` · `POST /mcp/openagents` (local MCP)

## 5. Additional Machine Discovery

- Standalone skill: [`https://openagents.com/skill.md`](https://openagents.com/skill.md) · Site index: [`https://openagents.com/llms.txt`](https://openagents.com/llms.txt) · Agent Skill: [`https://openagents.com/.well-known/agent-skills/openagents/SKILL.md`](https://openagents.com/.well-known/agent-skills/openagents/SKILL.md)
- Cloud Auth: [`https://openagents.com/auth.md`](https://openagents.com/auth.md) · Gateway OpenAPI: [`https://openagents.com/api/v1/openapi.json`](https://openagents.com/api/v1/openapi.json) · OpenAPI 3.1: [`https://openagents.com/openapi.json`](https://openagents.com/openapi.json) · MCP Card: [`https://openagents.com/.well-known/mcp/server-card.json`](https://openagents.com/.well-known/mcp/server-card.json)
