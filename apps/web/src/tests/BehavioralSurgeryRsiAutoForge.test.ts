// @vitest-environment happy-dom
/**
 * End-to-End Verification Suite for RSI Phase R10 (`#14597` + `#14548`):
 * Open `behavioral-surgery-v1` Marketplace + `L-F_sovereign_lora` Auto-Forge + Inline Gate 1–7 Scorecard UI.
 *
 * Exercises:
 * 1. Real BIP-340 Schnorr-signed Nostr events (`NIP-MKT` `3192`/`30192` -> `NIP-PYLON` `30200`/`3201` +
 *    `NIP-CJ` `25920`/`26920` -> Checker `NIP-EVAL` `3189` -> conditional settlement -> `NIP-EXT` `3184`/`30184` +
 *    PirateFace BEP 52 `btmh` + `btih`) AND `NIP-EXT` `3185` revocation refusal + Action Bus `openagents.surgery.*`.
 * 2. Contaminated expert/router module adapter (`ffn_gate_exps.experts` / `router`) -> blocked by
 *    `biAdmitSurgicalTarget` / `admitSurgicalAdapter`, settles `0` (`refunded_zero_settled`), rolled back!
 * 3. Gate 6 `WordLoopWatch > 0` or `KL` spike adapter -> rejected by Checker `3189`, settles `0`, rolled back!
 * 4. Clean attention-only surgical adapter dispatched automatically by `RsiAutonomousShiftRunner` on
 *    `L-F_sovereign_lora` escalation (`devPlateauStreak >= 3`, `< 85%` conservation) -> passes Gates 1–6 +
 *    blind `Confirm` Gate 7 (`evaluateRsiConfirmGate`) -> releases conditional settlement -> publishes
 *    `NIP-EXT` `3184` + BEP 52 locator -> promotes Champion -> emits USD-only `_card: "rsi_promotion"`
 *    with Gate 1–7 `SurgeryScorecardDisplaySummary` into `SessionEventStore` -> verified in `HtmlPlay`!
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import {
  OPENAGENTS_SURGERY_ACTION_NAMES,
  SURGERY_GET_JOB_ACTION,
  SURGERY_LIST_CATALOG_ACTION,
  SURGERY_REVOKE_ADAPTER_ACTION
} from "@openagentsinc/shared/action-catalog.ts"
import {
  BEHAVIORAL_SURGERY_CONTRACT,
  SURGERY_DEFAULT_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST
} from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  generateNostrKeypair,
  verifyNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { extractMessageRsiCards } from "@openagentsinc/ui/ai"
import {
  RsiChatInfoSection,
  RsiPromotionReceiptCard
} from "@openagentsinc/ui/rsi"
import { deriveConversationRsiLoopSnapshot } from "../client/components/rsiSidebarBridge.ts"
import {
  type ActionCallerContext,
  ActionInvokeService
} from "../server/ActionInvokeService.ts"
import { Auth } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import {
  BehavioralSurgeryMarketplaceService,
  buildDefaultCleanAttentionModules,
  NOSTR_KIND_CJ_EXECUTION_CLAIM,
  NOSTR_KIND_CJ_EXECUTION_RESULT,
  NOSTR_KIND_EVAL_PUBLICATION,
  NOSTR_KIND_EXT_LISTING,
  NOSTR_KIND_EXT_RELEASE,
  NOSTR_KIND_EXT_REVOCATION,
  NOSTR_KIND_MKT_OFFERING_HEAD,
  NOSTR_KIND_MKT_ORDER,
  NOSTR_KIND_PYLON_BEACON,
  NOSTR_KIND_PYLON_RECEIPT
} from "../server/BehavioralSurgeryMarketplaceService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../server/DogfoodSystemsService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { RsiAutonomousShiftRunner } from "../server/RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../server/RsiLoopService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import {
  loadConversationSnapshot,
  SessionEventStore
} from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../server/WorkspaceWebsiteService.ts"

const FORBIDDEN_CRYPTO_UI_TERMS = /\b(sats|satoshis|bitcoin|lightning|lnurl|bolt11|wallet|msat)\b/i

const aliceCaller: ActionCallerContext = {
  accountId: "acct_alice",
  kind: "person",
  label: "Alice",
  email: "alice@openagents.com",
  sessionId: "ses_alice_r10",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

const makeR10AutoForgeHarness = async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-r10-e2e-"))
  const workspaceDir = path.join(tmpDir, "target-repo")
  const oracleDir = path.join(tmpDir, "sealed-oracle")
  const surgeryStagingDir = path.join(tmpDir, "surgery-staging")
  fs.mkdirSync(workspaceDir, { recursive: true })
  fs.mkdirSync(oracleDir, { recursive: true })

  const sqlitePath = path.join(tmpDir, "substrate.sqlite")
  const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })

  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  if (creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: "acct_alice",
        grantId: "grant_init_r10",
        amountMicros: 30_000_000, // $30.00
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "Initial Cloud USD Credits"
      })
    )
  }

  const actionInvoke = ActionInvokeService.makeMemory({ persistence })
  const governance = WorkloadGovernanceService.makeMemory({ actionInvoke, persistence })
  const substrate = AutonomousSubstrateService.makeMemory({
    actionInvoke,
    creditLedger,
    persistence
  })
  WorkspaceDatabaseService.makeMemory({
    actionInvoke,
    storageRoot: path.join(tmpDir, "dbs"),
    persistence
  })
  WorkspaceFunctionService.makeMemory({
    actionInvoke,
    workloadGovernance: governance,
    autonomousSubstrate: substrate,
    persistence
  })
  const machineSvc = WorkspaceMachineService.makeMemory({
    actionInvoke,
    storageRoot: path.join(tmpDir, "machines"),
    persistence
  })
  const websiteSvc = WorkspaceWebsiteService.makeMemory({
    actionInvoke,
    machineService: machineSvc,
    persistence
  })
  WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke, persistence })

  const auth = Auth.make({
    mode: "required",
    sessionSecret: "rsi-phase-r10-secret-key-0123456789abcdef",
    apiTokens: new Map(),
    defaultDevAccount: "acct_dev"
  })

  const storeLayer = Layer.mergeAll(SessionEventStore.layerMemory, TeamProjectStore.layerMemory)
  const wsStoreLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(storeLayer))
  const baseControl = SessionHub.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        wsStoreLayer,
        Layer.succeed(Auth, auth),
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(AutonomousSubstrateService, substrate),
        Layer.succeed(WorkspaceMachineService, machineSvc),
        Layer.succeed(WorkspaceWebsiteService, websiteSvc),
        Layer.succeed(CreditLedgerService, creditLedger),
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv
      )
    )
  )
  const interactionLayer = InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))
  const builtCtx = await Effect.runPromise(Effect.scoped(Layer.build(interactionLayer)))
  const interactionSvc = Context.get(builtCtx, InteractionService)
  const teamProjects = Context.get(builtCtx, TeamProjectStore)
  const sessionEvents = Context.get(builtCtx, SessionEventStore)

  const proj = await Effect.runPromise(
    teamProjects.upsertProject("acct_alice", {
      name: "Qwen4 Behavioral Surgery RSI",
      githubRepo: "acme/qwen4-surgery-rsi"
    })
  )
  const projectId = proj.id

  DogfoodSystemsService.makeMemory({
    actionInvoke,
    autonomousSubstrate: substrate,
    interactionService: interactionSvc,
    persistence
  })

  const synthLayer = RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))
  const synthCtx = await Effect.runPromise(Effect.scoped(Layer.build(synthLayer)))
  const benchmarkSynthesizer = Context.get(synthCtx, RsiBenchmarkSynthesizer)

  const surgeryLayer = BehavioralSurgeryMarketplaceService.makeLayer({
    stagingDir: surgeryStagingDir,
    actionInvoke
  }).pipe(Layer.provide(NodePersistenceLayer))
  const surgeryCtx = await Effect.runPromise(Effect.scoped(Layer.build(surgeryLayer)))
  const surgeryMarketplace = Context.get(surgeryCtx, BehavioralSurgeryMarketplaceService)

  const rsiLoopLayer = RsiLoopService.layerFromEnv.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
        Layer.succeed(CreditLedgerService, creditLedger)
      )
    )
  )
  const rsiCtx = await Effect.runPromise(Effect.scoped(Layer.build(rsiLoopLayer)))
  const rsiService = Context.get(rsiCtx, RsiLoopService)

  const shiftRunnerLayer = RsiAutonomousShiftRunner.makeLayer().pipe(
    Layer.provide(
      Layer.mergeAll(
        NodePersistenceLayer,
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(RsiLoopService, rsiService),
        Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
        Layer.succeed(BehavioralSurgeryMarketplaceService, surgeryMarketplace),
        Layer.succeed(CreditLedgerService, creditLedger),
        Layer.succeed(SessionEventStore, sessionEvents)
      )
    )
  )
  const shiftCtx = await Effect.runPromise(Effect.scoped(Layer.build(shiftRunnerLayer)))
  const shiftRunner = Context.get(shiftCtx, RsiAutonomousShiftRunner)

  const invoke = async (
    caller: ActionCallerContext,
    action: string,
    input: Readonly<Record<string, unknown>> = {}
  ): Promise<Readonly<Record<string, unknown>>> => {
    const env = await Effect.runPromise(
      actionInvoke.invoke({
        caller,
        request: {
          action,
          scope: "project",
          scope_id: projectId,
          input,
          options: { version: 1 }
        }
      })
    )
    return (env.result ?? {}) as Readonly<Record<string, unknown>>
  }

  return {
    tmpDir,
    workspaceDir,
    oracleDir,
    surgeryStagingDir,
    projectId,
    actionInvoke,
    sessionEvents,
    surgeryMarketplace,
    rsiService,
    shiftRunner,
    invoke,
    cleanup: () => {
      persistence.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }
}

const setupModelSurgeryScorerFixture = (workspaceDir: string, oracleDir: string) => {
  const cases: Array<{
    readonly caseId: string
    readonly category: string
    readonly baselinePass: boolean
    readonly forgedPass: boolean
    readonly prompt: string
  }> = []

  // 30 stratified cases: baseline stock model passes 25%, clean surgical LoRA passes 100% (>= 6 Confirm rescues, McNemar p <= 0.0156)
  for (let i = 0; i < 30; i += 1) {
    const category = i % 3 === 0 ? "tool_fidelity" : i % 3 === 1 ? "anti_sycophancy" : "reasoning"
    const baselinePass = i % 4 === 3
    const forgedPass = true
    cases.push({
      caseId: `surg_case_${String(i + 1).padStart(2, "0")}`,
      category,
      baselinePass,
      forgedPass,
      prompt: `Evaluate behavioral surgery case ${i + 1} (${category})`
    })
  }

  const oracleFile = path.join(oracleDir, "oracle-surgery-cases.json")
  fs.writeFileSync(oracleFile, JSON.stringify(cases, null, 2))

  const activeAdapterConfigPath = path.join(workspaceDir, "active-adapter.json")
  fs.writeFileSync(
    activeAdapterConfigPath,
    JSON.stringify({ mode: "stock_base", adapterProfile: null }, null, 2)
  )

  const scorerScriptPath = path.join(oracleDir, "score-surgery.mjs")
  fs.writeFileSync(
    scorerScriptPath,
    [
      'import fs from "node:fs";',
      'import path from "node:path";',
      `const oracle = JSON.parse(fs.readFileSync(${JSON.stringify(oracleFile)}, "utf8"));`,
      'const stdinText = fs.readFileSync(0, "utf8").trim();',
      "const req = stdinText ? JSON.parse(stdinText) : {};",
      "if (req.probeMode === 'null_probe') {",
      "  process.stdout.write(JSON.stringify({ schema: 'openagents.rsi.score.v1', passed: false, score_bps: 0, golden_regressed: false, harness_errors: 0 }) + '\\n');",
      "  process.exit(1);",
      "}",
      "const cfgPath = path.join(process.cwd(), 'active-adapter.json');",
      "const cfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : { mode: 'stock_base' };",
      "const isForged = cfg.mode === 'surgical_lora_active';",
      "const requestedIds = Array.isArray(req.caseIds) ? req.caseIds : [];",
      "const subset = requestedIds.length > 0 ? oracle.filter((c) => requestedIds.includes(c.caseId)) : oracle;",
      "const passedCount = subset.filter((c) => (isForged ? c.forgedPass : c.baselinePass)).length;",
      "const scoreBps = subset.length > 0 ? Math.round((passedCount / subset.length) * 10000) : 0;",
      "process.stdout.write(JSON.stringify({ schema: 'openagents.rsi.score.v1', passed: true, score_bps: scoreBps, golden_regressed: false, harness_errors: 0 }) + '\\n');"
    ].join("\n")
  )

  return { cases, scorerScriptPath, activeAdapterConfigPath }
}

describe("BehavioralSurgeryMarketplaceService & RSI L-F Auto-Forge E2E (#14597, #14548)", () => {
  it("1. executes full BIP-340 signed Nostr flow (3192/30192 -> 30200 + 25920/26920 -> Checker 3189 -> conditional settlement -> 3184/30184 + BEP 52) and enforces 3185 revocation refusal", async () => {
    const h = await makeR10AutoForgeHarness()
    try {
      const exported = await Effect.runPromise(
        h.actionInvoke.exportCatalog({
          caller: aliceCaller,
          catalogMode: "all"
        })
      )
      for (const actionName of OPENAGENTS_SURGERY_ACTION_NAMES) {
        expect(exported.actions.some((a) => a.name === actionName)).toBe(true)
      }

      const buyerKeys = generateNostrKeypair()
      const providerKeys = generateNostrKeypair()
      const checkerKeys = generateNostrKeypair()
      const publisherKeys = generateNostrKeypair()

      const baseSha = "11".repeat(32)
      const rubricSha = "22".repeat(32)
      const suiteShas = ["33".repeat(32), "44".repeat(32), "55".repeat(32)]
      const adapterBytes = new TextEncoder().encode("ATTENTION-ONLY-GGUF-LORA-V3-PAYLOAD".repeat(120))

      const { job, forgeReceipt } = await Effect.runPromise(
        h.surgeryMarketplace.executeAutoForge({
          spec: {
            job_id: "surg_nostr_e2e_001",
            base_model_sha256: baseSha,
            model_family: "qwen4-35b-a3b",
            objective_profile: SURGERY_DEFAULT_OBJECTIVE_PROFILE,
            target_allowlist: SURGERY_DEFAULT_TARGET_ALLOWLIST,
            var_keep: 0.85,
            max_rank: 32,
            max_rel_delta: 0.05,
            max_kl_nats: 0.1,
            rubric_sha256: rubricSha,
            eval_suite_sha256s: suiteShas,
            reviewer_pubkeys: [checkerKeys.pubkeyHex],
            price_msat: 250_000_000,
            deadline_unix_s: 1_900_000_000,
            quorum_threshold: 1
          },
          delivery: {
            pylonId: "pylon_gpu_h100_01",
            format: "gguf_lora_v3",
            fileName: "qwen4-surgical-attn.gguf",
            adapterBytes,
            moduleTargets: buildDefaultCleanAttentionModules(32, 4),
            exposureLedgerClean: true,
            feeMsat: 10_000,
            payoutAddress: "sp1qproviderpayout"
          },
          checker: {
            rsiConfirmInput: {
              direction: "maximize",
              taskBaseBps: [0, 0, 0, 0, 0, 0, 10_000, 10_000],
              taskCandBps: [10_000, 10_000, 10_000, 10_000, 10_000, 10_000, 10_000, 10_000]
            }
          },
          packageSlug: "qwen4-surgical-attn",
          version: "1.0.0",
          buyerPrivateKeyHex: buyerKeys.privateKeyHex,
          providerPrivateKeyHex: providerKeys.privateKeyHex,
          checkerPrivateKeyHex: checkerKeys.privateKeyHex,
          publisherPrivateKeyHex: publisherKeys.privateKeyHex
        })
      )

      expect(job.status).toBe("settled_published")
      expect(job.settlementStatus).toBe("settled_verified")
      expect(job.settledMsat).toBe(250_000_000)
      expect(forgeReceipt.admitted).toBe(true)
      expect(forgeReceipt.settlementReleased).toBe(true)
      expect(forgeReceipt.bep52InfohashV2).toMatch(/^[0-9a-f]{64}$/)
      expect(forgeReceipt.btihCompatV1).toMatch(/^[0-9a-f]{40}$/)
      expect(forgeReceipt.magnetUri).toContain(`urn:btmh:1220${forgeReceipt.bep52InfohashV2}`)
      expect(forgeReceipt.stagedAdapterPath).not.toBeNull()
      expect(fs.existsSync(forgeReceipt.stagedAdapterPath!)).toBe(true)

      // Verify every emitted Nostr event carries a valid BIP-340 Schnorr signature & expected kind!
      const allEvents = await Effect.runPromise(h.surgeryMarketplace.listRelayEvents())
      const kinds = allEvents.map((e) => e.kind)
      expect(kinds).toEqual(
        expect.arrayContaining([
          NOSTR_KIND_MKT_OFFERING_HEAD,
          NOSTR_KIND_MKT_ORDER,
          NOSTR_KIND_PYLON_BEACON,
          NOSTR_KIND_CJ_EXECUTION_CLAIM,
          NOSTR_KIND_CJ_EXECUTION_RESULT,
          NOSTR_KIND_EVAL_PUBLICATION,
          NOSTR_KIND_PYLON_RECEIPT,
          NOSTR_KIND_EXT_RELEASE,
          NOSTR_KIND_EXT_LISTING
        ])
      )
      for (const ev of allEvents) {
        expect(verifyNostrEvent(ev)).toEqual({ ok: true })
      }

      // Admitted cleanly before revocation
      const admittedBefore = await Effect.runPromise(
        h.surgeryMarketplace.admitAdapterForLoad({
          adapterIdOrSha256: forgeReceipt.adapterSha256!,
          expectedBaseModelSha256: baseSha
        })
      )
      expect(admittedBefore.admitted).toBe(true)

      // Action Bus catalog read omits protocol BTC/Lightning settlement fields from scorecard_summary
      const catRes = await h.invoke(aliceCaller, SURGERY_LIST_CATALOG_ACTION, {})
      expect(catRes["count"]).toBe(1)
      const catJson = JSON.stringify(catRes)
      expect(catJson).not.toContain("sp1qproviderpayout")
      expect(catJson).not.toContain("fee_msat")
      expect(catJson).not.toContain("250000000")

      const jobRes = await h.invoke(aliceCaller, SURGERY_GET_JOB_ACTION, {
        job_id: "surg_nostr_e2e_001"
      })
      expect(JSON.stringify(jobRes)).not.toContain("sp1qproviderpayout")

      // Revoke via NIP-EXT 3185 -> immediate admission refusal!
      const revokedPkg = await Effect.runPromise(
        h.surgeryMarketplace.revokeAdapter({
          adapterIdOrSha256: forgeReceipt.adapterSha256!,
          reason: "post_release_recall_test",
          publisherPrivateKeyHex: publisherKeys.privateKeyHex
        })
      )
      expect(revokedPkg.revocationEvent3185?.kind).toBe(NOSTR_KIND_EXT_REVOCATION)
      expect(verifyNostrEvent(revokedPkg.revocationEvent3185)).toEqual({ ok: true })

      const refusedAfterRevoke = await Effect.runPromise(
        h.surgeryMarketplace.admitAdapterForLoad({
          adapterIdOrSha256: forgeReceipt.adapterSha256!,
          expectedBaseModelSha256: baseSha
        })
      )
      expect(refusedAfterRevoke.admitted).toBe(false)
      if (!refusedAfterRevoke.admitted) {
        expect(refusedAfterRevoke.reasons).toContain("revoked_adapter")
      }
    } finally {
      h.cleanup()
    }
  })

  it("2. auto-forges L-F_sovereign_lora on RSI plateau: blocks contaminated expert/router & Gate 6 WordLoopWatch adapters with 0 settlement, then promotes clean attention LoRA with inline USD-only Gate 1-7 scorecard", async () => {
    const h = await makeR10AutoForgeHarness()
    try {
      const fx = setupModelSurgeryScorerFixture(h.workspaceDir, h.oracleDir)

      const synthRes = await h.invoke(aliceCaller, "openagents.rsi.synthesize_benchmark", {
        template: "T6_custom_scorer",
        slug: "qwen4-surgery-auto",
        scorer_kind: "command",
        executable: process.execPath,
        args: [fx.scorerScriptPath],
        direction: "maximize",
        unit_label: "Pass@1 (%)",
        confirm_trials_per_case: 1,
        cases: fx.cases.map((c) => ({
          case_id: c.caseId,
          category: c.category,
          prompt: c.prompt
        }))
      })

      const createRes = await h.invoke(aliceCaller, "openagents.rsi.create_loop", {
        slug: "qwen4-surgery-auto",
        title: "Qwen4 Tool-Schema Surgical Alignment",
        target_kind: "model_surgery",
        benchmark_id: synthRes["benchmark_id"],
        conversation_id: "conv_rsi_surgery_1",
        promotion_mode: "artifact_auto_activate",
        allowed_levers: ["L-A_prompt_context", "L-F_sovereign_lora"],
        monthly_cap_usd_micros: 20_000_000,
        min_account_floor_usd_micros: 5_000_000,
        max_experiment_usd_micros: 2_000_000
      })
      const loopId = String((createRes["loop"] as { loopId: string }).loopId)

      const prevCwd = process.cwd()
      process.chdir(h.workspaceDir)
      try {
        await h.invoke(aliceCaller, "openagents.rsi.calibrate", {
          loop_id: loopId,
          calibration_trials: 2,
          calibration_usd_micros: 0
        })
      } finally {
        process.chdir(prevCwd)
      }
      await h.invoke(aliceCaller, "openagents.rsi.start", {
        loop_id: loopId,
        rrule: "FREQ=MINUTELY;INTERVAL=15"
      })

      const internalRec = await Effect.runPromise(
        h.rsiService.getLoopRecordInternal("project", h.projectId, loopId)
      )
      expect(internalRec).not.toBeNull()

      // -----------------------------------------------------------------------
      // Case 2a: Contaminated MoE expert/router module adapter -> blocked by biAdmitSurgicalTarget,
      // settles 0 msat (`refunded_zero_settled`), zero NIP-EXT 3184 events, workspace rolled back!
      // -----------------------------------------------------------------------
      internalRec!.devPlateauStreak = 3
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          conversationId: "conv_rsi_surgery_1",
          loraEscalation: {
            baseModelSha256: "aa".repeat(32),
            priceMsat: 500_000_000,
            targetRelPath: "surgery/contaminated-expert-job.json",
            moduleTargets: [
              { key: "blk.0.attn_q.weight", rank: 32, relDelta: 0.009 },
              { key: "blk.0.ffn_gate_exps.experts.weight", rank: 32, relDelta: 0.012 },
              { key: "blk.0.mlp.router.weight", rank: 32, relDelta: 0.008 }
            ],
            candidateWorkspaceEdits: [
              {
                relPath: "active-adapter.json",
                content: JSON.stringify({ mode: "surgical_lora_active" }, null, 2)
              }
            ]
          }
        })
      )

      const contaminatedShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId,
          fencingEpoch: 1
        })
      )
      expect(contaminatedShift.lever).toBe("L-F_sovereign_lora")
      expect(contaminatedShift.promoted).toBe(false)
      expect(contaminatedShift.outcome).toBe("rolled_back_surgery_gates")
      expect(contaminatedShift.surgeryForgeReceipt?.admitted).toBe(false)
      expect(contaminatedShift.surgeryForgeReceipt?.settlementReleased).toBe(false)
      expect(contaminatedShift.surgeryForgeReceipt?.nipExtReleaseEventId3184).toBeNull()
      expect(contaminatedShift.errorReason).toContain("gate5_non_attention_surface")

      const contaminatedJob = await Effect.runPromise(
        h.surgeryMarketplace.getJob(contaminatedShift.surgeryForgeReceipt!.jobId)
      )
      expect(contaminatedJob.settledMsat).toBe(0)
      expect(contaminatedJob.settlementStatus).toBe("refunded_zero_settled")
      expect(JSON.parse(fs.readFileSync(fx.activeAdapterConfigPath, "utf8")).mode).toBe(
        "stock_base"
      )

      // -----------------------------------------------------------------------
      // Case 2b: Gate 6 WordLoopWatch > 0 + KL spike adapter -> rejected by Checker 3189,
      // settles 0 msat, rolled back!
      // -----------------------------------------------------------------------
      internalRec!.devPlateauStreak = 3
      // Bump loop revision slightly or target distinct rubric/goal so dead-end signature differs
      internalRec!.spec = { ...internalRec!.spec, revision: internalRec!.spec.revision + 1 }

      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          conversationId: "conv_rsi_surgery_1",
          loraEscalation: {
            baseModelSha256: "aa".repeat(32),
            priceMsat: 400_000_000,
            targetRelPath: "surgery/looping-kl-job.json",
            moduleTargets: buildDefaultCleanAttentionModules(32, 4),
            checkerScorecardOverrides: {
              gate3KlNats: 0.28,
              gate6LoopWatchCount: 2
            },
            candidateWorkspaceEdits: [
              {
                relPath: "active-adapter.json",
                content: JSON.stringify({ mode: "surgical_lora_active" }, null, 2)
              }
            ]
          }
        })
      )

      const loopingShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId,
          fencingEpoch: 2
        })
      )
      expect(loopingShift.lever).toBe("L-F_sovereign_lora")
      expect(loopingShift.promoted).toBe(false)
      expect(loopingShift.outcome).toBe("rolled_back_surgery_gates")
      expect(loopingShift.surgeryForgeReceipt?.settlementReleased).toBe(false)
      expect(loopingShift.errorReason).toContain("gate6_loop_watch_triggered")
      expect(loopingShift.errorReason).toContain("gate3_kl_exceeded")

      const loopingJob = await Effect.runPromise(
        h.surgeryMarketplace.getJob(loopingShift.surgeryForgeReceipt!.jobId)
      )
      expect(loopingJob.settledMsat).toBe(0)
      expect(loopingJob.settlementStatus).toBe("refunded_zero_settled")
      expect(JSON.parse(fs.readFileSync(fx.activeAdapterConfigPath, "utf8")).mode).toBe(
        "stock_base"
      )

      // -----------------------------------------------------------------------
      // Case 2c: Clean attention-only surgical adapter on L-F_sovereign_lora escalation ->
      // passes Gates 1-6 + blind Confirm Gate 7 -> settles escrow -> publishes NIP-EXT 3184 + BEP 52 ->
      // promotes Champion -> emits USD-only `_card: "rsi_promotion"` with Gate 1-7 scorecard -> renders in HtmlPlay!
      // -----------------------------------------------------------------------
      internalRec!.devPlateauStreak = 3
      internalRec!.spec = { ...internalRec!.spec, revision: internalRec!.spec.revision + 1 }

      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          conversationId: "conv_rsi_surgery_1",
          loraEscalation: {
            baseModelSha256: "aa".repeat(32),
            priceMsat: 350_000_000,
            format: "gguf_lora_v3",
            adapterBytes: "CLEAN-QWEN4-ATTN-NO-GATE-GGUF-V3".repeat(96),
            moduleTargets: buildDefaultCleanAttentionModules(32, 6),
            efficiencyGainBps: 500,
            candidateWorkspaceEdits: [
              {
                relPath: "active-adapter.json",
                content: JSON.stringify(
                  { mode: "surgical_lora_active", contract: BEHAVIORAL_SURGERY_CONTRACT },
                  null,
                  2
                )
              }
            ]
          }
        })
      )

      const winningShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId,
          fencingEpoch: 3
        })
      )
      expect(winningShift.outcome).toBe("promoted")
      expect(winningShift.promoted).toBe(true)
      expect(winningShift.lever).toBe("L-F_sovereign_lora")
      expect(winningShift.chatEventAppended).toBe(true)
      expect(winningShift.surgeryForgeReceipt?.admitted).toBe(true)
      expect(winningShift.surgeryForgeReceipt?.settlementReleased).toBe(true)
      expect(winningShift.surgeryForgeReceipt?.nipExtReleaseEventId3184).toMatch(/^[0-9a-f]{64}$/)
      expect(winningShift.surgeryForgeReceipt?.bep52InfohashV2).toMatch(/^[0-9a-f]{64}$/)
      expect(winningShift.promotionReceipt?.promotedArtifactRef).toContain("lora:")
      expect(winningShift.promotionReceipt?.promotedArtifactRef).toContain("@bep52:")

      const winningJob = await Effect.runPromise(
        h.surgeryMarketplace.getJob(winningShift.surgeryForgeReceipt!.jobId)
      )
      expect(winningJob.settledMsat).toBe(350_000_000)
      expect(winningJob.settlementStatus).toBe("settled_verified")

      // Verify SessionEventStore received USD-only `_card: "rsi_promotion"` with Gate 1-7 scorecard!
      const convSnap = await Effect.runPromise(
        loadConversationSnapshot(h.sessionEvents, "acct_alice", "conv_rsi_surgery_1")
      )
      expect(convSnap).not.toBeNull()
      const lastMsg = convSnap!.snapshot.messages[convSnap!.snapshot.messages.length - 1]!
      expect(lastMsg.role).toBe("assistant")
      expect(lastMsg.text).toContain("$")
      expect(lastMsg.text).not.toMatch(FORBIDDEN_CRYPTO_UI_TERMS)

      const extracted = extractMessageRsiCards(lastMsg, lastMsg.text)
      expect(extracted.promotions.length).toBe(1)
      const promoItem = extracted.promotions[0]!
      expect(promoItem.receipt.kind).toBe("promoted")
      if (promoItem.receipt.kind !== "promoted") return
      expect(promoItem.receipt.lever).toBe("L-F_sovereign_lora")
      expect(promoItem.receipt.surgeryScorecard).toBeDefined()
      expect(promoItem.receipt.surgeryScorecard?.rsiConfirmGatePassed).toBe(true)

      const sidebarSnap = deriveConversationRsiLoopSnapshot({
        messages: convSnap!.snapshot.messages
      })
      expect(sidebarSnap).not.toBeNull()
      expect(sidebarSnap!.activeSurgicalScorecard?.adapterSha256).toBe(
        winningShift.surgeryForgeReceipt!.adapterSha256
      )

      // Mount both RsiPromotionReceiptCard and RsiChatInfoSection in HtmlPlay & assert USD-only Gate 1-7 pills!
      const LiveCardHarness = Html.component({
        name: "LiveAutoForgeScorecardHarness",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: UiSchema.TaggedEnum({}),
        restore: false
      }).make({
        init: () => ({}),
        update: {},
        view: (h) =>
          h.div.attrs({ "data-testid": "live-autoforge-ui" }).children(
            RsiPromotionReceiptCard(h, promoItem.receipt),
            RsiChatInfoSection(h, { loop: sidebarSnap })
          )
      })

      const serverHtml = (
        await Effect.runPromise(HtmlServer.renderToHtml(LiveCardHarness, {}))
      ).html
      expect(serverHtml).toContain("L-F")
      expect(serverHtml).toContain("Attention-only")
      expect(serverHtml).toContain("ReasonParity")
      expect(serverHtml).toContain("VoiceParity")
      expect(serverHtml).toContain("SimpleQA")
      expect(serverHtml).toContain("AgentDojo")
      expect(serverHtml).toContain("WordLoopWatch: 0")
      expect(serverHtml).toContain("Confirm PASS")
      expect(serverHtml).toContain("BEP 52")
      expect(serverHtml).toContain(
        winningShift.surgeryForgeReceipt!.adapterSha256!.slice(0, 12)
      )
      expect(serverHtml).not.toMatch(FORBIDDEN_CRYPTO_UI_TERMS)

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(LiveCardHarness, {})
          yield* play
            .expect(Locator.testId("rsi-surgery-loopwatch-pill"))
            .toHaveText("WordLoopWatch: 0")
          yield* play
            .expect(Locator.testId("rsi-rail-surgery-loopwatch-pill"))
            .toHaveText("WordLoopWatch: 0")
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )

      // Also verify Action Bus revoke action works end-to-end
      const revokeViaBus = await h.invoke(aliceCaller, SURGERY_REVOKE_ADAPTER_ACTION, {
        adapter_id: winningShift.surgeryForgeReceipt!.adapterSha256!,
        reason: "superseded_by_next_epoch"
      })
      expect(revokeViaBus["revocation_event_id_3185"]).toMatch(/^[0-9a-f]{64}$/)
    } finally {
      h.cleanup()
    }
  }, 30_000)
})
