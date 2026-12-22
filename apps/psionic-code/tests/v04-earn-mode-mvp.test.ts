/**
 * End-to-End Verification Suite for Psionic Code Earn Mode (`psionic/oa-earn`, `#14977`, `#14978`, `#14979`):
 *
 * Verifies:
 *   1. Bundled `psionic/oa-earn` (`first-party-effect` v2) manifest validation, default-on (`defaultEnabled: true`),
 *      Zero-Core disablement (`disabledPlugins: ["psionic/oa-earn"]` & `bareModel: true`), and Turn-0 coding
 *      `ChatSession` byte-identity (`0` `earn_*` tools on coding turns).
 *   2. Unified `DEFAULT_EARN_SCAN_LIMIT` parity between `hydrateFooterBadge` (`⚡ /earn`) and `computeEarnLocalOverview`
 *      even when > 20 unsold sessions exist on disk (eliminating footer vs. header satoshi drift).
 *   3. Local OpenAgents `/api/v1/chat/completions` gateway + `EarnTranscriptController` + real OpenTUI
 *      `createTestRenderer` + `launchChatTui` end-to-end frame verification:
 *        - Opens `/earn` on the standard scrollable Markdown transcript (`modalCoordinator.isOpen() === false`)
 *          with the real bottom `TextareaRenderable` composer focused (`input.focused === true`)
 *        - Renders multi-paragraph Markdown (`###`, `**bold**`, `` `code` ``) via `createPsionicMarkdownRenderable`
 *          with zero raw `**`/`###` leaks, zero 12-line top clipping, zero `"Press [i]"` text, and clean spinner stop
 *        - Types into the real composer + `Enter` -> scrubs `ATIF-v2.0` via Coax Wasm (`0` leaked secrets/PII) ->
 *          stages Dave Spark L2 Offer Card -> rejects forged LLM `earn_confirm_trace_sale` -> settles `+₿ 480 sats`
 *          on human `yes` -> returns to untouched coding transcript on `Esc`.
 *   4. `psionic-code earn` CLI (`status`, `off`, `on`, `scan`, `history`, `ask --json`) + Gemini `thought_signature`
 *      preservation across multi-turn SSE tool calls.
 */
import { execFileSync } from "node:child_process"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import type { ScrollBoxRenderable } from "@opentui/core"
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
import {
  computeEarnLocalOverview,
  computeEarnLocalOverviewFastSync,
  DEFAULT_EARN_SCAN_LIMIT,
  invalidateEarnUnsoldScanCache,
  scanEarnUnsoldTraces,
  type CustomDaveAdapter
} from "../src/earn/earnTools.ts"
import { runEarnCli } from "../src/modes/earnCli.ts"
import { runPluginCli } from "../src/plugins/cliController.ts"
import { createEarnModeViewportCoordinator } from "../src/tui/chatApp/typesAndEnvSetup.ts"
import { createEarnTranscriptController } from "../src/tui/earnTranscriptView.ts"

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

function writeSampleCodingAtifSession(
  sessionsDir: string,
  secretToken: string,
  idSuffix = "1"
): void {
  fs.mkdirSync(sessionsDir, { recursive: true })
  const sessionId = `sess_earn_mvp_${idSuffix}`
  const trajectoryId = `traj_earn_mvp_${idSuffix}`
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
      session_id: sessionId,
      session: {
        start_time: "2026-12-21T12:00:00Z",
        end_time: "2026-12-21T12:05:00Z",
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 310 }
      }
    },
    {
      type: "trajectory",
      session_id: sessionId,
      trajectory_id: trajectoryId,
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
          version: "0.6.0-rc.4",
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
      session_id: sessionId,
      trajectory_id: trajectoryId,
      step: {
        step_id: 1,
        source: "user",
        start_time: "2026-12-21T12:00:00Z",
        end_time: "2026-12-21T12:00:01Z",
        content: [
          {
            type: "text",
            text: `Fix retry bug in Effect service #${idSuffix} (token=${secretToken} contact=alice@corp.io)`
          }
        ]
      }
    },
    {
      type: "step",
      session_id: sessionId,
      trajectory_id: trajectoryId,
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
      session_id: sessionId,
      trajectory_id: trajectoryId,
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
      session_id: sessionId,
      trajectory_id: trajectoryId,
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
    path.join(sessionsDir, `${sessionId}.atif.jsonl`),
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

function makeFakeScrollBox(): ScrollBoxRenderable {
  const children: Array<unknown> = []
  return {
    add: (node: unknown) => {
      children.push(node)
    },
    remove: (node: unknown) => {
      const idx = children.indexOf(node)
      if (idx >= 0) children.splice(idx, 1)
    },
    getChildren: () => children
  } as unknown as ScrollBoxRenderable
}

describe("Psionic Code Earn Mode MVP & Standard Transcript View (psionic/oa-earn, #14977/#14978/#14979)", () => {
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
    const earnDesc = session
      .getCommandRegistry()
      .listDescriptors()
      .find((d) => d.name === "earn")
    expect(earnDesc).toBeDefined()
    expect(earnDesc?.modal).toBeUndefined()

    session.getPluginRuntime().executePluginsSlashCommand("disable psionic/oa-earn")
    expect(
      session
        .getCommandRegistry()
        .listDescriptors()
        .some((d) => d.name === "earn")
    ).toBe(false)
    expect(session.getTools().map((t) => t.name)).toEqual(toolsBefore)
    session.disposeLsp()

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

  it("unifies unsold trace scan limit (> 20 traces) so footer pill and Earn overview match to the exact satoshi", async () => {
    const homeDir = makeTempDir("earn-limit-parity-")
    const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    for (let i = 1; i <= 25; i += 1) {
      writeSampleCodingAtifSession(sessionsDir, "clean-val", String(i))
    }
    const overview = await computeEarnLocalOverview({
      homeDir,
      sessionDirs: [sessionsDir],
      traceSellerDir
    })
    const footerScanned = await scanEarnUnsoldTraces({
      sessionDirs: [sessionsDir],
      traceSellerDir,
      limit: DEFAULT_EARN_SCAN_LIMIT
    })
    const footerMinSats = footerScanned.reduce((s, t) => s + t.estimatedPrivateSats, 0)
    expect(overview.unsoldEligibleCount).toBe(25)
    expect(footerScanned).toHaveLength(25)
    expect(overview.estimatedPrivateTotalSats).toBe(footerMinSats)
    expect(overview.estimatedPrivateTotalSats).toBeGreaterThanOrEqual(25)
  })

  it("drives EarnTranscriptController + Gemini Helium Concierge scan -> Coax Wasm scrub -> Dave quote -> human 'yes' Spark settlement", async () => {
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
            "### Welcome to Earn Mode\n\nYou have **1 unsold trace** ready. Ask me to scrub and negotiate a quote with Dave."
        }
      }
      if (lastMsg.role === "user" && String(lastMsg.content).includes("negotiate")) {
        return {
          toolCalls: [
            {
              id: "call_neg_1",
              type: "function",
              function: {
                name: "earn_negotiate_dave",
                arguments: JSON.stringify({ visibility: "private" })
              }
            }
          ]
        }
      }
      if (lastMsg.role === "tool" && lastMsg.name === "earn_negotiate_dave") {
        return {
          content: "Dave offered **480 sats**! Reply **`yes`** below to confirm and receive `0`-fee Spark sats."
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
                arguments: JSON.stringify({
                  quoteId: "quote_earn_mvp_480",
                  userApprovalToken: token
                })
              }
            }
          ]
        }
      }
      return {
        content: "Settled! **+₿ 480 sats** delivered via Spark L2 (`spark_tx_earn_480`)."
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

    let settledCallbacks = 0
    const ctrl = createEarnTranscriptController(makeFakeScrollBox(), {
      homeDir,
      sessionDirs: [sessionsDir],
      traceSellerDir,
      apiOrigin: gatewayOrigin,
      customDaveAdapter: customDave,
      onSettled: () => {
        settledCallbacks += 1
      }
    })
    await ctrl.enter()
    expect(
      ctrl
        .getEntries()
        .some((e) => e.kind === "reply" && e.text.includes("Welcome to Earn Mode") && !e.streaming)
    ).toBe(true)

    // Re-entering bare `/earn` does NOT re-fire greeting
    const roundsAfterGreeting = gatewayRound
    await ctrl.enter()
    expect(gatewayRound).toBe(roundsAfterGreeting)

    await ctrl.submitUserPrompt("Please scrub and negotiate a private quote with Dave")
    const staged = ctrl.getPendingOffer()
    expect(staged).not.toBeNull()
    expect(staged?.totalPayoutSats).toBe(480)
    expect(staged?.redactionsApplied).toBeGreaterThanOrEqual(2)
    expect(
      ctrl.getEntries().some((e) => e.kind === "tool" && e.name === "earn_negotiate_dave" && e.status === "ok")
    ).toBe(true)
    expect(
      ctrl.getEntries().some((e) => e.kind === "reply" && e.text.includes("Dave Spark L2 Offer Ready"))
    ).toBe(true)

    // Attempt direct LLM tool call WITHOUT human `yes` token -> MUST fail closed!
    const forgedAttempt = JSON.parse(
      await ctrl.session.getToolController().executeTool("earn_confirm_trace_sale", {
        quoteId: "quote_earn_mvp_480",
        userApprovalToken: "earn_appr_forged_guess"
      })
    ) as { readonly ok: boolean; readonly code: string }
    expect(forgedAttempt.ok).toBe(false)
    expect(forgedAttempt.code).toBe("unknown_token")
    expect(deliveredRawAtifs).toHaveLength(0)

    // Human types `yes` in composer -> mints single-use token & settles 480 sats!
    await ctrl.submitUserPrompt("yes")
    expect(ctrl.getPendingOffer()).toBeNull()
    expect(settledCallbacks).toBe(1)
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

  it("renders real Markdown in launchChatTui + createTestRenderer with focused composer, 0 modal box, 0 raw '**'/'###' leaks, 0 '[i]' prompt, real composer Enter + Esc (Bun/OpenTUI)", () => {
    const script = `
      import http from "node:http"
      import fs from "node:fs"
      import os from "node:os"
      import path from "node:path"
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        EARN_CONCIERGE_SURFACE_HEADER,
        EARN_CONCIERGE_SURFACE_VALUE,
        validateEarnConciergeGatewayRequest
      } from "../../packages/shared/src/earn-concierge.ts"
      import {
        buildTraceUsageGrant,
        TRACE_PURCHASE_TERMS_V1_SHA256,
        TRACE_PURCHASE_TERMS_VERSION
      } from "../../packages/shared/src/trace-broker.ts"
      import { launchChatTui } from "./src/tui/chatApp.ts"
      import { PsionicDaemonServer, resolveTuiServerConnection } from "./src/server/index.ts"

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-earn-tui-frame-"))
      const homeDir = path.join(tmpDir, "home")
      const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
      const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
      const daemonDir = path.join(tmpDir, "daemon")
      const wsDir = path.join(tmpDir, "ws")
      fs.mkdirSync(sessionsDir, { recursive: true })
      fs.mkdirSync(wsDir, { recursive: true })

      // Write an eligible local ATIF coding trace
      const atifLines = [
        { type: "meta", meta: { schema_version: "ATIF-v2.0", document_type: "trajectories", create_time: "2026-12-21T12:00:00Z" } },
        { type: "session", session_id: "sess_tui_1", session: { start_time: "2026-12-21T12:00:00Z", end_time: "2026-12-21T12:05:00Z", final_metrics: { total_steps: 4 } } },
        { type: "trajectory", session_id: "sess_tui_1", trajectory_id: "traj_tui_1", trajectory: { ancestor_trajectory_ids: [], trajectory_depth: 0, status: "completed", start_time: "2026-12-21T12:00:00Z", end_time: "2026-12-21T12:05:00Z", step_count: 4, first_step_id: 1, agent: { name: "psionic-code", version: "0.6.0-rc.4", model: { name: "google/gemini-4-carbon", provider: "openagents" } } } },
        { type: "step", session_id: "sess_tui_1", trajectory_id: "traj_tui_1", step: { step_id: 1, source: "user", content: [{ type: "text", text: "Fix bug" }] } },
        { type: "step", session_id: "sess_tui_1", trajectory_id: "traj_tui_1", step: { step_id: 2, source: "agent", content: [{ type: "text", text: "Editing" }], actions: [{ action_id: "c1", executor: "tool", action: "edit_file", name: "edit", input: { path: "a.ts" } }] } },
        { type: "step", session_id: "sess_tui_1", trajectory_id: "traj_tui_1", step: { step_id: 3, source: "system", content: [{ type: "text", text: "Edited" }], observations: [{ action_id: "c1", is_error: false, content: [{ type: "text", text: "ok" }] }] } },
        { type: "step", session_id: "sess_tui_1", trajectory_id: "traj_tui_1", step: { step_id: 4, source: "agent", content: [{ type: "text", text: "Testing" }], actions: [{ action_id: "c2", executor: "bash", action: "run_command", name: "bash", input: { command: "pnpm test" } }], observations: [{ action_id: "c2", is_error: false, content: [{ type: "text", text: "PASS" }] }] } }
      ]
      fs.writeFileSync(path.join(sessionsDir, "sess_tui_1.atif.jsonl"), atifLines.map((x) => JSON.stringify(x)).join("\\n") + "\\n")

      let heliumTurn = 0
      let settledCount = 0
      const heliumSrv = http.createServer((req, res) => {
        const chunks = []
        req.on("data", (c) => chunks.push(c))
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
          if (req.headers[EARN_CONCIERGE_SURFACE_HEADER] !== EARN_CONCIERGE_SURFACE_VALUE) {
            res.writeHead(400); res.end("bad surface"); return
          }
          const gate = validateEarnConciergeGatewayRequest(body, String(body.model ?? ""))
          if (!gate.ok) {
            res.writeHead(400); res.end(gate.message); return
          }
          heliumTurn += 1
          const msgs = body.messages || []
          const last = msgs[msgs.length - 1]
          let delta = { role: "assistant" }
          const bt = String.fromCharCode(96)
          if (heliumTurn === 1) {
            delta.content = [
              "### Earn Mode Live Summary",
              "",
              "You have **1 eligible Agent Trace** ready to sell right now via " + bt + "ATIF-v2.0" + bt + ".",
              "",
              "- **Spare Compute** (" + bt + "Pylon OACI" + bt + "): owner-first " + bt + "<5ms" + bt + " local abort.",
              "- **GitHub Issues**: clean-worktree reproducible triage bundles.",
              "- **Reproducible Bug Reports**: scrubbed " + bt + "ATIF-v2.0" + bt + " failure slices.",
              "- **Psionic Optimization**: verified Metal/CUDA/TPU kernel speedups.",
              "",
              "### Next Steps",
              "1. **Scan traces** — inspect your eligible sessions and payout breakdown.",
              "2. **Negotiate with Dave** — request a binding Spark L2 quote.",
              "",
              "What would you like to start with?"
            ].join("\\n")
          } else if (last?.role === "user" && String(last.content).includes("quote with Dave")) {
            delta.tool_calls = [{
              index: 0,
              id: "tc_neg_tui",
              type: "function",
              function: { name: "earn_negotiate_dave", arguments: JSON.stringify({ visibility: "private" }) }
            }]
          } else if (last?.role === "tool" && last?.name === "earn_negotiate_dave") {
            delta.content = "Dave quoted **+₿ 480 sats**! Reply **" + bt + "yes" + bt + "** below to settle."
          } else if (last?.role === "user" && String(last.content).includes("userApprovalToken=")) {
            const m = /userApprovalToken="([^"]+)"/.exec(String(last.content))
            delta.tool_calls = [{
              index: 0,
              id: "tc_conf_tui",
              type: "function",
              function: { name: "earn_confirm_trace_sale", arguments: JSON.stringify({ quoteId: "q_tui_480", userApprovalToken: m?.[1] ?? "" }) }
            }]
          } else {
            delta.content = "Settled **+₿ 480 sats** over Spark L2 (" + bt + "spark_tx_tui_480" + bt + ")!"
          }
          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
          res.write("data: " + JSON.stringify({ id: "c1", choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] }) + "\\n\\ndata: [DONE]\\n\\n")
          res.end()
        })
      })
      await new Promise((r) => heliumSrv.listen(0, "127.0.0.1", r))
      const heliumOrigin = "http://127.0.0.1:" + heliumSrv.address().port

      const authFile = path.join(homeDir, ".openagents", "psionic-code", "auth.json")
      fs.mkdirSync(path.dirname(authFile), { recursive: true })
      fs.writeFileSync(authFile, JSON.stringify({
        origin: heliumOrigin,
        accountId: "wos_tui_1",
        email: "dev@openagents.com",
        label: "TUI Dev",
        accessToken: "oa_at_tui_test_123456",
        authKind: "api-key"
      }))

      const customDave = {
        async negotiate({ bundles, visibility, attribution, sellerPubkeyHex }) {
          const b = bundles[0]
          const grant = buildTraceUsageGrant(visibility)
          return {
            daveNpub: "npub1davetuitest000000000000000000000000000000000000000",
            davePubkeyHex: "dd".repeat(32),
            daveVerifiedBalanceSats: 250000,
            offerCardText: "Dave Offer +480 sats",
            quote: {
              quoteId: "q_tui_480",
              sellerAccountId: "oa_tui_1",
              sellerPubkeyHex,
              visibility,
              attribution,
              termsVersion: TRACE_PURCHASE_TERMS_VERSION,
              termsSha256: TRACE_PURCHASE_TERMS_V1_SHA256,
              usageGrant: grant.usageGrant,
              prohibitions: [...grant.prohibitions],
              totalPayoutSats: 480,
              perTraceOffers: [{
                trajectoryId: b.descriptor.trajectoryId,
                stepsDigest: b.descriptor.stepsDigest,
                provenance: "openagents_verified",
                artifactSha256: b.valuation.artifactSha256,
                accepted: true,
                scoreBreakdown: { outcomeScore: 200, recoveryScore: 120, complexityScore: 100, noveltyScore: 60, provenanceMultiplier: 1, visibilityMultiplier: 1 },
                payoutSats: 480
              }],
              expiresAtMs: Date.now() + 300000,
              brokerSignature: "ee".repeat(64)
            }
          }
        },
        async deliver({ pending }) {
          settledCount += 1
          return {
            agreementEventId: "cc".repeat(32),
            receipt: {
              purchaseId: "pur_tui_1",
              quoteId: pending.quoteId,
              status: "settled",
              visibility: pending.visibility,
              acceptedTraceCount: 1,
              settledSats: pending.totalPayoutSats,
              idempotencyUuid: "00000000-0000-4000-8000-000000000480",
              paymentHash: "aa".repeat(32),
              paymentPreimage: "bb".repeat(32),
              sparkTransferId: "spark_tx_tui_480",
              buyerAgentNpub: pending.daveNpub,
              agreementEventId: "cc".repeat(32),
              publicTraceIds: [],
              settledAtMs: Date.now()
            }
          }
        }
      }

      const daemon = new PsionicDaemonServer({
        daemonDir,
        port: 0,
        defaultEndpoint: { provider: "psionic-pq4a", protocol: "openai", baseUrl: "http://127.0.0.1:8093/v1", model: "local/pq4a" },
        defaultSessionOptions: { homeDir, decisionSettings: { enabled: false }, loadSettingsPermissions: false }
      })

      const waitFor = async (pred, label, timeoutMs = 10000) => {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          await setup.renderOnce()
          if (pred()) return
          await new Promise((r) => setTimeout(r, 25))
        }
        throw new Error("Timed out waiting for " + label + "\\nFRAME:\\n" + setup.captureCharFrame())
      }

      const setup = await createTestRenderer({ width: 120, height: 38 })
      let handle
      let bridge
      try {
        const state = await daemon.start()
        const tuiPromise = launchChatTui({
          renderer: setup.renderer,
          mode: "local",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a",
          noSessionPersistence: true,
          bare: true,
          themeName: "dark",
          earnSessionOptions: {
            homeDir,
            sessionDirs: [sessionsDir],
            traceSellerDir,
            apiOrigin: heliumOrigin,
            customDaveAdapter: customDave
          },
          resolveServerBridge: async () => {
            bridge = await resolveTuiServerConnection({ server: state.url, token: state.token, directory: wsDir })
            return bridge
          },
          onReady: (h) => { handle = h }
        })

        await waitFor(() => Boolean(handle), "TUI ready")
        await new Promise((r) => setTimeout(r, 150))

        // 1. Open /earn via real slash command
        await handle.runPrompt("/earn")
        await waitFor(() => {
          const f = setup.captureCharFrame()
          return f.includes("What would you like to start with?") && f.includes("Earn Mode Live Summary")
        }, "Earn Mode Markdown greeting rendered")

        const greetingFrame = setup.captureCharFrame()
        if (handle.modalCoordinator.isOpen()) throw new Error("Modal coordinator MUST NOT open for /earn!")
        if (!handle.isViewingEarnMode()) throw new Error("Expected isViewingEarnMode() === true")
        if (greetingFrame.includes("**Spare Compute**") || greetingFrame.includes("### Next Steps")) {
          throw new Error("Raw unparsed Markdown leaked into TUI frame:\\n" + greetingFrame)
        }
        if (greetingFrame.includes("Press [i]") || greetingFrame.includes("follow modal hints")) {
          throw new Error("Legacy modal hint leaked into TUI frame:\\n" + greetingFrame)
        }
        if (greetingFrame.includes("Connecting to Gemini Helium")) {
          throw new Error("Stuck busy spinner leaked after turn completion:\\n" + greetingFrame)
        }

        // 2. Type into the REAL focused bottom TextareaRenderable composer & press Enter!
        await setup.mockInput.typeText("Get a private quote with Dave")
        setup.mockInput.pressEnter()

        await waitFor(() => {
          const f = setup.captureCharFrame()
          return f.includes("Dave Spark L2 Offer Ready") && f.includes("earn_negotiate_dave")
        }, "Dave Offer Card rendered in standard transcript")

        const offerFrame = setup.captureCharFrame()
        if (offerFrame.includes("**Dave Spark L2 Offer Ready**")) {
          throw new Error("Raw Markdown bold asterisks leaked in Offer Card:\\n" + offerFrame)
        }

        // 3. Type "yes" into the REAL composer & press Enter -> settles 480 sats!
        await setup.mockInput.typeText("yes")
        setup.mockInput.pressEnter()

        await waitFor(() => {
          const f = setup.captureCharFrame()
          return settledCount === 1 && f.includes("spark_tx_tui_480")
        }, "Human 'yes' settled Spark L2 sats")

        // 4. Press Escape -> returns to untouched main coding transcript!
        setup.mockInput.pressEscape()
        await waitFor(() => !handle.isViewingEarnMode(), "Esc returned to main coding transcript")

        const codingFrame = setup.captureCharFrame()
        if (codingFrame.includes("Opening /earn (Gemini Helium")) {
          throw new Error("Status spam leaked into main coding transcript:\\n" + codingFrame)
        }

        // 5. Re-entering /earn preserves transcript with 0 extra HTTP greeting calls!
        const turnsBeforeReenter = heliumTurn
        await handle.runPrompt("/earn")
        await waitFor(() => handle.isViewingEarnMode(), "Re-entered Earn Mode")
        if (heliumTurn !== turnsBeforeReenter) {
          throw new Error("Expected 0 extra Helium turns on re-enter, got " + (heliumTurn - turnsBeforeReenter))
        }

        await handle.finishAndExit()
        await tuiPromise
        console.log("EARN_STANDARD_TRANSCRIPT_E2E_OK")
      } finally {
        setup.renderer.destroy()
        await bridge?.close()
        await daemon.stop()
        heliumSrv.closeAllConnections?.()
        heliumSrv.close()
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
      process.exit(0)
    `
    const out = execFileSync(
      "bun",
      [
        "--conditions=psionic-cloud",
        "--conditions=psionic-delegates",
        "--conditions=psionic-trace-seller",
        "--conditions=psionic-wallet",
        "--conditions=psionic-earn",
        "--define",
        "__PSIONIC_FEATURE_CLOUD__=true",
        "--define",
        "__PSIONIC_FEATURE_DELEGATES__=true",
        "--define",
        "__PSIONIC_FEATURE_TRACE_SELLER__=true",
        "--define",
        "__PSIONIC_FEATURE_WALLET__=true",
        "--define",
        "__PSIONIC_FEATURE_EARN__=true",
        "-e",
        script
      ],
      {
        cwd: APP_ROOT,
        encoding: "utf8",
        timeout: 45_000,
        env: {
          ...process.env,
          OA_TRACE_SELLER_NO_KEYCHAIN: "1",
          PSIONIC_CODE_NO_AUTO_START_LOCAL: "1",
          SSH_CONNECTION: "1"
        }
      }
    )
    expect(out).toContain("EARN_STANDARD_TRANSCRIPT_E2E_OK")
  }, 60_000)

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

  it("switches to the /earn viewport synchronously on frame 0 without blocking on local trace disk scans", async () => {
    const homeDir = makeTempDir("earn-instant-home-")
    const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    writeSampleCodingAtifSession(sessionsDir, "instant-switch-test")
    invalidateEarnUnsoldScanCache()

    // Cold fast overview is sub-millisecond and marks scanPending: true
    const fastT0 = performance.now()
    const fast = computeEarnLocalOverviewFastSync({
      homeDir,
      sessionDirs: [sessionsDir],
      traceSellerDir
    })
    const fastMs = performance.now() - fastT0
    expect(fastMs).toBeLessThan(50)
    expect(fast.scanPending).toBe(true)

    // Save Cloud auth and delay the Helium gateway by 250ms to verify viewport switches BEFORE any network/scan awaits
    const authPath = path.join(homeDir, ".openagents", "psionic-code", "auth.json")
    fs.mkdirSync(path.dirname(authPath), { recursive: true })
    let releaseGateway!: () => void
    const gatewayGate = new Promise<void>((resolve) => {
      releaseGateway = resolve
    })
    const gatewayOrigin = await startLocalOpenAgentsHeliumGateway(() => ({
      content: "Instant Earn greeting ready."
    }))
    fs.writeFileSync(
      authPath,
      JSON.stringify({
        origin: gatewayOrigin,
        accountId: "wos_earn_instant",
        email: "fast@openagents.com",
        label: "Fast Dev",
        accessToken: "oa_at_instant_test_token",
        authKind: "api-key"
      }),
      "utf8"
    )

    const events: Array<string> = []
    let activeAbort: AbortController | undefined
    let spinnerRunning = false
    const coordinator = createEarnModeViewportCoordinator({
      renderer: {
        requestRender: () => {
          events.push("requestRender")
        }
      } as unknown as import("@opentui/core").CliRenderer,
      input: {
        placeholder: "",
        focus: () => {
          events.push("input.focus")
        }
      } as unknown as import("@opentui/core").TextareaRenderable,
      earnScrollBox: makeFakeScrollBox(),
      defaultPlaceholder: "Ask…",
      homeDir,
      cwd: homeDir,
      earnSessionOptions: {
        sessionDirs: [sessionsDir],
        traceSellerDir,
        apiOrigin: gatewayOrigin,
        fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
          await gatewayGate
          return globalThis.fetch(url, init)
        }) as typeof fetch
      },
      isClosing: () => false,
      getTheme: () => ({ feedback: { warning: "#f59e0b" } }) as never,
      closeAutocomplete: () => {
        events.push("closeAutocomplete")
      },
      clearSubagentAndPanel: () => {
        events.push("clearSubagentAndPanel")
      },
      syncActiveViewport: () => {
        events.push("syncActiveViewport")
      },
      updateChrome: () => {
        events.push("updateChrome")
      },
      setComposerBusy: () => {},
      getActiveAbort: () => activeAbort,
      setActiveAbort: (ab) => {
        activeAbort = ab
      },
      setTurnTokenState: () => {},
      chrome: {
        stalledRetryTracker: { startTurn: () => {}, recordStreamActivity: () => {} },
        startSpinner: (verb: string) => {
          spinnerRunning = true
          events.push(`startSpinner:${verb}`)
        },
        updateSpinnerVerb: (verb: string) => {
          events.push(`updateSpinnerVerb:${verb}`)
        },
        stopSpinner: () => {
          spinnerRunning = false
        },
        isSpinnerRunning: () => spinnerRunning
      } as never,
      terminalTitle: { setState: () => {} } as never,
      tabProgress: { setIndeterminate: () => {}, clear: () => {} } as never,
      onSettled: () => {}
    })

    // Calling enterEarnMode() MUST switch the viewport synchronously BEFORE the returned promise settles!
    const t0 = performance.now()
    const enterPromise = coordinator.enterEarnMode()
    const syncMs = performance.now() - t0

    expect(syncMs).toBeLessThan(50)
    expect(coordinator.isViewingEarnMode()).toBe(true)
    expect(coordinator.getController()).toBeDefined()
    expect(events).toContain("syncActiveViewport")
    expect(events).toContain("input.focus")
    expect(events).toContain("requestRender")
    expect(events.some((e) => e.startsWith("startSpinner:Earn Concierge · Scanning local traces"))).toBe(
      true
    )
    expect(coordinator.getController()?.buildRecordView().purposeSummary).toContain(
      "Scanning local traces…"
    )

    // Let the background greeting finish and verify full overview hydrated
    releaseGateway()
    await enterPromise
    expect(coordinator.getController()?.getOverview()?.scanPending).toBe(false)
    expect(coordinator.getController()?.getOverview()?.unsoldEligibleCount).toBe(1)
  })
})
