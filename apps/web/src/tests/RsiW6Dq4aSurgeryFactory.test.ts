import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import {
  admitFamilySurgicalSurface,
  SURGERY_DEFAULT_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  SURGERY_DQ4A_DEEPSEEK_V41_BASE_SHA256,
  SURGERY_PQ4A_QWEN4_BASE_SHA256
} from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  buildPeftSafetensorsBuffer,
  validateSafetensorsSurgicalContract
} from "@openagentsinc/shared/behavioral-surgery-safetensors.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { resolvePreferredSurgeryProfiles } from "../../../../scripts/gcp-rsi-capacity-hunter/profiles.ts"
import {
  type ActionCallerContext,
  ActionInvokeService
} from "../server/ActionInvokeService.ts"
import { Auth } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import {
  BehavioralSurgeryMarketplaceService,
  buildDefaultCleanAttentionModules
} from "../server/BehavioralSurgeryMarketplaceService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../server/DogfoodSystemsService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import {
  buildFleetBackendsFromEnv,
  OaFleetRouter
} from "../server/lib/oaFleetRouter.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { RsiAutonomousShiftRunner } from "../server/RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../server/RsiLoopService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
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

const aliceCaller: ActionCallerContext = {
  accountId: "acct_alice",
  kind: "person",
  label: "Alice",
  email: "alice@openagents.com",
  sessionId: "ses_alice_w6",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

describe("RSI-W6 Durable L-F Surgical LoRA Factory: PQ4A + DQ4A (#14720)", () => {
  it("1. validates PQ4A (qwen4 L11..L24) and DQ4A (deepseek_v41 MLA L15..L42) real PEFT safetensors and rejects outer-layer, MoE, and 202.8 GB Engram edits fail-closed", () => {
    const pq4aModules = buildDefaultCleanAttentionModules(32, 6, "qwen4")
    const pq4aBytes = buildPeftSafetensorsBuffer(
      pq4aModules.map((m) => ({ baseKey: m.key, rank: m.rank, targetRelDelta: m.relDelta }))
    )
    const pq4aCheck = validateSafetensorsSurgicalContract(pq4aBytes, "qwen4")
    expect(pq4aCheck.admitted).toBe(true)
    expect(pq4aCheck.inspection?.normsComputedFromWeights).toBe(true)
    expect(admitFamilySurgicalSurface("qwen4", pq4aModules).admitted).toBe(true)

    const dq4aModules = buildDefaultCleanAttentionModules(32, 8, "deepseek_v41")
    const dq4aBytes = buildPeftSafetensorsBuffer(
      dq4aModules.map((m) => ({ baseKey: m.key, rank: m.rank, targetRelDelta: m.relDelta }))
    )
    const dq4aCheck = validateSafetensorsSurgicalContract(dq4aBytes, "deepseek_v41")
    expect(dq4aCheck.admitted).toBe(true)
    expect(dq4aCheck.family).toBe("deepseek_v41")
    expect(admitFamilySurgicalSurface("deepseek_v41", dq4aModules).admitted).toBe(true)

    // Reject outer-layer L4 edit on DQ4A (must stay strictly within L15..L42)
    const outerLayerBytes = buildPeftSafetensorsBuffer([
      { baseKey: "layers.4.self_attn.q_a_proj", rank: 32, targetRelDelta: 0.008 }
    ])
    const outerCheck = validateSafetensorsSurgicalContract(outerLayerBytes, "deepseek_v41")
    expect(outerCheck.admitted).toBe(false)
    expect(outerCheck.reasons.join(";")).toContain("gate5_outer_layer_edited")

    // Reject 202.8 GB conditional Engram memory edit and routed MoE expert edit
    const engramContaminatedBytes = buildPeftSafetensorsBuffer([
      { baseKey: "layers.20.self_attn.q_a_proj", rank: 32, targetRelDelta: 0.008 },
      { baseKey: "layers.20.engram_memory.table_proj", rank: 32, targetRelDelta: 0.009 },
      { baseKey: "layers.20.mlp.experts.7.up_proj", rank: 32, targetRelDelta: 0.01 }
    ])
    const engramCheck = validateSafetensorsSurgicalContract(
      engramContaminatedBytes,
      "deepseek_v41"
    )
    expect(engramCheck.admitted).toBe(false)
    expect(engramCheck.reasons.join(";")).toContain("gate5_non_attention_surface")

    expect(resolvePreferredSurgeryProfiles("deepseek_v41")).toEqual([
      "tpu7x-4t-dq4a-deepseek-surgery",
      "tpu-v6e8-dq4a-deepseek-flex"
    ])
    expect(SURGERY_PQ4A_QWEN4_BASE_SHA256).toBe(
      "cce1a248ac223b741c02c8acb73d50686ce45b9fd2f6ee803a97900217272569"
    )
    expect(SURGERY_DQ4A_DEEPSEEK_V41_BASE_SHA256).toMatch(/^8108c1f4[0-9a-f]{56}$/)
  })

  it("2. persists BehavioralSurgeryMarketplaceService jobs, Checker 3189 scorecards, NIP-EXT 3184 packages, and 3185 revocations across full SQLite restarts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-w6-sqlite-"))
    const sqlitePath = path.join(tmpDir, "surgery-durable.sqlite")
    const stagingDir = path.join(tmpDir, "staging")

    const buildInstance = async () => {
      const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
      const layer = BehavioralSurgeryMarketplaceService.makeLayer({
        stagingDir,
        persistence
      }).pipe(Layer.provide(NodePersistenceLayer))
      const ctx = await Effect.runPromise(Effect.scoped(Layer.build(layer)))
      return {
        persistence,
        svc: Context.get(ctx, BehavioralSurgeryMarketplaceService)
      }
    }

    try {
      const inst1 = await buildInstance()
      const rolePubs = inst1.svc.getDefaultRolePubkeys()
      const dq4aModules = buildDefaultCleanAttentionModules(32, 4, "deepseek_v41")
      const dq4aSafetensors = buildPeftSafetensorsBuffer(
        dq4aModules.map((m) => ({ baseKey: m.key, rank: m.rank, targetRelDelta: m.relDelta }))
      )

      const forged = await Effect.runPromise(
        inst1.svc.executeAutoForge({
          spec: {
            job_id: "job_dq4a_restart_1",
            base_model_sha256: SURGERY_DQ4A_DEEPSEEK_V41_BASE_SHA256,
            model_family: "deepseek_v41",
            objective_profile: SURGERY_DEFAULT_OBJECTIVE_PROFILE,
            target_allowlist: SURGERY_DEFAULT_TARGET_ALLOWLIST,
            var_keep: 0.85,
            max_rank: 32,
            max_rel_delta: 0.05,
            max_kl_nats: 0.1,
            rubric_sha256: "b".repeat(64),
            eval_suite_sha256s: ["c".repeat(64), "d".repeat(64), "e".repeat(64)],
            reviewer_pubkeys: [rolePubs.checkerPubkey],
            price_msat: 250_000_000,
            deadline_unix_s: 4_102_444_800,
            quorum_threshold: 1
          },
          delivery: {
            pylonId: "pylon_dq4a_tpu7x_01",
            format: "peft_safetensors",
            adapterBytes: dq4aSafetensors,
            moduleTargets: dq4aModules,
            exposureLedgerClean: true
          },
          checker: {
            scorecard: {
              gate2MtpAcceptRate: 0.78, // DSpark 3-step MTP >= 0.72
              gate3KlNats: 0.042
            }
          },
          packageSlug: "dq4a-mla-strict-tool",
          version: "1.0.0"
        })
      )
      expect(forged.forgeReceipt.admitted).toBe(true)
      const adapterSha = forged.forgeReceipt.adapterSha256!
      inst1.persistence.close()

      // Full cold restart from SQLite file (zero shared in-memory state)
      const inst2 = await buildInstance()
      try {
        const rehydratedJob = await Effect.runPromise(inst2.svc.getJob("job_dq4a_restart_1"))
        expect(rehydratedJob.status).toBe("settled_published")
        expect(rehydratedJob.checkerReports).toHaveLength(1)
        expect(rehydratedJob.publishedPackage?.manifest.adapter_sha256).toBe(adapterSha)

        const catalog = await Effect.runPromise(inst2.svc.listCatalog())
        expect(catalog).toHaveLength(1)

        const admitBeforeRevoke = await Effect.runPromise(
          inst2.svc.admitAdapterForLoad({
            adapterIdOrSha256: adapterSha,
            expectedBaseModelSha256: SURGERY_DQ4A_DEEPSEEK_V41_BASE_SHA256
          })
        )
        expect(admitBeforeRevoke.admitted).toBe(true)

        // Revoke using persisted default publisher key across restart!
        await Effect.runPromise(
          inst2.svc.revokeAdapter({
            adapterIdOrSha256: adapterSha,
            reason: "superseded_by_v2"
          })
        )
        const admitAfterRevoke = await Effect.runPromise(
          inst2.svc.admitAdapterForLoad({
            adapterIdOrSha256: adapterSha,
            expectedBaseModelSha256: SURGERY_DQ4A_DEEPSEEK_V41_BASE_SHA256
          })
        )
        expect(admitAfterRevoke.admitted).toBe(false)
        if (!admitAfterRevoke.admitted) {
          expect(admitAfterRevoke.reasons).toContain("revoked_adapter")
        }
      } finally {
        inst2.persistence.close()
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("3. queues real oa-rsi-capacity-hunter job without fabricating fake bytes when unconfigured, and registers warmLoras on OaFleetRouter when promoted", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-w6-shift-"))
    const workspaceDir = path.join(tmpDir, "repo")
    const oracleDir = path.join(tmpDir, "oracle")
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(oracleDir, { recursive: true })

    const persistence = makeSqliteSubstratePersistence({
      dbPath: path.join(tmpDir, "substrate.sqlite")
    })
    try {
      const adapterCfgPath = path.join(workspaceDir, "adapter.json")
      fs.writeFileSync(adapterCfgPath, JSON.stringify({ active: false }), "utf8")
      const scorerPath = path.join(oracleDir, "score.mjs")
      fs.writeFileSync(
        scorerPath,
        [
          'import fs from "node:fs";',
          'import path from "node:path";',
          'const stdinText = fs.readFileSync(0, "utf8").trim();',
          "const req = stdinText ? JSON.parse(stdinText) : {};",
          'if (req.probeMode === "null_probe") {',
          '  process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: false, score_bps: 0, golden_regressed: false, harness_errors: 0 }) + "\\n");',
          "  process.exit(1);",
          "}",
          'const cfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "adapter.json"), "utf8"));',
          "const score = cfg.active ? 9500 : 4000;",
          'process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: true, score_bps: score, golden_regressed: false, harness_errors: 0 }) + "\\n");'
        ].join("\n"),
        "utf8"
      )

      const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
      await Effect.runPromise(
        creditLedger.grantCredits!({
          accountId: "acct_alice",
          grantId: "grant_w6",
          amountMicros: 30_000_000,
          expiresAtMs: 4_102_444_800_000,
          grantType: "topup",
          reason: "Test Credits"
        })
      )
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
        sessionSecret: "rsi-w6-secret-key-0123456789abcdef",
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
      const builtCtx = await Effect.runPromise(
        Effect.scoped(Layer.build(InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))))
      )
      const interactionSvc = Context.get(builtCtx, InteractionService)
      const sessionEvents = Context.get(builtCtx, SessionEventStore)
      DogfoodSystemsService.makeMemory({
        actionInvoke,
        autonomousSubstrate: substrate,
        interactionService: interactionSvc,
        persistence
      })

      const synthCtx = await Effect.runPromise(
        Effect.scoped(Layer.build(RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))))
      )
      const benchmarkSynthesizer = Context.get(synthCtx, RsiBenchmarkSynthesizer)

      const surgeryCtx = await Effect.runPromise(
        Effect.scoped(
          Layer.build(
            BehavioralSurgeryMarketplaceService.makeLayer({
              stagingDir: path.join(tmpDir, "surgery"),
              actionInvoke,
              persistence
            }).pipe(Layer.provide(NodePersistenceLayer))
          )
        )
      )
      const surgeryMarketplace = Context.get(surgeryCtx, BehavioralSurgeryMarketplaceService)
      const checkerPub = surgeryMarketplace.getDefaultRolePubkeys().checkerPubkey

      const fleetRouter = new OaFleetRouter({
        backends: buildFleetBackendsFromEnv({
          OA_CONFIDENTIAL_QWEN4_URL: "https://pq4a.example.test",
          OA_CONFIDENTIAL_QWEN4_TOKEN: "tok-pq4a",
          OA_TPU_DEEPSEEK_URL: "https://dq4a.example.test",
          OA_TPU_DEEPSEEK_TOKEN: "tok-dq4a"
        }).map((b) => ({ ...b, supportsDynamicLora: true }))
      })

      const rsiCtx = await Effect.runPromise(
        Effect.scoped(
          Layer.build(
            RsiLoopService.layerFromEnv.pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.succeed(ActionInvokeService, actionInvoke),
                  Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
                  Layer.succeed(CreditLedgerService, creditLedger)
                )
              )
            )
          )
        )
      )
      const rsiService = Context.get(rsiCtx, RsiLoopService)

      const shiftCtx = await Effect.runPromise(
        Effect.scoped(
          Layer.build(
            RsiAutonomousShiftRunner.makeLayer({ fleetRouter }).pipe(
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
          )
        )
      )
      const shiftRunner = Context.get(shiftCtx, RsiAutonomousShiftRunner)

      const invoke = (action: string, input: Readonly<Record<string, unknown>>) =>
        Effect.runPromise(
          actionInvoke.invoke({
            caller: aliceCaller,
            request: { action, scope: "account", scope_id: "acct_alice", input, options: { version: 1 } }
          })
        ).then((e) => e.result as Readonly<Record<string, unknown>>)

      const cases = Array.from({ length: 24 }, (_, idx) => ({
        case_id: `dq4a_case_${idx + 1}`,
        category: idx % 2 === 0 ? "code" : "tool",
        prompt: `Solve task ${idx + 1}`,
        candidate_input: { idx },
        verifier_ground_truth: { ok: true }
      }))
      const synthRes = await invoke("openagents.rsi.synthesize_benchmark", {
        template: "T6_custom_scorer",
        slug: "dq4a-lora-loop",
        scorer_kind: "command",
        executable: process.execPath,
        args: [scorerPath],
        direction: "maximize",
        unit_label: "Pass@1 (%)",
        confirm_trials_per_case: 1,
        forbidden_path_globs: ["**/score.mjs"],
        cases
      })
      const createRes = await invoke("openagents.rsi.create_loop", {
        slug: "dq4a-lora-loop",
        title: "DQ4A MLA LoRA Loop",
        benchmark_id: synthRes["benchmark_id"],
        allowed_levers: ["L-A_prompt_context", "L-F_sovereign_lora"],
        promotion_mode: "artifact_auto_activate"
      })
      const loopId = String((createRes["loop"] as { loopId: string }).loopId)

      const prevCwd = process.cwd()
      process.chdir(workspaceDir)
      try {
        await invoke("openagents.rsi.calibrate", {
          loop_id: loopId,
          calibration_trials: 2,
          calibration_usd_micros: 50_000
        })
      } finally {
        process.chdir(prevCwd)
      }
      await invoke("openagents.rsi.start", { loop_id: loopId })

      const rec = await Effect.runPromise(
        rsiService.getLoopRecordInternal("account", "acct_alice", loopId)
      )
      rec!.devPlateauStreak = 3

      // Step A: Unconfigured L-F escalation -> queues oa-rsi-capacity-hunter spec, 0 fake bytes!
      await Effect.runPromise(
        shiftRunner.configureLoopTarget("account", "acct_alice", loopId, {
          workspaceDir,
          loraEscalation: {
            modelFamily: "deepseek_v41",
            reviewerPubkeys: [checkerPub]
          }
        })
      )
      const queuedShift = await Effect.runPromise(
        shiftRunner.runShift({
          scope: "account",
          scopeId: "acct_alice",
          loopIdOrSlug: loopId,
          fencingEpoch: 1
        })
      )
      expect(queuedShift.outcome).toBe("awaiting_forge_capacity")
      expect(queuedShift.promoted).toBe(false)
      expect(queuedShift.queuedHunterJobPath).toBeTruthy()
      const hunterQueueJson = JSON.parse(fs.readFileSync(queuedShift.queuedHunterJobPath!, "utf8"))
      expect(hunterQueueJson.preferredProfiles).toEqual([
        "tpu7x-4t-dq4a-deepseek-surgery",
        "tpu-v6e8-dq4a-deepseek-flex"
      ])
      expect(hunterQueueJson.extraEnv.OA_SURGERY_BASE_MODEL_SHA256).toBe(
        SURGERY_DQ4A_DEEPSEEK_V41_BASE_SHA256
      )

      // Step B: Delivered real DQ4A PEFT safetensors -> promotes & registers warmLoras on tpu-dq4a-v5p8!
      rec!.devPlateauStreak = 3
      rec!.spec = { ...rec!.spec, revision: rec!.spec.revision + 1 }
      const cleanDq4aModules = buildDefaultCleanAttentionModules(32, 6, "deepseek_v41")
      const cleanDq4aBytes = buildPeftSafetensorsBuffer(
        cleanDq4aModules.map((m) => ({
          baseKey: m.key,
          rank: m.rank,
          targetRelDelta: m.relDelta
        }))
      )
      await Effect.runPromise(
        shiftRunner.configureLoopTarget("account", "acct_alice", loopId, {
          workspaceDir,
          loraEscalation: {
            modelFamily: "deepseek_v41",
            reviewerPubkeys: [checkerPub],
            format: "peft_safetensors",
            adapterBytes: cleanDq4aBytes,
            moduleTargets: cleanDq4aModules,
            candidateWorkspaceEdits: [
              { relPath: "adapter.json", content: JSON.stringify({ active: true }) }
            ]
          }
        })
      )
      const promotedShift = await Effect.runPromise(
        shiftRunner.runShift({
          scope: "account",
          scopeId: "acct_alice",
          loopIdOrSlug: loopId,
          fencingEpoch: 2
        })
      )
      expect(promotedShift.outcome).toBe("promoted")
      expect(promotedShift.promoted).toBe(true)
      expect(promotedShift.warmLoraBackendIds).toEqual(["oa-serve-deepseek"])
      expect(fleetRouter.getBackendWarmLoras("oa-serve-deepseek")).toContain(
        promotedShift.surgeryForgeReceipt!.adapterSha256!
      )
      expect(fleetRouter.getBackendWarmLoras("oa-conf-qwen4")).toHaveLength(0)
    } finally {
      persistence.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
