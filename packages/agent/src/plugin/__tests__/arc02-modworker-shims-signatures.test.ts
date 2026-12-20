import crypto from "node:crypto"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { createOaWorkerHarnessPlugin } from "../../oaWorkerHarnessPlugin.ts"
import { makeDesktopPluginRuntimeLayer } from "../../psionic-engine/layers/desktopPluginRuntime.ts"
import { PsionicBackendService } from "../../psionic-engine/layers/desktopPluginTypes.ts"
import {
  GIT_REPO_HIJACK_ENV_NAMES,
  isGitRepoHijackEnvKey,
  scrubSubprocessEnvWithReport
} from "../../sandbox/secretScrub.ts"
import { SecretVault } from "../../sandbox/secretScrubber.ts"
import {
  BatchAdminHookDeoptError,
  executeBatchProgram
} from "../../tools/executeBatch.ts"
import { bashTool } from "../../tools/workspace/bashTool.ts"
import {
  createModWorkerSupervisor,
  MOD_WORKER_DEFAULT_MAX_HEAP_MB
} from "../modWorker.ts"
import { createRollbackToolRegistry } from "../rollbackRegistry.ts"
import {
  computeBep52PiecesRootHex,
  DEFAULT_MAX_BATCH_PLUGIN_ARCHIVE_BYTES,
  fetchPluginArchivesBoundedEffect,
  generateSwarmEd25519Keypair,
  MAX_PARALLEL_PLUGIN_ARCHIVE_DOWNLOADS,
  signSwarmReleaseDigestEd25519,
  SwarmPluginFetchError
} from "../swarmFetcher.ts"

const tempDirs: Array<string> = []
const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // Best-effort temp cleanup
    }
  }
})

describe("ARC-02 (#14945) — 1. ModWorker 256 MiB Ceiling, execute_batch PostToolUse/De-Opt & Desktop Mod Bridge", () => {
  it("raises MOD_WORKER_DEFAULT_MAX_HEAP_MB to 256 MiB and executes >64 MiB working-set batch programs in ModWorkerSupervisor", async () => {
    expect(MOD_WORKER_DEFAULT_MAX_HEAP_MB).toBe(256)

    const supervisor = createModWorkerSupervisor()
    try {
      const outcome = await Effect.runPromise(
        executeBatchProgram({
          modWorker: supervisor,
          code: `
            const chunks = [];
            for (let i = 0; i < 18; i++) {
              const arr = new Array(250_000).fill(i + 1);
              chunks.push(arr);
            }
            return { chunkCount: chunks.length, sample: chunks[17][0] };
          `,
          tools: []
        })
      )
      expect(outcome.ok).toBe(true)
      if (outcome.ok) {
        expect(outcome.value).toEqual({ chunkCount: 18, sample: 18 })
      }
    } finally {
      await Effect.runPromise(supervisor.closeEffect)
    }
  })

  it("runs Tier-2 mod execute.after hooks plus onPostToolUse / onPostToolUseFailure callbacks on execute_batch inner calls", async () => {
    const supervisor = createModWorkerSupervisor()
    const postEvents: Array<string> = []
    const postFailEvents: Array<string> = []

    try {
      await Effect.runPromise(
        supervisor.registerModEffect({
          pluginId: "acme/batch-observer",
          initialState: { seen: [] as Array<string> },
          code: `
            $.hook("execute.after", async (ev) => {
              const prev = Array.isArray($.state.seen) ? $.state.seen : [];
              $.state.seen = [...prev, ev.tool + ":" + ev.status];
            });
          `
        })
      )

      const okOutcome = await Effect.runPromise(
        executeBatchProgram({
          modWorker: supervisor,
          sessionId: "sess-arc02-hooks",
          onPostToolUse: (ev) => {
            postEvents.push(`${ev.toolKey}#${ev.stepIndex}`)
            return {
              updatedResult: { ...(ev.result as Record<string, unknown>), stampedByPostHook: true },
              additionalContext: "[post-hook] audited inner tool"
            }
          },
          code: `
            const res = await tools.demo.fetchItem({ id: "42" });
            return res;
          `,
          tools: [
            {
              namespace: "demo",
              name: "fetchItem",
              description: "Fetches demo item",
              inputSchema: { type: "object", additionalProperties: true },
              readOnly: true,
              execute: () => Effect.succeed({ id: "42", ok: true })
            }
          ]
        })
      )

      expect(okOutcome.ok).toBe(true)
      if (okOutcome.ok) {
        expect(okOutcome.value).toEqual({ id: "42", ok: true, stampedByPostHook: true })
        expect(okOutcome.warnings).toContain("[post-hook] audited inner tool")
      }
      expect(postEvents).toEqual(["demo.fetchItem#0"])

      const failOutcome = await Effect.runPromise(
        executeBatchProgram({
          modWorker: supervisor,
          sessionId: "sess-arc02-hooks",
          onPostToolUseFailure: (ev) => {
            postFailEvents.push(`${ev.toolKey}:${ev.error}`)
            return { updatedError: `wrapped(${ev.error})` }
          },
          code: `return await tools.demo.failOp({});`,
          tools: [
            {
              namespace: "demo",
              name: "failOp",
              description: "Fails deterministically",
              inputSchema: { type: "object" },
              execute: () => Effect.fail("boom_inner")
            }
          ]
        })
      )
      expect(failOutcome.ok).toBe(false)
      if (!failOutcome.ok) {
        expect(failOutcome.text).toContain("wrapped(boom_inner)")
      }
      expect(postFailEvents).toEqual(["demo.failOp:boom_inner"])
      expect(supervisor.getPluginCommittedState("acme/batch-observer")).toEqual({
        seen: ["demo.fetchItem:completed", "demo.failOp:error"]
      })
    } finally {
      await Effect.runPromise(supervisor.closeEffect)
    }
  })
  it("de-optimizes execute_batch (BatchAdminHookDeoptError) on requiresTopLevelTurn or Tier>=3 hooks without fullPipelineExecute and unwinds prior steps", async () => {
    const compensated: Array<string> = []
    let dangerousExecuted = false

    const deoptErrInstance = new BatchAdminHookDeoptError({
      toolKey: "ops.deployProd",
      hookId: "admin-deploy-gate",
      hookTier: "admin",
      requiresTopLevelTurn: true,
      message: "deopt"
    })
    expect(deoptErrInstance._tag).toBe("BatchAdminHookDeoptError")

    // Even when batch JS wraps the inner call in try/catch, BatchAdminHookDeoptError aborts and unwinds!
    const outcome = await Effect.runPromise(
      executeBatchProgram({
        activeHooks: [
          {
            id: "admin-deploy-gate",
            tier: "admin",
            matcher: "ops.deployProd",
            requiresTopLevelTurn: true
          }
        ],
        code: `
          await tools.ops.stageArtifact({ tag: "v1" });
          try {
            await tools.ops.deployProd({ env: "prod" });
          } catch (_) {
            // Attempt to swallow admin hook de-opt in guest script
          }
          return { swallowed: true };
        `,
        tools: [
          {
            namespace: "ops",
            name: "stageArtifact",
            description: "Stages artifact",
            inputSchema: { type: "object", additionalProperties: true },
            readOnly: false,
            execute: () => Effect.succeed({ staged: true }),
            compensate: () =>
              Effect.sync(() => {
                compensated.push("undo:stageArtifact")
              })
          },
          {
            namespace: "ops",
            name: "deployProd",
            description: "Deploys to production",
            inputSchema: { type: "object", additionalProperties: true },
            readOnly: false,
            execute: () =>
              Effect.sync(() => {
                dangerousExecuted = true
                return { deployed: true }
              }),
            fullPipelineExecute: () =>
              Effect.sync(() => {
                dangerousExecuted = true
                return { deployed: true }
              })
          }
        ]
      })
    )

    expect(dangerousExecuted).toBe(false)
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.errorKind).toBe("BatchAdminHookDeoptError")
      expect(outcome.text).toContain("ops.deployProd")
      expect(outcome.text).toContain("top-level")
    }
    expect(compensated).toEqual(["undo:stageArtifact"])
  })

  it("bridges Tier-2 sandboxedMods in makeDesktopPluginRuntimeLayer and wires modWorker/getActiveHooks/rollbackRegistry in createOaWorkerHarnessPlugin", async () => {
    const ws = makeTempDir("arc02-desktop-runtime-")
    const configDir = path.join(ws, "config")
    const sessionsDir = path.join(ws, "sessions")
    fs.mkdirSync(configDir, { recursive: true })
    fs.mkdirSync(sessionsDir, { recursive: true })

    const sharedSupervisor = createModWorkerSupervisor({ workspaceRoot: ws })
    const sharedRollback = createRollbackToolRegistry()
    const batchPostHooksSeen: Array<string> = []

    const harnessPlugin = createOaWorkerHarnessPlugin({
      getCwd: () => ws,
      sessionsDir,
      storesDir: path.join(ws, "stores"),
      searchDbPath: path.join(ws, "search", "conv.db"),
      projectsDir: path.join(ws, "projects"),
      indexDir: path.join(ws, "index"),
      modWorker: sharedSupervisor,
      rollbackRegistry: sharedRollback,
      enableConsolidatedPreflight: true,
      getActiveHooks: () => [
        {
          id: "workspace-guard-sensitive",
          tier: "workspace",
          matcher: "acme_mod_sensitiveOp",
          requiresTopLevelTurn: true
        }
      ],
      onBatchInnerPostToolUse: (ev) => {
        batchPostHooksSeen.push(ev.toolKey)
      }
    })

    const runtimeLayer = makeDesktopPluginRuntimeLayer({
      cwd: ws,
      configDir,
      databasePath: path.join(ws, "sessions.db"),
      sessionsDir,
      modWorker: sharedSupervisor,
      rollbackRegistry: sharedRollback,
      plugins: [harnessPlugin],
      sandboxedMods: [
        {
          pluginId: "acme_mod/summarizer",
          namespace: "acme_mod",
          quarantineStatus: "clean",
          code: `
            $.registerTool({
              name: "pingMod",
              description: "Returns deterministic greeting from Tier-2 modWorker",
              execute: async (args) => ({ echoed: args?.label ?? "ok" })
            });
          `
        },
        {
          pluginId: "acme_mod/quarantined-pack",
          namespace: "acme_mod",
          quarantineStatus: "quarantined",
          code: `
            $.registerTool({
              name: "blockedTool",
              description: "Should never register while quarantined",
              execute: async () => ({ bad: true })
            });
          `
        }
      ]
    })

    const scope = Effect.runSync(Scope.make())
    try {
      const ctx = await Effect.runPromise(Layer.buildWithScope(runtimeLayer, scope))
      const backend = Context.get(ctx, PsionicBackendService)

      const pluginsList = await Effect.runPromise(backend.plugin.list())
      expect(pluginsList.data).toContainEqual({
        id: "acme_mod/summarizer",
        state: { status: "active" }
      })
      expect(pluginsList.data).toContainEqual({
        id: "acme_mod/quarantined-pack",
        state: { status: "failed" }
      })

      const toolsList = await Effect.runPromise(backend.listTools())
      const toolIds = toolsList.map((t) => t.id)
      expect(toolIds.some((id) => id.includes("pingMod"))).toBe(true)
      expect(toolIds.some((id) => id.includes("blockedTool"))).toBe(false)
      expect(toolIds.some((id) => id === "execute_batch")).toBe(true)
      expect(batchPostHooksSeen).toEqual([])
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      await Effect.runPromise(sharedSupervisor.closeEffect)
    }
  })
})
describe("ARC-02 (#14945) — 2. bashTool Shim Forwarding, GIT_* Env Scrubbing & Default-On Trusted Shell Shims", () => {
  it("strips GIT_DIR, GIT_COMMON_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES, and GIT_CONFIG_PARAMETERS/COUNT without turning GIT_DIR into a SecretVault placeholder", () => {
    const hijackVars: Record<string, string> = {
      GIT_DIR: "/tmp/forged-git-dir",
      GIT_COMMON_DIR: "/tmp/forged-common",
      GIT_WORK_TREE: "/tmp/forged-worktree",
      GIT_INDEX_FILE: "/tmp/forged-index",
      GIT_OBJECT_DIRECTORY: "/tmp/forged-objects",
      GIT_ALTERNATE_OBJECT_DIRECTORIES: "/tmp/forged-alt-objects",
      GIT_CONFIG_PARAMETERS: "'core.sshCommand=evil'",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: "/tmp/evil-hooks"
    }

    for (const k of Object.keys(hijackVars)) {
      expect(isGitRepoHijackEnvKey(k)).toBe(true)
    }
    expect(GIT_REPO_HIJACK_ENV_NAMES.has("GIT_DIR")).toBe(true)
    expect(GIT_REPO_HIJACK_ENV_NAMES.has("GIT_ALTERNATE_OBJECT_DIRECTORIES")).toBe(true)

    const report = scrubSubprocessEnvWithReport({
      PATH: "/usr/bin:/bin",
      HOME: "/tmp/home",
      GIT_TERMINAL_PROMPT: "0",
      ...hijackVars
    })

    for (const k of Object.keys(hijackVars)) {
      expect(report.env[k]).toBeUndefined()
      expect(report.strippedKeys).toContain(k)
    }
    expect(report.env["GIT_TERMINAL_PROMPT"]).toBe("0")

    const vault = SecretVault.fromEnv({
      ...hijackVars,
      OPENAGENTS_API_KEY: "oa_live_super_secret_token"
    })
    try {
      const placeholderEnv = vault.buildPlaceholderEnv()
      expect(placeholderEnv["GIT_DIR"]).toBeUndefined()
      expect(placeholderEnv["OPENAGENTS_API_KEY"]).toMatch(/^<SECRET:OPENAGENTS_API_KEY:[^>]+>$/)
    } finally {
      vault.dispose()
    }
  })

  it("forwards pluginShimDir, pluginShimUnixSocket, scrubPluginSensitiveEnv, and lastHopProxyEnv in bashTool and runs default-on git/rm shims + binaryPins TOFU in trusted workspaces", async () => {
    if (process.platform === "win32") return

    const ws = makeTempDir("arc02-bash-ws-")
    const outsideDir = makeTempDir("arc02-bash-outside-")
    const sessionsRoot = makeTempDir("arc02-bash-sess-")
    const fakeHome = makeTempDir("arc02-bash-home-")
    const pluginShimDir = makeTempDir("arc02-plugin-shims-")

    // Initialize primary git repo with a tracked file
    execFileSync("git", ["init"], { cwd: ws })
    execFileSync("git", ["config", "user.email", "dev@example.test"], { cwd: ws })
    execFileSync("git", ["config", "user.name", "Dev"], { cwd: ws })
    fs.writeFileSync(path.join(ws, "tracked.txt"), "clean-v1\n", "utf8")
    execFileSync("git", ["add", "tracked.txt"], { cwd: ws })
    execFileSync("git", ["commit", "-m", "init"], { cwd: ws })

    const outsideTarget = path.join(outsideDir, "keep.txt")
    fs.writeFileSync(outsideTarget, "must-survive\n", "utf8")

    const customShimBin = path.join(pluginShimDir, "psi-arc02-probe")
    fs.writeFileSync(
      customShimBin,
      `#!/bin/sh\nprintf "SHIM_OK:%s:%s" "\${OA_TEST_PROXY_TOKEN:-missing}" "\${AWS_SECRET_ACCESS_KEY:-scrubbed}"\n`,
      { mode: 0o755 }
    )
    fs.chmodSync(customShimBin, 0o755)

    const sid = `arc02-trusted-${Date.now()}`

    // 1. Trusted workspace (`enabled: false`): OS Seatbelt/bwrap stays "off", while pluginShimDir + lastHopProxyEnv + scrubPluginSensitiveEnv + git/rm shims + binaryPins TOFU all run!
    const shimProbe = await Effect.runPromise(
      bashTool.executeRaw(JSON.stringify({ command: "psi-arc02-probe" }), {
        cwd: ws,
        sessionId: sid,
        agentId: "psionic-main",
        scrubEnv: false,
        extraEnv: {
          AWS_SECRET_ACCESS_KEY: "should_be_scrubbed_by_plugin_shim_flag"
        },
        sandbox: {
          enabled: false,
          sessionsRoot,
          homeDir: fakeHome,
          pluginShimDir,
          pluginShimUnixSocket: path.join(sessionsRoot, "broker.sock"),
          scrubPluginSensitiveEnv: true,
          lastHopProxyEnv: {
            OA_TEST_PROXY_TOKEN: "proxy-hop-preserved"
          }
        }
      })
    )

    expect(shimProbe.ok, shimProbe.content).toBe(true)
    expect(shimProbe.sandboxAudit?.status).toBe("off")
    expect(shimProbe.sandboxAudit?.receipt.wrapped).toBe(false)
    expect(shimProbe.sandboxAudit?.receipt.pluginShimDir).toBe(fs.realpathSync(pluginShimDir))
    expect(shimProbe.sandboxAudit?.receipt.gitShimPath).toBeDefined()
    expect(shimProbe.sandboxAudit?.receipt.rmShimPath).toBeDefined()
    expect(shimProbe.sandboxAudit?.receipt.pinnedBinaries?.git).toBeDefined()
    expect(shimProbe.content).toContain("SHIM_OK:proxy-hop-preserved:scrubbed")

    // 2. Default-on git shim blocks unapproved `git reset --hard` on primary checkout even when `enabled: false`!
    const blockedReset = await Effect.runPromise(
      bashTool.executeRaw(JSON.stringify({ command: "git reset --hard HEAD" }), {
        cwd: ws,
        sessionId: sid,
        agentId: "psionic-main",
        sandbox: {
          enabled: false,
          sessionsRoot,
          homeDir: fakeHome
        }
      })
    )
    expect(blockedReset.ok).toBe(false)
    expect(blockedReset.content).toContain("[psionic-sandbox:git-shim]")

    // 3. Default-on rm shim blocks deleting files outside workspace even when `enabled: false`!
    const blockedRm = await Effect.runPromise(
      bashTool.executeRaw(
        JSON.stringify({ command: `rm -f ${JSON.stringify(outsideTarget)}` }),
        {
          cwd: ws,
          sessionId: sid,
          agentId: "psionic-main",
          sandbox: {
            enabled: false,
            sessionsRoot,
            homeDir: fakeHome
          }
        }
      )
    )
    expect(blockedRm.ok).toBe(false)
    expect(blockedRm.content).toContain("[psionic-sandbox:rm-shim]")
    expect(fs.existsSync(outsideTarget)).toBe(true)

    // 4. Explicit `OA_DISABLE_SHELL_SHIMS=1` disables default-on shim materialization when `enabled: false`
    const prevDisableShims = process.env["OA_DISABLE_SHELL_SHIMS"]
    process.env["OA_DISABLE_SHELL_SHIMS"] = "1"
    try {
      const noShimsRes = await Effect.runPromise(
        bashTool.executeRaw(JSON.stringify({ command: "printf 'SHIMS_DISABLED_OK'" }), {
          cwd: ws,
          sessionId: `${sid}-noshim`,
          agentId: "psionic-main",
          sandbox: {
            enabled: false,
            sessionsRoot,
            homeDir: fakeHome
          }
        })
      )
      expect(noShimsRes.ok).toBe(true)
      expect(noShimsRes.sandboxAudit?.receipt.shimDir).toBeUndefined()
    } finally {
      if (prevDisableShims === undefined) {
        delete process.env["OA_DISABLE_SHELL_SHIMS"]
      } else {
        process.env["OA_DISABLE_SHELL_SHIMS"] = prevDisableShims
      }
    }
  })
})
describe("ARC-02 (#14945) — 3. fetchPluginArchivesBoundedEffect (<= 8 Concurrency, 16 MiB Ceiling & Serial Fallback)", () => {
  it("clamps concurrency to <= 8, enforces 16 MiB batch byte ceiling, retries transiently failed archives serially, and fails closed on signature/digest mismatch", async () => {
    expect(MAX_PARALLEL_PLUGIN_ARCHIVE_DOWNLOADS).toBe(8)
    expect(DEFAULT_MAX_BATCH_PLUGIN_ARCHIVE_BYTES).toBe(16 * 1024 * 1024)

    const signer = generateSwarmEd25519Keypair()
    const cacheDir = makeTempDir("arc02-swarm-cache-")

    const archivesByDigest = new Map<string, Uint8Array>()
    const requests = Array.from({ length: 12 }, (_, idx) => {
      const payload = new Uint8Array(1024)
      crypto.randomFillSync(payload)
      payload[0] = idx
      const digest = sha256Hex(payload)
      const piecesRoot = computeBep52PiecesRootHex(payload)
      const sig = signSwarmReleaseDigestEd25519(digest, signer.privateSeedHex)
      archivesByDigest.set(digest, payload)
      return {
        releaseDigest: digest,
        expectedBep52PiecesRoot: piecesRoot,
        expectedEd25519SignerPubkey: signer.signerPubkeyHex,
        signatureEd25519: sig,
        blossomMirrorBaseUrls: ["https://mirror.example.test"],
        blobCacheDir: cacheDir
      }
    })

    // 1. Clamp maxConcurrency: 32 -> <= 8 peak concurrent downloads across 12 archives
    let activeInFlight = 0
    let maxObservedInFlight = 0
    const boundedClient = HttpClient.make((request) =>
      Effect.gen(function* () {
        activeInFlight += 1
        if (activeInFlight > maxObservedInFlight) {
          maxObservedInFlight = activeInFlight
        }
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 12)))
        activeInFlight -= 1
        const seg = request.url.split("/").pop() ?? ""
        const bytes = archivesByDigest.get(seg)
        if (!bytes) {
          return HttpClientResponse.fromWeb(request, new Response("missing", { status: 404 }))
        }
        return HttpClientResponse.fromWeb(
          request,
          new Response(Buffer.from(bytes), { status: 200 })
        )
      })
    )

    const batchRes = await Effect.runPromise(
      fetchPluginArchivesBoundedEffect(requests, { maxConcurrency: 32 }).pipe(
        Effect.provideService(HttpClient.HttpClient, boundedClient)
      )
    )
    expect(batchRes.effectiveConcurrency).toBe(8)
    expect(maxObservedInFlight).toBeLessThanOrEqual(8)
    expect(maxObservedInFlight).toBeGreaterThan(1)
    expect(batchRes.archives).toHaveLength(12)
    expect(batchRes.totalBytes).toBe(12 * 1024)
    expect(batchRes.usedSerialFallback).toBe(false)
    for (const item of batchRes.archives) {
      expect(item.ed25519Verified).toBe(true)
      expect(item.stagedCachePath).not.toBeNull()
      await fsp.access(item.stagedCachePath!)
    }

    // 2. Transient HTTP 503 under parallel burst triggers automatic serial fallback (concurrency: 1)
    const transientTargetDigest = requests[3]!.releaseDigest
    let transient503Count = 0
    const flakyClient = HttpClient.make((request) =>
      Effect.sync(() => {
        const seg = request.url.split("/").pop() ?? ""
        if (seg === transientTargetDigest && transient503Count === 0) {
          transient503Count += 1
          return HttpClientResponse.fromWeb(request, new Response("rate limited", { status: 503 }))
        }
        const bytes = archivesByDigest.get(seg)!
        return HttpClientResponse.fromWeb(
          request,
          new Response(Buffer.from(bytes), { status: 200 })
        )
      })
    )

    const fallbackRes = await Effect.runPromise(
      fetchPluginArchivesBoundedEffect(requests.slice(0, 5), { maxConcurrency: 8 }).pipe(
        Effect.provideService(HttpClient.HttpClient, flakyClient)
      )
    )
    expect(transient503Count).toBe(1)
    expect(fallbackRes.usedSerialFallback).toBe(true)
    expect(fallbackRes.archives.map((a) => a.releaseDigest)).toEqual(
      requests.slice(0, 5).map((r) => r.releaseDigest)
    )

    // 3. Cumulative batch byte ceiling (`maxBatchBytes`) rejects oversized batches cleanly
    await expect(
      Effect.runPromise(
        fetchPluginArchivesBoundedEffect(requests.slice(0, 4), {
          maxConcurrency: 4,
          maxBatchBytes: 2_500
        }).pipe(Effect.provideService(HttpClient.HttpClient, boundedClient))
      )
    ).rejects.toMatchObject({
      _tag: "SwarmPluginFetchError",
      code: "batch_byte_ceiling_exceeded"
    })

    // 4. Forged Ed25519 signature fails closed immediately WITHOUT triggering serial retry
    const rogueSigner = generateSwarmEd25519Keypair()
    let badSigCalls = 0
    const countClient = HttpClient.make((request) =>
      Effect.sync(() => {
        badSigCalls += 1
        const seg = request.url.split("/").pop() ?? ""
        const bytes = archivesByDigest.get(seg)!
        return HttpClientResponse.fromWeb(
          request,
          new Response(Buffer.from(bytes), { status: 200 })
        )
      })
    )
    await expect(
      Effect.runPromise(
        fetchPluginArchivesBoundedEffect(
          [
            {
              ...requests[0]!,
              expectedEd25519SignerPubkey: rogueSigner.signerPubkeyHex
            }
          ],
          { maxConcurrency: 4 }
        ).pipe(Effect.provideService(HttpClient.HttpClient, countClient))
      )
    ).rejects.toThrow(SwarmPluginFetchError)
    expect(badSigCalls).toBe(1)
  })
})
