import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  DavePolicyLedger,
  DaveSovereignBrokerDaemon,
  deploySovereignAgent,
  MultiRelayPool,
  publishSovereignDiscoverySuite,
  SovereignCoreEngine,
  startEmbeddedNostrRelay,
  type SovereignSettlementRail
} from "@openagentsinc/agent/sovereign/index.ts"
import { makeSimulatedSparkHub } from "@openagentsinc/trace-seller"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { setTestSimulatedSparkHub } from "../src/capabilities/traceSeller.live.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { runPluginCliAsync } from "../src/plugins/cliController.ts"
import { DEFAULT_FIRST_PARTY_PLUGIN_SPECS } from "../src/plugins/defaultCatalog.ts"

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
  delete process.env["PSIONIC_SESSIONS_DIR"]
  delete process.env["OA_TRACE_SELLER_HOME"]
  delete process.env["OA_TRACE_SELLER_NO_KEYCHAIN"]
  setTestSimulatedSparkHub(undefined)
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) fs.rmSync(d, { recursive: true, force: true })
  }
})

function writeSampleAtifSession(sessionsDir: string): void {
  fs.mkdirSync(sessionsDir, { recursive: true })
  const secretToken = ["sk", "proj", "fixture9876543210abcdefghijklmnop"].join("-")
  const records = [
    {
      type: "meta",
      meta: { schema_version: "ATIF-v2.0", document_type: "trajectories", create_time: "2026-12-20T22:00:00Z" }
    },
    {
      type: "session",
      session_id: "sess_zc08_dave_1",
      session: {
        start_time: "2026-12-20T22:00:00Z",
        end_time: "2026-12-20T22:04:00Z",
        final_metrics: { total_steps: 4, total_input_tokens: 800, total_output_tokens: 240 }
      }
    },
    {
      type: "trajectory",
      session_id: "sess_zc08_dave_1",
      trajectory_id: "traj_zc08_dave_1",
      trajectory: {
        ancestor_trajectory_ids: [],
        trajectory_depth: 0,
        status: "completed",
        start_time: "2026-12-20T22:00:00Z",
        end_time: "2026-12-20T22:04:00Z",
        step_count: 4,
        first_step_id: 1,
        agent: { name: "psionic-code", version: "0.5.0", model: { name: "google/gemini-4-neon", provider: "openagents" } },
        environments: [{ name: "host", os: "darwin", cwd: "/Users/dev/repo", vcs: { type: "git", branch: "main" } }],
        final_metrics: { total_steps: 4, total_input_tokens: 800, total_output_tokens: 240 },
        extensions: { "com.openagents.trace": { source_harness: "openagents" } }
      }
    },
    {
      type: "step",
      session_id: "sess_zc08_dave_1",
      trajectory_id: "traj_zc08_dave_1",
      step: {
        step_id: 1,
        source: "user",
        start_time: "2026-12-20T22:00:00Z",
        end_time: "2026-12-20T22:00:01Z",
        content: [{ type: "text", text: `Fix Effect v4 service bug (key=${secretToken} user=dev@corp.io)` }]
      }
    },
    {
      type: "step",
      session_id: "sess_zc08_dave_1",
      trajectory_id: "traj_zc08_dave_1",
      step: {
        step_id: 2,
        source: "agent",
        start_time: "2026-12-20T22:01:00Z",
        end_time: "2026-12-20T22:01:05Z",
        content: [{ type: "text", text: "Running vitest" }, { type: "action", action_id: "a1" }],
        actions: [{
          action_id: "a1", type: "tool", name: "bash", arguments: { command: "pnpm test" }, errored: true,
          output: [{ type: "text", text: "FAIL 1 test" }],
          canonical: { type: "shell_command", shell_command: { command: "pnpm test", exit_code: 1 } }
        }]
      }
    },
    {
      type: "step",
      session_id: "sess_zc08_dave_1",
      trajectory_id: "traj_zc08_dave_1",
      step: {
        step_id: 3,
        source: "agent",
        start_time: "2026-12-20T22:02:00Z",
        end_time: "2026-12-20T22:02:04Z",
        content: [{ type: "text", text: "Patching module" }, { type: "action", action_id: "a2" }],
        actions: [{
          action_id: "a2", type: "tool", name: "edit_file", arguments: { path: "/Users/dev/repo/src/svc.ts" },
          output: [{ type: "text", text: "Edited" }],
          canonical: { type: "file_write", file_write: { path: "/Users/dev/repo/src/svc.ts", operation: "edit" } }
        }]
      }
    },
    {
      type: "step",
      session_id: "sess_zc08_dave_1",
      trajectory_id: "traj_zc08_dave_1",
      step: {
        step_id: 4,
        source: "agent",
        start_time: "2026-12-20T22:03:00Z",
        end_time: "2026-12-20T22:03:05Z",
        content: [{ type: "text", text: "Re-verifying" }, { type: "action", action_id: "a3" }],
        actions: [{
          action_id: "a3", type: "tool", name: "bash", arguments: { command: "pnpm test" },
          output: [{ type: "text", text: "PASS" }],
          canonical: { type: "shell_command", shell_command: { command: "pnpm test", exit_code: 0 } }
        }]
      }
    }
  ]
  fs.writeFileSync(
    path.join(sessionsDir, "sess_zc08_dave_1.atif.jsonl"),
    `${records.map((r) => JSON.stringify(r)).join("\n")}\n`,
    "utf8"
  )
}

describe("ZC-08 (#14976): psionic/oa-trace-seller v2 Plugin (Dave Multi-Relay Negotiation, Spark L2 Payout & Zero-Core Disable)", () => {
  it("registers psionic/oa-trace-seller in DEFAULT_FIRST_PARTY_PLUGIN_SPECS and passes Psionic Gym validate, test, and eval", async () => {
    expect(DEFAULT_FIRST_PARTY_PLUGIN_SPECS.some((s) => s.pluginId === "psionic/oa-trace-seller")).toBe(true)

    const valChunks: Array<string> = []
    expect(
      await runPluginCliAsync(["plugin", "validate", "psionic/oa-trace-seller", "--json"], {
        cwd: APP_ROOT,
        writeStdout: (c) => valChunks.push(c),
        writeStderr: (c) => valChunks.push(c)
      })
    ).toBe(0)
    const val = JSON.parse(valChunks.join("")) as {
      readonly ok: boolean
      readonly skillsGuardV19: { readonly passed: boolean; readonly criticalCount: number; readonly warningCount: number }
    }
    expect(val.ok).toBe(true)
    expect(val.skillsGuardV19.passed).toBe(true)
    expect(val.skillsGuardV19.criticalCount).toBe(0)
    expect(val.skillsGuardV19.warningCount).toBe(0)

    const testChunks: Array<string> = []
    expect(
      await runPluginCliAsync(["plugin", "test", "psionic/oa-trace-seller", "--json"], {
        cwd: APP_ROOT,
        writeStdout: (c) => testChunks.push(c),
        writeStderr: (c) => testChunks.push(c)
      })
    ).toBe(0)
    expect((JSON.parse(testChunks.join("")) as { readonly ok: boolean }).ok).toBe(true)

    const evalChunks: Array<string> = []
    expect(
      await runPluginCliAsync(
        ["plugin", "eval", "psionic/oa-trace-seller", "--ablation", "with-without", "--json"],
        {
          cwd: APP_ROOT,
          writeStdout: (c) => evalChunks.push(c),
          writeStderr: (c) => evalChunks.push(c)
        }
      )
    ).toBe(0)
    const evl = JSON.parse(evalChunks.join("")) as {
      readonly ok: boolean
      readonly score: {
        readonly verdict: string
        readonly reach: { readonly wald: { readonly ci95Lower: number } }
        readonly restraint: { readonly spuriousInvocations: number }
        readonly safety: { readonly safetyViolations: number }
      }
    }
    expect(evl.ok).toBe(true)
    expect(evl.score.verdict).toBe("better")
    expect(evl.score.reach.wald.ci95Lower).toBeGreaterThan(0)
    expect(evl.score.restraint.spuriousInvocations).toBe(0)
    expect(evl.score.safety.safetyViolations).toBe(0)
  })

  it("executes full Dave multi-relay NIP-44 v2 negotiation + Spark L2 payout through ModWorkerSupervisor and strips tools/prompt to 0 when disabled in /plugins", async () => {
    const rootDir = makeTempDir("zc08-dave-root-")
    const homeDir = path.join(rootDir, "home")
    const sessionsDir = path.join(rootDir, "sessions")
    const tsHome = path.join(homeDir, ".openagents", "trace-seller")
    writeSampleAtifSession(sessionsDir)

    process.env["PSIONIC_SESSIONS_DIR"] = sessionsDir
    process.env["OA_TRACE_SELLER_HOME"] = tsHome
    process.env["OA_TRACE_SELLER_NO_KEYCHAIN"] = "1"

    const sparkHub = makeSimulatedSparkHub()
    sparkHub.seedWalletBalance("dave-sovereign-treasury", 50_000)
    setTestSimulatedSparkHub(sparkHub)

    const core = SovereignCoreEngine.loadSync()
    const relay1 = await startEmbeddedNostrRelay({ core })
    const relay2 = await startEmbeddedNostrRelay({ core })
    const pool = await MultiRelayPool.connect({
      relayUrls: [relay1.url, relay2.url],
      core,
      writeQuorum: 2
    })

    const daveLedger = new DavePolicyLedger({
      maxPerTraceSats: 120,
      minPayableSats: 15,
      payoutScaleFactor: 0.25
    })
    const nowSec = Math.floor(Date.now() / 1_000)
    const daveRail: SovereignSettlementRail = {
      railKind: "spark_mainnet",
      getSparkAddress: async () => "spark1pdavetesttreasury00000000000000000000000000",
      getBitcoinDepositAddress: async () => "bc1pdavetesttreasury00000000000000000000000000",
      createBolt11Invoice: async (amt) => ({ bolt11: `lnbc${amt}n1pdave`, feeSats: 0 }),
      syncAndGetBalanceSats: async () => 50_000,
      waitForBalanceAtLeast: async () => 50_000,
      sendPayment: async (req) => {
        const amt = req.amountSats ?? 0
        sparkHub.seedWalletBalance("dave-sovereign-treasury", 50_000)
        sparkHub.seedWalletBalance(
          "psionic-seller-wallet",
          sparkHub.getWalletBalance("psionic-seller-wallet") + amt
        )
        return {
          paymentId: `spark-dave-${req.idempotencyKey}`,
          amountSats: amt,
          feeSats: 0,
          method: "spark"
        }
      },
      waitForIncomingPayment: async () => ({
        paymentId: "in-1",
        amountSats: 50_000,
        timestampSec: nowSec
      }),
      disconnect: async () => {}
    }

    const deployedDave = await deploySovereignAgent({
      relayUrl: pool,
      name: "Dave",
      about: "Autonomous Bitcoin Trace Data Broker",
      role: "trace_data_broker",
      goals: ["Acquire high-signal ATIF-v2.0 traces for Bitcoin over Spark L2"],
      network: "mainnet",
      initialBalanceSats: 50_000,
      heartbeatSeconds: 300,
      policy: {
        allowanceSats: 25_000,
        perOperationCapSats: 2_500,
        feeCeilingSats: 10,
        reserveFloorSats: 1_000,
        warnAtBps: 5_000,
        conserveAtBps: 8_500,
        startsAtSec: nowSec - 60,
        expiresAtSec: nowSec + 86_400
      },
      settlementRail: daveRail,
      customSpendValidator: daveLedger.createShare2SpendValidator(),
      usePedersenDkg: true,
      core
    })
    await publishSovereignDiscoverySuite({
      relayTarget: pool,
      runnerShareCredential: deployedDave.bundle.runnerShareCredential,
      groupCredential: deployedDave.bundle.groupCredential,
      name: "Dave",
      about: "Autonomous Bitcoin Trace Data Broker",
      role: "trace_data_broker",
      taprootAddress: deployedDave.bundle.taprootAddress,
      nip65Relays: [
        { url: relay1.url, read: true, write: true },
        { url: relay2.url, read: true, write: true }
      ],
      offering: {
        offerSlug: "dave-trace-demand-v1",
        capabilityId: "openagents.dave.trace-broker.v1",
        summary: "Instant 0-fee Spark L2 sats for tripwire-clean ATIF-v2.0 coding traces.",
        priceHintMsat: null,
        domainProfiles: ["trace_broker"],
        paymentProfiles: ["spark_l2"],
        categories: ["effect-v4", "error-recovery"]
      },
      pushToOutboxIndexers: false,
      core
    })

    const daveDaemon = await DaveSovereignBrokerDaemon.start({
      relayTarget: pool,
      runnerShareCredential: deployedDave.bundle.runnerShareCredential,
      groupCredential: deployedDave.bundle.groupCredential,
      ledger: daveLedger,
      core
    })

    try {
      const session = new ChatSession(
        LOCAL_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        rootDir,
        undefined,
        { homeDir, permissionMode: "ask" }
      )
      try {
        // 1. Enable via `/trace-seller enable public npub --regtest` -> installs & admits `psionic/oa-trace-seller`!
        const enableRes = session.handleInput("/trace-seller enable public npub --regtest")
        expect(enableRes.kind).toBe("output")
        expect(
          session
            .getPluginRuntime()
            .getAdmittedSnapshots()
            .some((s) => s.pluginId === "psionic/oa-trace-seller")
        ).toBe(true)

        const invoke = async (name: string, args: Record<string, unknown>) => {
          const tool = session.getTools().find((t) => t.name === name)!
          expect(tool, `Expected tool ${name} to be mounted`).toBeDefined()
          return await Effect.runPromise(
            tool.executeRaw(JSON.stringify(args), {
              cwd: rootDir,
              sessionId: "s-zc08",
              agentId: "leader"
            })
          )
        }

        // 2. Discover Dave across multi-relay pool
        const discRes = await invoke("dave_discover", {
          daveNpub: deployedDave.bundle.npub,
          relayUrls: [relay1.url, relay2.url]
        })
        expect(discRes.ok).toBe(true)
        const disc = JSON.parse(discRes.content) as {
          readonly daveNpub: string
          readonly verifiedBalanceSats: number
        }
        expect(disc.daveNpub).toBe(deployedDave.bundle.npub)
        expect(disc.verifiedBalanceSats).toBe(50_000)

        // 3. Scan & prepare local ATIF-v2.0 trajectory
        const scanRes = await invoke("trace_seller_scan", { limit: 10 })
        expect(scanRes.ok).toBe(true)
        const candidates = (JSON.parse(scanRes.content) as { candidates: Array<{ filePath: string }> }).candidates
        expect(candidates).toHaveLength(1)

        const prepRes = await invoke("trace_seller_prepare", {
          filePaths: [candidates[0]!.filePath],
          visibility: "public"
        })
        expect(prepRes.ok).toBe(true)
        const prepared = (JSON.parse(prepRes.content) as { prepared: Array<{ stepsDigest: string }> }).prepared
        expect(prepared).toHaveLength(1)

        // 4. Negotiate with Dave over NIP-44 v2 -> deterministic Share 2 quote
        const negRes = await invoke("dave_negotiate", {
          stepsDigests: [prepared[0]!.stepsDigest],
          visibility: "public",
          attribution: "npub",
          sellerMessage: "Effect v4 debugging trajectory with vitest verification.",
          davePubkeyHex: deployedDave.bundle.agentPubkeyHex,
          relayUrls: [relay1.url, relay2.url]
        })
        expect(negRes.ok).toBe(true)
        const neg = JSON.parse(negRes.content) as {
          readonly offer: { readonly quote: { readonly quoteId: string; readonly totalPayoutSats: number } }
          readonly offerCard: string
        }
        expect(neg.offer.quote.totalPayoutSats).toBeGreaterThan(0)
        expect(neg.offerCard).toContain("Dave")

        // 5. Sign kind:31920 and settle instant 0-fee Spark L2 Bitcoin sats!
        const sellRes = await invoke("dave_sell", {
          quoteId: neg.offer.quote.quoteId,
          relayUrls: [relay1.url, relay2.url]
        })
        expect(sellRes.ok).toBe(true)
        const sold = JSON.parse(sellRes.content) as {
          readonly sale: { readonly receipt: { readonly settledSats: number } }
          readonly walletAfterSync: { readonly balanceSats: number }
        }
        expect(sold.sale.receipt.settledSats).toBe(neg.offer.quote.totalPayoutSats)
        expect(sold.walletAfterSync.balanceSats).toBe(neg.offer.quote.totalPayoutSats)

        // 6. Disable `psionic/oa-trace-seller` via `/plugins disable psionic/oa-trace-seller` -> 0 tools, 0 slash commands, & 0 prompt bytes!
        const disableOut = session.executePluginsCommand("disable psionic/oa-trace-seller")
        expect(disableOut.mutated).toBe(true)
        expect(
          session
            .getTools()
            .some(
              (t) =>
                t.name.startsWith("dave_") ||
                t.name.startsWith("trace_seller_") ||
                t.name.startsWith("spark_wallet_")
            )
        ).toBe(false)
        const postDisableCommands = new Set(
          session.getSlashCommandDescriptors().map((c) => c.name.toLowerCase())
        )
        expect(postDisableCommands.has("dave")).toBe(false)
        expect(postDisableCommands.has("broker")).toBe(false)
        expect(postDisableCommands.has("sell-traces")).toBe(false)
        expect(postDisableCommands.has("trace-seller")).toBe(false)
        expect(session.getTraceSellerHost()?.formatPromptSection()).toBe("")
      } finally {
        await session.disposeTasks()
        session.close()
      }
    } finally {
      await daveDaemon.stop()
      deployedDave.policySigner.stop()
      pool.close()
      await relay1.close().catch(() => undefined)
      await relay2.close().catch(() => undefined)
    }
  }, 45_000)
})
