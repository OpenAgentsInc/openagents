import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import e2eeDevicesSpec, { E2eeDeviceError } from "./e2eeDevices.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import { inferBundleTargetKind, isDeviceRevokedDoc } from "./shared/e2eeSync";

const upsertBundleInTx = (args: {
  readonly accountId: string;
  readonly epoch: number;
  readonly targetId: string;
  readonly targetKind?: "device" | "passkey_prf" | "recovery_kit" | undefined;
  readonly wrappedKeyEnvelopeB64: string;
  readonly createdByDeviceId?: string | undefined;
  readonly now: number;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const existing = yield* reader
      .table("deviceKeyBundles")
      .index("by_account_epoch_target", (q) =>
        q
          .eq("accountId", args.accountId)
          .eq("epoch", args.epoch)
          .eq("targetId", args.targetId),
      )
      .first()
      .pipe(Effect.orDie);

    const resolvedKind = args.targetKind ?? inferBundleTargetKind(args.targetId);

    if (Option.isSome(existing)) {
      yield* writer
        .table("deviceKeyBundles")
        .patch(existing.value._id, {
          targetKind: resolvedKind,
          wrappedKeyEnvelopeB64: args.wrappedKeyEnvelopeB64,
          ...(args.createdByDeviceId !== undefined
            ? { createdByDeviceId: args.createdByDeviceId }
            : {}),
          updatedMs: args.now,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("deviceKeyBundles")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }

    const id = yield* writer
      .table("deviceKeyBundles")
      .insert({
        accountId: args.accountId,
        epoch: args.epoch,
        targetId: args.targetId,
        targetKind: resolvedKind,
        wrappedKeyEnvelopeB64: args.wrappedKeyEnvelopeB64,
        ...(args.createdByDeviceId !== undefined
          ? { createdByDeviceId: args.createdByDeviceId }
          : {}),
        createdMs: args.now,
        updatedMs: args.now,
      })
      .pipe(Effect.orDie);

    return yield* reader.table("deviceKeyBundles").get(id).pipe(Effect.orDie);
  });

const registerE2eeDevice = FunctionImpl.make(
  schema,
  e2eeDevicesSpec,
  "registerE2eeDevice",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const deviceId = args.deviceId.trim();
      const name = args.name.trim();
      const platform = args.platform.trim();
      const kemPublicKeyB64 = args.kemPublicKeyB64.trim();
      const sigPublicKeyB64 = args.sigPublicKeyB64.trim();

      if (
        deviceId.length === 0 ||
        name.length === 0 ||
        platform.length === 0 ||
        kemPublicKeyB64.length === 0 ||
        sigPublicKeyB64.length === 0
      ) {
        return yield* E2eeDeviceError.make({
          code: "INVALID_INPUT",
          reason:
            "deviceId, name, platform, kemPublicKeyB64, and sigPublicKeyB64 must be non-empty",
        });
      }

      const existing = yield* reader
        .table("devices")
        .index("by_account_device", (q) =>
          q.eq("accountId", account.accountId).eq("deviceId", deviceId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing) && isDeviceRevokedDoc(existing.value)) {
        return yield* E2eeDeviceError.make({
          code: "DEVICE_REVOKED",
          reason: `Device ${deviceId} is permanently revoked and cannot be re-registered`,
        });
      }

      const now = Date.now();
      const existingActive = yield* reader
        .table("devices")
        .index("by_account_status", (q) =>
          q.eq("accountId", account.accountId).eq("status", "active"),
        )
        .first()
        .pipe(Effect.orDie);

      const isBootstrapFounding =
        args.bootstrapInitialEpoch !== undefined && Option.isNone(existingActive);
      const nextStatus: "active" | "pending" =
        isBootstrapFounding ||
        (Option.isSome(existing) && existing.value.status === "active")
          ? "active"
          : "pending";

      let docId;
      if (Option.isSome(existing)) {
        yield* writer
          .table("devices")
          .patch(existing.value._id, {
            name,
            platform,
            kemPublicKeyB64,
            sigPublicKeyB64,
            status: nextStatus,
            lastSyncMs: now,
          })
          .pipe(Effect.orDie);
        docId = existing.value._id;
      } else {
        docId = yield* writer
          .table("devices")
          .insert({
            accountId: account.accountId,
            deviceId,
            name,
            platform,
            kemPublicKeyB64,
            sigPublicKeyB64,
            status: nextStatus,
            lastCommittedDeviceOpSeq: 0,
            lastSyncMs: now,
            createdMs: now,
          })
          .pipe(Effect.orDie);
      }

      if (isBootstrapFounding && args.bootstrapInitialEpoch !== undefined) {
        const existingEpoch1 = yield* reader
          .table("accountKeyEpochs")
          .index("by_account_epoch", (q) =>
            q.eq("accountId", account.accountId).eq("epoch", 1),
          )
          .first()
          .pipe(Effect.orDie);

        if (Option.isNone(existingEpoch1)) {
          yield* writer
            .table("accountKeyEpochs")
            .insert({
              accountId: account.accountId,
              epoch: 1,
              minWriteEpoch: 1,
              prevEpochHash: "",
              epochDirectoryJson: args.bootstrapInitialEpoch.epochDirectoryJson,
              directorySig: args.bootstrapInitialEpoch.directorySig,
              createdByDeviceId: deviceId,
              createdMs: now,
            })
            .pipe(Effect.orDie);
        }

        for (const bundle of args.bootstrapInitialEpoch.bundles ?? []) {
          yield* upsertBundleInTx({
            accountId: account.accountId,
            epoch: 1,
            targetId: bundle.targetId,
            targetKind: bundle.targetKind,
            wrappedKeyEnvelopeB64: bundle.wrappedKeyEnvelopeB64,
            createdByDeviceId: deviceId,
            now,
          });
        }
      }

      return yield* reader.table("devices").get(docId).pipe(Effect.orDie);
    }),
);

const approveE2eeDevice = FunctionImpl.make(
  schema,
  e2eeDevicesSpec,
  "approveE2eeDevice",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const deviceId = args.deviceId.trim();
      const approverId = args.approvedByDeviceId.trim();
      const approvalSig = args.approvalSig.trim();
      if (deviceId.length === 0 || approverId.length === 0 || approvalSig.length === 0) {
        return yield* E2eeDeviceError.make({
          code: "INVALID_INPUT",
          reason: "deviceId, approvedByDeviceId, and approvalSig are required",
        });
      }

      const targetOpt = yield* reader
        .table("devices")
        .index("by_account_device", (q) =>
          q.eq("accountId", account.accountId).eq("deviceId", deviceId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(targetOpt)) {
        return yield* E2eeDeviceError.make({
          code: "DEVICE_NOT_FOUND",
          reason: `Device ${deviceId} is not registered`,
        });
      }
      if (isDeviceRevokedDoc(targetOpt.value)) {
        return yield* E2eeDeviceError.make({
          code: "DEVICE_REVOKED",
          reason: `Device ${deviceId} is permanently revoked and cannot be approved`,
        });
      }

      const approverOpt = yield* reader
        .table("devices")
        .index("by_account_device", (q) =>
          q.eq("accountId", account.accountId).eq("deviceId", approverId),
        )
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(approverOpt) ||
        approverOpt.value.status !== "active" ||
        isDeviceRevokedDoc(approverOpt.value)
      ) {
        return yield* E2eeDeviceError.make({
          code: "APPROVER_NOT_ACTIVE",
          reason: `Approving device ${approverId} is not an active trusted device`,
        });
      }

      const now = Date.now();
      yield* writer
        .table("devices")
        .patch(targetOpt.value._id, {
          status: "active",
          approvedByDeviceId: approverId,
          approvalSig,
          lastSyncMs: now,
        })
        .pipe(Effect.orDie);

      if (args.epochUpdate !== undefined) {
        const existingEpoch = yield* reader
          .table("accountKeyEpochs")
          .index("by_account_epoch", (q) =>
            q.eq("accountId", account.accountId).eq("epoch", args.epochUpdate!.epoch),
          )
          .first()
          .pipe(Effect.orDie);

        if (Option.isNone(existingEpoch)) {
          yield* writer
            .table("accountKeyEpochs")
            .insert({
              accountId: account.accountId,
              epoch: args.epochUpdate.epoch,
              minWriteEpoch: args.epochUpdate.minWriteEpoch ?? args.epochUpdate.epoch,
              prevEpochHash: args.epochUpdate.prevEpochHash,
              epochDirectoryJson: args.epochUpdate.epochDirectoryJson,
              ...(args.epochUpdate.epochHistoryBoxEnc !== undefined
                ? { epochHistoryBoxEnc: args.epochUpdate.epochHistoryBoxEnc }
                : {}),
              directorySig: args.epochUpdate.directorySig,
              createdByDeviceId: approverId,
              createdMs: now,
            })
            .pipe(Effect.orDie);
        }
      }

      if (args.keyBundle !== undefined) {
        yield* upsertBundleInTx({
          accountId: account.accountId,
          epoch: args.keyBundle.epoch,
          targetId: `dev:${deviceId}`,
          targetKind: "device",
          wrappedKeyEnvelopeB64: args.keyBundle.wrappedKeyEnvelopeB64,
          createdByDeviceId: approverId,
          now,
        });
      }

      return yield* reader
        .table("devices")
        .get(targetOpt.value._id)
        .pipe(Effect.orDie);
    }),
);

const revokeE2eeDevice = FunctionImpl.make(
  schema,
  e2eeDevicesSpec,
  "revokeE2eeDevice",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const targetDeviceId = args.deviceId.trim();
      const revokerDeviceId = args.revokedByDeviceId.trim();
      if (targetDeviceId.length === 0 || revokerDeviceId.length === 0) {
        return yield* E2eeDeviceError.make({
          code: "INVALID_INPUT",
          reason: "deviceId and revokedByDeviceId must be non-empty",
        });
      }
      if (args.directorySig.trim().length === 0 || args.epochDirectoryJson.trim().length === 0) {
        return yield* E2eeDeviceError.make({
          code: "INVALID_INPUT",
          reason: "Signed epochDirectoryJson and directorySig are required for revocation rotation",
        });
      }

      const targetOpt = yield* reader
        .table("devices")
        .index("by_account_device", (q) =>
          q.eq("accountId", account.accountId).eq("deviceId", targetDeviceId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(targetOpt)) {
        return yield* E2eeDeviceError.make({
          code: "DEVICE_NOT_FOUND",
          reason: `Device ${targetDeviceId} not found`,
        });
      }

      const revokerOpt = yield* reader
        .table("devices")
        .index("by_account_device", (q) =>
          q.eq("accountId", account.accountId).eq("deviceId", revokerDeviceId),
        )
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(revokerOpt) ||
        revokerOpt.value.status !== "active" ||
        isDeviceRevokedDoc(revokerOpt.value)
      ) {
        return yield* E2eeDeviceError.make({
          code: "APPROVER_NOT_ACTIVE",
          reason: `Revoking device ${revokerDeviceId} must be an active trusted device`,
        });
      }

      // Reject any replacement bundle accidentally addressed to the revoked device
      const forbiddenTargetId = `dev:${targetDeviceId}`;
      for (const b of args.replacementBundles) {
        if (b.targetId.trim() === forbiddenTargetId) {
          return yield* E2eeDeviceError.make({
            code: "INVALID_INPUT",
            reason: `Replacement key bundles must never target revoked device ${targetDeviceId}`,
          });
        }
      }

      const now = Date.now();

      // 1. Permanently tombstone device row (NEVER delete!)
      const existingRevokedAt = targetOpt.value.revokedAtMs;
      yield* writer
        .table("devices")
        .patch(targetOpt.value._id, {
          status: "revoked",
          revokedAtMs: existingRevokedAt ?? now,
        })
        .pipe(Effect.orDie);

      // 2. Atomically increment accountKeyEpochs (epoch -> epoch + 1, minWriteEpoch = nextEpoch)
      const latestEpochOpt = yield* reader
        .table("accountKeyEpochs")
        .index("by_account_epoch", (q) => q.eq("accountId", account.accountId), "desc")
        .first()
        .pipe(Effect.orDie);

      const nextEpoch = Option.isSome(latestEpochOpt)
        ? latestEpochOpt.value.epoch + 1
        : 2;

      const epochDocId = yield* writer
        .table("accountKeyEpochs")
        .insert({
          accountId: account.accountId,
          epoch: nextEpoch,
          minWriteEpoch: nextEpoch,
          prevEpochHash: args.prevEpochHash,
          epochDirectoryJson: args.epochDirectoryJson,
          ...(args.epochHistoryBoxEnc !== undefined
            ? { epochHistoryBoxEnc: args.epochHistoryBoxEnc }
            : {}),
          directorySig: args.directorySig,
          createdByDeviceId: revokerDeviceId,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      // 3. Upload replacement deviceKeyBundles at nextEpoch for surviving devices & recovery slots
      let uploadedBundles = 0;
      for (const bundle of args.replacementBundles) {
        yield* upsertBundleInTx({
          accountId: account.accountId,
          epoch: nextEpoch,
          targetId: bundle.targetId.trim(),
          targetKind: bundle.targetKind,
          wrappedKeyEnvelopeB64: bundle.wrappedKeyEnvelopeB64,
          createdByDeviceId: revokerDeviceId,
          now,
        });
        uploadedBundles += 1;
      }

      // 4. Push revokedSids into revokedSessions
      let revokedSessionCount = 0;
      for (const rawSid of args.revokedSids ?? []) {
        const sid = rawSid.trim();
        if (sid.length === 0) continue;
        const existingSid = yield* reader
          .table("revokedSessions")
          .index("by_sid", (q) => q.eq("sid", sid))
          .first()
          .pipe(Effect.orDie);
        if (Option.isNone(existingSid)) {
          yield* writer
            .table("revokedSessions")
            .insert({
              sid,
              accountId: account.accountId,
              revokedAtMs: now,
              reason: args.reason ?? `device_revoked:${targetDeviceId}`,
            })
            .pipe(Effect.orDie);
        }
        revokedSessionCount += 1;
      }

      // 5. Unregister any mobilePushDevices row bound to the revoked device
      const pushRow = yield* reader
        .table("mobilePushDevices")
        .index("by_account_device", (q) =>
          q.eq("accountId", account.accountId).eq("deviceId", targetDeviceId),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(pushRow)) {
        yield* writer.table("mobilePushDevices").delete(pushRow.value._id);
      }

      const updatedDevice = yield* reader
        .table("devices")
        .get(targetOpt.value._id)
        .pipe(Effect.orDie);
      const createdEpoch = yield* reader
        .table("accountKeyEpochs")
        .get(epochDocId)
        .pipe(Effect.orDie);

      return {
        device: updatedDevice,
        epoch: createdEpoch,
        uploadedBundles,
        revokedSessionCount,
      };
    }),
);

const listE2eeDevices = FunctionImpl.make(
  schema,
  e2eeDevicesSpec,
  "listE2eeDevices",
  ({ includeRevoked }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("devices")
        .index("by_account", (q) => q.eq("accountId", account.accountId))
        .collect()
        .pipe(Effect.orDie);
      if (includeRevoked === false) {
        return rows.filter((d) => !isDeviceRevokedDoc(d));
      }
      return rows;
    }),
);

const getEpochChain = FunctionImpl.make(
  schema,
  e2eeDevicesSpec,
  "getEpochChain",
  ({ afterEpoch }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("accountKeyEpochs")
        .index(
          "by_account_epoch",
          (q) => {
            const base = q.eq("accountId", account.accountId);
            return afterEpoch !== undefined ? base.gt("epoch", afterEpoch) : base;
          },
          "asc",
        )
        .collect()
        .pipe(Effect.orDie);
    }),
);

const getDeviceKeyBundle = FunctionImpl.make(
  schema,
  e2eeDevicesSpec,
  "getDeviceKeyBundle",
  ({ epoch, targetId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const cleanTarget = targetId.trim();
      if (cleanTarget.length === 0) {
        return yield* E2eeDeviceError.make({
          code: "INVALID_INPUT",
          reason: "targetId must be non-empty",
        });
      }

      if (cleanTarget.startsWith("dev:")) {
        const targetDeviceId = cleanTarget.slice(4);
        const devOpt = yield* reader
          .table("devices")
          .index("by_account_device", (q) =>
            q.eq("accountId", account.accountId).eq("deviceId", targetDeviceId),
          )
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(devOpt) && isDeviceRevokedDoc(devOpt.value)) {
          return yield* E2eeDeviceError.make({
            code: "DEVICE_REVOKED",
            reason: `Device ${targetDeviceId} is revoked and cannot fetch key bundles`,
          });
        }
      }

      let resolvedEpoch = epoch;
      if (resolvedEpoch === undefined) {
        const latest = yield* reader
          .table("accountKeyEpochs")
          .index("by_account_epoch", (q) => q.eq("accountId", account.accountId), "desc")
          .first()
          .pipe(Effect.orDie);
        if (Option.isNone(latest)) return null;
        resolvedEpoch = latest.value.epoch;
      }

      const found = yield* reader
        .table("deviceKeyBundles")
        .index("by_account_epoch_target", (q) =>
          q
            .eq("accountId", account.accountId)
            .eq("epoch", resolvedEpoch!)
            .eq("targetId", cleanTarget),
        )
        .first()
        .pipe(Effect.orDie);

      return Option.getOrNull(found);
    }),
);

const uploadDeviceKeyBundle = FunctionImpl.make(
  schema,
  e2eeDevicesSpec,
  "uploadDeviceKeyBundle",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;

      const cleanTarget = args.targetId.trim();
      if (cleanTarget.length === 0 || args.wrappedKeyEnvelopeB64.trim().length === 0) {
        return yield* E2eeDeviceError.make({
          code: "INVALID_INPUT",
          reason: "targetId and wrappedKeyEnvelopeB64 must be non-empty",
        });
      }
      if (!Number.isInteger(args.epoch) || args.epoch < 1) {
        return yield* E2eeDeviceError.make({
          code: "INVALID_INPUT",
          reason: "epoch must be a positive integer",
        });
      }

      if (cleanTarget.startsWith("dev:")) {
        const targetDeviceId = cleanTarget.slice(4);
        const devOpt = yield* reader
          .table("devices")
          .index("by_account_device", (q) =>
            q.eq("accountId", account.accountId).eq("deviceId", targetDeviceId),
          )
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(devOpt) && isDeviceRevokedDoc(devOpt.value)) {
          return yield* E2eeDeviceError.make({
            code: "DEVICE_REVOKED",
            reason: `Cannot upload key bundle for revoked device ${targetDeviceId}`,
          });
        }
      }

      return yield* upsertBundleInTx({
        accountId: account.accountId,
        epoch: args.epoch,
        targetId: cleanTarget,
        targetKind: args.targetKind,
        wrappedKeyEnvelopeB64: args.wrappedKeyEnvelopeB64.trim(),
        createdByDeviceId: args.createdByDeviceId,
        now: Date.now(),
      });
    }),
);

export default GroupImpl.make(schema, e2eeDevicesSpec).pipe(
  Layer.provide(registerE2eeDevice),
  Layer.provide(approveE2eeDevice),
  Layer.provide(revokeE2eeDevice),
  Layer.provide(listE2eeDevices),
  Layer.provide(getEpochChain),
  Layer.provide(getDeviceKeyBundle),
  Layer.provide(uploadDeviceKeyBundle),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
