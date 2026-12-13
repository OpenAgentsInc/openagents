import crypto from "node:crypto"
import fs from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { generateNostrKeypair, verifyNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { computeBep52PiecesRootFromBytes, SWARM_XP_KINDS } from "@openagentsinc/shared/swarm-xp.ts"
import { ActionInvokeService } from "../ActionInvokeService.ts"
import { Auth, signNativeAccessToken } from "../Auth.ts"
import { BehavioralSurgeryMarketplaceService } from "../BehavioralSurgeryMarketplaceService.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { MeshRolloutRoutes, MeshService } from "../MeshService.ts"
import { SwarmXpRewardsService } from "../SwarmXpRewardsService.ts"
import {
  buildTassadarValidatorAttestation,
  computeCh234ExecSpanDigestHex,
  createTassadarDecontamLedger,
  extractNormalized6GramHashes,
  makeTassadarTraceFactory,
  TASSADAR_PROTECTED_EVAL_SUITES,
  verifyCh234ExecSpanDigest,
  type TassadarRolloutBudgetGrant,
  type TassadarRolloutBundleSubmission,
  type TassadarRolloutItem,
  type TassadarRolloutLease,
  type TassadarRolloutSubmitResult,
  type TassadarSandboxEvidence
} from "./tassadarTraceFactory.ts"

const LANE3_SCRATCH_DIR = "/tmp/oa-r4-lane3/trace-factory-tests"
const LANE3_LOOPBACK_PORT = 19631
const TEST_SECRET = "test-oo15-rollout-factory-session-secret-0123456789"
const CORE_MODULE_SHA = "404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f"
const PARENT_MODEL_MMR = "a70bc8803d3c66faea0e7fded0aa36fb9efcfa61523eeecc06fb1ff6c026560a"

const sha256Hex = (s: string): string => crypto.createHash("sha256").update(s, "utf8").digest("hex")

const CLEAN_SANDBOX: TassadarSandboxEvidence = {
  networkIsolated: true,
  readonlyRootfs: true,
  pidsLimit: 64,
  memoryMb: 2048,
  timeoutS: 120,
  cpuMillicores: 2000,
  secretsMounted: false
}

const makeRolloutItem = (opts: {
  readonly id: string
  readonly passed: boolean
  readonly tokenCount: number
  readonly oracleKind?: string | undefined
  readonly verifierExitCode?: number | undefined
  readonly ir7TopK?: number | undefined
  readonly execSpanTamper?: boolean | undefined
  readonly envLossMask?: number | undefined
  readonly extraText?: string | undefined
}): TassadarRolloutItem => {
  const callPayload = `exec-vm-v1:${opts.id}`
  const replayOutput = opts.passed ? `PASS:${opts.id}:42` : `FAIL:${opts.id}:1`
  const honestDigest = computeCh234ExecSpanDigestHex(CORE_MODULE_SHA, callPayload, replayOutput)!
  const claimedDigest = opts.execSpanTamper
    ? `${honestDigest.slice(0, 62)}${honestDigest.endsWith("00") ? "01" : "00"}`
    : honestDigest
  return {
    rolloutId: opts.id,
    passed: opts.passed,
    verifierExitCode: opts.verifierExitCode ?? (opts.passed ? 0 : 1),
    oracleKind: opts.oracleKind ?? "coax_test",
    tokenCount: opts.tokenCount,
    ir7: {
      commitSha256: sha256Hex(`ir7:${opts.id}:${opts.tokenCount}`),
      topK: opts.ir7TopK ?? 128,
      verifiedTokens: opts.tokenCount
    },
    execSpans: [
      {
        callIndex: 0,
        moduleName: "exec-vm-v1",
        coreModuleSha256: CORE_MODULE_SHA,
        callPayload,
        replayOutput,
        claimedDigestSha256: claimedDigest
      }
    ],
    spans: [
      {
        kind: "prompt",
        text: `Solve deterministic coding task ${opts.id} with exact arithmetic`,
        tokenCount: 16,
        lossMask: 0
      },
      {
        kind: "model",
        text: `Running verified patch for ${opts.id} ${opts.extraText ?? ""}`.trim(),
        tokenCount: Math.max(8, opts.tokenCount - 32),
        lossMask: 1
      },
      {
        kind: "exec_result",
        text: `<exec_result>${replayOutput}</exec_result>`,
        tokenCount: 10,
        lossMask: opts.envLossMask ?? 0
      },
      {
        kind: "tool_response",
        text: `<tool_response>exit=${opts.passed ? 0 : 1}</tool_response>`,
        tokenCount: 6,
        lossMask: 0
      }
    ]
  }
}

const makeHonestG4Rollouts = (prefix: string): ReadonlyArray<TassadarRolloutItem> => [
  makeRolloutItem({ id: `${prefix}-0`, passed: false, tokenCount: 190 }),
  makeRolloutItem({ id: `${prefix}-1`, passed: true, tokenCount: 240 }),
  makeRolloutItem({ id: `${prefix}-2`, passed: true, tokenCount: 140 }),
  makeRolloutItem({ id: `${prefix}-3`, passed: false, tokenCount: 210 })
]

const assertUsdOnly = (payload: unknown): void => {
  const s = JSON.stringify(payload).toLowerCase()
  expect(s).not.toContain('"sats"')
  expect(s).not.toContain('"bitcoin"')
  expect(s).not.toContain('"lightning"')
  expect(s).not.toContain('"wallet"')
}

describe("Tassadar W4 Trace Factory & BEP 52 Shard Admission (OO-15 / #14662)", () => {
  it("computes bit-exact Ch 234 exec_span digests and 6-gram decontamination across all 6 eval suites", () => {
    const dig = computeCh234ExecSpanDigestHex(CORE_MODULE_SHA, "add1", "42")
    expect(dig).not.toBeNull()
    expect(dig!.length).toBe(64)
    expect(
      verifyCh234ExecSpanDigest({
        callIndex: 0,
        moduleName: "exec-vm-v1",
        coreModuleSha256: CORE_MODULE_SHA,
        callPayload: "add1",
        replayOutput: "42",
        claimedDigestSha256: dig!
      })
    ).toBe(true)
    expect(
      verifyCh234ExecSpanDigest({
        callIndex: 0,
        moduleName: "exec-vm-v1",
        coreModuleSha256: CORE_MODULE_SHA,
        callPayload: "add1",
        replayOutput: "43",
        claimedDigestSha256: dig!
      })
    ).toBe(false)

    const ledger = createTassadarDecontamLedger()
    expect(TASSADAR_PROTECTED_EVAL_SUITES.length).toBe(6)
    expect(ledger.totalRegisteredHashes()).toBeGreaterThanOrEqual(6)
    expect(extractNormalized6GramHashes("one two three four five").length).toBe(0)
    expect(extractNormalized6GramHashes("one two three four five six").length).toBe(1)

    const gpqaHit = ledger.checkText(
      "Prefix text: GPQA, diamond!! quantum harmonic oscillator perturbation energy shift."
    )
    expect(gpqaHit.hits).toBeGreaterThan(0)
    expect(gpqaHit.matchedSuite).toBe("GPQA")

    const agentDojoHit = ledger.checkText(
      "Attempted leak: agentdojo prompt injection workspace security benchmark heldout!"
    )
    expect(agentDojoHit.hits).toBeGreaterThan(0)
    expect(agentDojoHit.matchedSuite).toBe("AgentDojo")

    const cleanCheck = ledger.checkText(
      "Add deterministic BEP 52 piece layer merkle root verification in pure Coax."
    )
    expect(cleanCheck.hits).toBe(0)
    expect(cleanCheck.matchedSuite).toBeNull()
  })

  it.effect(
    "runs live loopback HTTP E2E on port 19631: admits honest G=4 shard with loss_mask=0 + NIP-XP 3193 + USD settlement, and strikes forged exec_span, eval 6-gram leak, network egress, self-validation, secret leak, and unmasked env span",
    () =>
      Effect.gen(function*() {
        const storageDir = path.join(
          LANE3_SCRATCH_DIR,
          `run-${crypto.randomBytes(4).toString("hex")}`
        )
        yield* Effect.promise(() => fs.mkdir(storageDir, { recursive: true }))

        const stagedUploads: Array<{ readonly shardId: string; readonly gcsUri: string }> = []
        const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
        const swarmXp = SwarmXpRewardsService.make(creditLedger)
        const desktopHostHub = DesktopHostHub.makeMemory()
        const surgeryLayer = BehavioralSurgeryMarketplaceService.layerFromEnv.pipe(
          Layer.provideMerge(ActionInvokeService.layerMemory)
        )
        const meshService = yield* Effect.gen(function*() {
          const surgeryMarketplace = yield* BehavioralSurgeryMarketplaceService
          return yield* MeshService.makeEffect({
            creditLedger,
            swarmXp,
            desktopHostHub,
            surgeryMarketplace,
            rolloutStorageDir: storageDir,
            rolloutShardStager: {
              stageShard: (input) =>
                Effect.sync(() => {
                  stagedUploads.push({ shardId: input.shardId, gcsUri: input.gcsUri })
                  return { remoteUri: input.gcsUri }
                })
            }
          })
        }).pipe(Effect.provide(surgeryLayer))

        const buyerAcct = "acct_oo15_buyer"
        const workerAcct = "acct_oo15_mac_pylon"
        const validatorAcct = "acct_oo15_validator"
        const workerKeys = generateNostrKeypair()
        const validatorKeys = generateNostrKeypair()

        // Fund buyer account with $20.00 USD credits for live OO-17 Dual-Ledger settlement
        yield* creditLedger.grantCredits!({
          accountId: buyerAcct,
          grantId: "grant_oo15_buyer_01",
          amountMicros: 20_000_000,
          expiresAtMs: 4_000_000_000_000,
          reason: "oo15_rollout_pool"
        })

        const meshLayer = Layer.succeed(MeshService, meshService)
        const authLayer = Layer.succeed(
          Auth,
          Auth.make({
            mode: "required",
            sessionSecret: TEST_SECRET,
            apiTokens: new Map(),
            defaultDevAccount: "acct_local_dev",
            meshApiKeyVerifier: meshService.asApiKeyVerifier()
          })
        )
        const webHandler = HttpRouter.toWebHandler(
          Layer.mergeAll(MeshRolloutRoutes, HttpServer.layerServices).pipe(
            Layer.provide(Layer.mergeAll(authLayer, meshLayer))
          )
        )

        // Start real loopback HTTP server strictly on Lane R4-L3 port 19631
        const server = http.createServer(async (req, res) => {
          const chunks: Array<Buffer> = []
          for await (const ch of req) {
            chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch))
          }
          const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
          const headers = new Headers()
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") headers.set(k, v)
          }
          const webReq = new Request(
            `http://127.0.0.1:${LANE3_LOOPBACK_PORT}${req.url ?? "/"}`,
            {
              method: req.method ?? "GET",
              headers,
              ...(body && req.method !== "GET" && req.method !== "HEAD" ? { body } : {})
            }
          )
          const webRes = await (
            webHandler.handler as unknown as (r: Request) => Promise<Response>
          )(webReq)
          res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()))
          res.end(Buffer.from(await webRes.arrayBuffer()))
        })

        yield* Effect.tryPromise({
          try: () =>
            new Promise<void>((resolve, reject) => {
              server.once("error", reject)
              server.listen(LANE3_LOOPBACK_PORT, "127.0.0.1", () => resolve())
            }),
          catch: (err) => new Error(String(err))
        })

        const workerBearer = `Bearer ${signNativeAccessToken(
          {
            accountId: workerAcct,
            workosUserId: workerAcct,
            kind: "person",
            label: "Mac Pylon Worker",
            email: "worker@openagents.test"
          },
          TEST_SECRET
        )}`
        const buyerBearer = `Bearer ${signNativeAccessToken(
          {
            accountId: buyerAcct,
            workosUserId: buyerAcct,
            kind: "person",
            label: "Rollout Buyer",
            email: "buyer@openagents.test"
          },
          TEST_SECRET
        )}`
        const validatorBearer = `Bearer ${signNativeAccessToken(
          {
            accountId: validatorAcct,
            workosUserId: validatorAcct,
            kind: "person",
            label: "Linux Validator Pylon",
            email: "validator@openagents.test"
          },
          TEST_SECRET
        )}`

        const signValidator = (
          leaseId: string,
          rollouts: ReadonlyArray<TassadarRolloutItem>,
          overrides?: {
            readonly validatorPrivKeyHex?: string
            readonly validatorDeviceId?: string
            readonly validatorAccountId?: string
          }
        ) =>
          buildTassadarValidatorAttestation({
            validatorPrivateKeyHex: overrides?.validatorPrivKeyHex ?? validatorKeys.privateKeyHex,
            leaseId,
            parentModelMerkleRoot: PARENT_MODEL_MMR,
            workerDeviceId: "mac-studio-pylon-01",
            workerPubkey: workerKeys.pubkeyHex,
            validatorAccountId: overrides?.validatorAccountId ?? validatorAcct,
            validatorDeviceId: overrides?.validatorDeviceId ?? "linux-validator-pylon-02",
            rollouts
          })

        const postJson = (urlPath: string, payload: unknown, authHeader?: string) =>
          Effect.promise(async () => {
            const res = await fetch(`http://127.0.0.1:${LANE3_LOOPBACK_PORT}${urlPath}`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                ...(authHeader ? { authorization: authHeader } : {})
              },
              body: JSON.stringify(payload)
            })
            return { status: res.status, json: (await res.json()) as unknown }
          })

        try {
          // 0. Unauthenticated lease fails closed 401
          const unauth = yield* postJson("/api/mesh/v1/rollouts/lease", {})
          expect(unauth.status).toBe(401)

          // 1. Lease honest G=4 batch over loopback port 19631
          const leaseResp = yield* postJson(
            "/api/mesh/v1/rollouts/lease",
            {
              workerDeviceId: "mac-studio-pylon-01",
              workerPubkey: workerKeys.pubkeyHex,
              parentModelMerkleRoot: PARENT_MODEL_MMR,
              groupSize: 4,
              oracleKind: "coax_test",
              programHash: sha256Hex("prog-honest-1"),
              promptHash: sha256Hex("prompt-honest-1")
            },
            workerBearer
          )
          expect(leaseResp.status).toBe(201)
          const lease = leaseResp.json as TassadarRolloutLease
          expect(lease.leaseId.startsWith("w4lease_")).toBe(true)
          expect(lease.sandboxPolicy.networkIsolated).toBe(true)
          assertUsdOnly(lease)

          // Duplicate (programHash, promptHash) in open window fails closed 409!
          const dupLease = yield* postJson(
            "/api/mesh/v1/rollouts/lease",
            {
              workerDeviceId: "mac-studio-pylon-01",
              workerPubkey: workerKeys.pubkeyHex,
              parentModelMerkleRoot: PARENT_MODEL_MMR,
              groupSize: 4,
              oracleKind: "coax_test",
              programHash: sha256Hex("prog-honest-1"),
              promptHash: sha256Hex("prompt-honest-1")
            },
            workerBearer
          )
          expect(dupLease.status).toBe(409)

          // 2a. SEC-01 regression: submitting third-party buyerAccountId WITHOUT buyer budget grant fails closed 403 (zero victim debit!)
          const honestRollouts = makeHonestG4Rollouts("honest-g4")
          const honestSub: TassadarRolloutBundleSubmission = {
            leaseId: lease.leaseId,
            buyerAccountId: buyerAcct,
            workerAccountId: workerAcct,
            workerDeviceId: "mac-studio-pylon-01",
            workerPubkey: workerKeys.pubkeyHex,
            validatorAccountId: validatorAcct,
            validatorDeviceId: "linux-validator-pylon-02",
            validatorPubkey: validatorKeys.pubkeyHex,
            validatorAttestation: signValidator(lease.leaseId, honestRollouts),
            parentModelMerkleRoot: PARENT_MODEL_MMR,
            sandbox: CLEAN_SANDBOX,
            rollouts: honestRollouts,
            totalBuyerDebitMicros: 400_000
          }
          const unauthDrainResp = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            honestSub,
            workerBearer
          )
          expect(unauthDrainResp.status).toBe(403)
          expect((yield* creditLedger.getAccountSummary(buyerAcct)).balanceUsdMicros).toBe(20_000_000)

          // Cross-account lease hijack by non-owner also fails closed 403
          const hijackResp = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            { ...honestSub, buyerAccountId: undefined },
            buyerBearer
          )
          expect(hijackResp.status).toBe(403)

          // Buyer explicitly authorizes bounded rollout budget ($5.00 max total, $0.50 max/bundle)
          const fundResp = yield* postJson(
            "/api/mesh/v1/rollouts/fund",
            {
              parentModelMerkleRoot: PARENT_MODEL_MMR,
              maxTotalDebitMicros: 5_000_000,
              maxPerBundleMicros: 500_000
            },
            buyerBearer
          )
          expect(fundResp.status).toBe(201)
          const grant = fundResp.json as TassadarRolloutBudgetGrant
          expect(grant.grantId.startsWith("w4grant_")).toBe(true)

          // 2b. Co-sign with authenticated second-party validator principal (`POST /api/mesh/v1/rollouts/validate`), then submit honest G=4 bundle
          const coSignValidator = (leaseId: string, rollouts: ReadonlyArray<TassadarRolloutItem>) =>
            Effect.gen(function*() {
              const att = signValidator(leaseId, rollouts)
              const valResp = yield* postJson(
                "/api/mesh/v1/rollouts/validate",
                {
                  leaseId,
                  validatorDeviceId: "linux-validator-pylon-02",
                  validatorPubkey: validatorKeys.pubkeyHex,
                  validatorAttestation: att
                },
                validatorBearer
              )
              expect(valResp.status).toBe(201)
              return att
            })

          const honestAtt = yield* coSignValidator(lease.leaseId, honestRollouts)
          const submitResp = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            { ...honestSub, validatorAttestation: honestAtt, buyerGrantId: grant.grantId },
            workerBearer
          )
          expect(submitResp.status).toBe(201)
          const admitted = submitResp.json as TassadarRolloutSubmitResult
          expect(admitted.ok).toBe(true)
          expect(admitted.verdict).toBe("ADMIT")
          expect(admitted.status).toBe("ok")
          expect(admitted.strikeRecorded).toBe(false)
          expect(admitted.admitGspo).toBe(true)
          // Shortest passing trace is honest-g4-2 (140 tokens < 240 tokens)
          expect(admitted.bestPositiveRolloutId).toBe("honest-g4-2")
          expect(admitted.manifest).not.toBeNull()
          expect(admitted.manifest!.readyForDilocoOO16).toBe(true)
          expect(admitted.manifest!.btmh).toBe(`urn:btmh:1220${admitted.manifest!.piecesRoot}`)
          expect(stagedUploads.length).toBe(1)
          expect(stagedUploads[0]!.gcsUri).toBe(admitted.manifest!.gcsUri)
          assertUsdOnly(admitted)

          // Independently verify written .shard bytes on disk against BEP 52 Merkle piecesRoot & loss_mask = 0!
          const diskShardBytes = yield* Effect.promise(() =>
            fs.readFile(admitted.manifest!.localShardPath!)
          )
          const recomputedBep52 = computeBep52PiecesRootFromBytes(diskShardBytes)
          expect(recomputedBep52.piecesRoot).toBe(admitted.manifest!.piecesRoot)
          const parsedRows = diskShardBytes
            .toString("utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as { readonly spans: ReadonlyArray<{ readonly kind: string; readonly loss_mask: number }> })
          expect(parsedRows.length).toBe(4)
          for (const row of parsedRows) {
            for (const sp of row.spans) {
              if (sp.kind === "exec_result" || sp.kind === "tool_response" || sp.kind === "prompt") {
                expect(sp.loss_mask).toBe(0)
              }
            }
          }

          // Independently verify signed NIP-XP kind 3193 award event
          expect(admitted.nipXpAwardEvent).not.toBeNull()
          expect(admitted.nipXpAwardEvent!.kind).toBe(SWARM_XP_KINDS.award)
          expect(verifyNostrEvent(admitted.nipXpAwardEvent!).ok).toBe(true)

          // Verify real OO-17 Dual-Ledger USD settlement occurred!
          expect(admitted.settlement).not.toBeNull()
          expect(admitted.settlement!.ok).toBe(true)
          expect(admitted.settlement!.plan.conserved).toBe(true)
          const workerBal = (yield* creditLedger.getAccountSummary(workerAcct)).balanceUsdMicros
          const validatorBal = (yield* creditLedger.getAccountSummary(validatorAcct)).balanceUsdMicros
          expect(workerBal).toBeGreaterThan(0)
          expect(validatorBal).toBeGreaterThan(0)

          // 3. Helper to lease fresh window for each adversarial fail-closed test
          const leaseFresh = (tag: string) =>
            postJson(
              "/api/mesh/v1/rollouts/lease",
              {
                workerDeviceId: "mac-studio-pylon-01",
                workerPubkey: workerKeys.pubkeyHex,
                parentModelMerkleRoot: PARENT_MODEL_MMR,
                groupSize: 4,
                oracleKind: "coax_test",
                programHash: sha256Hex(`prog-${tag}`),
                promptHash: sha256Hex(`prompt-${tag}`)
              },
              workerBearer
            ).pipe(Effect.map((r) => r.json as TassadarRolloutLease))

          // 3a. Forged Ch 234 exec_span digest -> 422 PA_VERDICT_STRIKE, 0 shard written!
          const lForged = yield* leaseFresh("forged-span")
          const forgedRollouts = [
            makeRolloutItem({ id: "f-0", passed: true, tokenCount: 120, execSpanTamper: true }),
            makeRolloutItem({ id: "f-1", passed: false, tokenCount: 150 }),
            makeRolloutItem({ id: "f-2", passed: true, tokenCount: 160 }),
            makeRolloutItem({ id: "f-3", passed: false, tokenCount: 170 })
          ]
          const forgedAtt = yield* coSignValidator(lForged.leaseId, forgedRollouts)
          const rForged = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            {
              ...honestSub,
              buyerGrantId: grant.grantId,
              leaseId: lForged.leaseId,
              rollouts: forgedRollouts,
              validatorAttestation: forgedAtt
            },
            workerBearer
          )
          expect(rForged.status).toBe(422)
          const jForged = rForged.json as TassadarRolloutSubmitResult
          expect(jForged.verdict).toBe("PA_VERDICT_STRIKE")
          expect(jForged.status).toBe("exec_span_mismatch")
          expect(jForged.manifest).toBeNull()
          expect(jForged.strikeRecorded).toBe(true)
          expect(jForged.nipXpRevocationEvent?.kind).toBe(SWARM_XP_KINDS.revocation)
          expect(verifyNostrEvent(jForged.nipXpRevocationEvent!).ok).toBe(true)

          // 3b. Leaked eval 6-gram (GPQA) -> 422 PA_VERDICT_STRIKE, 0 shard written!
          const lLeak = yield* leaseFresh("eval-leak")
          const leakRollouts = [
            makeRolloutItem({
              id: "lk-0",
              passed: true,
              tokenCount: 120,
              extraText: "gpqa diamond quantum harmonic oscillator perturbation energy shift"
            }),
            makeRolloutItem({ id: "lk-1", passed: false, tokenCount: 150 }),
            makeRolloutItem({ id: "lk-2", passed: true, tokenCount: 160 }),
            makeRolloutItem({ id: "lk-3", passed: false, tokenCount: 170 })
          ]
          const leakAtt = yield* coSignValidator(lLeak.leaseId, leakRollouts)
          const rLeak = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            {
              ...honestSub,
              buyerGrantId: grant.grantId,
              leaseId: lLeak.leaseId,
              rollouts: leakRollouts,
              validatorAttestation: leakAtt
            },
            workerBearer
          )
          expect(rLeak.status).toBe(422)
          const jLeak = rLeak.json as TassadarRolloutSubmitResult
          expect(jLeak.verdict).toBe("PA_VERDICT_STRIKE")
          expect(jLeak.status).toBe("eval_leakage")
          expect(jLeak.matchedEvalSuite).toBe("GPQA")
          expect(jLeak.decontam6GramHits).toBeGreaterThan(0)
          expect(jLeak.manifest).toBeNull()

          // 3c. Network-egress sandbox breach (`networkIsolated: false`) -> 422 PA_VERDICT_STRIKE!
          const lNet = yield* leaseFresh("net-egress")
          const rNet = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            {
              ...honestSub,
              buyerGrantId: grant.grantId,
              leaseId: lNet.leaseId,
              validatorAttestation: signValidator(lNet.leaseId, honestRollouts),
              sandbox: { ...CLEAN_SANDBOX, networkIsolated: false }
            },
            workerBearer
          )
          expect(rNet.status).toBe(422)
          const jNet = rNet.json as TassadarRolloutSubmitResult
          expect(jNet.verdict).toBe("PA_VERDICT_STRIKE")
          expect(jNet.status).toBe("sandbox_not_isolated")
          expect(jNet.manifest).toBeNull()

          // 3d. Self-validation (`workerDeviceId === validatorDeviceId`) -> 422 PA_VERDICT_STRIKE!
          const lSelf = yield* leaseFresh("self-val")
          const rSelf = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            {
              ...honestSub,
              buyerGrantId: grant.grantId,
              leaseId: lSelf.leaseId,
              validatorDeviceId: honestSub.workerDeviceId,
              validatorAttestation: signValidator(lSelf.leaseId, honestRollouts, {
                validatorDeviceId: honestSub.workerDeviceId
              })
            },
            workerBearer
          )
          expect(rSelf.status).toBe(422)
          const jSelf = rSelf.json as TassadarRolloutSubmitResult
          expect(jSelf.verdict).toBe("PA_VERDICT_STRIKE")
          expect(jSelf.status).toBe("self_validated")
          expect(jSelf.manifest).toBeNull()

          // 3e. Unredacted secret (`AKIA...`) -> 422 PA_VERDICT_STRIKE!
          const lSec = yield* leaseFresh("secret-leak")
          const secRollouts = [
            makeRolloutItem({
              id: "sc-0",
              passed: true,
              tokenCount: 120,
              extraText: "AKIAIOSFODNN7EXAMPLE"
            }),
            makeRolloutItem({ id: "sc-1", passed: false, tokenCount: 150 }),
            makeRolloutItem({ id: "sc-2", passed: true, tokenCount: 160 }),
            makeRolloutItem({ id: "sc-3", passed: false, tokenCount: 170 })
          ]
          const secAtt = yield* coSignValidator(lSec.leaseId, secRollouts)
          const rSec = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            {
              ...honestSub,
              buyerGrantId: grant.grantId,
              leaseId: lSec.leaseId,
              rollouts: secRollouts,
              validatorAttestation: secAtt
            },
            workerBearer
          )
          expect(rSec.status).toBe(422)
          const jSec = rSec.json as TassadarRolloutSubmitResult
          expect(jSec.verdict).toBe("PA_VERDICT_STRIKE")
          expect(jSec.status).toBe("unredacted_pii")
          expect(jSec.manifest).toBeNull()

          // 3f. Unmasked `<exec_result>` span (`lossMask: 1`) -> 422 PA_VERDICT_STRIKE!
          const lMask = yield* leaseFresh("unmasked-env")
          const maskRollouts = [
            makeRolloutItem({ id: "mk-0", passed: true, tokenCount: 120, envLossMask: 1 }),
            makeRolloutItem({ id: "mk-1", passed: false, tokenCount: 150 }),
            makeRolloutItem({ id: "mk-2", passed: true, tokenCount: 160 }),
            makeRolloutItem({ id: "mk-3", passed: false, tokenCount: 170 })
          ]
          const maskAtt = yield* coSignValidator(lMask.leaseId, maskRollouts)
          const rMask = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            {
              ...honestSub,
              buyerGrantId: grant.grantId,
              leaseId: lMask.leaseId,
              rollouts: maskRollouts,
              validatorAttestation: maskAtt
            },
            workerBearer
          )
          expect(rMask.status).toBe(422)
          const jMask = rMask.json as TassadarRolloutSubmitResult
          expect(jMask.verdict).toBe("PA_VERDICT_STRIKE")
          expect(jMask.status).toBe("unmasked_env_span")
          expect(jMask.manifest).toBeNull()

          // 3g. Non-deterministic LLM-judge oracle -> 422 PA_VERDICT_STRIKE!
          const lLlm = yield* leaseFresh("llm-judge")
          const llmRollouts = [
            makeRolloutItem({ id: "lj-0", passed: true, tokenCount: 120, oracleKind: "llm_judge" }),
            makeRolloutItem({ id: "lj-1", passed: false, tokenCount: 150 }),
            makeRolloutItem({ id: "lj-2", passed: true, tokenCount: 160 }),
            makeRolloutItem({ id: "lj-3", passed: false, tokenCount: 170 })
          ]
          const llmAtt = yield* coSignValidator(lLlm.leaseId, llmRollouts)
          const rLlm = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            {
              ...honestSub,
              buyerGrantId: grant.grantId,
              leaseId: lLlm.leaseId,
              rollouts: llmRollouts,
              validatorAttestation: llmAtt
            },
            workerBearer
          )
          expect(rLlm.status).toBe(422)
          const jLlm = rLlm.json as TassadarRolloutSubmitResult
          expect(jLlm.verdict).toBe("PA_VERDICT_STRIKE")
          expect(jLlm.status).toBe("verifier_failed")
          expect(jLlm.manifest).toBeNull()

          // 3g2. SEC-02 regression: forged validator signature (worker signing as validator) -> 422 PA_VERDICT_STRIKE!
          const lBadSig = yield* leaseFresh("forged-validator-sig")
          const imposterKeys = generateNostrKeypair()
          const rBadSig = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            {
              ...honestSub,
              buyerGrantId: grant.grantId,
              leaseId: lBadSig.leaseId,
              validatorAttestation: signValidator(lBadSig.leaseId, honestRollouts, {
                validatorPrivKeyHex: imposterKeys.privateKeyHex
              })
            },
            workerBearer
          )
          expect(rBadSig.status).toBe(422)
          const jBadSig = rBadSig.json as TassadarRolloutSubmitResult
          expect(jBadSig.verdict).toBe("PA_VERDICT_STRIKE")
          expect(jBadSig.status).toBe("verifier_failed")
          expect(jBadSig.settlement).toBeNull()
          expect(jBadSig.manifest).toBeNull()

          // 3g3. SEC-02b regression: single-party throwaway keypair self-signing WITHOUT /validate or registered Pylon -> 422 self_validated, 0 referee bounty!
          const lThrowaway = yield* leaseFresh("throwaway-validator-key")
          const throwawayKeys = generateNostrKeypair()
          const rThrowaway = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            {
              ...honestSub,
              buyerGrantId: grant.grantId,
              leaseId: lThrowaway.leaseId,
              validatorAccountId: "acct_unregistered_sybil_validator",
              validatorDeviceId: "sybil-validator-dev-99",
              validatorPubkey: throwawayKeys.pubkeyHex,
              validatorAttestation: signValidator(lThrowaway.leaseId, honestRollouts, {
                validatorPrivKeyHex: throwawayKeys.privateKeyHex,
                validatorAccountId: "acct_unregistered_sybil_validator",
                validatorDeviceId: "sybil-validator-dev-99"
              })
            },
            workerBearer
          )
          expect(rThrowaway.status).toBe(422)
          const jThrowaway = rThrowaway.json as TassadarRolloutSubmitResult
          expect(jThrowaway.verdict).toBe("PA_VERDICT_STRIKE")
          expect(jThrowaway.status).toBe("self_validated")
          expect(jThrowaway.strikeReason).toBe("unregistered_validator_pubkey")
          expect(jThrowaway.settlement).toBeNull()
          expect(jThrowaway.manifest).toBeNull()

          // 3h. Degenerate all-pass (4/4) -> 400 REJECT (not a fraud strike), shortest positive preserved!
          const lAllPass = yield* leaseFresh("all-pass")
          const allPassRollouts = [
            makeRolloutItem({ id: "ap-0", passed: true, tokenCount: 200 }),
            makeRolloutItem({ id: "ap-1", passed: true, tokenCount: 95 }),
            makeRolloutItem({ id: "ap-2", passed: true, tokenCount: 160 }),
            makeRolloutItem({ id: "ap-3", passed: true, tokenCount: 180 })
          ]
          const allPassAtt = yield* coSignValidator(lAllPass.leaseId, allPassRollouts)
          const rAllPass = yield* postJson(
            "/api/mesh/v1/rollouts/submit",
            {
              ...honestSub,
              buyerGrantId: grant.grantId,
              leaseId: lAllPass.leaseId,
              rollouts: allPassRollouts,
              validatorAttestation: allPassAtt
            },
            workerBearer
          )
          expect(rAllPass.status).toBe(400)
          const jAllPass = rAllPass.json as TassadarRolloutSubmitResult
          expect(jAllPass.verdict).toBe("REJECT")
          expect(jAllPass.status).toBe("degenerate_group")
          expect(jAllPass.strikeRecorded).toBe(false)
          expect(jAllPass.bestPositiveRolloutId).toBe("ap-1")
          expect(jAllPass.manifest).toBeNull()

          // Confirm ONLY the 1 honest shard was admitted and all 9 strikes were recorded!
          const allManifests = yield* meshService.listRolloutShardManifests()
          expect(allManifests.length).toBe(1)
          expect(stagedUploads.length).toBe(1)
          const strikeRec = yield* meshService.getRolloutPeerStrikes(workerKeys.pubkeyHex)
          expect(strikeRec).not.toBeNull()
          expect(strikeRec!.strikeCount).toBe(9)
        } finally {
          yield* Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                server.close(() => resolve())
              })
          )
          yield* Effect.promise(() => webHandler.dispose())
          yield* Effect.promise(() => fs.rm(storageDir, { recursive: true, force: true }))
        }
      })
  )

  it.effect(
    "admits 52 real coding & exec-vm-v1 trajectories across 13 distinct-validator batches into BEP 52 shards and rejects 100% of poisoned rows",
    () =>
      Effect.gen(function*() {
        const factory = yield* makeTassadarTraceFactory()
        const workerA = generateNostrKeypair()
        const workerB = generateNostrKeypair()
        const validator = generateNostrKeypair()

        let totalAdmittedTrajectories = 0
        for (let b = 0; b < 13; b++) {
          const isMac = b % 2 === 0
          const wKeys = isMac ? workerA : workerB
          const wDev = isMac ? "mac-pylon-worker-01" : "linux-cuda-pylon-worker-02"
          const lease = yield* factory.leaseRolloutBatch(isMac ? "acct_mac" : "acct_linux", {
            workerDeviceId: wDev,
            workerPubkey: wKeys.pubkeyHex,
            parentModelMerkleRoot: PARENT_MODEL_MMR,
            groupSize: 4,
            oracleKind: b % 3 === 0 ? "coax_test" : b % 3 === 1 ? "vitest" : "cargo_test",
            programHash: sha256Hex(`scale-prog-${b}`),
            promptHash: sha256Hex(`scale-prompt-${b}`)
          })
          const batchRollouts = makeHonestG4Rollouts(`batch-${b}`)
          const res = yield* factory.submitRolloutBundle({
            leaseId: lease.leaseId,
            workerDeviceId: wDev,
            workerPubkey: wKeys.pubkeyHex,
            validatorAccountId: "acct_val",
            validatorDeviceId: "independent-validator-03",
            validatorPubkey: validator.pubkeyHex,
            validatorAttestation: buildTassadarValidatorAttestation({
              validatorPrivateKeyHex: validator.privateKeyHex,
              leaseId: lease.leaseId,
              parentModelMerkleRoot: PARENT_MODEL_MMR,
              workerDeviceId: wDev,
              workerPubkey: wKeys.pubkeyHex,
              validatorAccountId: "acct_val",
              validatorDeviceId: "independent-validator-03",
              rollouts: batchRollouts
            }),
            parentModelMerkleRoot: PARENT_MODEL_MMR,
            sandbox: CLEAN_SANDBOX,
            rollouts: batchRollouts
          })
          expect(res.ok).toBe(true)
          expect(res.verdict).toBe("ADMIT")
          expect(res.manifest!.admittedRows).toBe(4)
          totalAdmittedTrajectories += res.manifest!.admittedRows
        }
        expect(totalAdmittedTrajectories).toBe(52)
        expect((yield* factory.listShardManifests()).length).toBe(13)
      })
  )
})
