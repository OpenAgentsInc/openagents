# OpenAgents MCP `2026-07-28` Example Apps

Runnable native Coax and Node.js example applications demonstrating how to consume OpenAgents' **Model Context Protocol (`2026-07-28`)** endpoints — both the hosted Streamable HTTP + OAuth 2.1 endpoint (`https://openagents.com/mcp`) and local stdio MCP servers (`openagents-mcp.mjs` / Coax stdio servers).

## What Is Included

| File | Stack | What It Demonstrates |
| --- | --- | --- |
| [`react-app/`](react-app/README.md) | React 19 + Vite + TypeScript | Interactive browser workbench consuming OpenAgents MCP `2026-07-28`: live OAuth 2.1 PRM/CIMD/`405`/`401`/`DPoP` probe, tool invoker, SEP-2549 cached resource/skill viewer, prompt runner, and W3C `traceparent` wire trace log. |
| [`cli-app/`](cli-app/README.md) | Effect v4 (`effect@4.2.0`) + TypeScript CLI | Installable `openagents-mcp-cli` supporting `probe`, `discover`, `tools`, `call`, `resources`, `read`, `prompts`, `prompt`, `stdio`, and an interactive `repl` over both Streamable HTTP and stdio. |
| [`openagents-probe.coax`](openagents-probe.coax) | Native Coax (`coax/lib/mcp/*`) | Live RFC 9728 PRM discovery, CIMD validation (`/.well-known/oauth-client.json`), strict stateless `405` checks (`GET`/`DELETE`), `Origin` DNS-rebinding `403` guard, `401 WWW-Authenticate` parsing, SEP-2352 issuer-keyed `McpAuthStore`, SEP-2549 `McpCacheStore`, and authenticated `tools/list`, `tools/call`, `resources/read`, `prompts/get`. |
| [`control-plane-cli.coax`](control-plane-cli.coax) | Native Coax (`coax/lib/mcp/*`) | Operator/agent CLI targeting OpenAgents Control Plane tools & resources (`status`, `conversations`, `hosts`, `skill`, `start`, `exec`, `delegate`) with SEP-2549 caching and automatic `2026-07-28` → `2025-11-25` fallback. |
| [`stdio-control-plane-consumer.coax`](stdio-control-plane-consumer.coax) | Native Coax (`stdio_client.coax`) | Spawns any stdio MCP server (`node openagents-mcp.mjs` or Coax `stdio-server.coax`), negotiates `2026-07-28` `server/discover` (or `--legacy-2025` `initialize`), enumerates capabilities, calls tools, reads resources, fetches prompts, and cleanly shuts down the child process. |
| [`node-openagents-client.mjs`](node-openagents-client.mjs) | Zero-dep Node 24+ ESM | Consumes OpenAgents MCP over Streamable HTTP (PRM, CIMD, strict `405`, `Origin` `403`, `401 Bearer`, RFC 9449 `DPoP` probe, `server/discover` with W3C `traceparent` + `Mcp-Method`/`Mcp-Name` headers) and over stdio (`--stdio -- <cmd>`). |
| [`mock-control-plane-server.coax`](mock-control-plane-server.coax) | Native Coax (`http_server.coax`) | Local strict stateless `2026-07-28` OpenAgents Control Plane server implementing PRM, Bearer auth, `405` (`Allow: POST`), `Origin` guard, and Control Plane tools/resources/prompts for offline development & testing. |
| [`probe_policy.coax`](probe_policy.coax) | Pure `#authority` Coax | Zero-heap, mutation-tested URL/JSON helpers shared by the Coax example apps. |
| [`verify.coax`](verify.coax) | Native Coax test harness | Builds all example apps, runs them end-to-end against `mock-control-plane-server.coax` and `stdio-server.coax`, and optionally probes live `https://openagents.com/mcp` with `--live`. |

## Quick Start

### 1. Probe Live Production `https://openagents.com/mcp` (No Token Required)

```bash
# Native Coax inspector (TLS + RFC 9728 PRM + CIMD + 405 + Origin 403 + 401 Bearer)
coax/web/tool.sh examples/mcp/openagents-probe.coax --require-cimd

# Zero-dep Node 24+ client (also checks RFC 9449 DPoP challenge)
node examples/mcp/node-openagents-client.mjs probe --require-cimd --require-dpop
```

### 2. Run Authenticated Control Plane Commands

Set `OPENAGENTS_API_TOKEN` (or pass `--token <token>`):

```bash
# Inspect tools, resources, prompts, and the SEP-2640 Control Plane Skill
coax/web/tool.sh examples/mcp/control-plane-cli.coax status --token "$OPENAGENTS_API_TOKEN"
coax/web/tool.sh examples/mcp/control-plane-cli.coax conversations --token "$OPENAGENTS_API_TOKEN"
coax/web/tool.sh examples/mcp/control-plane-cli.coax hosts --token "$OPENAGENTS_API_TOKEN"
coax/web/tool.sh examples/mcp/control-plane-cli.coax skill --token "$OPENAGENTS_API_TOKEN"

# Node.js equivalent
node examples/mcp/node-openagents-client.mjs inspect --token "$OPENAGENTS_API_TOKEN"
node examples/mcp/node-openagents-client.mjs call list_conversations '{"limit":5}' --token "$OPENAGENTS_API_TOKEN"
node examples/mcp/node-openagents-client.mjs read skill://openagents/control-plane/SKILL.md --token "$OPENAGENTS_API_TOKEN"
```

### 3. Consume a Local Stdio MCP Server

```bash
# Against the zero-dep OpenAgents stdio proxy (https://openagents.com/openagents-mcp.mjs)
coax/web/tool.sh examples/mcp/stdio-control-plane-consumer.coax \
  --prompt delegate_task --prompt-args '{"goal":"Verify MCP 2026-07-28"}' \
  -- node /path/to/openagents-mcp.mjs

# Or against the Coax stdio conformance server
COAX_TOOL_BUILD_ONLY=1 coax/web/tool.sh coax/lib/mcp/conformance/stdio-server.coax
coax/web/tool.sh examples/mcp/stdio-control-plane-consumer.coax \
  --call echo --args '{"message":"hello"}' --resource memo://hello \
  -- coax/web/build/tools/stdio-server-$(shasum -a 256 coax/bin/coax | cut -d ' ' -f 1)
```

## Verification

Run the pure `#authority` unit + mutation checks and the full end-to-end verifier (local + live production):

```bash
./coax/bin/coax test examples/mcp/probe_policy.coax --library
./coax/bin/coax mutate examples/mcp/probe_policy.coax --root-only --native --jobs 8
coax/web/tool.sh examples/mcp/verify.coax --live
```
