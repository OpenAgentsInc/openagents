import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import {
  DesktopHostSwarmSync,
  parseMeshEarnPreferencesControlCommand
} from "./desktopHostSwarmSync.ts"
import { readEarnTomlIfPresent } from "./earnConfig.ts"

const minimalSnapshot = (): LocalModelSnapshot =>
  ({
    hardware: {
      probed: true,
      supported: true,
      verdict: "LM_HW_OK",
      reason: "Supported",
      backend: "metal",
      deviceName: "Test Mac",
      unifiedMemory: true,
      systemRamGB: 64,
      gpuVramTotalGB: 64,
      appleFamily: 9,
      smMajor: 0,
      smMinor: 0,
      recommendedCtx: 32768,
      recommendedVariantId: "qwen4-35b-a3b-q4km",
      freeDiskBytes: 500_000_000_000,
      binaryAvailable: true,
      probeError: null
    },
    activeVariantId: null,
    selectedVariantId: null,
    contextTokens: 32768,
    effectiveContextTokens: 32768,
    reasoningEffort: "medium",
    prewarm: false,
    variants: [],
    download: {
      active: false,
      variantId: null,
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      speedBps: 0,
      etaSec: null,
      error: null
    },
    downloads: [],
    customTransfers: [],
    swarm: {
      running: true,
      enabled: true,
      seeding: true,
      activeTorrents: 0,
      peers: 0,
      uploadBytesPerSec: 0,
      downloadBytesPerSec: 0,
      torrents: []
    },
    server: {
      state: "stopped",
      port: null,
      modelId: null,
      pid: null
    }
  }) as unknown as LocalModelSnapshot

describe("mesh_earn_preferences Web -> Desktop control seam (#14693)", () => {
  it("parses valid mesh_earn_preferences commands and rejects malformed ones", () => {
    expect(parseMeshEarnPreferencesControlCommand(null)).toBeNull()
    expect(
      parseMeshEarnPreferencesControlCommand({
        commandId: "ctrl_1",
        action: "resume",
        manifest: { kind: "other_kind" }
      })
    ).toBeNull()

    const parsed = parseMeshEarnPreferencesControlCommand({
      commandId: "ctrl_2",
      action: "resume",
      manifest: {
        kind: "mesh_earn_preferences",
        preferences: {
          enabled: true,
          mode: "dedicated",
          classes: {
            pirate: true,
            pylon: false,
            wizard: true,
            rogue: false,
            builder: true
          }
        }
      }
    })
    expect(parsed?.commandId).toBe("ctrl_2")
    expect(parsed?.preferences.mode).toBe("dedicated")
    expect(parsed?.preferences.classes.pylon).toBe(false)
    expect(parsed?.preferences.classes.wizard).toBe(true)
  })

  it("polls /api/desktop/hosts/:id/poll, updates earn.toml + seeding + host-infer, and posts succeeded receipt", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-earn-ctrl-"))
    const earnTomlPath = path.join(tmpDir, "earn", "earn.toml")
    const controlPylon = vi.fn(async () => ({
      earnEnabled: false,
      paused: false,
      onlyOnAc: true,
      onAcPower: true,
      localKvReservePct: 35,
      oaciReady: true
    }))
    const onApplyEarnPreferences = vi.fn()
    const receipts: Array<{ url: string; body: Record<string, unknown> }> = []

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes("/api/mutation")) {
        return new Response(JSON.stringify({ status: "success", value: { ok: true } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.includes("/api/desktop/hosts/host-test-1/poll?waitMs=0")) {
        return new Response(
          JSON.stringify({
            control: {
              commandId: "ctrl_mesh_99",
              action: "resume",
              manifest: {
                kind: "mesh_earn_preferences",
                preferences: {
                  enabled: true,
                  mode: "dedicated",
                  classes: {
                    pirate: true,
                    pylon: false,
                    wizard: true,
                    rogue: false,
                    builder: true
                  }
                }
              }
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.includes("/api/desktop/hosts/host-test-1/control-results/ctrl_mesh_99")) {
        receipts.push({
          url,
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        })
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch

    try {
      const sync = new DesktopHostSwarmSync({
        authManager: {
          currentSession: { accessToken: "tok_test" },
          getSyncToken: async () => ({
            ok: true,
            token: "tok_test",
            convexUrl: "https://convex.test"
          })
        } as never,
        getSnapshot: minimalSnapshot,
        isLocalOnlyMode: () => false,
        getAppVersion: () => "1.0.0-test",
        getCloudBaseUrl: () => "https://openagents.test",
        getCloudAuthToken: () => "tok_test",
        hostId: "host-test-1",
        enabled: true,
        wakeupEnabled: false,
        earnTomlPath,
        hostInferSupervisor: {
          ensureRunning: async () => "http://127.0.0.1:47110",
          controlPylon,
          getGatewayOrigin: () => "http://127.0.0.1:47110"
        },
        onApplyEarnPreferences,
        logWarn: (msg) => {
          throw new Error(`Unexpected logWarn: ${msg}`)
        },
        fetchImpl
      })

      await sync.pushNow()

      const persisted = readEarnTomlIfPresent(earnTomlPath)
      expect(persisted).not.toBeNull()
      expect(persisted?.enabled).toBe(true)
      expect(persisted?.mode).toBe("dedicated")
      expect(persisted?.classes.pirate).toBe(true)
      expect(persisted?.classes.pylon).toBe(false)
      expect(persisted?.classes.wizard).toBe(true)

      expect(onApplyEarnPreferences).toHaveBeenCalledTimes(1)
      expect(onApplyEarnPreferences).toHaveBeenCalledWith(
        expect.objectContaining({
          pirateEnabled: true,
          pylonEnabled: false
        })
      )
      expect(controlPylon).toHaveBeenCalledWith({
        earnEnabled: false,
        paused: false,
        onlyOnAc: true
      })
      expect(receipts).toHaveLength(1)
      expect(receipts[0]?.body["status"]).toBe("succeeded")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
