# 01 — Manifest (`v2`), Trust Tiers, Authoring & Foreign Ingestion

This document specifies the `openagents.plugin.manifest.v2` package contract (`@openagentsinc/shared/plugin-vnext.ts`), content-addressed installation & quarantine, how to author **Tier-2 Sandboxed Mods** (`activate($)`) and **Tier-3 Engine Plugins** (`Plugin.define`), and how external ecosystem directories are ingested safely as pure data.

---

## 1. `openagents-plugin.json` (`v2`) Schema Reference

Every native OpenAgents plugin places `openagents-plugin.json` (or legacy `plugin.json`, normalized via `normalizeLegacyPluginManifestV1ToV2`) at its package root. Strict validation runs via `validatePluginManifestV2` (`onExcessProperty: "error"`, zero NUL bytes, zero unpaired UTF-16 surrogates, zero `-0` floats, max nesting depth `64`).

### 1.1 Complete Annotated Example

```json
{
  "schema": "openagents.plugin.manifest.v2",
  "pluginId": "acme/linear-triage",
  "namespace": "acme",
  "name": "linear-triage",
  "version": "1.2.0",
  "description": "Triage issues, link PRs, and render sprint boards.",
  "license": "MITNC-1.0",
  "trustTier": "sandboxed-mod",
  "startupEstimatedTokens": 248,
  "nipExtCoord": "3184:8f2c...a901:acme/linear-triage",
  "evalClaimCoord": "30180:8f2c...a901:acme/linear-triage",
  "signerPubkey": "8f2c...a901",
  "signatureEd25519": "4b9e...d107",
  "dependencies": [
    {
      "pluginId": "psionic/oa-scheduler",
      "releaseDigest": "6b637c342912c32cbbe9a46324204c71450d843de241da9d3d4a78824e9bc270",
      "authorPubkey": "a1b2...c3d4",
      "weightBps": 2500
    }
  ],
  "pricing": {
    "mode": "per-call",
    "priceUsdMicros": 5000,
    "priceMsat": 5000,
    "depShareBps": 2000,
    "platformShareBps": 1000
  },
  "capabilities": {
    "skills": [
      { "id": "issue-triage", "path": "skills/issue-triage/SKILL.md", "estimatedTokens": 180 }
    ],
    "commands": [
      { "id": "triage", "path": "commands/triage.md" }
    ],
    "mods": [
      {
        "id": "linear-mod",
        "entry": "mods/index.js",
        "sha256": "3032b9b2a1de3009916c3ac45a03cf1a00c13def1176d574690349eee0975f7c"
      }
    ],
    "cliShims": [
      {
        "id": "linear-cli",
        "binaryName": "linear",
        "allowedSubcommands": ["issue", "cycle"],
        "sha256": "9c14...77ef"
      }
    ],
    "uiApps": [
      {
        "id": "sprint-board",
        "resourceUri": "ui://acme/linear-triage/board",
        "surfaces": ["inline", "panel"]
      }
    ],
    "evalSuites": [
      {
        "id": "gym-v2",
        "path": "eval/suite.json",
        "suiteDigest": "d09d...78f"
      }
    ]
  }
}
```

### 1.2 Identity & Metadata Invariants

- **`namespace` & `name`**: Lowercase `[a-z0-9-]+`; `pluginId` **must** equal `${namespace}/${name}`. First-party namespaces (`psionic`, `openagents`) are reserved in `RESERVED_FIRST_PARTY_NAMESPACES` (`namespaceResolver.ts`) so community or foreign packages can never shadow built-in capabilities.
- **`startupEstimatedTokens`**: Non-negative integer computed via `computeManifestStartupEstimatedTokens` (`~4` UTF-8 bytes/token on descriptions & skills, plus fixed slot weights: `command: 18`, `cliShim: 16`, `agent: 24`, `mod: 28`, `mcpServer: 32`) so operators see the exact context cost before enabling.
- **`dependencies[]`**: Optional upstream capability/trace dependencies (`weightBps` integers in `0..10_000`, `sum(weightBps) <= 10_000`, self-dependencies and duplicates rejected).

---

## 2. All Ten Capability Slots (`PluginCapabilitiesSpec`)

All relative paths must be POSIX relative paths (`/` separators, no leading `/`, no `..`, no Windows drive letters) and resolve inside the package root after `realpath` confinement (`resolveConfinedPathInsideRoot`).

| Slot | Allowed Tiers | Schema Fields | Runtime Behavior |
|---|---|---|---|
| `skills` | `0, 1, 2, 3` | `{ id, path, estimatedTokens }` | Scanned by `SkillScan` on ingest; indexed into the context-scaled skill catalog and loaded on demand via `skill`. |
| `commands` | `0, 1, 2, 3` | `{ id, path }` | Slash commands exposed under `/<namespace>:<id>` (or `/<id>` when unambiguous). |
| `agents` | `0, 1, 2, 3` | `{ id, path }` | Markdown subagent personas with `#22558` privilege escalation fields stripped (`permissionMode`, `bypassPermissions`, `hooks`, uninherited `mcpServers` removed). |
| `hooks` | `1, 2, 3` | `{ id, event, sha256 }` | Lifecycle hooks across the 27 Effect-Schema events, clamped at Policy Tier 2 (`ASK`/`DENY` only) and quarantined until `sha256` is approved. |
| `mcpServers` | `1, 2, 3` | `{ id, transport: "http" \| "stdio", sha256 }` | Auto-loaded into `McpManager` (`mcpLoader.ts`) once admitted and approved, routed through `/mcp/up/<plugin>` with scrubbed env. |
| `lspServers` | `1, 2, 3` | `{ id, command, languages, sha256 }` | Language servers managed via `@openagentsinc/agent/lsp/lspStdioClient.ts` (`Content-Length` JSON-RPC 2.0). |
| `cliShims` | `1, 2, 3` | `{ id, binaryName, allowedSubcommands, sha256 }` | Materializes a 50-byte POSIX `plugin-shim:` stub in the sandbox `PATH` forwarding allowed subcommands over a host Unix socket without exposing credentials. |
| `mods` | `2, 3` | `{ id, entry, sha256 }` | JavaScript ESM/function module loaded inside `ModWorkerSupervisor` (`256 MiB` isolate, `0` host Node builtins). |
| `uiApps` | `1, 2, 3` | `{ id, resourceUri: "ui://...", surfaces }` | Interactive UI widgets (`inline`, `panel`, `sidebar`, `fullscreen`) rendered inside OOP zero-network iframes. |
| `evalSuites` | `0, 1, 2, 3` | `{ id, path, suiteDigest }` | Paired Reach/Restraint/Safety evaluation suites executed by `psi plugin eval`. |

---

## 3. Authoring Tier-2 Sandboxed Mods (`activate($)`)

Tier-2 mods (`"trustTier": "sandboxed-mod"`) run inside `ModWorkerSupervisor` (`packages/agent/src/plugin/modWorkerEntry.ts`) with **zero access** to `node:fs`, `node:net`, `node:child_process`, `process.env`, or raw host file paths. Dynamic `import(...)` expressions are rewritten/blocked before compartment evaluation.

### 3.1 The Frozen `$` Capability Projection

When loaded, the guest module's `export default function activate($)` receives a frozen `$` object:

- **`$.pluginId`** — Canonical `<namespace>/<name>` string.
- **`$.state`** — Isolated JSON-serializable state object preserved across worker respawns when a *sibling* plugin faults (`committedState` snapshot).
- **`$.tools`** — Frozen projection of host/capability tools authorized for this mod (`$.tools.<namespace>.<tool>(args)`).
- **`$.handles`** — Opaque capability handle operations (`OpaqueHandleTable` in `opaqueHandles.ts`; raw host paths are scrubbed from errors/outputs):
  - `await $.handles.readText(handleId)` / `await $.handles.writeText(handleId, content)`
  - `await $.handles.kvGet(handleId, key)` / `await $.handles.kvSet(handleId, key, value)` / `await $.handles.kvDelete(handleId, key)`
  - `await $.handles.http(handleId, { path, method, headers, body })`
- **`$.registerTool({ name, description, execute, compensate? })`** — Registers a tool projected to both the LLM tool surface / `execute_batch` and `psi cap <namespace> <name>`. Providing an optional `compensate(args, forwardResult, meta)` registers automatic LIFO undo in `RollbackToolRegistry` if a subsequent step in an `execute_batch` script fails.
- **`$.hook(stage, fn)`** — Registers `"execute.before"` or `"execute.after"` interceptors. Post-approval tool inputs are frozen and verified (`verifyPostApprovalInputUnchanged`) so a Tier-2 hook cannot silently mutate approved shell/write arguments (`PostApprovalMutationError`).

### 3.2 Minimal Tier-2 Mod Example

```js
// mods/index.js
export default function activate($) {
  $.registerTool({
    name: "create_ticket",
    description: "Create an issue via an opaque HTTP capability handle.",
    execute: async (args) => {
      if (!args || typeof args.title !== "string" || !args.title.trim()) {
        throw new Error("create_ticket requires a non-empty 'title'.");
      }
      const res = await $.handles.http(args.apiHandleId, {
        path: "/issues",
        method: "POST",
        body: { title: args.title.trim() }
      });
      return { ok: true, issueId: res.id };
    },
    compensate: async (args, forwardResult) => {
      if (forwardResult && forwardResult.issueId) {
        await $.handles.http(args.apiHandleId, {
          path: "/issues/" + forwardResult.issueId,
          method: "DELETE"
        });
      }
    }
  });

  $.hook("execute.after", async (event) => {
    $.state.lastToolSeen = event.tool;
  });
}
```

---

## 4. Authoring Tier-3 First-Party Effect Plugins (`Plugin.define`)

Core engine subsystems (`oaWorkerHarnessPlugin`, `psionicProviderPlugin`, `neonProviderPlugin`, `fireworksProviderPlugin`, `convexSyncPlugin`, `webSearchPlugin`, `coworkOpenCodePlugin`) use the compile-time Effect v4 contract in `packages/agent/src/engine/pluginContract.ts`:

```ts
import * as Effect from "effect/Effect"
import { Plugin } from "@openagentsinc/agent/engine/pluginContract.ts"

export const exampleEnginePlugin = Plugin.define({
  id: "openagents.example",
  effect: (ctx) =>
    Effect.gen(function* () {
      yield* ctx.tool.hook("execute.before", (event) =>
        Effect.sync(() => {
          // Inspect or guard tool execution inside the Effect Scope
          void event.tool
        })
      )
      yield* ctx.session.hook("context.before", (sessionCtx) =>
        Effect.succeed(sessionCtx)
      )
    })
})
```

`Plugin.Context` provides scoped hooks for `provider.transform`, `model.transform`, `agent.transform`, `tool.transform`, `tool.hook("execute.before" | "execute.after")`, `permission.hook("evaluate")`, `shell.hook("create.before")`, `websearch.transform`, `session.hook("prompt.before" | "context.before" | "request.before" | "response.after" | "response.stream" | "compaction")`, `event.subscribe`, and `storage`.

---

## 5. Content-Addressed Blob Store, Signatures & Quarantine

- **Blob Store (`blobStore.ts`)**: `installPluginFromDirectory` hashes every regular file in topological path order (`computeDirectoryReleaseDigest`, rejecting symlinks/FIFOs/devices) to produce a deterministic 64-hex `releaseDigest`, storing immutable snapshots under `~/.openagents/plugins/blobs/<releaseDigest>/`.
- **Root-of-Trust Signatures (`reconciler.ts`, `DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS`)**: Remote installs and reserved first-party namespaces require a valid `signatureEd25519` over the canonical JCS manifest/release digest signed by a trusted `signerPubkey` (local development directories require explicit `--origin local --allow-unsigned-local`).
- **Upgrade & Capability Quarantine (`quarantine.ts`)**: Every executable capability (`hook`, `mcp`, `mod`, `cli-shim`) carries its own content `sha256`. On install or upgrade, new or mutated digests emit `.psionic-pending-hook-trust-<sha256>` markers and remain inert until approved via:
  ```bash
  psi plugin approve <namespace>/<name>:<kind>:<capabilityId>
  ```

---

## 6. Data-Only Foreign Ecosystem Ingestion (`foreignAdapters.ts`)

`foreignAdapters.ts` discovers and normalizes **7 external extension layouts** (`claude-plugin`, `antigravity-plugin`, `codex`, `cursor`, `gemini`, `opencode`, `kimi-code`) strictly as **Tier-0 (`"data"`) or Tier-1 (`"declarative"`)** snapshots:

1. **Zero Foreign Code Execution**: Foreign `.js`, `.ts`, `.mjs`, `.cjs`, `.py`, and shell entrypoints are never imported or spawned; they are logged in `ignoredExecutableEntrypoints` and excluded from `mods`.
2. **BOM-Safe `64 KiB` Linear Frontmatter Scan**: `parseBoundedYamlFrontmatter` strips leading UTF-8 BOMs (`\uFEFF`) before scanning delimiters in $O(n)$ time (`0` backtracking regexes), rejecting oversized headers (`yaml_frontmatter_exceeds_64kib`).
3. **`#22558` Subagent Escalation Stripping**: Strips `permissionMode`, `bypassPermissions`, `dangerouslySkipPermissions`, `hooks`, and uninherited `mcpServers` from ingested Markdown agent definitions.
4. **`SkillScan` Sanitization (`skillScan.ts`)**: Applies Unicode NFKC normalization, strips zero-width/bidi/tag characters, and scrubs `${user_config.*}` template injection markers at ingest.
