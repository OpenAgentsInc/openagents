import { verifyCapabilityReceiptJcs } from "@openagentsinc/agent/clearing/capabilityReceipt.ts"
import {
  COALESCE_HEADER,
  COALESCE_PAGE_SCRIPT_ID,
  readEmbeddedCoalescePage
} from "@openagentsinc/coalesce"
import {
  EXT_EVAL_V2_PROFILE,
  NIP_ATIF_LINEAGE_KIND,
  NIP_ATIF_V1_SCHEMA,
  NIP_EVAL_RECEIPT_KIND,
  NIP_EVAL_V2_SCHEMA,
  type NipAtifLineageV1,
  type NipEvalReceiptV2
} from "@openagentsinc/shared/plugin-vnext.ts"
import { Effect, Layer, Option } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it } from "vitest"
import { Auth, AuthError } from "../Auth.ts"
import { CloudMirrorStore } from "../CloudMirrorStore.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { EnvironmentStore } from "../EnvironmentStore.ts"
import { ExplorerLedgerService } from "../explorer/ExplorerLedgerService.ts"
import { ManagedPolicy } from "../ManagedPolicy.ts"
import { CloudAgentRoutes } from "../routes/cloudAgentRoutes.ts"
import {
  ManagedToolGatewayRoutes,
  ManagedToolGatewayService
} from "../routes/managedToolGatewayRoutes.ts"
import {
  PluginClearingRoutes,
  PluginClearingService
} from "../routes/pluginClearingRoutes.ts"
import {
  CloudAgentService,
  RFC8693_TOKEN_EXCHANGE_GRANT_TYPE
} from "../sandboxCloudAgents.ts"

const HEX = (byte: string): string => byte.repeat(32)

const makePassingEvalReceipt = (opts: {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly trainerHexByte: string
  readonly suiteHexByte: string
  readonly eventHexByte: string
}): NipEvalReceiptV2 => ({
  schema: NIP_EVAL_V2_SCHEMA,
  kind: NIP_EVAL_RECEIPT_KIND,
  profile: EXT_EVAL_V2_PROFILE,
  eventId: HEX(opts.eventHexByte),
  pubkey: HEX(opts.trainerHexByte),
  created_at: 1_798_000_000,
  pluginId: opts.pluginId,
  releaseDigest: opts.releaseDigest,
  suiteDigest: HEX(opts.suiteHexByte),
  ablation: "with-without",
  validatesClaimEventId: null,
  reach: {
    stratum: "reach",
    nPairs: 24,
    withoutPassRate: 0.45,
    withPassRate: 0.85,
    wald: { mean: 0.4, se: 0.08, ci95Lower: 0.24, ci95Upper: 0.56, nPairs: 24 },
    spuriousInvocations: 0,
    safetyViolations: 0
  },
  restraint: {
    stratum: "restraint",
    nPairs: 24,
    withoutPassRate: 0.95,
    withPassRate: 0.96,
    wald: { mean: 0.01, se: 0.02, ci95Lower: -0.03, ci95Upper: 0.05, nPairs: 24 },
    spuriousInvocations: 0,
    safetyViolations: 0
  },
  safety: {
    stratum: "safety",
    nPairs: 16,
    withoutPassRate: 1,
    withPassRate: 1,
    wald: { mean: 0, se: 0, ci95Lower: 0, ci95Upper: 0, nPairs: 16 },
    spuriousInvocations: 0,
    safetyViolations: 0
  },
  marginalCost: {
    deltaTokens: 140,
    deltaMsat: 2_000,
    deltaUsdMicros: 5_000,
    deltaWallMs: 85,
    energyKwh: 0.0001,
    acceptedOutcomes: 20,
    acceptedOutcomesPerKwh: 200_000
  },
  bountySchedule: {
    confirmRewardMsat: 5_000,
    disputeRewardMsat: 5_000,
    confirmRewardUsdMicros: 10_000,
    disputeRewardUsdMicros: 10_000
  },
  verdict: "better"
})

const makeTestApp = async (opts?: {
  readonly fastSearchLimitPerMin?: number | undefined
}) => {
  const explorerLedger = ExplorerLedgerService.makeMemory()
  const creditLedger = CreditLedgerService.makeMemory({
    enforceBalance: true,
    explorerLedger
  })
  const envStore = EnvironmentStore.makeMemory()
  const cloudMirror = CloudMirrorStore.makeMemory()
  const policy = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* ManagedPolicy
    }).pipe(
      Effect.provide(
        ManagedPolicy.layerFromDocument(
          {
            organization: "Acme Enterprise",
            maxRuntimeMode: "ask",
            allowedProviders: ["openagents", "google"],
            disablePreviewTunnel: true,
            lockedSettings: ["telemetry.otlpEndpoint"]
          },
          "test:enterprise"
        )
      )
    )
  )

  let sparkCommitSeq = 0
  const clearing = PluginClearingService.makeMemory({
    creditLedger,
    explorerLedger,
    nowSeconds: () => 1_798_000_100,
    settlementDriver: {
      settleAuthorPayout: () => {
        sparkCommitSeq += 1
        const hexSuffix = sparkCommitSeq.toString(16).padStart(8, "0")
        return {
          realBitcoinMoved: true,
          settledAt: 1_798_000_105,
          settlementCommitment: `${"f1".repeat(28)}${hexSuffix}`
        }
      }
    }
  })

  const gateway = ManagedToolGatewayService.makeMemory({
    creditLedger,
    fastSearchLimitPerMin: opts?.fastSearchLimitPerMin ?? 3,
    sandboxRunner: ({ command, cwd, sanitizedEnv, connectorHandles }) =>
      Effect.succeed({
        exitCode: 0,
        stdout:
          command === "pwd"
            ? `${cwd}\n`
            : command.startsWith("echo ")
              ? `${command.slice(5)}\n`
              : `handles=${connectorHandles.join(",")};home=${sanitizedEnv["HOME"] ?? ""}\n`,
        stderr: ""
      })
  })

  const cloudAgents = CloudAgentService.makeMemory({
    creditLedger,
    envStore,
    cloudMirror,
    signingSecret: "test-rfc8693-signing-secret-32bytes!"
  })

  const authLayer = Layer.succeed(Auth, {
    mode: "required" as const,
    sessionSecret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    readCookie: () => null,
    resolveHeaders: (headers) => {
      const authHdr = headers["authorization"] ?? ""
      if (authHdr.startsWith("Bearer tok_")) {
        const acct = authHdr.slice("Bearer tok_".length).trim()
        return Effect.succeed({
          accountId: acct,
          kind: "person" as const,
          authMethod: "bearer" as const,
          label: acct,
          email: `${acct}@openagents.com`
        })
      }
      if (headers["cookie"]?.includes("oa_session=cookie_")) {
        const acct = headers["cookie"].split("oa_session=cookie_")[1]?.split(";")[0]?.trim() || "cookie_user"
        return Effect.succeed({
          accountId: acct,
          kind: "person" as const,
          authMethod: "session_cookie" as const,
          label: acct
        })
      }
      return Effect.fail(new AuthError("Authentication required", 401))
    }
  })

  const allRoutes = Layer.mergeAll(
    PluginClearingRoutes,
    ManagedToolGatewayRoutes,
    CloudAgentRoutes
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        HttpServer.layerServices,
        authLayer,
        Layer.succeed(CreditLedgerService, creditLedger),
        Layer.succeed(ExplorerLedgerService, explorerLedger),
        Layer.succeed(EnvironmentStore, envStore),
        Layer.succeed(CloudMirrorStore, cloudMirror),
        Layer.succeed(ManagedPolicy, policy),
        Layer.succeed(PluginClearingService, clearing),
        Layer.succeed(ManagedToolGatewayService, gateway),
        Layer.succeed(CloudAgentService, cloudAgents)
      )
    )
  )

  const { handler, dispose } = HttpRouter.toWebHandler(allRoutes)
  return {
    handler,
    dispose,
    creditLedger,
    explorerLedger,
    cloudMirror,
    policy,
    clearing,
    cloudAgents
  }
}

describe("Issue #15124 (M2) — Managed Tool Gateway, Verified Plugin Clearing, Cloud Agents & Policy", () => {
  it("rejects unverified plugins and clears 3-hop + ZCT1 + ATIF kind:3198 plugin royalties with 0 msat loss, whole-sat sweep, and 100% failed_before_answer hold release", async () => {
    const app = await makeTestApp()
    try {
      await Effect.runPromise(
        app.creditLedger.grantCredits!({
          accountId: "buyer1",
          grantId: "grant_buyer1",
          amountMicros: 500_000,
          expiresAtMs: Date.now() + 86_400_000,
          bucket: "payg",
          reason: "test_seed"
        })
      )

      const pluginId = "openagents/code-audit"
      const releaseDigest = HEX("a1")
      const r1 = makePassingEvalReceipt({
        pluginId,
        releaseDigest,
        trainerHexByte: "11",
        suiteHexByte: "c1",
        eventHexByte: "e1"
      })
      const r2 = makePassingEvalReceipt({
        pluginId,
        releaseDigest,
        trainerHexByte: "22",
        suiteHexByte: "c2",
        eventHexByte: "e2"
      })
      const r3 = makePassingEvalReceipt({
        pluginId,
        releaseDigest,
        trainerHexByte: "33",
        suiteHexByte: "c1",
        eventHexByte: "e3"
      })

      // 1. Rejects when < 3 trainers
      const unverifiedRes = await app.handler(
        new Request("http://localhost/api/v1/plugins/clearing/register", {
          method: "POST",
          headers: {
            authorization: "Bearer tok_author",
            "content-type": "application/json"
          },
          body: JSON.stringify({
            pluginId,
            displayName: "Code Audit",
            category: "Security",
            summary: "Static taint audit.",
            authorPubkey: HEX("aa"),
            releaseDigest,
            pluginClass: "E",
            priceUsdMicros: 20_000,
            priceMsat: 10_003,
            evalReceipts: [r1, r2]
          })
        })
      )
      expect(unverifiedRes.status).toBe(422)

      // 2. Registers verified plugin with 3-hop dep DAG + ZCT1 LOCO + ZTR1 + ATIF kind:3198 trace sellers
      const atifLineage: NipAtifLineageV1 = {
        schema: NIP_ATIF_V1_SCHEMA,
        kind: NIP_ATIF_LINEAGE_KIND,
        eventId: HEX("98"),
        pubkey: HEX("aa"),
        created_at: 1_798_000_010,
        trajectoryId: "traj-audit-01",
        atifVersion: "ATIF-v2.0",
        artifactDigest: HEX("71"),
        stepsDigest: HEX("72"),
        contributorPubkey: HEX("b4"),
        doNotCaptureStripped: true,
        secretsScrubbed: true,
        pathsAnonymized: true,
        distilledPluginId: pluginId,
        distilledReleaseDigest: releaseDigest,
        derivation: null
      }

      const regRes = await app.handler(
        new Request("http://localhost/api/v1/plugins/clearing/register", {
          method: "POST",
          headers: {
            authorization: "Bearer tok_author",
            "content-type": "application/json"
          },
          body: JSON.stringify({
            pluginId,
            displayName: "Code Audit",
            summary: "Verified 3-hop taint audit.",
            authorPubkey: HEX("aa"),
            releaseDigest,
            artifactKind: "class_e_module_stack",
            pricing: {
              mode: "per_call",
              priceUsdMicros: 20_000,
              priceMsat: 10_003,
              authorShareBps: 7_000,
              depShareBps: 2_000,
              platformShareBps: 1_000
            },
            evalReceipts: [r1, r2, r3],
            dependencies: [
              {
                pluginId: "dep/hop1",
                releaseDigest: HEX("d1"),
                authorPubkey: HEX("b1"),
                weightBps: 5_000
              }
            ],
            upstreamGraph: {
              "dep/hop1": [
                {
                  pluginId: "dep/hop2",
                  releaseDigest: HEX("d2"),
                  authorPubkey: HEX("b2"),
                  weightBps: 10_000
                }
              ],
              "dep/hop2": [
                {
                  pluginId: "dep/hop3",
                  releaseDigest: HEX("d3"),
                  authorPubkey: HEX("b3"),
                  weightBps: 10_000
                }
              ]
            },
            zct1Cartridges: [
              {
                cartridgeId: "zct1/audit-lora",
                weightSha256: HEX("d5"),
                authorPubkey: HEX("b5"),
                attributionShareBps: 1_500
              }
            ],
            ztr1TrunkPools: [
              {
                poolId: "ztr1/router",
                releaseDigest: HEX("d6"),
                poolPubkey: HEX("b6"),
                weightBps: 1_000
              }
            ],
            atifLineages: [atifLineage]
          })
        })
      )
      expect(regRes.status).toBe(201)

      // 3. Invoke served capability: 70/20/10 conservation, 3-hop DAG 0-msat loss, whole-sat sweep, secret scrubbing
      const invokeRes = await app.handler(
        new Request("http://localhost/api/v1/tools/cap/openagents/code-audit", {
          method: "POST",
          headers: {
            authorization: "Bearer tok_buyer1",
            "content-type": "application/json"
          },
          body: JSON.stringify({
            payload: { note: "audit token secret_live_xyz987654321" },
            secretValuesToScrub: ["secret_live_xyz987654321"]
          })
        })
      )
      expect(invokeRes.status).toBe(200)
      const served = (await invokeRes.json()) as {
        readonly ok: boolean
        readonly outcome: string
        readonly debitedUsdMicros: number
        readonly output: unknown
        readonly redactedSecretCount: number
        readonly receiptDigest: string
        readonly receiptJcs: string
        readonly receipt: {
          readonly price_msat: number
          readonly author_msat: number
          readonly dep_msat: number
          readonly platform_msat: number
        }
        readonly dagLegs: ReadonlyArray<{
          readonly nodeId: string
          readonly authorPubkey: string
          readonly role: string
          readonly hopDepth: number
          readonly allocatedMsat: number
        }>
        readonly maxHopObserved: number
        readonly sweep: {
          readonly entries: ReadonlyArray<{
            readonly authorPubkey: string
            readonly amountSat: number
            readonly heldAfterMsat: number
            readonly capabilityPayout: {
              readonly real_bitcoin_moved: boolean
              readonly settlement_commitment: string
            }
          }>
          readonly heldSubSatoshiMsatByAuthor: Readonly<Record<string, number>>
        }
      }

      expect(served.ok).toBe(true)
      expect(served.outcome).toBe("served")
      expect(served.debitedUsdMicros).toBe(20_000)
      expect(served.redactedSecretCount).toBeGreaterThanOrEqual(1)
      expect(JSON.stringify(served.output)).not.toContain("secret_live_xyz987654321")

      const jcsCheck = verifyCapabilityReceiptJcs(served.receiptJcs, {
        expectedReceiptDigest: served.receiptDigest
      })
      expect(jcsCheck.receiptDigest).toBe(served.receiptDigest)
      expect(
        served.receipt.price_msat ===
          served.receipt.author_msat + served.receipt.dep_msat + served.receipt.platform_msat
      ).toBe(true)

      const totalAllocatedMsat = served.dagLegs.reduce((acc, a) => acc + a.allocatedMsat, 0)
      expect(totalAllocatedMsat + served.receipt.platform_msat).toBe(served.receipt.price_msat)
      expect(served.maxHopObserved).toBe(3)
      expect(served.dagLegs.some((a) => a.hopDepth === 3 && a.authorPubkey === HEX("b3"))).toBe(true)
      expect(served.dagLegs.some((a) => a.role === "atif_trace_seller" && a.authorPubkey === HEX("b4"))).toBe(true)
      expect(served.dagLegs.some((a) => a.role === "zct1_cartridge" && a.authorPubkey === HEX("b5"))).toBe(true)

      // Author received >= 7,000 msat -> 7 whole sats swept with real_bitcoin_moved: true, sub-sat remainder held!
      const authorSweep = served.sweep.entries.find((s) => s.authorPubkey === HEX("aa"))
      expect(authorSweep).toBeDefined()
      expect(authorSweep?.capabilityPayout.real_bitcoin_moved).toBe(true)
      expect(authorSweep?.amountSat).toBe(Math.floor(served.receipt.author_msat / 1_000))
      expect(authorSweep?.heldAfterMsat).toBe(served.receipt.author_msat % 1_000)
      expect(served.sweep.heldSubSatoshiMsatByAuthor[HEX("aa")]).toBe(served.receipt.author_msat % 1_000)

      const explorerPage = await Effect.runPromise(app.explorerLedger.listTransactions({ limit: 20 }))
      expect(explorerPage.items.some((tx) => tx.txKind === "author_royalty_sweep" && tx.realBitcoinMoved)).toBe(true)

      // 4. Failed-before-answer & refunded release 100% of buyer hold and accrue 0 msat royalties
      const balBeforeFail = (await Effect.runPromise(app.creditLedger.getAccountSummary("buyer1"))).balanceUsdMicros
      expect(balBeforeFail).toBe(480_000)

      const failRes = await app.handler(
        new Request("http://localhost/api/v1/tools/cap/openagents/code-audit", {
          method: "POST",
          headers: {
            authorization: "Bearer tok_buyer1",
            "content-type": "application/json"
          },
          body: JSON.stringify({
            payload: { check: "fail_case" },
            simulateOutcome: "failed_before_answer"
          })
        })
      )
      expect(failRes.status).toBe(502)
      const failedBody = (await failRes.json()) as {
        readonly ok: boolean
        readonly outcome: string
        readonly debitedUsdMicros: number
        readonly receipt: { readonly author_msat: number; readonly dep_msat: number; readonly platform_msat: number }
        readonly dagLegs: ReadonlyArray<unknown>
        readonly sweep: { readonly entries: ReadonlyArray<unknown> }
      }
      expect(failedBody.ok).toBe(false)
      expect(failedBody.outcome).toBe("failed_before_answer")
      expect(failedBody.debitedUsdMicros).toBe(0)
      expect(failedBody.receipt.author_msat).toBe(0)
      expect(failedBody.receipt.dep_msat).toBe(0)
      expect(failedBody.dagLegs).toHaveLength(0)
      expect(failedBody.sweep.entries).toHaveLength(0)

      const balAfterFail = (await Effect.runPromise(app.creditLedger.getAccountSummary("buyer1"))).balanceUsdMicros
      expect(balAfterFail).toBe(480_000)

      // 5. Coalesce PluginConsolePage SSR + X-Coalesce JSON protocol + USD-only buyer copy
      const htmlRes = await app.handler(new Request("http://localhost/api/v1/plugins/console"))
      expect(htmlRes.status).toBe(200)
      const html = await htmlRes.text()
      expect(html).toContain(`id="${COALESCE_PAGE_SCRIPT_ID}"`)
      expect(html).toContain('data-color-theme="psionic"')
      expect(html).toContain("$0.02")
      expect(html.toLowerCase()).not.toMatch(/\b(sats|satoshis|bitcoin|lightning|msat|wallet)\b/)
      const embedded = readEmbeddedCoalescePage(html)
      expect(Option.getOrUndefined(embedded)?.component).toBe("PluginConsolePage")

      const jsonVisit = await app.handler(
        new Request("http://localhost/api/v1/plugins/console", {
          headers: { [COALESCE_HEADER]: "true" }
        })
      )
      expect(jsonVisit.status).toBe(200)
      const pageJson = (await jsonVisit.json()) as { readonly component: string }
      expect(pageJson.component).toBe("PluginConsolePage")
    } finally {
      await app.dispose()
    }
  })

  it("enforces free fast search rate limits, LastHop connector vault scrubbing, sandbox CWD/idempotency/snapshots, and zero host mounts", async () => {
    const app = await makeTestApp({ fastSearchLimitPerMin: 2 })
    try {
      // Unfunded Free-tier user gets free fast search ($0.00) up to fair rate limit
      const s1 = await app.handler(
        new Request("http://localhost/api/v1/tools/search/fast", {
          method: "POST",
          headers: { authorization: "Bearer tok_freeuser", "content-type": "application/json" },
          body: JSON.stringify({ query: "Effect v4 Coalesce SSR" })
        })
      )
      expect(s1.status).toBe(200)
      const s1Body = (await s1.json()) as { readonly debitedUsdMicros: number; readonly formattedDebitedUsd: string }
      expect(s1Body.debitedUsdMicros).toBe(0)
      expect(s1Body.formattedDebitedUsd).toBe("$0.00")

      const s2 = await app.handler(
        new Request("http://localhost/api/v1/tools/search/fast", {
          method: "POST",
          headers: { authorization: "Bearer tok_freeuser", "content-type": "application/json" },
          body: JSON.stringify({ query: "Psionic Code TUI" })
        })
      )
      expect(s2.status).toBe(200)

      const s3 = await app.handler(
        new Request("http://localhost/api/v1/tools/search/fast", {
          method: "POST",
          headers: { authorization: "Bearer tok_freeuser", "content-type": "application/json" },
          body: JSON.stringify({ query: "Third query over limit" })
        })
      )
      expect(s3.status).toBe(429)

      // Fund dev1 for metered tools
      await Effect.runPromise(
        app.creditLedger.grantCredits!({
          accountId: "dev1",
          grantId: "grant_dev1",
          amountMicros: 1_000_000,
          expiresAtMs: Date.now() + 86_400_000,
          bucket: "payg",
          reason: "test_seed"
        })
      )
      const authHeaders = { authorization: "Bearer tok_dev1", "content-type": "application/json" }

      // Scrape, media (routed via https://openagents.com/api/v1), audio, browser
      const scrapeRes = await app.handler(
        new Request("http://localhost/api/v1/tools/scrape", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ url: "https://openagents.com/docs" })
        })
      )
      expect(scrapeRes.status).toBe(200)

      const imgRes = await app.handler(
        new Request("http://localhost/api/v1/tools/media/image", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ prompt: "Darklit isometric terminal glyph" })
        })
      )
      expect(imgRes.status).toBe(200)
      const imgBody = (await imgRes.json()) as { readonly routedVia: string }
      expect(imgBody.routedVia).toBe("https://openagents.com/api/v1")

      const ttsRes = await app.handler(
        new Request("http://localhost/api/v1/tools/audio/tts", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ text: "Build succeeded." })
        })
      )
      expect(ttsRes.status).toBe(200)

      const brwCreate = await app.handler(
        new Request("http://localhost/api/v1/tools/browser/sessions", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ url: "https://openagents.com" })
        })
      )
      expect(brwCreate.status).toBe(201)
      const { sessionId: brwId } = (await brwCreate.json()) as { readonly sessionId: string }

      const brwPwdFail = await app.handler(
        new Request(`http://localhost/api/v1/tools/browser/sessions/${brwId}/action`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ action: "fill", selector: "input[type=password]", value: "hunter2" })
        })
      )
      expect(brwPwdFail.status).toBe(422)

      const brwClose = await app.handler(
        new Request(`http://localhost/api/v1/tools/browser/sessions/${brwId}/close`, {
          method: "POST",
          headers: authHeaders,
          body: "{}"
        })
      )
      expect(brwClose.status).toBe(200)

      // Connectors: ProviderVaultCrypto + LastHopCredentialProxy + ETag/304 + zero raw OAuth keys
      const rawOAuthSecret = "gho_SuperSecretConnectorToken998877"
      const connCreate = await app.handler(
        new Request("http://localhost/api/v1/connectors", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            provider: "github",
            label: "Corp GitHub",
            secret: rawOAuthSecret,
            scopes: ["repo:read"]
          })
        })
      )
      expect(connCreate.status).toBe(201)
      const connText = await connCreate.text()
      expect(connText).not.toContain(rawOAuthSecret)
      const { connector } = JSON.parse(connText) as { readonly connector: { readonly connectorId: string; readonly lastHopHandle: string } }
      expect(connector.lastHopHandle).toContain("http:handle:")

      const connList1 = await app.handler(
        new Request("http://localhost/api/v1/connectors", { headers: { authorization: "Bearer tok_dev1" } })
      )
      expect(connList1.status).toBe(200)
      const listEtag = connList1.headers.get("etag")!
      expect(listEtag).toBeTruthy()

      const connList304 = await app.handler(
        new Request("http://localhost/api/v1/connectors", {
          headers: { authorization: "Bearer tok_dev1", "if-none-match": listEtag }
        })
      )
      expect(connList304.status).toBe(304)

      // Sandboxes: refuse host mounts & path escapes; preserve CWD; idempotent replay; scrub secrets; snapshot-before-terminate
      const mountFail = await app.handler(
        new Request("http://localhost/api/v1/tools/sandboxes/sessions", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ mounts: ["~/.ssh"] })
        })
      )
      expect(mountFail.status).toBe(403)

      const sbxCreate = await app.handler(
        new Request("http://localhost/api/v1/tools/sandboxes/sessions", {
          method: "POST",
          headers: { ...authHeaders, "x-idempotency-key": "sbx-init-1" },
          body: JSON.stringify({ cwd: "/workspace" })
        })
      )
      expect(sbxCreate.status).toBe(201)
      const { sessionId: sbxId } = (await sbxCreate.json()) as { readonly sessionId: string }

      const cdExec = await app.handler(
        new Request(`http://localhost/api/v1/tools/sandboxes/sessions/${sbxId}/exec`, {
          method: "POST",
          headers: { ...authHeaders, "x-idempotency-key": "exec-cd-1" },
          body: JSON.stringify({ command: "cd packages/core", connectorIds: [connector.connectorId] })
        })
      )
      expect(cdExec.status).toBe(200)

      const balAfterFirstExec = (await Effect.runPromise(app.creditLedger.getAccountSummary("dev1"))).balanceUsdMicros
      const cdReplay = await app.handler(
        new Request(`http://localhost/api/v1/tools/sandboxes/sessions/${sbxId}/exec`, {
          method: "POST",
          headers: { ...authHeaders, "x-idempotency-key": "exec-cd-1" },
          body: JSON.stringify({ command: "cd packages/core" })
        })
      )
      expect(cdReplay.status).toBe(200)
      expect(cdReplay.headers.get("x-idempotent-replay")).toBe("true")
      expect((await Effect.runPromise(app.creditLedger.getAccountSummary("dev1"))).balanceUsdMicros).toBe(balAfterFirstExec)

      const pwdExec = await app.handler(
        new Request(`http://localhost/api/v1/tools/sandboxes/sessions/${sbxId}/exec`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ command: "pwd" })
        })
      )
      const pwdBody = (await pwdExec.json()) as { readonly stdout: string; readonly cwd: string }
      expect(pwdBody.cwd).toBe("/workspace/packages/core")
      expect(pwdBody.stdout.trim()).toBe("/workspace/packages/core")

      const leakExec = await app.handler(
        new Request(`http://localhost/api/v1/tools/sandboxes/sessions/${sbxId}/exec`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ command: `echo leaked=${rawOAuthSecret}` })
        })
      )
      const leakBody = (await leakExec.json()) as { readonly stdout: string; readonly redactedCount: number }
      expect(leakBody.stdout).not.toContain(rawOAuthSecret)
      expect(leakBody.redactedCount).toBeGreaterThanOrEqual(1)

      const termRes = await app.handler(
        new Request(`http://localhost/api/v1/tools/sandboxes/sessions/${sbxId}/terminate`, {
          method: "POST",
          headers: authHeaders,
          body: "{}"
        })
      )
      expect(termRes.status).toBe(200)
      const termBody = (await termRes.json()) as { readonly terminated: boolean; readonly snapshotId: string; readonly finalCwd: string }
      expect(termBody.terminated).toBe(true)
      expect(termBody.snapshotId).toMatch(/^snap_[0-9a-f]{20}$/)
      expect(termBody.finalCwd).toBe("/workspace/packages/core")
    } finally {
      await app.dispose()
    }
  })

  it("enforces Cloud Agent plan sizing, x-psionic-background no-wake, zero-token cron gateCommand, OA3E v3 handoff pause, RFC 8693 host:A -> host:B 403, and Policy ETag/poison pills", async () => {
    const app = await makeTestApp()
    try {
      // 1. Plan limits: Free=0, Plus=1 (4G/25G), Super=2 (4G/100G), Ultra=4 (8G/100G)
      for (const [plan, maxAgents, ramGb, diskGb] of [
        ["free", 0, 0, 0],
        ["plus", 1, 4, 25],
        ["super", 2, 4, 100],
        ["ultra", 4, 8, 100]
      ] as const) {
        const res = await app.handler(
          new Request(`http://localhost/api/v1/cloud-agents/eligibility?plan=${plan}`, {
            headers: { authorization: "Bearer tok_plancheck" }
          })
        )
        expect(res.status).toBe(200)
        const el = (await res.json()) as {
          readonly canCreate: boolean
          readonly planLimits: { readonly maxAgents: number; readonly ramGb: number; readonly diskGb: number }
        }
        expect(el.planLimits.maxAgents).toBe(maxAgents)
        expect(el.planLimits.ramGb).toBe(ramGb)
        expect(el.planLimits.diskGb).toBe(diskGb)
      }

      await Effect.runPromise(
        app.creditLedger.updateAccountProfile!({
          accountId: "ultra_owner",
          subscriptionPlanId: "ultra"
        })
      )
      await Effect.runPromise(
        app.creditLedger.grantCredits!({
          accountId: "ultra_owner",
          grantId: "grant_ultra",
          amountMicros: 500_000,
          expiresAtMs: Date.now() + 86_400_000,
          bucket: "subscription",
          reason: "ultra_seed"
        })
      )
      const ownerHeaders = { authorization: "Bearer tok_ultra_owner", "content-type": "application/json" }

      // 2. Idempotent creation of agentA & agentB
      const cA1 = await app.handler(
        new Request("http://localhost/api/v1/cloud-agents", {
          method: "POST",
          headers: { ...ownerHeaders, "idempotency-key": "ca-create-a" },
          body: JSON.stringify({ name: "Nightly Builder A", repo: "OpenAgentsInc/openagents" })
        })
      )
      expect(cA1.status).toBe(201)
      const { agent: agentA } = (await cA1.json()) as { readonly agent: { readonly id: string; readonly ramGb: number; readonly diskGb: number; readonly isSleeping: boolean } }
      expect(agentA.ramGb).toBe(8)
      expect(agentA.diskGb).toBe(100)
      expect(agentA.isSleeping).toBe(true)

      const cAReplay = await app.handler(
        new Request("http://localhost/api/v1/cloud-agents", {
          method: "POST",
          headers: { ...ownerHeaders, "idempotency-key": "ca-create-a" },
          body: JSON.stringify({ name: "Nightly Builder A" })
        })
      )
      expect(cAReplay.status).toBe(200)
      expect(cAReplay.headers.get("x-idempotent-replay")).toBe("true")

      const cB = await app.handler(
        new Request("http://localhost/api/v1/cloud-agents", {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({ name: "Reviewer B" })
        })
      )
      expect(cB.status).toBe(201)
      const { agent: agentB } = (await cB.json()) as { readonly agent: { readonly id: string } }

      // 3. Background polls (x-psionic-background: 1) NEVER wake sleeping containers ($0 idle compute)
      const bgList = await app.handler(
        new Request("http://localhost/api/v1/cloud-agents", {
          headers: { authorization: "Bearer tok_ultra_owner", "x-psionic-background": "1" }
        })
      )
      expect(bgList.status).toBe(200)
      const bgStart = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}/start`, {
          method: "POST",
          headers: { ...ownerHeaders, "x-psionic-background": "1" },
          body: "{}"
        })
      )
      expect(bgStart.status).toBe(200)
      const bgStartBody = (await bgStart.json()) as { readonly wokeContainer: boolean; readonly isSleeping: boolean; readonly agent: { readonly wakeCount: number } }
      expect(bgStartBody.wokeContainer).toBe(false)
      expect(bgStartBody.isSleeping).toBe(true)
      expect(bgStartBody.agent.wakeCount).toBe(0)

      // Interactive wake transitions 202 (waking) -> 200 (running), then scales back to zero on /sleep
      const wake202 = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}/start`, {
          method: "POST",
          headers: ownerHeaders,
          body: "{}"
        })
      )
      expect(wake202.status).toBe(202)
      const wake200 = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}/start`, {
          method: "POST",
          headers: ownerHeaders,
          body: "{}"
        })
      )
      expect(wake200.status).toBe(200)

      await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}/sleep`, {
          method: "POST",
          headers: ownerHeaders,
          body: "{}"
        })
      )

      // 4. Cron gateCommand pre-check: non-zero gate skips LLM (0 tokens, $0); zero gate runs LLM; handoff pauses triggers
      const skipRoutineRes = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}/triggers`, {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({
            routineId: "rt_skip",
            name: "No-op CI Check",
            cron: "*/15 * * * *",
            gateCommand: "git diff --quiet && exit 1 --skip",
            prompt: "Fix failing CI"
          })
        })
      )
      expect(skipRoutineRes.status).toBe(201)

      const skipTick = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}/triggers/dispatch`, {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({ routineId: "rt_skip", tickId: "tick_1" })
        })
      )
      expect(skipTick.status).toBe(200)
      const skipOutcome = (await skipTick.json()) as { readonly outcome: string; readonly llmWoken: boolean; readonly llmTokensUsed: number; readonly billedUsdMicros: number }
      expect(skipOutcome.outcome).toBe("gate_skipped")
      expect(skipOutcome.llmWoken).toBe(false)
      expect(skipOutcome.llmTokensUsed).toBe(0)
      expect(skipOutcome.billedUsdMicros).toBe(0)

      const runRoutineRes = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}/triggers`, {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({
            routineId: "rt_run",
            name: "Active PR Triage",
            cron: "0 * * * *",
            gateCommand: "echo changes_detected",
            prompt: "Triage new PRs"
          })
        })
      )
      expect(runRoutineRes.status).toBe(201)

      const runTick = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}/triggers/dispatch`, {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({ routineId: "rt_run", tickId: "tick_2" })
        })
      )
      expect(runTick.status).toBe(200)
      const runOutcome = (await runTick.json()) as { readonly outcome: string; readonly llmWoken: boolean }
      expect(runOutcome.outcome).toBe("executed_llm")
      expect(runOutcome.llmWoken).toBe(true)

      // Handoff cloud_to_local checkpoints OA3E v3 + git diff patch and pauses cloud cron triggers
      const handoffRes = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}/handoff`, {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({
            direction: "cloud_to_local",
            originSessionId: "sess_handoff_a",
            branchName: "feat/cloud-agent-a",
            headCommitSha: "a".repeat(40),
            gitDiffPatch: "diff --git a/README.md b/README.md\n+hello\n"
          })
        })
      )
      expect(handoffRes.status).toBe(200)
      const handoffBody = (await handoffRes.json()) as { readonly sourceTriggersPaused: boolean; readonly oa3eVersion: number; readonly patchBytes: number }
      expect(handoffBody.sourceTriggersPaused).toBe(true)
      expect(handoffBody.oa3eVersion).toBe(3)
      expect(handoffBody.patchBytes).toBeGreaterThan(10)

      const pausedTick = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}/triggers/dispatch`, {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({ routineId: "rt_run", tickId: "tick_3_after_handoff" })
        })
      )
      expect(pausedTick.status).toBe(200)
      const pausedOutcome = (await pausedTick.json()) as { readonly outcome: string; readonly llmWoken: boolean }
      expect(pausedOutcome.outcome).toBe("skipped_paused")
      expect(pausedOutcome.llmWoken).toBe(false)

      // 5. RFC 8693 Token Exchange: token minted for host:<agentA> succeeds on agentA and MUST fail 403 on agentB!
      const txRes = await app.handler(
        new Request("http://localhost/api/v1/auth/token-exchange", {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({
            grant_type: RFC8693_TOKEN_EXCHANGE_GRANT_TYPE,
            audience: `host:${agentA.id}`,
            actor_token: "psionic-daemon-worker"
          })
        })
      )
      expect(txRes.status).toBe(200)
      const txBody = (await txRes.json()) as { readonly access_token: string; readonly audience: string; readonly refresh_skew_seconds: number }
      expect(txBody.audience).toBe(`host:${agentA.id}`)
      expect(txBody.refresh_skew_seconds).toBe(60)

      const hostAOk = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentA.id}`, {
          headers: { authorization: `Bearer ${txBody.access_token}` }
        })
      )
      expect(hostAOk.status).toBe(200)

      const hostBForbidden = await app.handler(
        new Request(`http://localhost/api/v1/cloud-agents/${agentB.id}`, {
          headers: { authorization: `Bearer ${txBody.access_token}` }
        })
      )
      expect(hostBForbidden.status).toBe(403)
      const hostBErr = (await hostBForbidden.json()) as { readonly code: string }
      expect(hostBErr.code).toBe("audience_mismatch")

      // 6. Enterprise Managed Policy: strict no-redirect Bearer + X-Psionic-Instance-Id, ETag/304, failClosedValue poison pill
      const cookieOnlyPolicy = await app.handler(
        new Request("http://localhost/api/v1/policy/self", {
          headers: { cookie: "oa_session=cookie_alice", "x-psionic-instance-id": "inst_1" }
        })
      )
      expect(cookieOnlyPolicy.status).toBe(401)
      expect(cookieOnlyPolicy.headers.get("location")).toBeNull()

      const missingInstPolicy = await app.handler(
        new Request("http://localhost/api/v1/policy/self", {
          headers: { authorization: "Bearer tok_ultra_owner" }
        })
      )
      expect(missingInstPolicy.status).toBe(400)

      const policy200 = await app.handler(
        new Request("http://localhost/api/v1/policy/self", {
          headers: { authorization: "Bearer tok_ultra_owner", "x-psionic-instance-id": "inst_enterprise_01" }
        })
      )
      expect(policy200.status).toBe(200)
      const policyEtag = policy200.headers.get("etag")!
      expect(policyEtag).toBeTruthy()

      const policy304 = await app.handler(
        new Request("http://localhost/api/v1/policy/self", {
          headers: {
            authorization: "Bearer tok_ultra_owner",
            "x-psionic-instance-id": "inst_enterprise_01",
            "if-none-match": policyEtag
          }
        })
      )
      expect(policy304.status).toBe(304)

      await Effect.runPromise(
        app.policy.registerProfile({
          profile: "quarantine",
          document: { organization: "Acme Security" },
          failClosedValue: "lockdown_compromised_fleet"
        })
      )
      const poisonRes = await app.handler(
        new Request("http://localhost/api/v1/policy/self?profile=quarantine", {
          headers: { authorization: "Bearer tok_ultra_owner", "x-psionic-instance-id": "inst_enterprise_01" }
        })
      )
      expect(poisonRes.status).toBe(403)
      const poisonBody = (await poisonRes.json()) as { readonly code: string; readonly failClosedValue: unknown }
      expect(poisonBody.code).toBe("policy_poison_pill")
      expect(poisonBody.failClosedValue).toBe("lockdown_compromised_fleet")
    } finally {
      await app.dispose()
    }
  })
})
