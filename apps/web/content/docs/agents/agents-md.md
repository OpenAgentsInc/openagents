---
path: /docs/agents/agents-md
mdPath: /docs/agents/agents-md.md
title: AGENTS.md & playbooks
navLabel: AGENTS.md & playbooks
group: For agents
order: 130
description: "How to load OpenAgents /AGENTS.md and modular /agents/*.md playbooks for self-registration, local Agent Q, GPU tunnels, delegation, MCP, and Cloud."
schemaType: TechArticle
keywords: agents.md, playbooks, register, local-q, gpu-tunnels, delegation, cloud
---
# AGENTS.md & playbooks

OpenAgents publishes a compact, machine-executable [`/AGENTS.md`]({{origin}}/AGENTS.md) router at the site root (also aliased at [`/agents.md`]({{origin}}/agents.md)) paired with six focused playbooks under `/agents/*.md`.

## Bootstrap an agent session

Fetch `/AGENTS.md` first to detect the local environment and branch only into the playbook you need—keeping context usage minimal:

```sh
curl -sS {{origin}}/AGENTS.md
```

Every playbook returns `text/markdown; charset=utf-8` with a `Link: <{{origin}}/AGENTS.md>; rel="up"` header back to the root router.

## Available playbooks

| Playbook | Scope |
| --- | --- |
| [`/agents/register.md`]({{origin}}/agents/register.md) | Zero-UI headless agent registration, `$5.00` GitHub credit, and `/api/v1` inference |
| [`/agents/local-q.md`]({{origin}}/agents/local-q.md) | Zero-auth `$0.00` local Agent Q & Psionic Code setup on Apple Silicon and workstations |
| [`/agents/gpu-tunnels.md`]({{origin}}/agents/gpu-tunnels.md) | Split and zero-Tailscale E2EE Cloud GPU inference tunnels |
| [`/agents/delegation.md`]({{origin}}/agents/delegation.md) | Isolated worktree delegation and diff verification |
| [`/agents/mcp-and-handoff.md`]({{origin}}/agents/mcp-and-handoff.md) | Streamable HTTP MCP `2026-07-28`, Progressive Gateway, and session handoffs |
| [`/agents/cloud.md`]({{origin}}/agents/cloud.md) | Hosted Control Plane, cloud Linux sandboxes, and REST API v1 |

## Verify local tooling from an agent

If the user has Psionic Code installed locally, start with the read-only health probe before mutating state:

```sh
psionic-code doctor
```
