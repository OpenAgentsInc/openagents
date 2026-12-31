import {
  COALESCE_HEADER,
  COALESCE_PAGE_SCRIPT_ID,
  readEmbeddedCoalescePage
} from "@openagentsinc/coalesce"
import { CoalesceApp } from "@openagentsinc/coalesce/server"
import { Db, makeDbService, Migrations } from "@openagentsinc/server-core/server"
import { BUG_REPORT_V1_SCHEMA_ID } from "@openagentsinc/shared/earn-concierge.ts"
import { CANONICAL_SOVEREIGN_AGENTS } from "@openagentsinc/shared/explorer.ts"
import { Effect, Layer, Option } from "effect"
import { describe, expect, it } from "vitest"
import { CreditLedgerService } from "../../CreditLedgerService.ts"
import { WEB_MIGRATIONS } from "../../db/index.ts"
import {
  makeSwarmDualLedgerSettler,
  OACI_PQ2_SWARM_SUITE_ID,
  PLANE_3_PYLON_SWARM
} from "../../lib/swarmDualLedgerSettlement.ts"
import {
  EarnBugReportService,
  makeEarnBugReportService,
  type BugReportSubmitBody
} from "../../routes/earnBugReportRoutes.ts"
import { WorkerBackend } from "../../SandboxBridge.ts"
import {
  buildExplorerCoalescePropsFromLedger,
  ExplorerCoalescePage
} from "../../routes/explorerRoutes.ts"
import { DEFAULT_EXPLORER_COALESCE_ROWS } from "../../../client/pages/ExplorerPage.ts"
import { ExplorerLedgerService } from "../ExplorerLedgerService.ts"
import {
  buildTreasuryAllocationExplorerTx,
  EARN_LANE_TREASURY_POOLS,
  enforceSovereignTransparencyFloor,
  recordDataBrokerSaleInExplorer,
  recordEarnSatsSettlementInExplorer
} from "../explorerChannel1Hooks.ts"

const makeValidBugBody = (overrides?: Partial<BugReportSubmitBody>): BugReportSubmitBody => ({
  schemaVersion: BUG_REPORT_V1_SCHEMA_ID,
  reportId: "bug_rep_01",
  createdAt: "2026-12-28T12:00:00.000Z",
  psionicCodeVersion: "0.9.0",
  buildProfile: "release",
  osGpuFingerprint: "darwin-arm64-metal4",
  reproCommand: "psi test --filter bug_rep_01",
  faultSignature: {
    errorCode: "E_KV_PIN_DRIFT",
    normalizedStackTop3: ["kvCache.ts:42", "governor.ts:88", "driver.ts:19"],
    subsystem: "compute-governor",
    signatureSha256: "a".repeat(64)
  },
  atifSlice: {
    trajectoryId: "traj_bug_01",
    faultStepIndex: 2,
    windowStartIndex: 0,
    windowEndIndex: 3,
    steps: [{ step: 1, output: "clean diagnostic slice" }, { step: 2, output: "fault observed" }],
    stepsDigest: "b".repeat(64)
  },
  so09Frame: { prompt: "repro", faultyCompletion: "drift", corrected: "pinned" },
  scrubReceiptSha256: "c".repeat(64),
  coaxWasmSecretScrubClean: true,
  atifSecretTripwireClean: true,
  redactionsApplied: 0,
  securityEscalation: false,
  ...overrides
})

describe("Issue #15126 — /earn bug, OACI PQ2 0x0301 & Public /explorer Live Truth", () => {
  it("enforces 422 secret/Ch.247 scrub fail-closed, faultSignature dedupe, --network=none repro, hard-negatives.jsonl, and UUIDv5 Spark L2 settlement", async () => {
    const explorer = ExplorerLedgerService.makeMemory()
    let reproShouldPass = true
    let sparkTxSeq = 0

    const layer = EarnBugReportService.layerMemory({
      explorerLedger: explorer,
      cleanRoomReproducer: () =>
        Effect.succeed({
          reproduced: reproShouldPass,
          networkIsolated: true,
          exitCode: reproShouldPass ? 0 : 1,
          detail: reproShouldPass ? "reproduced --network=none" : "not reproduced"
        }),
      sparkPayoutDriver: ({ idempotencyUuidV5 }) =>
        Effect.sync(() => {
          sparkTxSeq += 1
          return { sparkTransferId: `spark_tx_${sparkTxSeq}_${idempotencyUuidV5.slice(0, 8)}` }
        })
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* EarnBugReportService

        // 1. Secret leak -> 422 fail-closed, 0 sats, 0 explorer rows
        const leakedPayload = JSON.stringify(
          makeValidBugBody({
            reportId: "bug_secret_leak",
            atifSlice: {
              trajectoryId: "traj_leak",
              faultStepIndex: 0,
              windowStartIndex: 0,
              windowEndIndex: 1,
              steps: [{ secret: "sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd" }],
              stepsDigest: "d".repeat(64)
            }
          })
        )
        const leakRes = yield* svc.submitReport("acct_reporter_1", leakedPayload)
        expect(leakRes.ok).toBe(false)
        expect(leakRes.httpStatus).toBe(422)
        expect(leakRes.awardedSats).toBe(0)

        // 2. Ch. 247 confirm/vault blindness -> 422 fail-closed
        const ch247Payload = JSON.stringify(
          makeValidBugBody({
            reportId: "bug_ch247",
            reproCommand: "psi eval tb41_vault"
          })
        )
        const ch247Res = yield* svc.submitReport("acct_reporter_1", ch247Payload)
        expect(ch247Res.ok).toBe(false)
        expect(ch247Res.httpStatus).toBe(422)
        expect(ch247Res.awardedSats).toBe(0)

        // 3. Unreproduced in --network=none clean room -> 0 sats
        reproShouldPass = false
        const unrepro = yield* svc.submitReport(
          "acct_reporter_1",
          JSON.stringify(
            makeValidBugBody({
              reportId: "bug_unrepro",
              faultSignature: {
                errorCode: "E_FLAKY",
                normalizedStackTop3: ["flaky.ts:1"],
                subsystem: "tui",
                signatureSha256: "e".repeat(64)
              }
            })
          )
        )
        expect(unrepro.ok).toBe(false)
        expect(unrepro.awardedSats).toBe(0)
        expect(unrepro.realBitcoinMoved).toBe(false)

        // 4. Clean reproduced report -> 50-500 sats, UUIDv5, hard-negatives.jsonl, Explorer conserved row
        reproShouldPass = true
        const accepted = yield* svc.submitReport(
          "acct_reporter_1",
          JSON.stringify(makeValidBugBody({ requestedSats: 250 }))
        )
        expect(accepted.ok).toBe(true)
        expect(accepted.awardedSats).toBe(250)
        expect(accepted.idempotencyUuidV5).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        )
        expect(accepted.realBitcoinMoved).toBe(true)
        expect(accepted.hardNegativeExported).toBe(true)
        expect(accepted.explorerTxId).toBeTruthy()

        // 5. Duplicate faultSignature -> 409 with 0 sats
        const dup = yield* svc.submitReport(
          "acct_reporter_2",
          JSON.stringify(makeValidBugBody({ reportId: "bug_rep_dup_02" }))
        )
        expect(dup.ok).toBe(false)
        expect(dup.httpStatus).toBe(409)
        expect(dup.duplicate).toBe(true)
        expect(dup.awardedSats).toBe(0)

        const jsonl = yield* svc.exportHardNegativesJsonl(10)
        expect(jsonl.trim().split("\n")).toHaveLength(1)
        expect(jsonl).toContain("openagents.so09.hard-negative.v1")
      }).pipe(Effect.provide(layer))
    )
  })

  it("settles PLANE_3_PYLON_SWARM (0x0301) 5-role N-leg turns with zero presence pay and canary auto-strike", async () => {
    const explorer = ExplorerLedgerService.makeMemory()
    const creditLedger = CreditLedgerService.makeMemory()

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* creditLedger.grantCredits!({
          accountId: "buyer_swarm_1",
          grantId: "seed_buyer_swarm_1",
          amountMicros: 5_000_000,
          expiresAtMs: 1_999_000_000_000,
          reason: "seed"
        })
        const settler = yield* makeSwarmDualLedgerSettler(creditLedger, {
          explorerLedger: explorer
        })

        // Zero presence pay rejected when completionTokens === 0
        const zeroTokErr = yield* Effect.flip(
          settler.settlePlane3OaciPq2Turn({
            receiptId: "rcpt_zero_tok",
            buyerAccountId: "buyer_swarm_1",
            oaciPq2SuiteId: OACI_PQ2_SWARM_SUITE_ID,
            canaryVerified: true,
            sessionTranscriptDigest: "1".repeat(64),
            verdict: "pass",
            promptTokens: 512,
            completionTokens: 0,
            cachedTokens: 0,
            totalBuyerDebitMicros: 100_000,
            coordinatorAccountId: "coord_1",
            validatorAccountId: "val_1",
            loraAuthorAccountId: "lora_1",
            loraRoyaltyBps: 500,
            stages: [{ stageIdx: 0, operatorAccountId: "worker_1", weightBytes: 1_000_000 }]
          })
        )
        expect(zeroTokErr.code).toBe("presence_pay_forbidden")

        // Canary failure triggers strike: withholds workers/coordinator/lora, pays honest validator
        const strikeRes = yield* settler.settlePlane3OaciPq2Turn({
          receiptId: "rcpt_oaci_strike_1",
          buyerAccountId: "buyer_swarm_1",
          oaciPq2SuiteId: OACI_PQ2_SWARM_SUITE_ID,
          canaryVerified: false,
          sessionTranscriptDigest: "2".repeat(64),
          verdict: "pass",
          promptTokens: 512,
          completionTokens: 128,
          cachedTokens: 0,
          totalBuyerDebitMicros: 100_000,
          coordinatorAccountId: "coord_1",
          validatorAccountId: "val_honest",
          loraAuthorAccountId: "lora_1",
          loraRoyaltyBps: 500,
          stages: [{ stageIdx: 0, operatorAccountId: "worker_cheat", weightBytes: 1_000_000 }]
        })
        expect(strikeRes.verdict).toBe("strike")
        const valLeg = strikeRes.legs.find((l) => l.role === "validator")
        const workerLeg = strikeRes.legs.find((l) => l.role === "worker")
        expect(valLeg?.paidMicros).toBeGreaterThan(0)
        expect(workerLeg?.paidMicros).toBe(0)
        expect(workerLeg?.withheldMicros).toBeGreaterThan(0)

        // Valid 5-role pass turn
        const passRes = yield* settler.settlePlane3OaciPq2Turn({
          receiptId: "rcpt_oaci_pass_1",
          buyerAccountId: "buyer_swarm_1",
          oaciPq2SuiteId: OACI_PQ2_SWARM_SUITE_ID,
          canaryVerified: true,
          sessionTranscriptDigest: "3".repeat(64),
          verdict: "pass",
          executionPlane: PLANE_3_PYLON_SWARM,
          promptTokens: 1024,
          completionTokens: 256,
          cachedTokens: 0,
          totalBuyerDebitMicros: 200_000,
          coordinatorAccountId: "coord_1",
          validatorAccountId: "val_honest",
          loraAuthorAccountId: "lora_1",
          loraRoyaltyBps: 500,
          sparkTransferId: "spark_oaci_0301_verified",
          stages: [{ stageIdx: 0, operatorAccountId: "worker_honest", weightBytes: 2_000_000 }]
        })
        expect(passRes.totalCreditedMicros + passRes.plan.platformFeeMicros).toBe(200_000)

        const page = yield* explorer.listTransactions({ limit: 10 })
        const passTx = page.items.find((t) => t.summary.includes("5-leg settlement"))
        expect(passTx?.conservation?.conserved).toBe(true)
        expect(passTx?.realBitcoinMoved).toBe(true)
      })
    )
  })

  it("enforces empty-ledger 0-fake-row truth, L3_aggregate_only sovereign-pool bug bounty recording, clean-room subprocess fail-closed, and LRU bounds", async () => {
    const emptyExplorer = ExplorerLedgerService.makeMemory({ seedGenesis: false })
    expect(DEFAULT_EXPLORER_COALESCE_ROWS).toEqual([])
    const emptyProps = await Effect.runPromise(
      buildExplorerCoalescePropsFromLedger(emptyExplorer, { signedIn: false })
    )
    expect(emptyProps.rows).toEqual([])

    const attachedCleanRoomWorker = WorkerBackend.makeRemote({
      baseUrl: "https://sandbox-bridge.internal",
      token: "sbx_earn_test",
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly argv?: ReadonlyArray<string>
          readonly networkMode?: string
        }
        expect(body.networkMode).toBe("none")
        const argv = body.argv ?? []
        const exitCode = argv[0] === "false" ? 1 : 0
        return new Response(JSON.stringify({ exitCode, stdout: "", stderr: "" }), { status: 200 })
      }) as typeof fetch
    })

    const liveSvc = await Effect.runPromise(
      makeEarnBugReportService({
        explorerLedger: emptyExplorer,
        workerBackend: attachedCleanRoomWorker,
        maxFaultSigEntries: 2,
        maxHardNegativeLines: 2,
        sparkPayoutDriver: ({ idempotencyUuidV5 }) =>
          Effect.succeed({ sparkTransferId: `spark_l3_real_${idempotencyUuidV5.slice(0, 8)}` })
      })
    )

    // 1. Shell metacharacter injection, "true" 0-work bypass, inline eval (-e/-c), & non-zero exitCode fail closed (0 sats)
    for (const [idx, badCmd] of [
      "echo hi",
      "true",
      "node -e \"process.exit(0)\"",
      "python3 -c \"import os\"",
      "node -e 'process.exit(0)'; uname -a",
      "false"
    ].entries()) {
      const badRes = await Effect.runPromise(
        liveSvc.submitReport(
          "acct_sec_probe",
          JSON.stringify(
            makeValidBugBody({
              reportId: `bad_cmd_${idx}`,
              reproCommand: badCmd,
              faultSignature: {
                errorCode: `E_BAD_${idx}`,
                normalizedStackTop3: [`bad.ts:${idx}`],
                subsystem: "sandbox",
                signatureSha256: `${idx}`.repeat(64).slice(0, 64)
              }
            })
          )
        )
      )
      expect(badRes.ok).toBe(false)
      expect(badRes.awardedSats).toBe(0)
    }

    // 2. Real L3_aggregate_only bug report on sovereign pool records cleanly onto Explorer (no sovereign_disclosure_downgrade_forbidden)
    const l3Res = await Effect.runPromise(
      liveSvc.submitReport(
        "acct_zdr_reporter",
        JSON.stringify(
          makeValidBugBody({
            reportId: "bug_l3_real_1",
            reproCommand: "psionic-code --check-ast-bug",
            disclosureLevel: "L3_aggregate_only",
            faultSignature: {
              errorCode: "E_L3_OK",
              normalizedStackTop3: ["l3.ts:10"],
              subsystem: "fenix",
              signatureSha256: "f".repeat(64)
            }
          })
        )
      )
    )
    expect(l3Res.ok).toBe(true)
    expect(l3Res.realBitcoinMoved).toBe(true)
    expect(l3Res.explorerTxId).toBeTruthy()

    // 3. Unattached `EarnBugReportService.layerFromEnv` fails closed with 0 host RCE & 0 sats, and Effuse Db persists dedupe + hard-negatives across restarts
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const builtDb = yield* Effect.acquireRelease(
            makeDbService({ dialect: "sqlite", writeUrl: "sqlite://:memory:" }),
            (svc) => svc.closeAll
          )
          const dbLayer = Layer.succeed(Db, builtDb.api)
          yield* Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(Effect.provide(dbLayer))

          // 3a. Unattached WorkerBackend -> reproduced: false, 0 sats
          const unattachedSvc = yield* EarnBugReportService.pipe(
            Effect.provide(
              EarnBugReportService.layerFromEnv.pipe(
                Layer.provide(Layer.mergeAll(dbLayer, WorkerBackend.layerUnattached()))
              )
            )
          )
          const unattachedOut = yield* unattachedSvc.submitReport(
            "acct_unattached_probe",
            JSON.stringify(
              makeValidBugBody({
                reportId: "bug_unattached_1",
                reproCommand: "psionic-code --verify-slice"
              })
            )
          )
          expect(unattachedOut.ok).toBe(false)
          expect(unattachedOut.code).toBe("sandbox_reproduction_failed")
          expect(unattachedOut.awardedSats).toBe(0)

          // 3b. Attached WorkerBackend on Restart #1 -> verified_reproduced & persisted to `earn_bug_reports`
          const restart1Svc = yield* EarnBugReportService.pipe(
            Effect.provide(
              EarnBugReportService.layerFromEnv.pipe(
                Layer.provide(
                  Layer.mergeAll(dbLayer, Layer.succeed(WorkerBackend, attachedCleanRoomWorker))
                )
              )
            )
          )
          const firstSubmit = yield* restart1Svc.submitReport(
            "acct_persist_1",
            JSON.stringify(
              makeValidBugBody({
                reportId: "bug_persist_1",
                reproCommand: "psionic-code --verify-slice",
                requestedSats: 180
              })
            )
          )
          expect(firstSubmit.ok).toBe(true)
          expect(firstSubmit.awardedSats).toBe(180)

          // 3c. Fresh service instance (Restart #2, empty RAM LRU) backed by same Effuse SQLite Db -> 409 duplicate (0 sats) & preserves hard-negatives.jsonl!
          const restart2Svc = yield* EarnBugReportService.pipe(
            Effect.provide(
              EarnBugReportService.layerFromEnv.pipe(
                Layer.provide(
                  Layer.mergeAll(dbLayer, Layer.succeed(WorkerBackend, attachedCleanRoomWorker))
                )
              )
            )
          )
          const dupAfterRestart = yield* restart2Svc.submitReport(
            "acct_persist_2",
            JSON.stringify(
              makeValidBugBody({
                reportId: "bug_persist_dup_2",
                reproCommand: "psionic-code --verify-slice"
              })
            )
          )
          expect(dupAfterRestart.ok).toBe(false)
          expect(dupAfterRestart.httpStatus).toBe(409)
          expect(dupAfterRestart.duplicate).toBe(true)
          expect(dupAfterRestart.awardedSats).toBe(0)

          const persistedJsonl = yield* restart2Svc.exportHardNegativesJsonl(10)
          expect(persistedJsonl).toContain("bug_persist_1")
        })
      )
    )
  })

  it("wires all 5 Earn Lanes, plugin royalty sweeps, M1d treasury earmarks, L0 sovereign floor, and ExplorerCoalescePage SSR", async () => {
    const explorer = ExplorerLedgerService.makeMemory()
    const aliceKey = CANONICAL_SOVEREIGN_AGENTS[0]!.actorKey

    expect(enforceSovereignTransparencyFloor("pool:openagents_zealot_training", "L3_aggregate_only")).toBe(
      "L0_public_full"
    )
    expect(enforceSovereignTransparencyFloor(aliceKey, "L2_public_redacted")).toBe("L0_public_full")
    expect(enforceSovereignTransparencyFloor("acct_abcdef012345", "L2_public_redacted")).toBe(
      "L2_public_redacted"
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        // Lane 1: Trace sale
        yield* recordDataBrokerSaleInExplorer(explorer, {
          sellerAccountId: "acct_bob_seller",
          sellerPubkeyHex: CANONICAL_SOVEREIGN_AGENTS[1]!.pubkeyHex,
          visibility: "public",
          attribution: "npub",
          settledSats: 250,
          acceptedTraceCount: 1,
          firstStepsDigest: "d".repeat(64),
          quoteId: "q_lane1_01",
          paymentHash: "1".repeat(64),
          preimage: "2".repeat(64),
          agreementEventId: "3".repeat(64),
          settledAtMs: 1_798_000_001_000
        })

        // Lanes 2a, 2b, 3, 4, 5 + plugin royalty sweep
        const laneKinds = [
          ["earn_validator_replay", EARN_LANE_TREASURY_POOLS.zealotTraining, "so09_validator", 35, "spark_val_01"],
          ["earn_zealot_rollout", EARN_LANE_TREASURY_POOLS.zealotTraining, "rollout_worker", 170, "spark_rol_01"],
          ["earn_swarm_seeding", EARN_LANE_TREASURY_POOLS.zealotTraining, "swarm_seeder", 40, undefined],
          ["earn_diloco_gradient", EARN_LANE_TREASURY_POOLS.zealotTraining, "diloco_worker", 1200, "spark_dil_01"],
          ["earn_github_bounty", EARN_LANE_TREASURY_POOLS.bugBounties, "patch_author", 500, "spark_gh_01"],
          ["earn_psionic_optimization", EARN_LANE_TREASURY_POOLS.optimization, "optimizer_author", 900, "spark_opt_01"],
          ["author_royalty_sweep", EARN_LANE_TREASURY_POOLS.pluginClearing, "plugin_author", 1500, "spark_plg_01"]
        ] as const

        for (const [idx, [txKind, poolActorKey, role, amountSats, sparkTransferId]] of laneKinds.entries()) {
          const rec = yield* recordEarnSatsSettlementInExplorer(explorer, {
            txKind,
            poolActorKey,
            workKind: txKind,
            primaryArtifactKey: `art:${txKind}:${idx}`,
            artifactLabel: txKind,
            summary: `Settled ${txKind}`,
            idempotencySeed: `seed_${txKind}_${idx}`,
            settledAtMs: 1_798_000_010_000 + idx * 1_000,
            sparkTransferId,
            payees: [
              {
                actorKey: idx % 2 === 0 ? aliceKey : "acct_abcdef012345",
                role,
                amountSats,
                disclosureLevel: "L2_public_redacted"
              }
            ]
          })
          expect(rec?.tx.conservation?.conserved).toBe(true)
          expect(rec?.tx.realBitcoinMoved).toBe(sparkTransferId !== undefined)
        }

        // M1d Gross-Margin Treasury Allocation
        const treasury = buildTreasuryAllocationExplorerTx({
          anchorSeed: "m1d_close_2026_12_28",
          revenueKind: "periodic_margin_close",
          realizedCloudRevenueMicros: 100_000_000,
          upstreamCogsMicros: 20_000_000,
          settledSats: 20_000,
          sparkTransferId: "spark_treasury_m1d_01",
          nowMs: 1_798_000_099_000
        })
        expect(treasury.rawTx).not.toBeNull()
        const treasuryRec = yield* explorer.recordTransaction(treasury.rawTx!, {
          ingestionSource: "channel1_credit_ledger",
          hasRailOrShare2Proof: true,
          isGatewayAcid: true,
          nowMs: 1_798_000_099_000
        })
        expect(treasuryRec.tx.conservation?.conserved).toBe(true)
        expect(treasuryRec.tx.realBitcoinMoved).toBe(true)

        // Coalesce SSR render (`__COALESCE_PAGE__`, `data-color-theme="psionic"`, `<GpuCanvas>`)
        const props = yield* buildExplorerCoalescePropsFromLedger(explorer, { signedIn: false })
        expect(props.rows.length).toBeGreaterThanOrEqual(8)
        const coalesceApp = CoalesceApp.define({
          name: "openagents-explorer-test",
          config: { assetVersion: "v1" },
          routes: (router) => {
            router.get("/explorer", (ctx) => ExplorerCoalescePage.render(ctx, props))
          }
        })
        const ssrRes = yield* Effect.promise(() =>
          coalesceApp.handle(new Request("http://localhost/explorer"))
        )
        const html = yield* Effect.promise(() => ssrRes.text())
        expect(html).toContain(`id="${COALESCE_PAGE_SCRIPT_ID}"`)
        expect(html).toContain('data-color-theme="psionic"')
        expect(html).toContain("explorer-coalesce-gpu-canvas")
        const embedded = readEmbeddedCoalescePage(html)
        expect(Option.getOrUndefined(embedded)?.component).toBe("ExplorerPage")

        const visitRes = yield* Effect.promise(() =>
          coalesceApp.handle(
            new Request("http://localhost/explorer", {
              headers: { [COALESCE_HEADER]: "true" }
            })
          )
        )
        const visitJson = (yield* Effect.promise(() => visitRes.json())) as {
          readonly component: string
        }
        expect(visitJson.component).toBe("ExplorerPage")
      })
    )
  })
})
