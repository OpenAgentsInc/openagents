import { describe, expect, it } from "vitest"
import {
  deploySovereignAgent,
  SovereignCoreEngine,
  startDaveDaemonHost,
  startEmbeddedNostrRelay
} from "../src/sovereign/index.ts"

describe("startDaveDaemonHost multi-relay host & /healthz (#14984)", () => {
  it("starts Dave daemon + co-located Share 2 PolicyTreasurySigner, serves secret-free /healthz, and shuts down cleanly", async () => {
    const core = SovereignCoreEngine.loadSync()
    const embedded = await startEmbeddedNostrRelay()
    try {
      const deployed = await deploySovereignAgent({
        name: "DaveTest",
        about: "Autonomous ATIF-v2.0 trace broker test",
        goals: ["Quote and settle scrubbed ATIF-v2.0 coding trajectories"],
        network: "mainnet",
        initialBalanceSats: 2_000,
        policy: {
          allowanceSats: 2_000,
          perOperationCapSats: 250,
          feeCeilingSats: 25,
          reserveFloorSats: 100,
          warnAtBps: 7_500,
          conserveAtBps: 9_000,
          startsAtSec: Math.floor(Date.now() / 1000) - 60,
          expiresAtSec: Math.floor(Date.now() / 1000) + 86_400
        },
        relayUrl: embedded.url,
        core
      })

      const host = await startDaveDaemonHost({
        groupCredential: deployed.bundle.groupCredential,
        runnerShareCredential: deployed.bundle.runnerShareCredential,
        policyShareCredential: deployed.bundle.policyShareCredential,
        taprootPubkeyHex: deployed.bundle.taprootPubkeyHex,
        taprootAddress: deployed.bundle.taprootAddress,
        relayUrls: [embedded.url],
        healthHost: "127.0.0.1",
        healthPort: 0,
        core
      })

      try {
        expect(host.npub).toBe(deployed.bundle.npub)
        expect(host.healthUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/healthz$/)

        const res = await fetch(host.healthUrl!, { signal: AbortSignal.timeout(5_000) })
        expect(res.status).toBe(200)
        const text = await res.text()
        // Never leak share/group credentials in /healthz
        expect(text).not.toContain("bfshare1")
        expect(text).not.toContain("bfgroup1")
        const body = JSON.parse(text) as {
          readonly ok: boolean
          readonly service: string
          readonly npub: string
          readonly coLocatedPolicySigner: boolean
          readonly stats: { readonly activeQuotes: number; readonly purchasedTraces: number }
        }
        expect(body.ok).toBe(true)
        expect(body.service).toBe("oa-sovereign-dave-daemon")
        expect(body.npub).toBe(deployed.bundle.npub)
        expect(body.coLocatedPolicySigner).toBe(true)
        expect(body.stats.activeQuotes).toBe(0)
        expect(body.stats.purchasedTraces).toBe(0)
      } finally {
        await host.stop()
      }
    } finally {
      await embedded.close()
    }
  })
})
