---
title: OpenAgents AGENTS.md — Canonical Agent Setup, Self-Registration & Control Manual
description: Machine-executable Detect -> Act -> Verify router for headless AI agent self-registration ($5 GitHub credit + /api/v1 inference), Psionic Code, OpenAgents Desktop, local Agent Q, Split/Cloud E2EE GPUs, delegation, and MCP.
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

## 2. Local Psionic Code, Desktop & Agent Q (`$0.00`, Zero Auth)

Install `psionic-code` and standalone MCP/chats helpers if not already on `PATH`, then run the read-only health probe:
```sh
npm install -g psionic-code
mkdir -p ~/.openagents/bin
curl -fsSL https://openagents.com/oa-mcp.cjs   -o ~/.openagents/bin/oa-mcp   && chmod +x ~/.openagents/bin/oa-mcp
curl -fsSL https://openagents.com/oa-chats.cjs -o ~/.openagents/bin/oa-chats && chmod +x ~/.openagents/bin/oa-chats
export PATH="$HOME/.openagents/bin:$PATH"
psionic-code doctor
```

| Goal | Command |
|---|---|
| Run local runtime & MCP diagnostics | `psionic-code doctor` |
| List or install local PQ4A models | `psionic-code models` |
| Check logged-in Cloud account & credits | `psionic-code whoami` |
| List managed daemon sessions | `psionic-code ps` |
| Search Progressive MCP Gateway tools | `oa-mcp search --limit 10 --json` |
| List synced cloud conversations | `oa-chats list --limit 10 --json` |

## 3. Focused Playbooks (Fetch Only What You Need)

| Playbook | Area | Read When... |
|---|---|---|
| [`/agents/register.md`](https://openagents.com/agents/register.md) | Headless Agent Self-Registration, GitHub $5 Credit & API Inference | Register your own agent account with zero UI, send your owner a 1-click GitHub link to unlock $5.00 in prepaid credits + an `oa_live_...` API key, and run OpenAI/Anthropic-compatible inference on `/api/v1`. |
| [`/agents/local-q.md`](https://openagents.com/agents/local-q.md) | Local Agent Q, Psionic Code & Desktop Control Plane | Detect/launch Psionic Code & OpenAgents Desktop, local PQ4A (`$0.00`, zero auth), `desktop-control.json`, and loopback HTTP/MCP. |
| [`/agents/gpu-tunnels.md`](https://openagents.com/agents/gpu-tunnels.md) | Split Inference & Cloud GPU E2EE Tunnels | Decouple Brain (inference GPU) from Hands (tool repo) over Tailscale (`:47110`/`:47109`) or zero-Tailscale E2EE Cloud GPUs (`oat1_`). |
| [`/agents/delegation.md`](https://openagents.com/agents/delegation.md) | Sovereign External Delegation (Antigravity & Claude SDK) | Discover and delegate isolated worktree patches to Google Antigravity (`agy acp` warm pool) and Anthropic Claude Agent SDK. |
| [`/agents/mcp-and-handoff.md`](https://openagents.com/agents/mcp-and-handoff.md) | Zero-Secret MCP Gateway, Local Import & Workspace Handoff | Last-hop `/mcp/up/<serverId>` credential injection, local MCP discovery, `oa-mcp`, and `handoff.v1` git bundles. |
| [`/agents/cloud.md`](https://openagents.com/agents/cloud.md) | Optional Cloud Sandboxes & REST API v1 | Authenticate via OAuth 2.1 (`/auth.md`), run cloud Linux sandboxes, sync conversations across devices, and use `/api/v1/*`. |

## 4. Loopback Control Plane (`~/.openagents/psionic-code/service.json`)

Read `baseUrl` + `bearerToken` in code (`Authorization: Bearer <token>`) for direct local Psionic Code & Desktop control:
- `http://127.0.0.1:<port>/v1/models` · `http://127.0.0.1:<port>/v1/chat/completions` (OpenAI SSE)
- `http://127.0.0.1:<port>/mcp/openagents` (local MCP) · `psionic-code acp` (bidirectional ACP stdio)

## 5. Additional Machine Discovery

- Standalone skill: [`https://openagents.com/skill.md`](https://openagents.com/skill.md) · Site index: [`https://openagents.com/llms.txt`](https://openagents.com/llms.txt) · Agent Skill: [`https://openagents.com/.well-known/agent-skills/openagents/SKILL.md`](https://openagents.com/.well-known/agent-skills/openagents/SKILL.md)
- Transaction Explorer: [`https://openagents.com/explorer.md`](https://openagents.com/explorer.md) · Ledger API: [`https://openagents.com/api/v1/explorer/transactions`](https://openagents.com/api/v1/explorer/transactions)
- Cloud Auth: [`https://openagents.com/auth.md`](https://openagents.com/auth.md) · Gateway OpenAPI: [`https://openagents.com/api/v1/openapi.json`](https://openagents.com/api/v1/openapi.json) · OpenAPI 3.1: [`https://openagents.com/openapi.json`](https://openagents.com/openapi.json) · MCP Card: [`https://openagents.com/.well-known/mcp/server-card.json`](https://openagents.com/.well-known/mcp/server-card.json)
