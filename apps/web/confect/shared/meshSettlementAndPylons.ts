import { FunctionImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "../_generated/schema";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";
import meshSpec from "../mesh.spec";
import {
  deductAccountCreditsInTx,
  executeCreditGrantInTx,
  parseTeamCreditAccountId,
  readActiveAccountBalanceInTx,
  resolveBillingAccountId,
} from "./credits";

const PYLON_GOSSIP_MAX_TTL_MS = 300_000;
const PYLON_GOSSIP_MAX_SKEW_MS = 30_000;

const settleSwarmTurnAtomicInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "settleSwarmTurnAtomicInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const receiptId = args.receiptId.trim();
      const buyerAccountId = args.buyerAccountId.trim();

      const existing = yield* reader
        .table("swarmTurnSettlements")
        .index("by_receiptId", (q) => q.eq("receiptId", receiptId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return {
          ok: true,
          idempotentReplay: true,
          settlement: existing.value,
        };
      }

      const cleanTeamId =
        args.buyerTeamId && args.buyerTeamId.trim().length > 0
          ? args.buyerTeamId.trim()
          : undefined;
      const billingAccountId = resolveBillingAccountId(
        buyerAccountId,
        cleanTeamId,
      );
      const cleanActorId =
        cleanTeamId !== undefined && parseTeamCreditAccountId(buyerAccountId) === null
          ? buyerAccountId
          : undefined;

      const debitMicros = Math.max(0, Math.trunc(args.totalBuyerDebitMicros));
      const buyerBefore = yield* readActiveAccountBalanceInTx(
        billingAccountId,
        args.nowMs,
      );

      if (
        args.enforceBalance &&
        debitMicros > 0 &&
        buyerBefore.balanceUsdMicros < debitMicros
      ) {
        return {
          ok: false,
          idempotentReplay: false,
          code: "insufficient_credits",
          message: "Insufficient USD credit balance for swarm turn settlement.",
          settlement: null,
        };
      }

      // Pre-validate grant leg IDs before any writes so no partial state can ever occur.
      for (const leg of args.grantLegs) {
        if (
          leg.allocatedMicros <= 0 ||
          leg.isWithheld ||
          leg.role === "platform" ||
          leg.recipientAccountId === null
        ) {
          continue;
        }
        const targetAcct = resolveBillingAccountId(leg.recipientAccountId);
        if (!targetAcct || !leg.legKey.trim() || leg.expiresAtMs <= args.nowMs) {
          return {
            ok: false,
            idempotentReplay: false,
            code: "ledger_unavailable",
            message: `Invalid swarm payout grant leg ${leg.legKey}.`,
            settlement: null,
          };
        }
        const priorGrant = yield* reader
          .table("creditGrants")
          .index("by_grantId", (q) => q.eq("grantId", leg.legKey.trim()))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(priorGrant) && priorGrant.value.accountId !== targetAcct) {
          return {
            ok: false,
            idempotentReplay: false,
            code: "ledger_unavailable",
            message: `Grant ID conflict on ${leg.legKey}.`,
            settlement: null,
          };
        }
      }

      let buyerDebitedMicros = 0;
      let buyerBalanceAfterMicros = buyerBefore.balanceUsdMicros;
      if (debitMicros > 0) {
        const debitRes = yield* deductAccountCreditsInTx(
          billingAccountId,
          debitMicros,
          args.nowMs,
          {
            teamId: cleanTeamId,
            actorAccountId: cleanActorId,
            reason: args.debitReason,
            model: args.model,
            conversationId: args.conversationId,
            turnId: args.turnId,
            stopReason: args.stopReason,
            inputTokens: args.inputTokens,
            outputTokens: args.outputTokens,
            cachedTokens: args.cachedTokens,
          },
        );
        buyerDebitedMicros = debitRes.deductedMicros;
        buyerBalanceAfterMicros = debitRes.balanceUsdMicros;
      }

      const settledLegs: Array<{
        readonly legKey: string;
        readonly role: "worker" | "coordinator" | "validator" | "lora_author" | "platform";
        readonly stageIdx: number;
        readonly recipientAccountId: string | null;
        readonly allocatedMicros: number;
        readonly paidMicros: number;
        readonly withheldMicros: number;
        readonly status: "credited" | "already_credited" | "withheld" | "retained_platform";
      }> = [];

      let totalCreditedMicros = 0;
      let totalWithheldMicros = 0;

      for (const leg of args.grantLegs) {
        if (leg.allocatedMicros <= 0) continue;

        if (leg.isWithheld) {
          totalWithheldMicros += leg.allocatedMicros;
          if (leg.recipientAccountId !== null && leg.recipientAccountId.trim().length > 0) {
            const cleanRecipient = leg.recipientAccountId.trim();
            const priorWithheld = yield* reader
              .table("swarmStrikeWithheldCounts")
              .index("by_accountId", (q) => q.eq("accountId", cleanRecipient))
              .first()
              .pipe(Effect.orDie);
            if (Option.isSome(priorWithheld)) {
              yield* writer
                .table("swarmStrikeWithheldCounts")
                .patch(priorWithheld.value._id, {
                  withheldCount: priorWithheld.value.withheldCount + 1,
                  updatedAtMs: args.nowMs,
                })
                .pipe(Effect.orDie);
            } else {
              yield* writer
                .table("swarmStrikeWithheldCounts")
                .insert({
                  accountId: cleanRecipient,
                  withheldCount: 1,
                  updatedAtMs: args.nowMs,
                })
                .pipe(Effect.orDie);
            }
          }
          settledLegs.push({
            legKey: leg.legKey,
            role: leg.role,
            stageIdx: leg.stageIdx,
            recipientAccountId: leg.recipientAccountId,
            allocatedMicros: leg.allocatedMicros,
            paidMicros: 0,
            withheldMicros: leg.allocatedMicros,
            status: "withheld",
          });
          continue;
        }

        if (leg.role === "platform" || leg.recipientAccountId === null) {
          settledLegs.push({
            legKey: leg.legKey,
            role: "platform",
            stageIdx: 0,
            recipientAccountId: null,
            allocatedMicros: leg.allocatedMicros,
            paidMicros: leg.allocatedMicros,
            withheldMicros: 0,
            status: "retained_platform",
          });
          continue;
        }

        const granted = yield* executeCreditGrantInTx({
          accountId: leg.recipientAccountId,
          grantId: leg.legKey,
          amountMicros: leg.allocatedMicros,
          expiresAtMs: leg.expiresAtMs,
          grantType: leg.grantType,
          reason: leg.reason,
          nowMs: args.nowMs,
        });

        if (!granted.ok) {
          return yield* Effect.die(
            new Error(granted.message ?? `Failed to credit leg ${leg.legKey}`),
          );
        }

        totalCreditedMicros += leg.allocatedMicros;
        // If buyer also received a payout leg on their own account, refresh buyerBalanceAfterMicros!
        if (granted.accountId === billingAccountId) {
          const refreshed = yield* readActiveAccountBalanceInTx(
            billingAccountId,
            args.nowMs,
          );
          buyerBalanceAfterMicros = refreshed.balanceUsdMicros;
        }

        settledLegs.push({
          legKey: leg.legKey,
          role: leg.role,
          stageIdx: leg.stageIdx,
          recipientAccountId: leg.recipientAccountId,
          allocatedMicros: leg.allocatedMicros,
          paidMicros: leg.allocatedMicros,
          withheldMicros: 0,
          status: granted.alreadyGranted ? "already_credited" : "credited",
        });
      }

      const id = yield* writer
        .table("swarmTurnSettlements")
        .insert({
          receiptId,
          verdict: args.verdict,
          buyerAccountId,
          buyerDebitedMicros,
          buyerBalanceAfterMicros,
          plan: {
            ...args.plan,
            stageWorkerMicros: [...args.plan.stageWorkerMicros],
          },
          legs: settledLegs,
          totalCreditedMicros,
          totalWithheldMicros,
          settledAtMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const inserted = yield* reader
        .table("swarmTurnSettlements")
        .get(id)
        .pipe(Effect.orDie);

      return {
        ok: true,
        idempotentReplay: false,
        settlement: inserted,
      };
    }),
);

const getSwarmWithheldCountInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "getSwarmWithheldCountInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const clean = accountId.trim();
      if (!clean) return { accountId: clean, withheldCount: 0 };
      const row = yield* reader
        .table("swarmStrikeWithheldCounts")
        .index("by_accountId", (q) => q.eq("accountId", clean))
        .first()
        .pipe(Effect.orDie);
      return {
        accountId: clean,
        withheldCount: Option.isSome(row) ? row.value.withheldCount : 0,
      };
    }),
);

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
  settleSwarmTurnAtomicInternal,
  getSwarmWithheldCountInternal,
  upsertSwarmPylonInternal,
  removeSwarmPylonInternal,
  recordSwarmCacheAffinityInternal,
  listActiveSwarmPylonsInternal,
  upsertPlaygroundCheckpointInternal,
  listPlaygroundCheckpointsByOrgInternal,
  getPlaygroundCheckpointInternal,
);
