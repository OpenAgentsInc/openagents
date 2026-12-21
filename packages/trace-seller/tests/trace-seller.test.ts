import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import {
  buildTraceUsageGrant,
  normalizeSparkTransferId,
  scoreTraceValuation,
  TRACE_PURCHASE_TERMS_V1_SHA256,
  TRACE_PURCHASE_TERMS_VERSION,
  verifyTraceSaleAgreement,
  type BrokerQuoteV1,
  type CheckBrokerDigestsResponse,
  type QuoteRequestV1,
  type SaleSettlementReceiptV1,
  type SellTracesRequestV1
} from "@openagentsinc/shared/trace-broker.ts"
import { Context, Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  BIP39_ENGLISH_WORDS,
  buildBitcoinOnlySparkConfig,
  deriveNip06AgentIdentity,
  generateBip39Mnemonic12,
  handleMcpJsonRpcMessage,
  loadBreezSparkNodeModule,
  makeDataBrokerHttpClientLayer,
  makeDiskSeedCustodyLayer,
  makeSimulatedSparkHub,
  makeSimulatedSparkWalletLayer,
  makeTraceSellerOrchestratorLayer,
  prepareTraceForSale,
  TraceSellerOrchestrator,
  validateBip39Mnemonic
} from "../src/index.ts"

const makeSampleAtifFile = (dir: string, name: string, extraSecretText = ""): string => {
  const records = [
    {
      type: "meta",
      meta: {
        schema_version: "ATIF-v2.0",
        document_type: "trajectories",
        create_time: "2026-12-18T19:05:00Z"
      }
    },
    {
      type: "session",
      session_id: name,
      session: {
        start_time: "2026-12-18T19:00:00Z",
        end_time: "2026-12-18T19:05:00Z",
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 300 }
      }
    },
    {
      type: "trajectory",
      session_id: name,
      trajectory_id: `traj_${name}`,
      trajectory: {
        ancestor_trajectory_ids: [],
        trajectory_depth: 0,
        status: "completed",
        start_time: "2026-12-18T19:00:00Z",
        end_time: "2026-12-18T19:05:00Z",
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
            cwd: "/Users/alice/work/secret-repo",
            vcs: { type: "git", branch: "feat/private-branch" }
          }
        ],
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 300 },
        extensions: { "com.openagents.trace": { source_harness: "openagents" } }
      }
    },
    {
      type: "step",
      session_id: name,
      trajectory_id: `traj_${name}`,
      step: {
        step_id: 1,
        source: "user",
        start_time: "2026-12-18T19:00:00Z",
        end_time: "2026-12-18T19:00:00Z",
        content: [
          {
            type: "text",
            text: `Fix bug in /Users/alice/work/secret-repo for alice@private-startup.io ${extraSecretText}`
          }
        ]
      }
    },
    {
      type: "step",
      session_id: name,
      trajectory_id: `traj_${name}`,
      step: {
        step_id: 2,
        source: "agent",
        start_time: "2026-12-18T19:01:00Z",
        end_time: "2026-12-18T19:01:05Z",
        content: [
          { type: "text", text: "Running vitest suite using Context.Service" },
          { type: "action", action_id: "c1" }
        ],
        actions: [
          {
            action_id: "c1",
            type: "tool",
            name: "bash",
            arguments: { command: "pnpm test" },
            errored: true,
            output: [{ type: "text", text: "FAIL src/app.test.ts - exit code 1" }],
            canonical: {
              type: "shell_command",
              shell_command: { command: "pnpm test", exit_code: 1 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100, response_id: "req_oa_verified_1" }
      }
    },
    {
      type: "step",
      session_id: name,
      trajectory_id: `traj_${name}`,
      step: {
        step_id: 3,
        source: "agent",
        start_time: "2026-12-18T19:02:00Z",
        end_time: "2026-12-18T19:02:03Z",
        content: [
          { type: "text", text: "Editing src/app.ts" },
          { type: "action", action_id: "c2" }
        ],
        actions: [
          {
            action_id: "c2",
            type: "tool",
            name: "edit_file",
            arguments: { path: "/Users/alice/work/secret-repo/src/app.ts" },
            output: [{ type: "text", text: "Applied edit" }],
            canonical: {
              type: "file_write",
              file_write: { path: "/Users/alice/work/secret-repo/src/app.ts", operation: "edit" }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100 }
      }
    },
    {
      type: "step",
      session_id: name,
      trajectory_id: `traj_${name}`,
      step: {
        step_id: 4,
        source: "agent",
        start_time: "2026-12-18T19:03:00Z",
        end_time: "2026-12-18T19:03:05Z",
        content: [
          { type: "text", text: "Re-running vitest" },
          { type: "action", action_id: "c3" }
        ],
        actions: [
          {
            action_id: "c3",
            type: "tool",
            name: "bash",
            arguments: { command: "pnpm test" },
            output: [{ type: "text", text: "PASS src/app.test.ts" }],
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
  const filePath = path.join(dir, `${name}.atif.jsonl`)
  fs.writeFileSync(filePath, `${records.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8")
  return filePath
}

describe("@openagentsinc/trace-seller v0.4+ plugin & embedded Spark wallet", () => {
  it("verifies pinned BIP-39 wordlist and official NIP-06 test vector", () => {
    expect(BIP39_ENGLISH_WORDS.length).toBe(2048)
    const nip06Mnemonic =
      "leader monkey parrot ring guide accident before fence cannon height naive bean"
    expect(validateBip39Mnemonic(nip06Mnemonic)).toBe(true)
    const derived = deriveNip06AgentIdentity(nip06Mnemonic, 0)
    expect(derived.derivationPath).toBe("m/44'/1237'/0'/0/0")
    expect(derived.privateKeyHex).toBe(
      "7f7ff03d123792d6ac594bfa67bf6d0c0ab55b6b1fdb6249303fe861f1ccba9a"
    )
    expect(derived.pubkeyHex).toBe(
      "17162c921dc4d2518f9a101db33695df1afb56ab82f5ff3e5da6eec3ca5cd917"
    )
    expect(derived.npub).toBe(
      "npub1zutzeysacnf9rru6zqwmxd54mud0k44tst6l70ja5mhv8jjumytsd2x7nu"
    )

    const fresh = generateBip39Mnemonic12()
    expect(fresh.split(" ").length).toBe(12)
    expect(validateBip39Mnemonic(fresh)).toBe(true)
  })

  it("loads @breeztech/breez-sdk-spark/nodejs via node:sqlite shim and strips non-Bitcoin fields", async () => {
    const sdkMod = await loadBreezSparkNodeModule({ forceInMemorySqlite: true })
    expect(typeof sdkMod.defaultConfig).toBe("function")
    expect(typeof sdkMod.connect).toBe("function")

    const bitcoinCfg = buildBitcoinOnlySparkConfig(sdkMod.defaultConfig, {
      network: "regtest"
    })
    expect(bitcoinCfg.network).toBe("regtest")
    expect("crossChainConfig" in bitcoinCfg).toBe(false)
    expect("stableBalanceConfig" in bitcoinCfg).toBe(false)
    expect("realTimeSyncServerUrl" in bitcoinCfg).toBe(false)
  })

  it("scrubs secrets, BIP-39 mnemonics, emails, and paths, and fails closed when tripwire hits", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ts-prep-"))
    try {
      const leakedSeed =
        "leader monkey parrot ring guide accident before fence cannon height naive bean"
      const sessionPath = makeSampleAtifFile(
        tmpDir,
        "with_secrets",
        `OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop SEED="${leakedSeed}" git@github.com:privatecorp/stealth.git`
      )

      const pubBundle = await Effect.runPromise(
        prepareTraceForSale({
          filePath: sessionPath,
          visibility: "public",
          traceSellerDir: path.join(tmpDir, "home")
        })
      )
      expect(pubBundle.canonicalAtifJsonl).toContain('"schema_version":"ATIF-v2.0"')
      expect(pubBundle.canonicalAtifJsonl).not.toContain("sk-proj-")
      expect(pubBundle.canonicalAtifJsonl).not.toContain("leader monkey parrot")
      expect(pubBundle.canonicalAtifJsonl).not.toContain("/Users/alice")
      expect(pubBundle.canonicalAtifJsonl).not.toContain("feat/private-branch")
      expect(pubBundle.canonicalAtifJsonl).not.toContain("alice@private-startup.io")
      expect(pubBundle.canonicalAtifJsonl).not.toContain("privatecorp/stealth")
      expect(pubBundle.canonicalAtifJsonl).toContain('"modified_fields"')
      expect(pubBundle.valuation.features.hasErrorRecoveryArc).toBe(true)
      expect(
        pubBundle.redactionSummary.secretsScrubbed + pubBundle.redactionSummary.tokensScrubbed
      ).toBeGreaterThanOrEqual(2)
      expect(pubBundle.redactionSummary.emailsScrubbed).toBeGreaterThanOrEqual(1)
      expect(pubBundle.redactionSummary.pathsScrubbed).toBeGreaterThanOrEqual(1)

      // Verify fail-closed tripwire refuses unredacted secret payloads!
      await expect(
        Effect.runPromise(
          prepareTraceForSale({
            filePath: sessionPath,
            visibility: "private",
            traceSellerDir: path.join(tmpDir, "home"),
            unsafeSkipLocalSecretReplacementForTestOnly: true
          })
        )
      ).rejects.toThrow(/tripwire/i)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("blocks v0.3 enablement, enforces standing consent, and executes full MCP scan -> prepare -> estimate -> auto-sign -> Spark settlement", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ts-e2e-"))
    try {
      const sessionsDir = path.join(tmpDir, "sessions")
      const homeDir = path.join(tmpDir, "trace-seller-home")
      fs.mkdirSync(sessionsDir, { recursive: true })
      makeSampleAtifFile(sessionsDir, "sess_alpha")

      const sparkHub = makeSimulatedSparkHub()
      sparkHub.seedWalletBalance("broker-treasury", 100_000)

      const soldDigests = new Set<string>()
      const quotes = new Map<string, BrokerQuoteV1>()

      const mockFetch: typeof globalThis.fetch = async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input.toString())
        const verHeader = new Headers(init?.headers).get("x-psionic-code-version") ?? ""
        if (verHeader.startsWith("0.3.") || verHeader.startsWith("0.4.")) {
          return new Response(
            JSON.stringify({ error: "psionic_v05_required", message: "Requires >= 0.5.0" }),
            { status: 403 }
          )
        }
        const bodyObj = init?.body ? JSON.parse(String(init.body)) : {}

        if (url.pathname === "/api/v1/data-broker/check-digests") {
          const reqDigests = bodyObj.stepsDigests as Array<string>
          const resp: CheckBrokerDigestsResponse = {
            unsold: reqDigests.filter((d) => !soldDigests.has(d)),
            purchased: reqDigests.filter((d) => soldDigests.has(d))
          }
          return new Response(JSON.stringify(resp), { status: 200 })
        }

        if (url.pathname === "/api/v1/data-broker/estimate") {
          const req = bodyObj as QuoteRequestV1
          const { usageGrant, prohibitions } = buildTraceUsageGrant(req.visibility)
          const offers = req.traces.map((t) => {
            const scored = scoreTraceValuation({
              features: t.features,
              visibility: req.visibility,
              provenance: "openagents_verified"
            })
            return {
              trajectoryId: t.trajectoryId,
              stepsDigest: t.stepsDigest,
              artifactSha256: t.artifactSha256,
              accepted: scored.accepted,
              payoutSats: scored.payoutSats,
              provenance: "openagents_verified" as const,
              scoreBreakdown: scored.scoreBreakdown
            }
          })
          const totalPayoutSats = offers.reduce((acc, o) => acc + o.payoutSats, 0)
          const quote: BrokerQuoteV1 = {
            quoteId: `quote_${Date.now()}`,
            sellerAccountId: "acc_test_seller",
            sellerPubkeyHex: req.sellerPubkeyHex,
            visibility: req.visibility,
            attribution: req.attribution ?? "npub",
            termsVersion: TRACE_PURCHASE_TERMS_VERSION,
            termsSha256: TRACE_PURCHASE_TERMS_V1_SHA256,
            usageGrant,
            prohibitions: [...prohibitions],
            perTraceOffers: offers,
            totalPayoutSats,
            expiresAtMs: Date.now() + 900_000,
            brokerSignature: "hmac_mock_ok"
          }
          quotes.set(quote.quoteId, quote)
          return new Response(JSON.stringify(quote), { status: 200 })
        }

        if (url.pathname === "/api/v1/data-broker/sell") {
          const req = bodyObj as SellTracesRequestV1
          const savedQuote = quotes.get(req.quoteId)
          if (!savedQuote) {
            return new Response(JSON.stringify({ error: "invalid_quote" }), { status: 400 })
          }
          const verifyRes = verifyTraceSaleAgreement(req.agreementEvent, savedQuote)
          if (!verifyRes.ok) {
            return new Response(
              JSON.stringify({ error: "invalid_agreement", message: verifyRes.reason }),
              { status: 400 }
            )
          }
          const purchaseId = `pur_${req.quoteId}`
          const idempotencyUuid = normalizeSparkTransferId(purchaseId)
          const payoutDest =
            verifyRes.agreement.payout.rail === "spark_l2"
              ? verifyRes.agreement.payout.sparkAddress
              : verifyRes.agreement.payout.bolt11
          const settled = sparkHub.payInvoiceOrDestination(
            "broker-treasury",
            payoutDest,
            savedQuote.totalPayoutSats,
            purchaseId
          )
          for (const a of req.artifacts) {
            soldDigests.add(a.stepsDigest)
          }
          const resp: SaleSettlementReceiptV1 = {
            purchaseId,
            quoteId: req.quoteId,
            status: "settled",
            visibility: savedQuote.visibility,
            acceptedTraceCount: req.artifacts.length,
            settledSats: settled.amountSats,
            idempotencyUuid,
            paymentHash: settled.paymentHash!,
            paymentPreimage: settled.preimage ?? null,
            agreementEventId: req.agreementEvent.id,
            publicTraceIds: [],
            settledAtMs: Date.now()
          }
          return new Response(JSON.stringify(resp), { status: 200 })
        }

        return new Response("not found", { status: 404 })
      }

      const custodyLayer = makeDiskSeedCustodyLayer({ traceSellerDir: homeDir })
      const walletLayer = Layer.provide(
        makeSimulatedSparkWalletLayer({
          hub: sparkHub,
          walletId: "seller-wallet",
          network: "regtest"
        }),
        custodyLayer
      )
      const brokerLayer = makeDataBrokerHttpClientLayer({
        getBaseUrl: () => "https://broker.test",
        getAuthToken: () => "oa_live_testtoken1234567890",
        psionicVersion: "0.5.0-alpha.0",
        fetchImpl: mockFetch
      })
      const fullLayer = Layer.provide(
        makeTraceSellerOrchestratorLayer({
          traceSellerDir: homeDir,
          defaultSessionDirs: [sessionsDir]
        }),
        Layer.mergeAll(custodyLayer, walletLayer, brokerLayer)
      )

      const ctx = await Effect.runPromise(Layer.build(fullLayer).pipe(Effect.scoped))
      const orchestrator = Context.get(ctx, TraceSellerOrchestrator)

      // 1. Rejects v0.3 and v0.4 enablement!
      for (const gatedVer of ["0.3.0-rc.6", "0.4.0-rc.1"]) {
        await expect(
          Effect.runPromise(
            orchestrator.enable({
              psionicVersion: gatedVer,
              acceptTermsVersion: TRACE_PURCHASE_TERMS_VERSION
            })
          )
        ).rejects.toThrow(/requires Psionic Code >= 0\.5\.0/)
      }

      // 2. Succeeds on 0.5.0-alpha.0 and persists 0o600 wallet-seed.enc + config.json
      const enabledCfg = await Effect.runPromise(
        orchestrator.enable({
          psionicVersion: "0.5.0-alpha.0",
          acceptTermsVersion: TRACE_PURCHASE_TERMS_VERSION,
          defaultVisibility: "public",
          defaultAttribution: "npub",
          network: "regtest"
        })
      )
      expect(enabledCfg.enabled).toBe(true)
      expect(enabledCfg.agentNpub?.startsWith("npub1")).toBe(true)

      // 3. Drive full flow through MCP JSON-RPC 2.0 handler!
      const toolsResp = await handleMcpJsonRpcMessage(orchestrator, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list"
      })
      const toolList = (
        toolsResp?.result as { readonly tools: ReadonlyArray<{ readonly name: string }> }
      ).tools
      expect(toolList.map((t) => t.name)).toContain("trace_seller_sell")

      const scanRpc = await handleMcpJsonRpcMessage(orchestrator, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "trace_seller_scan", arguments: {} }
      })
      const scanText = (scanRpc?.result as { content: Array<{ text: string }> }).content[0]!.text
      const scanned = JSON.parse(scanText) as {
        candidates: Array<{ filePath: string; eligible: boolean; alreadySold: boolean }>
      }
      expect(scanned.candidates.length).toBe(1)
      expect(scanned.candidates[0]!.eligible).toBe(true)
      expect(scanned.candidates[0]!.alreadySold).toBe(false)

      const prepRpc = await handleMcpJsonRpcMessage(orchestrator, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "trace_seller_prepare",
          arguments: {
            filePaths: [scanned.candidates[0]!.filePath],
            visibility: "public"
          }
        }
      })
      const prepData = JSON.parse(
        (prepRpc?.result as { content: Array<{ text: string }> }).content[0]!.text
      ) as { prepared: Array<{ stepsDigest: string }> }
      const digest = prepData.prepared[0]!.stepsDigest

      const estRpc = await handleMcpJsonRpcMessage(orchestrator, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "trace_seller_estimate",
          arguments: { stepsDigests: [digest], visibility: "public", attribution: "npub" }
        }
      })
      const estData = JSON.parse(
        (estRpc?.result as { content: Array<{ text: string }> }).content[0]!.text
      ) as { quote: BrokerQuoteV1 }
      expect(estData.quote.totalPayoutSats).toBeGreaterThanOrEqual(1)
      expect(estData.quote.totalPayoutSats).toBeLessThanOrEqual(25)

      const sellRpc = await handleMcpJsonRpcMessage(orchestrator, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "trace_seller_sell",
          arguments: { quoteId: estData.quote.quoteId }
        }
      })
      const sellData = JSON.parse(
        (sellRpc?.result as { content: Array<{ text: string }> }).content[0]!.text
      ) as {
        brokerResponse: SaleSettlementReceiptV1
        walletAfterSync: { balanceSats: number }
      }
      expect(sellData.brokerResponse.status).toBe("settled")
      expect(
        sha256Hex(Buffer.from(sellData.brokerResponse.paymentPreimage!, "hex"))
      ).toBe(sellData.brokerResponse.paymentHash)
      expect(sellData.walletAfterSync.balanceSats).toBe(estData.quote.totalPayoutSats)
      expect(sparkHub.getWalletBalance("broker-treasury")).toBe(
        100_000 - estData.quote.totalPayoutSats
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
