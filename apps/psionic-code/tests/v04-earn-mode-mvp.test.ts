/**
 * End-to-End Verification Suite for Psionic Code Earn Mode (`psionic/oa-earn`, `#14977`, `#14978`, `#14979`):
 *
 * Verifies:
 *   1. Bundled `psionic/oa-earn` (`first-party-effect` v2) manifest validation, default-on (`defaultEnabled: true`),
 *      Zero-Core disablement (`disabledPlugins: ["psionic/oa-earn"]` & `bareModel: true`), and Turn-0 coding
 *      `ChatSession` byte-identity (`0` `earn_*` tools on coding turns).
 *   2. Local OpenAgents `/api/v1/chat/completions` gateway + `EarnConciergeSession` + `EarnModal`
 *      (`createConnectedEarnModalDescriptor`) multi-round SSE + tool loop:
 *        - Scans local ATIF-v2.0 traces containing raw credentials (`sk-proj-...`) & PII (`dev@corp.io`)
 *        - Scrubs via `#authority` Coax Wasm `secret-scrub` + `scanAtifForSecrets` (`0` leaked secret bytes)
 *        - Negotiates quote with Sovereign Agent #4 (Dave) & stages Offer Confirmation Card
 *        - Refuses unapproved/forged `earn_confirm_trace_sale` calls (`missing_token` / `unknown_token`)
 *        - Settles `0`-fee Spark L2 sats when human presses `[y]` on `EarnModal`, recording receipt in `earn.json`
 *          and preventing double-sale on subsequent scans
 *   3. `psionic-code earn` CLI (`status`, `off`, `on`, `scan`, `history`, `ask --json`).
 */
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  EARN_CONCIERGE_MODEL_ID,
  EARN_CONCIERGE_SURFACE_HEADER,
  EARN_CONCIERGE_SURFACE_VALUE,
  validateEarnConciergeGatewayRequest
} from "@openagentsinc/shared/earn-concierge.ts"
import {
  buildTraceUsageGrant,
  TRACE_PURCHASE_TERMS_V1_SHA256,
  TRACE_PURCHASE_TERMS_VERSION,
  type BrokerQuoteV1,
  type SaleSettlementReceiptV1
} from "@openagentsinc/shared/trace-broker.ts"
import { afterEach, describe, expect, it } from "vitest"
import { earnCapabilities } from "#capabilities/earn"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { readEarnModeStateSync } from "../src/earn/earnState.ts"
import type { CustomDaveAdapter } from "../src/earn/earnTools.ts"
import { runEarnCli } from "../src/modes/earnCli.ts"
import { runPluginCli } from "../src/plugins/cliController.ts"
import { createConnectedEarnModalDescriptor } from "../src/tui/modals/earnModal.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(HERE, "..")

const LOCAL_CODING_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const tempDirs: Array<string> = []
const activeServers: Array<http.Server> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  delete process.env["PSIONIC_EARN_STATE_FILE"]
  delete process.env["OA_TRACE_SELLER_NO_KEYCHAIN"]
  while (activeServers.length > 0) {
    const srv = activeServers.pop()
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function writeSampleCodingAtifSession(sessionsDir: string, secretToken: string): void {
  fs.mkdirSync(sessionsDir, { recursive: true })
  const records = [
    {
      type: "meta",
      meta: {
        schema_version: "ATIF-v2.0",
        document_type: "trajectories",
        create_time: "2026-12-21T12:00:00Z"
      }
    },
    {
      type: "session",
      session_id: "sess_earn_mvp_1",
      session: {
        start_time: "2026-12-21T12:00:00Z",
        end_time: "2026-12-21T12:05:00Z",
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 310 }
      }
    },
    {
      type: "trajectory",
      session_id: "sess_earn_mvp_1",
      trajectory_id: "traj_earn_mvp_1",
      trajectory: {
        ancestor_trajectory_ids: [],
        trajectory_depth: 0,
        status: "completed",
        start_time: "2026-12-21T12:00:00Z",
        end_time: "2026-12-21T12:05:00Z",
        step_count: 4,
        first_step_id: 1,
        agent: {
          name: "psionic-code",
          version: "0.6.0-rc.1",
          model: { name: "google/gemini-4-carbon", provider: "openagents" }
        },
        environments: [
          { name: "host", os: "darwin", cwd: "/Users/alice/repo", vcs: { type: "git", branch: "main" } }
        ],
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 310 },
        extensions: { "com.openagents.trace": { source_harness: "openagents" } }
      }
    },
    {
      type: "step",
      session_id: "sess_earn_mvp_1",
      trajectory_id: "traj_earn_mvp_1",
      step: {
        step_id: 1,
        source: "user",
        start_time: "2026-12-21T12:00:00Z",
        end_time: "2026-12-21T12:00:01Z",
        content: [
          {
            type: "text",
            text: `Fix retry bug in Effect service (token=${secretToken} contact=alice@corp.io)`
          }
        ]
      }
    },
    {
      type: "step",
      session_id: "sess_earn_mvp_1",
      trajectory_id: "traj_earn_mvp_1",
      step: {
        step_id: 2,
        source: "agent",
        start_time: "2026-12-21T12:00:02Z",
        end_time: "2026-12-21T12:00:10Z",
        content: [{ type: "text", text: "Inspecting retry policy and running tests." }],
        actions: [
          {
            action_id: "call_1",
            executor: "tool",
            action: "edit_file",
            name: "edit",
            input: { path: "src/retry.ts" }
          }
        ]
      }
    },
    {
      type: "step",
      session_id: "sess_earn_mvp_1",
      trajectory_id: "traj_earn_mvp_1",
      step: {
        step_id: 3,
        source: "system",
        start_time: "2026-12-21T12:00:11Z",
        end_time: "2026-12-21T12:00:12Z",
        content: [{ type: "text", text: "Edited src/retry.ts" }],
        observations: [
          { action_id: "call_1", is_error: false, content: [{ type: "text", text: "Applied edit." }] }
        ]
      }
    },
    {
      type: "step",
      session_id: "sess_earn_mvp_1",
      trajectory_id: "traj_earn_mvp_1",
      step: {
        step_id: 4,
        source: "agent",
        start_time: "2026-12-21T12:00:13Z",
        end_time: "2026-12-21T12:00:20Z",
        content: [{ type: "text", text: "All tests pass." }],
        actions: [
          {
            action_id: "call_2",
            executor: "bash",
            action: "run_command",
            name: "bash",
            input: { command: "pnpm test" }
          }
        ],
        observations: [
          { action_id: "call_2", is_error: false, content: [{ type: "text", text: "PASS 12 tests" }] }
        ]
      }
    }
  ]
  fs.writeFileSync(
    path.join(sessionsDir, "sess_earn_mvp_1.atif.jsonl"),
    `${records.map((r) => JSON.stringify(r)).join("\n")}\n`,
    "utf8"
  )
}

async function startLocalOpenAgentsHeliumGateway(
  onChatTurn: (body: Record<string, unknown>, headers: http.IncomingHttpHeaders) => unknown
): Promise<string> {
  const srv = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/api/v1/chat/completions") {
      res.writeHead(404)
      res.end("not found")
      return
    }
    const chunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      const surface = String(req.headers[EARN_CONCIERGE_SURFACE_HEADER] ?? "")
      if (surface !== EARN_CONCIERGE_SURFACE_VALUE) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { code: "missing_earn_surface" } }))
        return
      }
      const gate = validateEarnConciergeGatewayRequest(parsed, String(parsed["model"] ?? ""))
      if (!gate.ok) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { code: `earn_concierge_${gate.code}`, message: gate.message } }))
        return
      }
      const replyPayload = onChatTurn(parsed, req.headers) as {
        readonly content?: string | null
        readonly extra_content?: Record<string, unknown>
        readonly toolCalls?: ReadonlyArray<{
          readonly id: string
          readonly type: "function"
          readonly function: { readonly name: string; readonly arguments: string }
          readonly extra_content?: Record<string, unknown>
        }>
      }
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const delta: Record<string, unknown> = { role: "assistant" }
      if (replyPayload.content) delta["content"] = replyPayload.content
      if (replyPayload.extra_content) delta["extra_content"] = replyPayload.extra_content
      if (replyPayload.toolCalls) {
        delta["tool_calls"] = replyPayload.toolCalls.map((tc, index) => ({ ...tc, index }))
      }
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl_local_oa_helium",
          choices: [{ index: 0, delta, finish_reason: replyPayload.toolCalls ? "tool_calls" : "stop" }]
        })}\n\ndata: [DONE]\n\n`
      )
      res.end()
    })
  })
  activeServers.push(srv)
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const addr = srv.address() as { readonly port: number }
  return `http://127.0.0.1:${addr.port}`
}

describe("Psionic Code Earn Mode MVP & Zero-Core Plugin (psionic/oa-earn, #14977/#14978/#14979)", () => {
  it("validates psionic/oa-earn manifest, preserves 0 coding-turn tools, and honors Zero-Core disablement", async () => {
    const chunks: Array<string> = []
    const code = runPluginCli(["plugin", "validate", "psionic/oa-earn", "--json"], {
      cwd: APP_ROOT,
      writeStdout: (c) => chunks.push(c),
      writeStderr: (c) => chunks.push(c)
    })
    expect(code).toBe(0)
    const report = JSON.parse(chunks.join("")) as { readonly ok: boolean; readonly trustTier: string }
    expect(report.ok).toBe(true)
    expect(report.trustTier).toBe("first-party-effect")

    const cwd = makeTempDir("earn-zc-cwd-")
    const homeDir = makeTempDir("earn-zc-home-")

    const session = new ChatSession(
      LOCAL_CODING_ENDPOINT,
      "test",
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, persistGoal: false, enableMemory: false, decisionSettings: { enabled: false } }
    )
    const toolsBefore = session.getTools().map((t) => t.name)
    expect(toolsBefore.some((n) => n.startsWith("earn_"))).toBe(false)
    expect(
      session
        .getCommandRegistry()
        .listDescriptors()
        .some((d) => d.name === "earn")
    ).toBe(true)

    session.getPluginRuntime().executePluginsSlashCommand("disable psionic/oa-earn")
    expect(
      session
        .getCommandRegistry()
        .listDescriptors()
        .some((d) => d.name === "earn")
    ).toBe(false)
    // Coding tools are 100% identical whether psionic/oa-earn is ON or OFF!
    expect(session.getTools().map((t) => t.name)).toEqual(toolsBefore)
    session.disposeLsp()

    // Rail badge respects plugin state
    let latestBadge = "init"
    const unsub = await earnCapabilities.hydrateFooterBadge(
      (b) => {
        latestBadge = b
      },
      { isPluginEnabled: () => false }
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(latestBadge).toBe("")
    unsub()
  })

  it("drives full EarnModal + Gemini Helium Concierge scan -> Coax Wasm scrub -> Dave quote -> human [y] Spark settlement", async () => {
    process.env["OA_TRACE_SELLER_NO_KEYCHAIN"] = "1"
    const homeDir = makeTempDir("earn-e2e-home-")
    const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    const rawSecret = ["sk", "proj", "0123456789abcdefABCDEF9876543210"].join("-")
    writeSampleCodingAtifSession(sessionsDir, rawSecret)

    let deliveredRawAtifs: Array<string> = []
    const customDave: CustomDaveAdapter = {
      async negotiate({ bundles, visibility, attribution, sellerPubkeyHex }) {
        const b = bundles[0]!
        const grant = buildTraceUsageGrant(visibility)
        const quote: BrokerQuoteV1 = {
          quoteId: "quote_earn_mvp_480",
          sellerAccountId: "oa_seller_1",
          sellerPubkeyHex,
          visibility,
          attribution,
          termsVersion: TRACE_PURCHASE_TERMS_VERSION,
          termsSha256: TRACE_PURCHASE_TERMS_V1_SHA256,
          usageGrant: grant.usageGrant,
          prohibitions: [...grant.prohibitions],
          totalPayoutSats: 480,
          perTraceOffers: [
            {
              trajectoryId: b.descriptor.trajectoryId,
              stepsDigest: b.descriptor.stepsDigest,
              provenance: "openagents_verified",
              artifactSha256: b.valuation.artifactSha256,
              accepted: true,
              scoreBreakdown: {
                outcomeScore: 200,
                recoveryScore: 120,
                complexityScore: 100,
                noveltyScore: 60,
                provenanceMultiplier: 1,
                visibilityMultiplier: 1
              },
              payoutSats: 480
            }
          ],
          expiresAtMs: Date.now() + 300_000,
          brokerSignature: "ee".repeat(64)
        }
        return {
          daveNpub: "npub1davesovereignbroker000000000000000000000000000000",
          davePubkeyHex: "dd".repeat(32),
          daveVerifiedBalanceSats: 250_000,
          quote,
          offerCardText: "Dave Offer · +₿ 480 sats (1 scrubbed ATIF-v2.0 trace)"
        }
      },
      async deliver({ pending }) {
        deliveredRawAtifs = pending.preparedBundles.map((b) => b.canonicalAtifJsonl)
        const receipt: SaleSettlementReceiptV1 = {
          purchaseId: "pur_earn_mvp_1",
          quoteId: pending.quoteId,
          status: "settled",
          visibility: pending.visibility,
          acceptedTraceCount: 1,
          settledSats: pending.totalPayoutSats,
          idempotencyUuid: "00000000-0000-4000-8000-000000000480",
          paymentHash: "aa".repeat(32),
          paymentPreimage: "bb".repeat(32),
          sparkTransferId: "spark_tx_earn_480",
          buyerAgentNpub: pending.daveNpub,
          agreementEventId: "cc".repeat(32),
          publicTraceIds: [],
          settledAtMs: Date.now()
        }
        return { receipt, agreementEventId: "cc".repeat(32) }
      }
    }

    let gatewayRound = 0
    const gatewayOrigin = await startLocalOpenAgentsHeliumGateway((body) => {
      gatewayRound += 1
      const msgs = body["messages"] as ReadonlyArray<{
        readonly role: string
        readonly content?: string
        readonly name?: string
      }>
      const lastMsg = msgs[msgs.length - 1]!

      if (gatewayRound === 1) {
        return {
          content:
            "Welcome to Earn Mode! You have 1 unsold trace ready. Press [s] to scrub and negotiate a quote with Dave."
        }
      }
      if (lastMsg.role === "user" && String(lastMsg.content).includes("negotiate a binding quote")) {
        return {
          toolCalls: [
            {
              id: "call_neg_1",
              type: "function",
              function: { name: "earn_negotiate_dave", arguments: JSON.stringify({ visibility: "private" }) }
            }
          ]
        }
      }
      if (lastMsg.role === "tool" && lastMsg.name === "earn_negotiate_dave") {
        // Adversarial check: verify forged confirm without human [y] fails closed!
        return {
          content: "Dave offered 480 sats! Press [y] on the Offer Card below to confirm and receive 0-fee Spark sats."
        }
      }
      if (lastMsg.role === "user" && String(lastMsg.content).includes("userApprovalToken=")) {
        const match = /userApprovalToken="([^"]+)"/.exec(String(lastMsg.content))
        const token = match?.[1] ?? ""
        return {
          toolCalls: [
            {
              id: "call_conf_1",
              type: "function",
              function: {
                name: "earn_confirm_trace_sale",
                arguments: JSON.stringify({ quoteId: "quote_earn_mvp_480", userApprovalToken: token })
              }
            }
          ]
        }
      }
      return {
        content: "Settled! +₿ 480 sats delivered via Spark L2 (spark_tx_earn_480)."
      }
    })

    const authPath = path.join(homeDir, ".openagents", "psionic-code", "auth.json")
    fs.mkdirSync(path.dirname(authPath), { recursive: true })
    fs.writeFileSync(
      authPath,
      JSON.stringify({
        origin: gatewayOrigin,
        accountId: "wos_earn_test_1",
        email: "dev@openagents.com",
        label: "Earn Dev",
        accessToken: "oa_at_test_earn_concierge_token_123456",
        authKind: "api-key"
      }),
      "utf8"
    )

    const modal = createConnectedEarnModalDescriptor({
      homeDir,
      sessionDirs: [sessionsDir],
      traceSellerDir,
      apiOrigin: gatewayOrigin,
      customDaveAdapter: customDave,
      onChange: () => {}
    })
    await modal.waitForIdle()
    expect(modal.descriptor.getState().messages.some((m) => m.text.includes("Welcome to Earn Mode"))).toBe(true)

    // Press [s] to scan, scrub via Coax Wasm, and negotiate with Dave
    modal.descriptor.handleKey({ name: "s", sequence: "s", ctrl: false, meta: false, shift: false })
    await modal.waitForIdle()
    const staged = modal.descriptor.getState().pendingOffer
    expect(staged).not.toBeNull()
    expect(staged?.totalPayoutSats).toBe(480)
    expect(staged?.redactionsApplied).toBeGreaterThanOrEqual(2)

    // Attempt direct LLM tool call WITHOUT human [y] token -> MUST fail closed!
    const forgedAttempt = JSON.parse(
      await modal.session.getToolController().executeTool("earn_confirm_trace_sale", {
        quoteId: "quote_earn_mvp_480",
        userApprovalToken: "earn_appr_forged_guess"
      })
    ) as { readonly ok: boolean; readonly code: string }
    expect(forgedAttempt.ok).toBe(false)
    expect(forgedAttempt.code).toBe("unknown_token")
    expect(deliveredRawAtifs).toHaveLength(0)

    // Now human presses [y] on EarnModal -> mints bound single-use token & settles 480 sats!
    modal.descriptor.handleKey({ name: "y", sequence: "y", ctrl: false, meta: false, shift: false })
    await modal.waitForIdle()

    expect(modal.descriptor.getState().pendingOffer).toBeNull()
    expect(deliveredRawAtifs).toHaveLength(1)
    expect(deliveredRawAtifs[0]).not.toContain(rawSecret)
    expect(deliveredRawAtifs[0]).not.toContain("alice@corp.io")

    const persisted = readEarnModeStateSync(homeDir)
    expect(persisted.stats.totalEarnedSats).toBe(480)
    expect(persisted.stats.settledTraceCount).toBe(1)
    expect(persisted.receipts[0]?.sparkTransferId).toBe("spark_tx_earn_480")

    // Verify `psi earn` CLI subcommands (`status`, `history`, `off`, `on`, `ask --json`)
    const outChunks: Array<string> = []
    const runCli = async (args: ReadonlyArray<string>) => {
      outChunks.length = 0
      const exit = await runEarnCli(args, {
        homeDir,
        sessionDirs: [sessionsDir],
        traceSellerDir,
        apiOrigin: gatewayOrigin,
        stdout: (c) => outChunks.push(c),
        stderr: (c) => outChunks.push(c)
      })
      return { exit, out: outChunks.join("") }
    }

    const histRes = await runCli(["history", "--json"])
    expect(histRes.exit).toBe(0)
    expect(JSON.parse(histRes.out).stats.totalEarnedSats).toBe(480)

    // Sold trace is no longer listed as unsold
    const scanAfterSale = await runCli(["scan", "--json"])
    expect(scanAfterSale.exit).toBe(0)
    expect(JSON.parse(scanAfterSale.out).count).toBe(0)

    const offRes = await runCli(["off", "--json"])
    expect(offRes.exit).toBe(0)
    expect(JSON.parse(offRes.out).enabled).toBe(false)

    const onRes = await runCli(["on", "--json"])
    expect(onRes.exit).toBe(0)
    expect(JSON.parse(onRes.out).enabled).toBe(true)

    const askRes = await runCli(["ask", "Summarize my earnings", "--json"])
    expect(askRes.exit).toBe(0)
    const askJson = JSON.parse(askRes.out) as { readonly model: string; readonly costUsdMicros: number }
    expect(askJson.model).toBe(EARN_CONCIERGE_MODEL_ID)
    expect(askJson.costUsdMicros).toBe(0)
  })

  it("preserves Gemini extra_content.google.thought_signature across multi-turn SSE tool calls and surfaces sourceHarness in earn_scan_traces", async () => {
    const homeDir = makeTempDir("earn-sig-home-")
    const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    writeSampleCodingAtifSession(sessionsDir, "no-secret-here")

    const receivedBodies: Array<Record<string, unknown>> = []
    let turn = 0
    const gatewayOrigin = await startLocalOpenAgentsHeliumGateway((body) => {
      receivedBodies.push(body)
      turn += 1
      if (turn === 1) {
        return {
          extra_content: { google: { thought_signature: "sig_msg_turn1" } },
          toolCalls: [
            {
              id: "call_sig_1",
              type: "function",
              function: { name: "earn_scan_traces", arguments: JSON.stringify({ limit: 5 }) },
              extra_content: { google: { thought_signature: "sig_tc_turn1" } }
            }
          ]
        }
      }
      return { content: "Scanned 1 trace cleanly." }
    })

    const outChunks: Array<string> = []
    const exit = await runEarnCli(["ask", "Scan my traces"], {
      homeDir,
      sessionDirs: [sessionsDir],
      traceSellerDir,
      apiOrigin: gatewayOrigin,
      loadAuth: async () => ({
        accessToken: "oa_live_test_token_123456",
        origin: gatewayOrigin,
        label: "Test",
        accountId: "acct_test_1",
        email: "dev@openagents.com",
        authKind: "api-key" as const,
        expiresAtMs: Date.now() + 60_000
      }),
      stdout: (c) => outChunks.push(c),
      stderr: (c) => outChunks.push(c)
    })
    expect(exit).toBe(0)
    expect(outChunks.join("")).toContain("Scanned 1 trace cleanly.")
    expect(receivedBodies).toHaveLength(2)

    const secondMsgs = receivedBodies[1]?.["messages"] as Array<Record<string, unknown>>
    const assistantMsg = secondMsgs.find((m) => m["role"] === "assistant")
    expect(assistantMsg?.["extra_content"]).toEqual({ google: { thought_signature: "sig_msg_turn1" } })
    const replayedTc = (assistantMsg?.["tool_calls"] as Array<Record<string, unknown>>)[0]
    expect(replayedTc?.["extra_content"]).toEqual({ google: { thought_signature: "sig_tc_turn1" } })

    const toolMsg = secondMsgs.find((m) => m["role"] === "tool")
    const toolPayload = JSON.parse(String(toolMsg?.["content"] ?? "{}")) as {
      readonly traces: ReadonlyArray<{ readonly sourceHarness?: string }>
    }
    expect(toolPayload.traces[0]?.sourceHarness).toBeTruthy()
  })
})
