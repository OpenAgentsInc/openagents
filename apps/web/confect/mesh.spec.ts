import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import fleetBackendHealthTable from "./_generated/tables/fleetBackendHealth";
import fleetTcoWakeupStateTable from "./_generated/tables/fleetTcoWakeupState";
import meshApiKeysTable from "./_generated/tables/meshApiKeys";
import meshCacheAffinitiesTable from "./_generated/tables/meshCacheAffinities";
import meshEarnPreferencesTable from "./_generated/tables/meshEarnPreferences";
import meshForgeJobsTable from "./_generated/tables/meshForgeJobs";
import meshSwarmPylonsTable from "./_generated/tables/meshSwarmPylons";
import playgroundCheckpointsTable from "./_generated/tables/playgroundCheckpoints";
import swarmTurnSettlementsTable from "./_generated/tables/swarmTurnSettlements";
import tassadarRolloutGrantsTable from "./_generated/tables/tassadarRolloutGrants";
import tassadarRolloutLeasesTable from "./_generated/tables/tassadarRolloutLeases";
import tassadarShardManifestsTable from "./_generated/tables/tassadarShardManifests";
import { FleetBackendModelFamilySchema } from "./tables/fleetBackendHealth";
import { FleetWakeupActionSchema } from "./tables/fleetTcoWakeupState";
import {
  SwarmPylonAtLevelSchema,
  SwarmPylonModelFamilySchema,
  SwarmPylonModeSchema,
} from "./tables/meshSwarmPylons";
import {
  PlaygroundCheckpointModeSchema,
  PlaygroundCheckpointModelFamilySchema,
  PlaygroundCheckpointQuarantineStatusSchema,
  PlaygroundCheckpointSourceSchema,
} from "./tables/playgroundCheckpoints";
import {
  SwarmSettlementRoleSchema,
  SwarmSettlementVerdictSchema,
  SwarmUsdSplitPlanRowSchema,
} from "./tables/swarmTurnSettlements";
import { TassadarSandboxPolicyRowSchema } from "./tables/tassadarRolloutLeases";

const MeshEarnModeSchema = Schema.Literals([
  "only_me",
  "both_me_first",
  "dedicated",
  "overnight_bare",
]);

const MeshEarnClassesSchema = Schema.Struct({
  pirate: Schema.Boolean,
  pylon: Schema.Boolean,
  wizard: Schema.Boolean,
  rogue: Schema.Boolean,
  builder: Schema.Boolean,
});

const MeshPrivacyTierSchema = Schema.Literals([
  "auto",
  "private",
  "hardened-os",
  "bare-metal",
  "tee",
]);

const MeshApiKeyScopeSchema = Schema.Literals([
  "mesh:inference",
  "mesh:forge",
  "mesh:read",
  "usage:read",
  "account:read",
]);

const GatewayPromptCacheModeSchema = Schema.Literals([
  "passthrough",
  "on",
  "off",
  "require",
]);

const MeshForgeJobModeSchema = Schema.Literals([
  "surgical_lora",
  "jsonl_finetune",
]);

const MeshForgeJobStatusSchema = Schema.Literals([
  "queued",
  "running",
  "done",
  "failed",
]);

const MeshForgeJobEventSchema = Schema.Struct({
  atMs: Schema.Number,
  stage: Schema.String,
  summary: Schema.String,
  state: Schema.Literals(["done", "running", "failed", "pending"]),
});

export const AtomicSettlementGrantLegInputSchema = Schema.Struct({
  legKey: Schema.String,
  role: SwarmSettlementRoleSchema,
  stageIdx: Schema.Number,
  recipientAccountId: Schema.NullOr(Schema.String),
  allocatedMicros: Schema.Number,
  isWithheld: Schema.Boolean,
  grantType: Schema.String,
  reason: Schema.String,
  expiresAtMs: Schema.Number,
});

export const AtomicSettlementOutcomeSchema = Schema.Struct({
  ok: Schema.Boolean,
  idempotentReplay: Schema.Boolean,
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  settlement: Schema.NullOr(swarmTurnSettlementsTable.Doc),
});

export const ActiveSwarmPylonWithAffinitySchema = Schema.Struct({
  pylon: meshSwarmPylonsTable.Doc,
  affinity: Schema.NullOr(meshCacheAffinitiesTable.Doc),
});

export const FleetBackendHealthBatchItemSchema = Schema.Struct({
  backendId: Schema.String,
  healthy: Schema.Boolean,
  activeSlots: Schema.optional(Schema.Number),
  maxSlots: Schema.optional(Schema.Number),
  queueDepth: Schema.optional(Schema.Number),
  p95TtftMs: Schema.optional(Schema.Number),
  wakingFromBackfill: Schema.optional(Schema.Boolean),
  asiaServeReady: Schema.optional(Schema.Boolean),
  warmLoras: Schema.optional(Schema.Array(Schema.String)),
  modelFamily: Schema.optional(FleetBackendModelFamilySchema),
  supportsCompletions: Schema.optional(Schema.Boolean),
  supportsVision: Schema.optional(Schema.Boolean),
  supportsDynamicLora: Schema.optional(Schema.Boolean),
  checkedAtMs: Schema.Number,
});

export const TassadarShardManifestInputSchema = Schema.Struct({
  shardId: Schema.String,
  schema: Schema.String,
  leaseId: Schema.String,
  parentModelMerkleRoot: Schema.String,
  piecesRoot: Schema.String,
  btmh: Schema.String,
  shardSha256: Schema.String,
  byteLength: Schema.Number,
  blockCount: Schema.Number,
  gcsUri: Schema.String,
  stagedRemoteUri: Schema.NullOr(Schema.String),
  localShardPath: Schema.NullOr(Schema.String),
  localManifestPath: Schema.NullOr(Schema.String),
  admittedRows: Schema.Number,
  groupSize: Schema.Number,
  nPass: Schema.Number,
  bestPositiveRolloutId: Schema.String,
  supervisedTokens: Schema.Number,
  maskedEnvTokens: Schema.Number,
  decontamSuitesChecked: Schema.Array(Schema.String),
  workerDeviceId: Schema.String,
  validatorDeviceId: Schema.String,
  createdAtMs: Schema.Number,
  readyForDilocoOO16: Schema.Boolean,
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getEarnPreferencesInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () => Schema.NullOr(meshEarnPreferencesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertEarnPreferencesInternal",
      args: () => ({
        accountId: Schema.String,
        enabled: Schema.Boolean,
        mode: MeshEarnModeSchema,
        classes: MeshEarnClassesSchema,
        updatedAtMs: Schema.Number,
      }),
      returns: () => meshEarnPreferencesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listApiKeysByAccountInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () => Schema.Array(meshApiKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getApiKeyByHashInternal",
      args: () => ({ keyHashSha256: Schema.String }),
      returns: () => Schema.NullOr(meshApiKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getApiKeyByIdInternal",
      args: () => ({ keyId: Schema.String }),
      returns: () => Schema.NullOr(meshApiKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createApiKeyInternal",
      args: () => ({
        keyId: Schema.String,
        accountId: Schema.String,
        teamId: Schema.optional(Schema.NullOr(Schema.String)),
        workspaceName: Schema.optional(Schema.String),
        createdByName: Schema.optional(Schema.String),
        label: Schema.String,
        prefix: Schema.String,
        keyHashSha256: Schema.String,
        minTier: MeshPrivacyTierSchema,
        scopes: Schema.Array(MeshApiKeyScopeSchema),
        whiteLabel: Schema.optional(Schema.Boolean),
        promptCacheMode: Schema.optional(GatewayPromptCacheModeSchema),
        expiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
        createdAtMs: Schema.Number,
        rotateKeyId: Schema.optional(Schema.String),
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          rotatedKeyId: Schema.NullOr(Schema.String),
          key: Schema.NullOr(meshApiKeysTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateApiKeyInternal",
      args: () => ({
        accountId: Schema.String,
        keyId: Schema.String,
        label: Schema.optional(Schema.String),
        minTier: Schema.optional(MeshPrivacyTierSchema),
        whiteLabel: Schema.optional(Schema.Boolean),
        promptCacheMode: Schema.optional(GatewayPromptCacheModeSchema),
        expiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          key: Schema.NullOr(meshApiKeysTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeApiKeyInternal",
      args: () => ({
        accountId: Schema.String,
        keyId: Schema.String,
        revokedAtMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          key: Schema.NullOr(meshApiKeysTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "touchApiKeyLastUsedInternal",
      args: () => ({
        keyId: Schema.String,
        lastUsedAtMs: Schema.Number,
      }),
      returns: () => Schema.Struct({ ok: Schema.Boolean }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listForgeJobsByAccountInternal",
      args: () => ({
        accountId: Schema.String,
        status: Schema.optional(MeshForgeJobStatusSchema),
      }),
      returns: () => Schema.Array(meshForgeJobsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getForgeJobByIdInternal",
      args: () => ({ jobId: Schema.String }),
      returns: () => Schema.NullOr(meshForgeJobsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createForgeJobInternal",
      args: () => ({
        jobId: Schema.String,
        accountId: Schema.String,
        name: Schema.String,
        baseModel: Schema.String,
        mode: MeshForgeJobModeSchema,
        status: MeshForgeJobStatusSchema,
        trainedTokens: Schema.Number,
        epochs: Schema.Number,
        manifestName: Schema.NullOr(Schema.String),
        adapterSha256: Schema.NullOr(Schema.String),
        surgeryJobId: Schema.NullOr(Schema.String),
        events: Schema.Array(MeshForgeJobEventSchema),
        createdAtMs: Schema.Number,
        updatedAtMs: Schema.Number,
      }),
      returns: () => meshForgeJobsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateForgeJobInternal",
      args: () => ({
        jobId: Schema.String,
        accountId: Schema.String,
        status: Schema.optional(MeshForgeJobStatusSchema),
        trainedTokens: Schema.optional(Schema.Number),
        adapterSha256: Schema.optional(Schema.NullOr(Schema.String)),
        events: Schema.optional(Schema.Array(MeshForgeJobEventSchema)),
        updatedAtMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          job: Schema.NullOr(meshForgeJobsTable.Doc),
        }),
    }),
  )
  // ---- Atomic Single-Mutation 4-Leg Swarm Settlement ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "settleSwarmTurnAtomicInternal",
      args: () => ({
        receiptId: Schema.String,
        verdict: SwarmSettlementVerdictSchema,
        buyerAccountId: Schema.String,
        buyerTeamId: Schema.optional(Schema.String),
        enforceBalance: Schema.Boolean,
        totalBuyerDebitMicros: Schema.Number,
        debitReason: Schema.String,
        model: Schema.String,
        conversationId: Schema.optional(Schema.String),
        turnId: Schema.String,
        stopReason: Schema.String,
        inputTokens: Schema.Number,
        outputTokens: Schema.Number,
        cachedTokens: Schema.Number,
        plan: SwarmUsdSplitPlanRowSchema,
        grantLegs: Schema.Array(AtomicSettlementGrantLegInputSchema),
        nowMs: Schema.Number,
      }),
      returns: () => AtomicSettlementOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getSwarmWithheldCountInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () =>
        Schema.Struct({
          accountId: Schema.String,
          withheldCount: Schema.Number,
        }),
    }),
  )
  // ---- PLANE_3 Swarm Pylon Registry & Signed Cache Affinities ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertSwarmPylonInternal",
      args: () => ({
        pylonId: Schema.String,
        ownerAccountId: Schema.optional(Schema.String),
        pylonPubkey: Schema.optional(Schema.String),
        label: Schema.optional(Schema.String),
        endpointUrl: Schema.String,
        oaciKeysUrl: Schema.optional(Schema.String),
        oaciEnabled: Schema.optional(Schema.Boolean),
        token: Schema.optional(Schema.String),
        region: Schema.String,
        healthy: Schema.Boolean,
        atLevel: SwarmPylonAtLevelSchema,
        zdrCapable: Schema.Boolean,
        pylonXpLevel: Schema.Number,
        strikes: Schema.Number,
        maxCtxTokens: Schema.Number,
        productMask: Schema.Number,
        swarmMode: Schema.optional(SwarmPylonModeSchema),
        rttMs: Schema.optional(Schema.Number),
        estimatedTtftMs: Schema.Number,
        modelMerkleRoot: Schema.String,
        loraSha256: Schema.optional(Schema.NullOr(Schema.String)),
        warmLoras: Schema.optional(Schema.Array(Schema.String)),
        modelFamily: Schema.optional(SwarmPylonModelFamilySchema),
        supportsCompletions: Schema.optional(Schema.Boolean),
        supportsVision: Schema.optional(Schema.Boolean),
        supportsDynamicLora: Schema.optional(Schema.Boolean),
        activeSlots: Schema.optional(Schema.Number),
        maxSlots: Schema.optional(Schema.Number),
        inflightPrefillTokens: Schema.optional(Schema.Number),
        prefillTps: Schema.optional(Schema.Number),
        queueDepth: Schema.optional(Schema.Number),
        beaconEventJson: Schema.optional(Schema.String),
        updatedAtMs: Schema.Number,
        expiresAtMs: Schema.Number,
      }),
      returns: () => meshSwarmPylonsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "removeSwarmPylonInternal",
      args: () => ({
        pylonId: Schema.String,
        callerAccountId: Schema.optional(Schema.String),
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          removed: Schema.Boolean,
          code: Schema.optional(Schema.String),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordSwarmCacheAffinityInternal",
      args: () => ({
        peerId: Schema.String,
        prefixHashes: Schema.Array(Schema.String),
        seq: Schema.Number,
        issuedAtMs: Schema.Number,
        ttlMs: Schema.Number,
        signatureValid: Schema.Boolean,
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          accepted: Schema.Boolean,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listActiveSwarmPylonsInternal",
      args: () => ({
        nowMs: Schema.Number,
      }),
      returns: () => Schema.Array(ActiveSwarmPylonWithAffinitySchema),
    }),
  )
  // ---- Playground Checkpoints (`ckpt:*`) ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertPlaygroundCheckpointInternal",
      args: () => ({
        checkpointId: Schema.String,
        displayId: Schema.String,
        orgId: Schema.String,
        name: Schema.String,
        description: Schema.optional(Schema.String),
        baseModel: Schema.String,
        modelFamily: PlaygroundCheckpointModelFamilySchema,
        mode: PlaygroundCheckpointModeSchema,
        rank: Schema.Number,
        gcsUri: Schema.String,
        sha256: Schema.String,
        manifestSig: Schema.optional(Schema.String),
        quarantineStatus: PlaygroundCheckpointQuarantineStatusSchema,
        source: PlaygroundCheckpointSourceSchema,
        createdAt: Schema.Number,
        updatedAtMs: Schema.Number,
      }),
      returns: () => playgroundCheckpointsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listPlaygroundCheckpointsByOrgInternal",
      args: () => ({
        orgId: Schema.String,
      }),
      returns: () => Schema.Array(playgroundCheckpointsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getPlaygroundCheckpointInternal",
      args: () => ({
        orgId: Schema.String,
        checkpointId: Schema.String,
      }),
      returns: () => Schema.NullOr(playgroundCheckpointsTable.Doc),
    }),
  )
  // ---- Tassadar Rollout Grants, Leases & Shard Manifests ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createRolloutBudgetGrantInternal",
      args: () => ({
        grantId: Schema.String,
        buyerAccountId: Schema.String,
        leaseId: Schema.NullOr(Schema.String),
        parentModelMerkleRoot: Schema.NullOr(Schema.String),
        maxTotalDebitMicros: Schema.Number,
        remainingMicros: Schema.Number,
        maxPerBundleMicros: Schema.Number,
        issuedAtMs: Schema.Number,
        expiresAtMs: Schema.Number,
      }),
      returns: () => tassadarRolloutGrantsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "consumeRolloutBudgetGrantInternal",
      args: () => ({
        buyerAccountId: Schema.String,
        buyerGrantId: Schema.optional(Schema.String),
        leaseId: Schema.String,
        parentModelMerkleRoot: Schema.String,
        debitMicros: Schema.Number,
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          grantId: Schema.NullOr(Schema.String),
          code: Schema.optional(Schema.String),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createRolloutLeaseInternal",
      args: () => ({
        leaseId: Schema.String,
        diversityKey: Schema.String,
        workerAccountId: Schema.String,
        workerDeviceId: Schema.String,
        workerPubkey: Schema.String,
        parentModelMerkleRoot: Schema.String,
        groupSize: Schema.Number,
        oracleKind: Schema.String,
        programHash: Schema.String,
        promptHash: Schema.String,
        promptId: Schema.String,
        sandboxPolicy: TassadarSandboxPolicyRowSchema,
        issuedAtMs: Schema.Number,
        expiresAtMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          lease: Schema.NullOr(tassadarRolloutLeasesTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getRolloutLeaseInternal",
      args: () => ({ leaseId: Schema.String }),
      returns: () => Schema.NullOr(tassadarRolloutLeasesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "finalizeRolloutSubmissionInternal",
      args: () => ({
        leaseId: Schema.String,
        nowMs: Schema.Number,
        manifest: Schema.NullOr(TassadarShardManifestInputSchema),
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          manifest: Schema.NullOr(tassadarShardManifestsTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listRolloutShardManifestsInternal",
      args: () => ({
        shardId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(tassadarShardManifestsTable.Doc),
    }),
  )
  // ---- Fleet TCO Wakeup State & Backend Health SWR ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getFleetTcoWakeupStateInternal",
      args: () => ({ stateKey: Schema.String }),
      returns: () => Schema.NullOr(fleetTcoWakeupStateTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "saveFleetTcoWakeupStateInternal",
      args: () => ({
        stateKey: Schema.String,
        armed: Schema.Boolean,
        armedAtMs: Schema.NullOr(Schema.Number),
        lastAction: FleetWakeupActionSchema,
        currentTpuOverflowPct: Schema.Number,
        beaconEmitCount: Schema.Number,
        flexStartTriggerCount: Schema.Number,
        latestBeaconJson: Schema.NullOr(Schema.String),
        latestBeaconEventJson: Schema.NullOr(Schema.String),
        lastEvaluationJson: Schema.NullOr(Schema.String),
        updatedAtMs: Schema.Number,
      }),
      returns: () => fleetTcoWakeupStateTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertFleetBackendHealthBatchInternal",
      args: () => ({
        items: Schema.Array(FleetBackendHealthBatchItemSchema),
      }),
      returns: () => Schema.Struct({ updatedCount: Schema.Number }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listFleetBackendHealthInternal",
      args: () => ({
        sinceMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(fleetBackendHealthTable.Doc),
    }),
  );
