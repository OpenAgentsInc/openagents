import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import type { BrokerQuoteV1, SaleSettlementReceiptV1 } from "@openagentsinc/shared/trace-broker.ts"
import { makeSimulatedSparkHub } from "@openagentsinc/trace-seller"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { HttpRouter } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { Auth } from "../../web/src/server/Auth.ts"
import {
  BrokerSparkPayoutDriver,
  DataBrokerError,
  DataBrokerService
} from "../../web/src/server/dataBroker/DataBrokerService.ts"
import { DataBrokerRoutes } from "../../web/src/server/routes/dataBrokerRoutes.ts"
import { TraceArchiveStore } from "../../web/src/server/TraceArchiveStore.ts"
import {
  setTestSimulatedSparkHub,
  traceSellerCapabilities
} from "../src/capabilities/traceSeller.live.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const tempDirs: Array<string> = []
const makeTempDir = (prefix: string): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

afterEach(() => {
  process.env["PSIONIC_V05_VERSION_OVERRIDE"] = "0.5.0-alpha.0"
  process.env["PSIONIC_V04_VERSION_OVERRIDE"] = "0.5.0-alpha.0"
  delete process.env["PSIONIC_V05_PREVIEW"]
  delete process.env["PSIONIC_V04_PREVIEW"]
  delete process.env["OPENAGENTS_BROKER_URL"]
  delete process.env["OPENAGENTS_API_KEY"]
  delete process.env["PSIONIC_SESSIONS_DIR"]
  delete process.env["OA_TRACE_SELLER_HOME"]
  setTestSimulatedSparkHub(undefined)
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

const writeUnsoldSessionWithSecrets = (sessionsDir: string): string => {
  fs.mkdirSync(sessionsDir, { recursive: true })
  const leakedMnemonic =
    "leader monkey parrot ring guide accident before fence cannon height naive bean"
  const records = [
    {
      type: "meta",
      meta: {
        schema_version: "ATIF-v2.0",
        document_type: "trajectories",
        create_time: "2026-12-18T21:05:00Z"
      }
    },
    {
      type: "session",
      session_id: "sess_v04_live_1",
      session: {
        start_time: "2026-12-18T21:00:00Z",
        end_time: "2026-12-18T21:05:00Z",
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 300 }
      }
    },
    {
      type: "trajectory",
      session_id: "sess_v04_live_1",
      trajectory_id: "traj_v04_live_1",
      trajectory: {
        ancestor_trajectory_ids: [],
        trajectory_depth: 0,
        status: "completed",
        start_time: "2026-12-18T21:00:00Z",
        end_time: "2026-12-18T21:05:00Z",
        step_count: 4,
        first_step_id: 1,
        agent: {
          name: "psionic-code",
          version: "0.4.0",
          model: { name: "psionic/qwen4-35b-a3b", provider: "openagents" }
        },
        environments: [
          {
            name: "host",
            os: "darwin",
            cwd: "/Users/alice/work/private-startup",
            vcs: { type: "git", branch: "feat/stealth" }
          }
        ],
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 300 },
        extensions: { "com.openagents.trace": { source_harness: "openagents" } }
      }
    },
    {
      type: "step",
      session_id: "sess_v04_live_1",
      trajectory_id: "traj_v04_live_1",
      step: {
        step_id: 1,
        source: "user",
        start_time: "2026-12-18T21:00:00Z",
        end_time: "2026-12-18T21:00:00Z",
        content: [
          {
            type: "text",
            text: `Debug auth in /Users/alice/work/private-startup for alice@stealth.io (OPENAI_API_KEY=sk-proj-9876543210abcdefghijklmnop MNEMONIC="${leakedMnemonic}")`
          }
        ]
      }
    },
    {
      type: "step",
      session_id: "sess_v04_live_1",
      trajectory_id: "traj_v04_live_1",
      step: {
        step_id: 2,
        source: "agent",
        start_time: "2026-12-18T21:01:00Z",
        end_time: "2026-12-18T21:01:05Z",
        content: [
          { type: "text", text: "Running vitest with Context.Service" },
          { type: "action", action_id: "t1" }
        ],
        actions: [
          {
            action_id: "t1",
            type: "tool",
            name: "bash",
            arguments: { command: "pnpm test" },
            errored: true,
            output: [{ type: "text", text: "FAIL src/auth.test.ts - exit code 1" }],
            canonical: {
              type: "shell_command",
              shell_command: { command: "pnpm test", exit_code: 1 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100, response_id: "req_verified_v04_1" }
      }
    },
    {
      type: "step",
      session_id: "sess_v04_live_1",
      trajectory_id: "traj_v04_live_1",
      step: {
        step_id: 3,
        source: "agent",
        start_time: "2026-12-18T21:02:00Z",
        end_time: "2026-12-18T21:02:03Z",
        content: [
          { type: "text", text: "Fixing src/auth.ts" },
          { type: "action", action_id: "t2" }
        ],
        actions: [
          {
            action_id: "t2",
            type: "tool",
            name: "edit_file",
            arguments: { path: "/Users/alice/work/private-startup/src/auth.ts" },
            output: [{ type: "text", text: "Updated src/auth.ts" }],
            canonical: {
              type: "file_write",
              file_write: { path: "/Users/alice/work/private-startup/src/auth.ts", operation: "edit" }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100 }
      }
    },
    {
      type: "step",
      session_id: "sess_v04_live_1",
      trajectory_id: "traj_v04_live_1",
      step: {
        step_id: 4,
        source: "agent",
        start_time: "2026-12-18T21:03:00Z",
        end_time: "2026-12-18T21:03:05Z",
        content: [
          { type: "text", text: "Re-running vitest" },
          { type: "action", action_id: "t3" }
        ],
        actions: [
          {
            action_id: "t3",
            type: "tool",
            name: "bash",
            arguments: { command: "pnpm test" },
            output: [{ type: "text", text: "PASS src/auth.test.ts" }],
            canonical: {
              type: "shell_command",
              shell_command: { command: "pnpm test", exit_code: 0 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100 }
      }
    }
  ]
  const f = path.join(sessionsDir, "sess_v04_live_1.atif.jsonl")
  fs.writeFileSync(f, `${records.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8")
  return f
}

describe("Psionic Code v0.5+ Trace Seller E2E (Agent + Live HTTP Data Broker + Spark Wallet)", () => {
  it("enforces runtime semver >= 0.5.0 even when compiled with trace-seller condition", () => {
    for (const gatedVer of ["0.3.0-rc.6", "0.4.0-rc.1", "0.4.0"]) {
      process.env["PSIONIC_V05_VERSION_OVERRIDE"] = gatedVer
      process.env["PSIONIC_V04_VERSION_OVERRIDE"] = gatedVer
      expect(traceSellerCapabilities.traceSellerEnabled).toBe(false)
      expect(traceSellerCapabilities.getBuiltinSlashCommands()).toEqual([])
    }

    process.env["PSIONIC_V05_VERSION_OVERRIDE"] = "0.5.0-alpha.0"
    process.env["PSIONIC_V04_VERSION_OVERRIDE"] = "0.5.0-alpha.0"
    expect(traceSellerCapabilities.traceSellerEnabled).toBe(true)
    expect(traceSellerCapabilities.getBuiltinSlashCommands().map((c) => c.name)).toEqual([
      "trace-seller",
      "sell-traces"
    ])
  })

  it("drives full opt-in enable -> scan -> redact -> live HTTP estimate -> auto-sign kind:31920 -> Spark sats payout -> approval-gated withdraw", async () => {
    process.env["PSIONIC_V05_VERSION_OVERRIDE"] = "0.5.0-alpha.0"
    process.env["PSIONIC_V04_VERSION_OVERRIDE"] = "0.5.0-alpha.0"

    const sparkHub = makeSimulatedSparkHub()
    sparkHub.seedWalletBalance("broker-treasury", 250_000)
    setTestSimulatedSparkHub(sparkHub)

    const archiveStore = TraceArchiveStore.makeMemory()
    const payoutLayer = Layer.succeed(BrokerSparkPayoutDriver, {
      payBolt11: ({ bolt11, amountSats, idempotencyUuid }) =>
        Effect.try({
          try: () => {
            const paid = sparkHub.payInvoiceOrDestination(
              "broker-treasury",
              bolt11,
              amountSats,
              idempotencyUuid
            )
            return {
              status: "settled" as const,
              paymentHash: paid.paymentHash!,
              preimage: paid.preimage!
            }
          },
          catch: (err) =>
            new DataBrokerError({
              status: 502,
              code: "spark_payout_failed",
              message: err instanceof Error ? err.message : String(err)
            })
        }),
      lookupByIdempotencyKey: (idempotencyUuid) =>
        Effect.sync(() => {
          const hit = sparkHub.lookupByIdempotencyKey(idempotencyUuid)
          if (!hit || !hit.paymentHash || !hit.preimage) return null
          return { paymentHash: hit.paymentHash, preimage: hit.preimage }
        })
    })

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: "v04-e2e-broker-secret-32bytes-ok!",
        apiTokens: new Map([
          [
            "tok_v04_e2e_seller",
            {
              accountId: "acct_v04_seller",
              kind: "person" as const,
              authMethod: "bearer" as const,
              label: "v04-e2e"
            }
          ]
        ]),
        defaultDevAccount: "acct_dev"
      })
    )

    const brokerLayer = DataBrokerService.makeLayer({ enabled: true }).pipe(
      Layer.provide(Layer.mergeAll(Layer.succeed(TraceArchiveStore, archiveStore), payoutLayer))
    )
    const webHandler = HttpRouter.toWebHandler(
      DataBrokerRoutes.pipe(Layer.provide(Layer.mergeAll(authLayer, brokerLayer)))
    )

    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const bodyBuf = Buffer.concat(chunks)
      const url = `http://127.0.0.1${req.url ?? "/"}`
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v)
      }
      const webRes = await webHandler.handler(
        new Request(url, {
          method: req.method ?? "GET",
          headers,
          ...(bodyBuf.length > 0 && req.method !== "GET" && req.method !== "HEAD"
            ? { body: bodyBuf }
            : {})
        })
      )
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as { port: number }).port
    const brokerUrl = `http://127.0.0.1:${port}`

    const rootDir = makeTempDir("oa-v04-e2e-")
    const homeDir = path.join(rootDir, "home")
    const sessionsDir = path.join(rootDir, "sessions")
    const tsHome = path.join(homeDir, ".openagents", "trace-seller")
    writeUnsoldSessionWithSecrets(sessionsDir)

    process.env["OPENAGENTS_BROKER_URL"] = brokerUrl
    process.env["OPENAGENTS_API_KEY"] = "tok_v04_e2e_seller"
    process.env["PSIONIC_SESSIONS_DIR"] = sessionsDir
    process.env["OA_TRACE_SELLER_HOME"] = tsHome

    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      rootDir,
      undefined,
      { homeDir, bare: true, permissionMode: "ask" }
    )

    try {
      const host = session.getTraceSellerHost()
      expect(host).toBeDefined()

      // 1. Before opt-in `/trace-seller enable`, 0 Trace Seller / Spark tools appear in session.getTools()!
      const countMountedTools = () =>
        session
          .getTools()
          .filter((t) => t.name.startsWith("trace_seller_") || t.name.startsWith("spark_wallet_"))
          .length
      expect(countMountedTools()).toBe(0)

      // `/sell-traces` before enable prompts user to review terms and enable first
      const preEnableSell = session.handleInput("/sell-traces")
      expect(preEnableSell.kind).toBe("output")
      if (preEnableSell.kind === "output") {
        expect(preEnableSell.text).toContain("/trace-seller enable")
      }

      // 2. User opts in via `/trace-seller enable public npub --regtest`
      const enableOut = session.handleInput("/trace-seller enable public npub --regtest")
      expect(enableOut.kind).toBe("output")
      if (enableOut.kind === "output") {
        expect(enableOut.text).toContain("Trace Seller enabled")
        expect(enableOut.text).toContain("npub1")
      }
      expect(countMountedTools()).toBe(7)

      // `/sell-traces public` now dispatches a structured agent workflow prompt
      const sellPromptOut = session.handleInput("/sell-traces public")
      expect(sellPromptOut.kind).toBe("prompt")
      if (sellPromptOut.kind === "prompt") {
        expect(sellPromptOut.prompt).toContain("trace_seller_scan")
        expect(sellPromptOut.prompt).toContain('visibility: "public"')
      }

      const callTool = async (
        name: string,
        args: Record<string, unknown>,
        extraCtx?: Record<string, unknown>
      ) => {
        const tool = session.getTools().find((t) => t.name === name)!
        return await Effect.runPromise(
          tool.executeRaw(
            JSON.stringify(args),
            { cwd: rootDir, sessionId: "s-v04", agentId: "leader", ...extraCtx } as never
          )
        )
      }

      // 3. Agent runs scan -> prepare -> estimate -> sell against live HTTP Data Broker!
      const scanRes = await callTool("trace_seller_scan", {})
      expect(scanRes.ok).toBe(true)
      const candidates = (
        JSON.parse(scanRes.content) as {
          candidates: Array<{ filePath: string; eligible: boolean; alreadySold: boolean }>
        }
      ).candidates
      expect(candidates.length).toBe(1)
      expect(candidates[0]!.eligible).toBe(true)

      const prepRes = await callTool("trace_seller_prepare", {
        filePaths: [candidates[0]!.filePath],
        visibility: "public"
      })
      expect(prepRes.ok).toBe(true)
      const prepared = (
        JSON.parse(prepRes.content) as {
          prepared: Array<{ stepsDigest: string; stagedAtifPath: string }>
        }
      ).prepared
      const stagedDisk = fs.readFileSync(prepared[0]!.stagedAtifPath, "utf8")
      expect(stagedDisk).not.toContain("sk-proj-")
      expect(stagedDisk).not.toContain("leader monkey parrot")
      expect(stagedDisk).not.toContain("/Users/alice")
      expect(stagedDisk).not.toContain("alice@stealth.io")

      const estRes = await callTool("trace_seller_estimate", {
        stepsDigests: [prepared[0]!.stepsDigest],
        visibility: "public",
        attribution: "npub"
      })
      expect(estRes.ok).toBe(true)
      const quote = (JSON.parse(estRes.content) as { quote: BrokerQuoteV1 }).quote
      expect(quote.totalPayoutSats).toBeGreaterThan(500)

      const sellRes = await callTool("trace_seller_sell", { quoteId: quote.quoteId })
      expect(sellRes.ok).toBe(true)
      const completed = JSON.parse(sellRes.content) as {
        brokerResponse: SaleSettlementReceiptV1
        walletAfterSync: { balanceSats: number }
      }
      expect(completed.brokerResponse.status).toBe("settled")
      expect(completed.brokerResponse.settledSats).toBe(quote.totalPayoutSats)
      expect(
        sha256Hex(Buffer.from(completed.brokerResponse.paymentPreimage!, "hex"))
      ).toBe(completed.brokerResponse.paymentHash)
      expect(completed.walletAfterSync.balanceSats).toBe(quote.totalPayoutSats)
      expect(sparkHub.getWalletBalance("broker-treasury")).toBe(250_000 - quote.totalPayoutSats)

      // Verify archived trace on Data Broker server has 0 leaked secrets!
      const archivedEntry = await Effect.runPromise(
        archiveStore.getTraceRaw(
          "acct_openagents_data_broker",
          completed.brokerResponse.publicTraceIds[0]!
        )
      )
      expect(archivedEntry).not.toBeNull()
      expect(archivedEntry!.rawAtif).not.toContain("sk-proj-")
      expect(archivedEntry!.rawAtif).not.toContain("leader monkey parrot")

      // 4. Outbound `spark_wallet_withdraw` refuses without interactive approval, succeeds with approval!
      const extInv = sparkHub.registerInvoice("external-cold-wallet", 200, "Cold storage sweep")
      const unapprovedWithdraw = await callTool("spark_wallet_withdraw", {
        destination: extInv.bolt11,
        amountSats: 200,
        idempotencyKey: "wd_v04_1"
      })
      expect(unapprovedWithdraw.ok).toBe(false)
      expect(unapprovedWithdraw.content).toMatch(/without interactive user confirmation/i)

      let promptedWithdraw = false
      const approvedWithdraw = await callTool(
        "spark_wallet_withdraw",
        {
          destination: extInv.bolt11,
          amountSats: 200,
          idempotencyKey: "wd_v04_1"
        },
        {
          onApprovalRequest: async () => {
            promptedWithdraw = true
            return "allow"
          }
        }
      )
      expect(promptedWithdraw).toBe(true)
      expect(approvedWithdraw.ok).toBe(true)
      expect(sparkHub.getWalletBalance("external-cold-wallet")).toBe(200)
      expect(sparkHub.getWalletBalance("psionic-seller-wallet")).toBe(
        quote.totalPayoutSats - 200
      )

      // 5. `/trace-seller disable` immediately hot-unmounts all 7 tools (`7 -> 0`)
      const disableOut = session.handleInput("/trace-seller disable")
      expect(disableOut.kind).toBe("output")
      expect(countMountedTools()).toBe(0)
    } finally {
      await session.disposeTasks()
      session.close()
      await webHandler.dispose()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
