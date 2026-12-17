import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import fleetBackendHealthTable from "./_generated/tables/fleetBackendHealth";
import fleetTcoWakeupStateTable from "./_generated/tables/fleetTcoWakeupState";
import meshApiKeysTable from "./_generated/tables/meshApiKeys";
import meshCacheAffinitiesTable from "./_generated/tables/meshCacheAffinities";
import meshSwarmPylonsTable from "./_generated/tables/meshSwarmPylons";
import playgroundCheckpointsTable from "./_generated/tables/playgroundCheckpoints";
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

export default GroupSpec.make()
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
