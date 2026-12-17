import { FunctionImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "../_generated/schema";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";
import meshSpec from "../mesh.spec";
const PYLON_GOSSIP_MAX_TTL_MS = 300_000;
const PYLON_GOSSIP_MAX_SKEW_MS = 30_000;

const upsertSwarmPylonInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "upsertSwarmPylonInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("meshSwarmPylons")
        .index("by_pylonId", (q) => q.eq("pylonId", args.pylonId))
        .first()
        .pipe(Effect.orDie);

      const docBody = {
        pylonId: args.pylonId,
        ...(args.ownerAccountId !== undefined
          ? { ownerAccountId: args.ownerAccountId }
          : Option.isSome(existing) && existing.value.ownerAccountId !== undefined
            ? { ownerAccountId: existing.value.ownerAccountId }
            : {}),
        ...(args.pylonPubkey !== undefined ? { pylonPubkey: args.pylonPubkey } : {}),
        ...(args.label !== undefined ? { label: args.label } : {}),
        endpointUrl: args.endpointUrl,
        ...(args.oaciKeysUrl !== undefined ? { oaciKeysUrl: args.oaciKeysUrl } : {}),
        ...(args.oaciEnabled !== undefined ? { oaciEnabled: args.oaciEnabled } : {}),
        ...(args.token !== undefined ? { token: args.token } : {}),
        region: args.region,
        healthy: args.healthy,
        atLevel: args.atLevel,
        zdrCapable: args.zdrCapable,
        pylonXpLevel: args.pylonXpLevel,
        strikes: args.strikes,
        maxCtxTokens: args.maxCtxTokens,
        productMask: args.productMask,
        ...(args.swarmMode !== undefined ? { swarmMode: args.swarmMode } : {}),
        ...(args.rttMs !== undefined ? { rttMs: args.rttMs } : {}),
        estimatedTtftMs: args.estimatedTtftMs,
        modelMerkleRoot: args.modelMerkleRoot,
        ...(args.loraSha256 !== undefined ? { loraSha256: args.loraSha256 } : {}),
        ...(args.warmLoras !== undefined ? { warmLoras: [...args.warmLoras] } : {}),
        ...(args.modelFamily !== undefined ? { modelFamily: args.modelFamily } : {}),
        ...(args.supportsCompletions !== undefined
          ? { supportsCompletions: args.supportsCompletions }
          : {}),
        ...(args.supportsVision !== undefined
          ? { supportsVision: args.supportsVision }
          : {}),
        ...(args.supportsDynamicLora !== undefined
          ? { supportsDynamicLora: args.supportsDynamicLora }
          : {}),
        ...(args.activeSlots !== undefined ? { activeSlots: args.activeSlots } : {}),
        ...(args.maxSlots !== undefined ? { maxSlots: args.maxSlots } : {}),
        ...(args.inflightPrefillTokens !== undefined
          ? { inflightPrefillTokens: args.inflightPrefillTokens }
          : {}),
        ...(args.prefillTps !== undefined ? { prefillTps: args.prefillTps } : {}),
        ...(args.queueDepth !== undefined ? { queueDepth: args.queueDepth } : {}),
        ...(args.beaconEventJson !== undefined
          ? { beaconEventJson: args.beaconEventJson }
          : {}),
        updatedAtMs: args.updatedAtMs,
        expiresAtMs: args.expiresAtMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("meshSwarmPylons")
          .replace(existing.value._id, docBody)
          .pipe(Effect.orDie);
        return yield* reader
          .table("meshSwarmPylons")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("meshSwarmPylons")
        .insert(docBody)
        .pipe(Effect.orDie);
      return yield* reader.table("meshSwarmPylons").get(id).pipe(Effect.orDie);
    }),
);

const removeSwarmPylonInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "removeSwarmPylonInternal",
  ({ pylonId, callerAccountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("meshSwarmPylons")
        .index("by_pylonId", (q) => q.eq("pylonId", pylonId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) {
        return { ok: true, removed: false };
      }

      if (
        callerAccountId !== undefined &&
        existing.value.ownerAccountId !== undefined &&
        existing.value.ownerAccountId !== callerAccountId
      ) {
        return { ok: false, removed: false, code: "forbidden" };
      }

      yield* writer
        .table("meshSwarmPylons")
        .delete(existing.value._id)
        .pipe(Effect.orDie);

      const affinity = yield* reader
        .table("meshCacheAffinities")
        .index("by_peerId", (q) => q.eq("peerId", pylonId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(affinity)) {
        yield* writer
          .table("meshCacheAffinities")
          .delete(affinity.value._id)
          .pipe(Effect.orDie);
      }

      return { ok: true, removed: true };
    }),
);

const recordSwarmCacheAffinityInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "recordSwarmCacheAffinityInternal",
  ({ peerId, prefixHashes, seq, issuedAtMs, ttlMs, signatureValid, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      if (
        !signatureValid ||
        prefixHashes.length === 0 ||
        issuedAtMs <= 0 ||
        ttlMs <= 0 ||
        ttlMs > PYLON_GOSSIP_MAX_TTL_MS ||
        seq <= 0 ||
        issuedAtMs > nowMs + PYLON_GOSSIP_MAX_SKEW_MS ||
        nowMs > issuedAtMs + ttlMs
      ) {
        return { accepted: false };
      }

      const existing = yield* reader
        .table("meshCacheAffinities")
        .index("by_peerId", (q) => q.eq("peerId", peerId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing) && seq <= existing.value.seq) {
        return { accepted: false };
      }

      const expiresAtMs = issuedAtMs + ttlMs;
      if (Option.isSome(existing)) {
        yield* writer
          .table("meshCacheAffinities")
          .patch(existing.value._id, {
            prefixHashes: [...prefixHashes],
            seq,
            issuedAtMs,
            ttlMs,
            signatureValid,
            updatedAtMs: nowMs,
            expiresAtMs,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("meshCacheAffinities")
          .insert({
            peerId,
            prefixHashes: [...prefixHashes],
            seq,
            issuedAtMs,
            ttlMs,
            signatureValid,
            updatedAtMs: nowMs,
            expiresAtMs,
          })
          .pipe(Effect.orDie);
      }

      return { accepted: true };
    }),
);

const listActiveSwarmPylonsInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "listActiveSwarmPylonsInternal",
  ({ nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const pylons = yield* reader
        .table("meshSwarmPylons")
        .index("by_expiresAtMs", (q) => q.gt("expiresAtMs", nowMs), "desc")
        .take(256)
        .pipe(Effect.orDie);

      const out = [];
      for (const pylon of pylons) {
        const affOpt = yield* reader
          .table("meshCacheAffinities")
          .index("by_peerId", (q) => q.eq("peerId", pylon.pylonId))
          .first()
          .pipe(Effect.orDie);
        const affinity =
          Option.isSome(affOpt) && affOpt.value.expiresAtMs > nowMs
            ? affOpt.value
            : null;
        out.push({ pylon, affinity });
      }
      return out;
    }),
);

const upsertPlaygroundCheckpointInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "upsertPlaygroundCheckpointInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("playgroundCheckpoints")
        .index("by_org_checkpointId", (q) =>
          q.eq("orgId", args.orgId).eq("checkpointId", args.checkpointId),
        )
        .first()
        .pipe(Effect.orDie);

      const docBody = {
        checkpointId: args.checkpointId,
        displayId: args.displayId,
        orgId: args.orgId,
        name: args.name,
        ...(args.description !== undefined ? { description: args.description } : {}),
        baseModel: args.baseModel,
        modelFamily: args.modelFamily,
        mode: args.mode,
        rank: args.rank,
        gcsUri: args.gcsUri,
        sha256: args.sha256,
        ...(args.manifestSig !== undefined ? { manifestSig: args.manifestSig } : {}),
        quarantineStatus: args.quarantineStatus,
        source: args.source,
        createdAt: args.createdAt,
        updatedAtMs: args.updatedAtMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("playgroundCheckpoints")
          .replace(existing.value._id, docBody)
          .pipe(Effect.orDie);
        return yield* reader
          .table("playgroundCheckpoints")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("playgroundCheckpoints")
        .insert(docBody)
        .pipe(Effect.orDie);
      return yield* reader
        .table("playgroundCheckpoints")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const listPlaygroundCheckpointsByOrgInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "listPlaygroundCheckpointsByOrgInternal",
  ({ orgId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("playgroundCheckpoints")
        .index("by_org_created", (q) => q.eq("orgId", orgId), "desc")
        .take(256)
        .pipe(Effect.orDie);
    }),
);

const getPlaygroundCheckpointInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "getPlaygroundCheckpointInternal",
  ({ orgId, checkpointId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("playgroundCheckpoints")
        .index("by_org_checkpointId", (q) =>
          q.eq("orgId", orgId).eq("checkpointId", checkpointId),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

export const meshSettlementAndPylonsLayer = Layer.mergeAll(
  upsertSwarmPylonInternal,
  removeSwarmPylonInternal,
  recordSwarmCacheAffinityInternal,
  listActiveSwarmPylonsInternal,
  upsertPlaygroundCheckpointInternal,
  listPlaygroundCheckpointsByOrgInternal,
  getPlaygroundCheckpointInternal,
);
