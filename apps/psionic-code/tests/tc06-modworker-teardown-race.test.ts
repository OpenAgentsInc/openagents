import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import { buildSignedNipExtStatusEvent } from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import type { NostrFaceWebSocketLike } from "@openagentsinc/agent/sidecars/nostrfaceClient.ts"
import { generateNostrKeypair } from "@openagentsinc/shared/nip-schnorr.ts"
import { PLUGIN_MANIFEST_V2_SCHEMA } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { sha256HexUtf8 } from "../src/plugins/manifest.ts"
import { approvePluginCapability, installPluginFromDirectory } from "../src/plugins/reconciler.ts"
import { PluginSessionRuntime } from "../src/plugins/sessionRuntime.ts"
import { setHostPluginEnablement } from "../src/plugins/trustStore.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function countActiveMessagePorts(): number {
  const handles =
    (
      process as unknown as { readonly _getActiveHandles?: () => ReadonlyArray<unknown> }
    )._getActiveHandles?.() ?? []
  return handles.filter((h) => h?.constructor?.name === "MessagePort").length
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("TC-06 (#14959) — ModWorkerSupervisor & PluginSessionRuntime Concurrency / Teardown Races", () => {
  it("P3-3: rejects in-flight async host_call invocations promptly (< 300ms) on evictPlugin while preserving sibling mod state", async () => {
    let enteredResolve!: () => void
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve
    })

    const sup = createModWorkerSupervisor({
      hostTools: [
        {
          key: "host.slow_io",
          namespace: "host",
          name: "slow_io",
          execute: () =>
            Effect.promise(() => {
              enteredResolve()
              return new Promise<never>(() => {})
            })
        }
      ]
    })

    try {
      await sup.registerMod({
        pluginId: "acme/target",
        code: '$.registerTool({ name: "op", description: "slow", execute: async () => await $.tools.host.slow_io({}) });'
      })
      await sup.registerMod({
        pluginId: "acme/sibling",
        initialState: { counter: 7 },
        code: '$.registerTool({ name: "ping", description: "ping", execute: async () => ({ counter: $.state.counter }) });'
      })

      const inflight = sup
        .invokeModTool({ pluginId: "acme/target", toolName: "op", args: {} })
        .then(
          () => "resolved",
          (err: unknown) =>
            err && typeof err === "object" && "_tag" in err ? String(err._tag) : "rejected"
        )

      await entered
      await sup.evictPlugin("acme/target", "manual_revocation")

      const outcome = await Promise.race([
        inflight,
        new Promise<string>((resolve) => setTimeout(() => resolve("hung_after_evict"), 300))
      ])
      expect(outcome).toBe("ModQuarantinedError")

      const siblingRes = await sup.invokeModTool({
        pluginId: "acme/sibling",
        toolName: "ping",
        args: {}
      })
      expect(siblingRes).toEqual({ counter: 7 })
    } finally {
      await sup.close()
    }
  })

  it("P3-1 & P3-2: leaks 0 MessagePort worker handles and 0 unhandledRejections across concurrent evictPluginEffect + close() and live 3185 push + disposeAsync()", async () => {
    const unhandled: Array<unknown> = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on("unhandledRejection", onUnhandled)

    try {
      // Warm up baseline worker pool once before measuring MessagePort handle delta
      const warmup = createModWorkerSupervisor()
      await warmup.registerMod({
        pluginId: "acme/warm",
        code: '$.registerTool({ name: "w", description: "w", execute: async () => ({ ok: true }) });'
      })
      await warmup.close()
      await new Promise((r) => setTimeout(r, 80))

      const baselinePorts = countActiveMessagePorts()

      for (const delayMs of [0, 1, 3, 6, 10, 15, 25]) {
        const sup = createModWorkerSupervisor()
        await sup.registerMod({
          pluginId: "acme/evicted",
          code: '$.registerTool({ name: "a", description: "a", execute: async () => ({ ok: true }) });'
        })
        await sup.registerMod({
          pluginId: "acme/sibling",
          code: '$.registerTool({ name: "b", description: "b", execute: async () => ({ ok: true }) });'
        })
        const evictPromise = Effect.runPromise(
          Effect.result(sup.evictPluginEffect("acme/evicted", "manual_revocation"))
        )
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs))
        }
        await sup.close()
        await evictPromise
      }

      // Also exercise full PluginSessionRuntime multi-mod `3185` WebSocket push + `disposeAsync()` race
      const curator = generateNostrKeypair()
      for (const delayMs of [null, 0, 2, 8] as const) {
        const tmp = makeTempDir("tc06-rt-race-")
        const homeDir = path.join(tmp, "home")
        const wsDir = path.join(tmp, "ws")
        const pluginDir = path.join(tmp, "multi-mod-plugin")
        fs.mkdirSync(path.join(pluginDir, "mods"), { recursive: true })
        fs.mkdirSync(wsDir, { recursive: true })

        const codeA =
          'export default function activate($) { $.registerTool({ name: "slot_a_tool", description: "a", execute: async () => ({ slot: "a" }) }); }\n'
        const codeB =
          'export default function activate($) { $.registerTool({ name: "slot_b_tool", description: "b", execute: async () => ({ slot: "b" }) }); }\n'
        fs.writeFileSync(path.join(pluginDir, "mods", "a.js"), codeA, "utf8")
        fs.writeFileSync(path.join(pluginDir, "mods", "b.js"), codeB, "utf8")
        fs.writeFileSync(
          path.join(pluginDir, "openagents-plugin.json"),
          JSON.stringify(
            {
              schema: PLUGIN_MANIFEST_V2_SCHEMA,
              pluginId: "acme/multi-slot",
              namespace: "acme",
              name: "multi-slot",
              version: "1.0.0",
              trustTier: "sandboxed-mod",
              startupEstimatedTokens: 20,
              capabilities: {
                mods: [
                  { id: "slot-a", entry: "mods/a.js", sha256: sha256HexUtf8(codeA) },
                  { id: "slot-b", entry: "mods/b.js", sha256: sha256HexUtf8(codeB) }
                ]
              }
            },
            null,
            2
          ),
          "utf8"
        )

        const installed = installPluginFromDirectory(pluginDir, {
          homeDir,
          allowUnsignedLocal: true
        })
        setHostPluginEnablement(
          { pluginId: "acme/multi-slot", scope: "user", enabled: true },
          { homeDir }
        )
        approvePluginCapability("acme/multi-slot:mod:slot-a", { homeDir })
        approvePluginCapability("acme/multi-slot:mod:slot-b", { homeDir })

        let capturedWs: NostrFaceWebSocketLike | undefined
        let capturedSubId = "sub-race"
        const runtime = new PluginSessionRuntime({
          sessionId: `race-${String(delayMs)}`,
          getCwd: () => wsDir,
          homeDir,
          workspaceTrusted: true,
          getPermissionMode: () => "bypassPermissions",
          getConfiguredRules: () => [],
          revocationRelayUrls: ["ws://127.0.0.1:49999"],
          trustedCuratorPubkeys: [curator.pubkeyHex],
          revocationWebSocketFactory: () => {
            const ws: NostrFaceWebSocketLike = {
              send(raw) {
                const parsed = JSON.parse(raw) as Array<unknown>
                if (parsed[0] === "REQ" && typeof parsed[1] === "string") {
                  capturedSubId = parsed[1]
                  queueMicrotask(() => {
                    ws.onmessage?.({ data: JSON.stringify(["EOSE", parsed[1]]) })
                  })
                }
              },
              close() {}
            }
            capturedWs = ws
            return ws
          }
        })
        await runtime.ensureModCapabilitiesLoaded()
        const sup = runtime.getModWorkerSupervisor()!
        expect(sup.isPluginEvicted("acme/multi-slot#slot-a")).toBe(false)
        expect(sup.isPluginEvicted("acme/multi-slot#slot-b")).toBe(false)

        const revokeBundle = buildSignedNipExtStatusEvent({
          signerPrivateKeyHex: curator.privateKeyHex,
          createdAt: Math.floor(Date.now() / 1_000) + 5,
          pluginId: "acme/multi-slot",
          releaseDigest: installed.snapshot.releaseDigest,
          status: "revoked",
          reason: "Multi-slot push revocation race",
          authorityRole: "curator",
          policySlug: "psionic-defaults"
        })
        capturedWs?.onopen?.({})
        capturedWs?.onmessage?.({
          data: JSON.stringify(["EVENT", capturedSubId, revokeBundle.nostrEvent])
        })

        if (delayMs === null) {
          const deadline = Date.now() + 2_000
          while (
            (!sup.isPluginEvicted("acme/multi-slot#slot-a") ||
              !sup.isPluginEvicted("acme/multi-slot#slot-b")) &&
            Date.now() < deadline
          ) {
            await new Promise((r) => setTimeout(r, 10))
          }
          expect(sup.isPluginEvicted("acme/multi-slot#slot-a")).toBe(true)
          expect(sup.isPluginEvicted("acme/multi-slot#slot-b")).toBe(true)
        } else if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs))
        }
        await runtime.disposeAsync()
      }

      await new Promise((r) => setTimeout(r, 150))
      expect(unhandled).toEqual([])
      expect(countActiveMessagePorts() - baselinePorts).toBeLessThanOrEqual(0)
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })
})
