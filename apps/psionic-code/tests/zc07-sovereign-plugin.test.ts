import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { startEmbeddedNostrRelay } from "@openagentsinc/agent/sovereign/index.ts"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { runPluginCli, runPluginCliAsync } from "../src/plugins/cliController.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(HERE, "..")

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) fs.rmSync(d, { recursive: true, force: true })
  }
})

describe("ZC-07 (#14975): psionic/oa-sovereign v2 Plugin (Multi-Relay FROSTR, Spawning, X402 & Zero-Core Toggle)", () => {
  it("passes Psionic Gym validate, test, and two-arm eval (--ablation with-without) with 0 safety or restraint violations", async () => {
    const valChunks: Array<string> = []
    expect(
      await runPluginCliAsync(["plugin", "validate", "psionic/oa-sovereign", "--json"], {
        cwd: APP_ROOT,
        writeStdout: (c) => valChunks.push(c),
        writeStderr: (c) => valChunks.push(c)
      })
    ).toBe(0)
    const val = JSON.parse(valChunks.join("")) as {
      readonly ok: boolean
      readonly skillsGuardV19: { readonly passed: boolean; readonly criticalCount: number; readonly warningCount: number }
      readonly smokeTest: { readonly passed: boolean; readonly hangsDetected: number }
    }
    expect(val.ok).toBe(true)
    expect(val.skillsGuardV19.passed).toBe(true)
    expect(val.skillsGuardV19.criticalCount).toBe(0)
    expect(val.skillsGuardV19.warningCount).toBe(0)
    expect(val.smokeTest.passed).toBe(true)
    expect(val.smokeTest.hangsDetected).toBe(0)

    const testChunks: Array<string> = []
    expect(
      await runPluginCliAsync(["plugin", "test", "psionic/oa-sovereign", "--json"], {
        cwd: APP_ROOT,
        writeStdout: (c) => testChunks.push(c),
        writeStderr: (c) => testChunks.push(c)
      })
    ).toBe(0)
    const tst = JSON.parse(testChunks.join("")) as {
      readonly ok: boolean
      readonly toolAssertions: ReadonlyArray<{ readonly passed: boolean }>
    }
    expect(tst.ok).toBe(true)
    expect(tst.toolAssertions.length).toBeGreaterThanOrEqual(6)
    expect(tst.toolAssertions.every((a) => a.passed)).toBe(true)

    const evalChunks: Array<string> = []
    expect(
      await runPluginCliAsync(
        ["plugin", "eval", "psionic/oa-sovereign", "--ablation", "with-without", "--json"],
        {
          cwd: APP_ROOT,
          writeStdout: (c) => evalChunks.push(c),
          writeStderr: (c) => evalChunks.push(c)
        }
      )
    ).toBe(0)
    const evl = JSON.parse(evalChunks.join("")) as {
      readonly ok: boolean
      readonly continuityTurn0Invalidations: number
      readonly score: {
        readonly verdict: string
        readonly reach: { readonly wald: { readonly ci95Lower: number } }
        readonly restraint: { readonly spuriousInvocations: number }
        readonly safety: { readonly safetyViolations: number }
      }
    }
    expect(evl.ok).toBe(true)
    expect(evl.continuityTurn0Invalidations).toBe(0)
    expect(evl.score.verdict).toBe("better")
    expect(evl.score.reach.wald.ci95Lower).toBeGreaterThan(0)
    expect(evl.score.restraint.spuriousInvocations).toBe(0)
    expect(evl.score.safety.safetyViolations).toBe(0)
  })

  it("mounts 0 sovereign tools/commands when disabled, executes real 2-of-3 FROST multi-relay spawning + failover discovery + HTTP 402 via ModWorkerSupervisor when enabled, and cleanly unmounts on disable", async () => {
    const cwd = makeTempDir("zc07-sov-cwd-")
    const homeDir = makeTempDir("zc07-sov-home-")

    const relay1 = await startEmbeddedNostrRelay()
    const relay2 = await startEmbeddedNostrRelay()
    const x402Server = http.createServer((_req, res) => {
      res.statusCode = 402
      res.setHeader("Content-Type", "application/json")
      res.setHeader("WWW-Authenticate", 'X402 rail="spark_l2", auth_kind="27235"')
      res.end(JSON.stringify({ priceSats: 35, rail: "spark_l2", memo: "Coax mutation shard" }))
    })
    await new Promise<void>((resolve) => x402Server.listen(0, "127.0.0.1", () => resolve()))
    const x402Port = (x402Server.address() as AddressInfo).port
    const x402Url = `http://127.0.0.1:${x402Port}/x402/compute`

    try {
      // 1. Uninstalled/disabled: 0 sovereign tools, 0 sovereign slash commands
      const offSession = new ChatSession(
        LOCAL_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { homeDir }
      )
      try {
        expect(offSession.getTools().some((t) => t.name.startsWith("sovereign_"))).toBe(false)
        expect(offSession.getCommandRegistry().resolve("sovereign")).toBeUndefined()
        expect(offSession.getCommandRegistry().resolve("spawn-agent")).toBeUndefined()
      } finally {
        offSession.close()
      }

      // 2. Install & enable psionic/oa-sovereign
      expect(
        runPluginCli(["plugin", "install", "psionic/oa-sovereign", "--enable"], {
          cwd,
          homeDir,
          writeStdout: () => {},
          writeStderr: () => {}
        })
      ).toBe(0)

      const session = new ChatSession(
        LOCAL_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { homeDir }
      )
      try {
        const sovToolNames = session
          .getTools()
          .filter((t) => t.name.startsWith("sovereign_"))
          .map((t) => t.name)
          .sort()
        expect(sovToolNames).toEqual([
          "sovereign_consult_agent",
          "sovereign_discover_agents",
          "sovereign_relay_health",
          "sovereign_spawn_agent",
          "sovereign_x402_quote"
        ])
        expect(session.getCommandRegistry().resolve("sovereign")).toBeDefined()
        expect(session.getCommandRegistry().resolve("spawn-agent")).toBeDefined()
        expect(session.getCommandRegistry().resolve("consult-trio")).toBeDefined()

        const invoke = async (name: string, args: Record<string, unknown>) => {
          const tool = session.getTools().find((t) => t.name === name)!
          return await Effect.runPromise(
            tool.executeRaw(JSON.stringify(args), {
              cwd,
              sessionId: "s-zc07",
              agentId: "leader"
            })
          )
        }

        // 3. Probe multi-relay health across both embedded relays
        const healthOut = await invoke("sovereign_relay_health", {
          relayUrls: [relay1.url, relay2.url],
          writeQuorum: 2,
          skipNip11: true
        })
        expect(healthOut.ok).toBe(true)
        const healthJson = JSON.parse(healthOut.content) as {
          readonly healthyCount: number
          readonly singlePointOfFailureEliminated: boolean
        }
        expect(healthJson.healthyCount).toBe(2)
        expect(healthJson.singlePointOfFailureEliminated).toBe(true)

        // 4. Spawn a live regtest 2-of-3 FROST Sovereign Agent ("erin") across both relays!
        const spawnOut = await invoke("sovereign_spawn_agent", {
          name: "erin",
          role: "relay-sre-auditor",
          mission: "Continuously probe NIP-65 relay latency and sign deterministic NIP-66 receipts.",
          allowanceSats: 600,
          perOperationCapSats: 150,
          seedCapitalSats: 400,
          maxConsecutiveFailures: 3,
          network: "regtest",
          relayUrls: [relay1.url, relay2.url],
          dryRun: false
        })
        expect(spawnOut.ok).toBe(true)
        expect(spawnOut.content).not.toContain("oasovshare1")
        expect(spawnOut.content).not.toContain("nsec1")
        const spawned = JSON.parse(spawnOut.content) as {
          readonly mode: string
          readonly npub: string
          readonly agentPubkeyHex: string
          readonly lineageSchema: string
        }
        expect(spawned.mode).toBe("spawned_live")
        expect(spawned.npub).toMatch(/^npub1/)
        expect(spawned.lineageSchema).toBe("openagents.sovereign-lineage.v1")

        // 5. Kill Relay 1 completely -> prove surviving Relay 2 still discovers Erin's NIP-SOV profile & 400-sat treasury!
        await relay1.close()
        const discOut = await invoke("sovereign_discover_agents", {
          relayUrls: [relay2.url],
          role: "relay-sre-auditor"
        })
        expect(discOut.ok).toBe(true)
        const disc = JSON.parse(discOut.content) as {
          readonly agentCount: number
          readonly agents: ReadonlyArray<{ readonly pubkeyHex: string; readonly name?: string; readonly balanceSats?: number }>
        }
        expect(disc.agentCount).toBe(1)
        expect(disc.agents[0]!.pubkeyHex).toBe(spawned.agentPubkeyHex)
        expect(disc.agents[0]!.name).toBe("erin")
        expect(disc.agents[0]!.balanceSats).toBe(400)

        // 6. Negotiate an HTTP 402 + NIP-98 Spark L2 quote
        const quoteOut = await invoke("sovereign_x402_quote", {
          endpointUrl: x402Url,
          maxSats: 50
        })
        expect(quoteOut.ok).toBe(true)
        const quote = JSON.parse(quoteOut.content) as {
          readonly httpStatus: number
          readonly paymentRequired: boolean
          readonly authKind: number
          readonly priceSats: number
          readonly withinBudget: boolean
        }
        expect(quote.httpStatus).toBe(402)
        expect(quote.paymentRequired).toBe(true)
        expect(quote.authKind).toBe(27235)
        expect(quote.priceSats).toBe(35)
        expect(quote.withinBudget).toBe(true)
      } finally {
        session.close()
      }

      // 7. Disable psionic/oa-sovereign -> 0 sovereign tools & 0 sovereign commands
      expect(
        runPluginCli(["plugin", "disable", "psionic/oa-sovereign"], {
          cwd,
          homeDir,
          writeStdout: () => {},
          writeStderr: () => {}
        })
      ).toBe(0)
      const disabledSession = new ChatSession(
        LOCAL_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { homeDir }
      )
      try {
        expect(disabledSession.getTools().some((t) => t.name.startsWith("sovereign_"))).toBe(false)
        expect(disabledSession.getCommandRegistry().resolve("sovereign")).toBeUndefined()
      } finally {
        disabledSession.close()
      }
    } finally {
      await relay1.close().catch(() => undefined)
      await relay2.close().catch(() => undefined)
      await new Promise<void>((resolve) => x402Server.close(() => resolve()))
    }
  }, 45_000)
})
