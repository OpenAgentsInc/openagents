# Swarm / Torrent MCP Toolset Specification

**Status:** Implemented  
**Surface:** OpenAgents Desktop Host-Control MCP (`SessionMcpHost` -> `HostControlMcpBackend`)  
**Target Harnesses:** Agent Q, Claude, Codex, Gemini / Antigravity, and any MCP client connected to OpenAgents Desktop's loopback `SessionMcpHost`.

## 1. Overview

The Swarm / Torrent MCP Toolset exposes OpenAgents' live BEP 52 BitTorrent v2/hybrid model swarm engine and PirateFace catalog directly over the built-in Host-Control MCP server. Any chat session can inspect live swarm health, search PirateFace, resolve repository metadata, start verified BEP 52 downloads into `~/.openagents/models/`, control active transfers and seeders, tune swarm bandwidth/routing settings, preview or publish local model weights, and inspect the global PirateFace swarm pyramid without touching the Desktop UI.

## 2. Architecture Bridge

```text
Chat Harness (Agent Q / Claude / Codex / Gemini)
  │  MCP JSON-RPC (tools/list, tools/call)
  ▼
SessionMcpHost (packages/agent/src/mcp/sessionMcpHost.ts)
  │  HOST_CONTROL_MCP_TOOLS + dispatchHostControlMcpTool()
  ▼
HostControlMcpBackend (packages/agent/src/mcp/hostControlMcpTools.ts)
  │  Optional swarm* methods + input validation + defense-in-depth redaction
  ▼
createDesktopHostControlBackend (apps/desktop/src/main/mcp/desktopHostControlBackend.ts)
  │  Wired in apps/desktop/src/main/runtimeFactory.ts with `localModels`
  ▼
localModelController (apps/desktop/src/main/psionic/localModelController.ts)
  │  buildSnapshot() + handleInvoke(method, params)
  ▼
swarmControllerHandlers (apps/desktop/src/main/psionic/swarmControllerHandlers.ts)
  │  SwarmTransferSupervisor + runSwarm*Cli + fetchPirateFaceSwarmPyramid
  ▼
SwarmSeedManager (packages/agent/src/sidecars/swarmSeedManager.ts)
  │  Native `openagents-swarm` BEP 52 engine (DHT, uTP, PEX, LSD, holepunch, MSE)
```

### Non-Desktop Backend Compatibility

All 9 swarm methods on `HostControlMcpBackend` are optional (`swarmStatus?`, `swarmInspectTorrent?`, `swarmSearchPirateFace?`, `swarmGetRepoInfo?`, `swarmDownload?`, `swarmControl?`, `swarmSetConfig?`, `swarmPublish?`, `swarmGetGlobalPyramid?`). Non-Desktop hosts (e.g. headless web or remote backends without a local swarm controller) continue to compile and typecheck without changes; invoking a swarm tool on an unconfigured backend returns `{ ok: false, error: "<ToolName> is not configured on this host." }`.

## 3. Security & Redaction Invariants

1. **Zero Passkey or API Key Leakage (Defense-in-Depth):**
   - No tool response may ever contain a `:6970/<passkey>/announce` or `:6970/<passkey>/scrape` tracker passkey, URL-encoded `%3A6970%2F<passkey>`, userinfo (`user:pass@host`), or any `pfct_*` PirateFace API/passkey token.
   - Redaction runs at **three** layers:
     1. Native Coax `openagents-swarm` (`#authority` `oa_redact_tracker_url`).
     2. Desktop backend (`createDesktopHostControlBackend`) via `redactSwarmMcpPayload` + `redactTrackerUrlTs`.
     3. MCP dispatcher (`dispatchHostControlMcpTool`) via `redactSwarmMcpPayload` on every swarm tool output before returning JSON to the harness.
   - Any `:6970/<passkey>` segment is replaced with `:6970/<redacted>` and any `pfct_*` token is replaced with `<redacted>` (leaving zero `pfct_` substring in the payload).
2. **Safe-by-Default Publishing (`SwarmPublish`):**
   - `SwarmPublish` defaults `dryRun: true` at both the MCP dispatcher and the Desktop backend (and again in `validateSwarmSubmitParams`).
   - A live submission to PirateFace only executes when the caller explicitly passes `dryRun: false`.
3. **Strict Input Validation:**
   - Control characters (`\r`, `\n`, `\0`) are rejected before reaching IPC handlers or native CLI invocations.
   - `SwarmControl` restricts `action` to the 8 documented enum values and requires `torrentId` or `filePath` for per-torrent actions (`pause`, `resume`, `verify`, `reannounce`, `detach`).
   - `SwarmSetConfig` rejects negative or non-finite bandwidth limits.
   - `SwarmDownload` requires at least one of `magnet`, `torrentPath`, `repoId`, or `webseedUrl`, and verifies `magnet:?` / `https?://` / 64-hex `sha256` formats.

## 4. Tool Specifications

### 4.1 `SwarmStatus`

Inspects live BEP 52 swarm summary, peer discovery telemetry (NAT-PMP/PCP/UPnP, uTP, Mainline DHT, LSD, holepunch, Pylon), redacted trackers, active/seeded torrents, and connected peers.

- **Input Schema:**
  ```json
  {
    "type": "object",
    "properties": {
      "includePeers": { "type": "boolean" },
      "includeTorrents": { "type": "boolean" }
    },
    "additionalProperties": false
  }
  ```
  `includePeers` and `includeTorrents` default to `true`.
- **Backend Route:** `localModels.buildSnapshot().swarmSeeding`
- **Output:**
  ```json
  {
    "ok": true,
    "enabled": true,
    "pausedAll": false,
    "pausedOnBattery": false,
    "binaryAvailable": true,
    "piratefaceKeyConfigured": true,
    "listenPort": 6881,
    "activeTorrents": 2,
    "connectedPeers": 5,
    "lanPeers": 1,
    "downloadBytesPerSec": 10485760,
    "uploadBytesPerSec": 2097152,
    "uploadedBytesTotal": 536870912,
    "maxUploadMbps": 50,
    "maxDownloadMbps": 0,
    "hfFirst": false,
    "discovery": { "...": "SwarmDiscoverySnapshot (NAT/uTP/DHT/LSD/holepunch/pylon)" },
    "trackers": [ { "url": "https://tracker.pirateface.co:6970/<redacted>/announce", "...": "..." } ],
    "torrents": [ { "...": "SwarmTorrentRowSnapshot (omitted when includeTorrents=false)" } ],
    "peers": [ { "...": "SwarmPeerSnapshot (omitted when includePeers=false)" } ]
  }
  ```

### 4.2 `SwarmInspectTorrent`

Returns full telemetry for a single active or seeded torrent, its connected peers, and its redacted magnet URI.

- **Input Schema:**
  ```json
  {
    "type": "object",
    "properties": {
      "query": { "type": "string" }
    },
    "required": ["query"],
    "additionalProperties": false
  }
  ```
  `query` matches case-insensitively against `id`, `btmh`, `btih`, `piecesRoot`, `sha256`, `displayName`, or `filePath` (exact match prioritized over substring match).
- **Backend Route:** `localModels.buildSnapshot().swarmSeeding`
- **Output:**
  ```json
  {
    "ok": true,
    "found": true,
    "torrent": { "...": "SwarmTorrentRowSnapshot" },
    "peers": [ { "...": "SwarmPeerSnapshot[]" } ],
    "magnet": "magnet:?xt=urn:btmh:1220...&tr=https://tracker.pirateface.co:6970/<redacted>/announce"
  }
  ```

### 4.3 `SwarmSearchPirateFace`

Searches the PirateFace model catalog (online and/or offline index).

- **Input Schema:**
  ```json
  {
    "type": "object",
    "properties": {
      "query": { "type": "string" },
      "offline": { "type": "boolean" },
      "syncIndex": { "type": "boolean" }
    },
    "required": ["query"],
    "additionalProperties": false
  }
  ```
- **Backend Route:** `localModels.handleInvoke("localModelSwarmSearch", { query, offline, syncIndex })`
- **Output:** Redacted `PirateFaceSearchResult` (`ok`, `query`, `onlineOutcome`, `offlineEntries`, `results[]`).

### 4.4 `SwarmGetRepoInfo`

Fetches PirateFace repository metadata, available quants/files, seeders/leechers, and redacted magnet/webseed links.

- **Input Schema:**
  ```json
  {
    "type": "object",
    "properties": {
      "repoId": { "type": "string" }
    },
    "required": ["repoId"],
    "additionalProperties": false
  }
  ```
- **Backend Route:** `localModels.handleInvoke("localModelSwarmRepoInfo", { repoId })`
- **Output:** Redacted `PirateFaceRepoInfoResult` (`ok`, `repoId`, `revision`, `btih`, `magnet`, `webseed`, `torrent`, `seeders`, `leechers`, `files[]`).

### 4.5 `SwarmDownload`

Starts a real BEP 52 swarm download into `~/.openagents/models/`. If `repoId` is provided without `magnet` or `torrentPath`, the backend resolves `localModelSwarmRepoInfo` first to obtain the magnet URI, WebSeed fallback URL, and file SHA-256 (when `pathInRepo` matches).

- **Input Schema:**
  ```json
  {
    "type": "object",
    "properties": {
      "magnet": { "type": "string" },
      "torrentPath": { "type": "string" },
      "repoId": { "type": "string" },
      "webseedUrl": { "type": "string" },
      "displayName": { "type": "string" },
      "pathInRepo": { "type": "string" },
      "sha256": { "type": "string" }
    },
    "additionalProperties": false
  }
  ```
  Requires at least one of `magnet`, `torrentPath`, `repoId`, or `webseedUrl`.
- **Backend Route:** optional `localModelSwarmRepoInfo` -> `localModels.handleInvoke("localModelSwarmAddTransfer", payload)`
- **Output:** Redacted transfer start result (`ok`, `transferId`, `displayName`, `destPath`, `resolvedFromRepoInfo`, `error`).

### 4.6 `SwarmControl`

Executes a live control action on `swarmSeedManager` and `SwarmTransferSupervisor`.

- **Input Schema:**
  ```json
  {
    "type": "object",
    "properties": {
      "action": {
        "type": "string",
        "enum": [
          "pause",
          "resume",
          "pauseAll",
          "resumeAll",
          "verify",
          "reannounce",
          "reannounceAll",
          "detach"
        ]
      },
      "torrentId": { "type": "string" },
      "filePath": { "type": "string" }
    },
    "required": ["action"],
    "additionalProperties": false
  }
  ```
- **Backend Route:** `localModels.handleInvoke("localModelSwarmAction", { action, torrentId, filePath })`
- **Output:** `{ ok, action, error?, swarmSeeding }` (redacted).

### 4.7 `SwarmSetConfig`

Persists and immediately applies live swarm configuration (`enabled` maps to `seedEnabled` in `localModelSetSwarmConfig`).

- **Input Schema:**
  ```json
  {
    "type": "object",
    "properties": {
      "enabled": { "type": "boolean" },
      "maxUploadMbps": { "type": "number" },
      "maxDownloadMbps": { "type": "number" },
      "hfFirst": { "type": "boolean" }
    },
    "additionalProperties": false
  }
  ```
- **Backend Route:** `localModels.handleInvoke("localModelSetSwarmConfig", { seedEnabled, maxUploadMbps, maxDownloadMbps, hfFirst })`
- **Output:** `{ ok, config: { enabled, maxUploadMbps, maxDownloadMbps, hfFirst }, error? }` (redacted).

### 4.8 `SwarmPublish`

Computes BEP 52 Merkle roots / piece layers and previews (`dryRun: true`, default) or submits (`dryRun: false`) local model files to PirateFace.

- **Input Schema:**
  ```json
  {
    "type": "object",
    "properties": {
      "repo": { "type": "string" },
      "files": { "type": "array", "items": { "type": "string" } },
      "quant": { "type": "string" },
      "revision": { "type": "string" },
      "license": { "type": "string" },
      "direct": { "type": "boolean" },
      "dryRun": { "type": "boolean" }
    },
    "required": ["repo", "files"],
    "additionalProperties": false
  }
  ```
- **Backend Route:** `localModels.handleInvoke("localModelSwarmSubmit", { repoId: repo, filePaths: files, quant, revision, license, direct, dryRun: input.dryRun !== false })`
- **Output:** Redacted `SwarmSubmitResult` (`ok`, `dryRun`, `submitted`, `listingStatus`, `repo`, `btih`, `btmh`, `torrentPath`, `files[]`, `error?`).

### 4.9 `SwarmGetGlobalPyramid`

Fetches live PirateFace global swarm pyramid statistics and category breakdowns (`fetchPirateFaceSwarmPyramid`).

- **Input Schema:**
  ```json
  {
    "type": "object",
    "properties": {},
    "additionalProperties": false
  }
  ```
- **Backend Route:** `localModels.handleInvoke("localModelSwarmPiratefacePyramid", {})`
- **Output:** `{ ok, view, error? }` (redacted).
