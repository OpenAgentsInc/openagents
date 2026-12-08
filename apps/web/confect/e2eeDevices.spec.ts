import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import accountKeyEpochsTable from "./_generated/tables/accountKeyEpochs";
import deviceKeyBundlesTable from "./_generated/tables/deviceKeyBundles";
import devicesTable from "./_generated/tables/devices";
import RequireAccount from "./middleware/RequireAccount.spec";
import { E2eeBundleTargetKindSchema } from "./shared/schemas";

export class E2eeDeviceError extends Schema.TaggedError<
  E2eeDeviceError,
  { readonly brand: unique symbol }
>()("E2eeDeviceError", {
  code: Schema.Literals([
    "INVALID_INPUT",
    "DEVICE_NOT_FOUND",
    "DEVICE_REVOKED",
    "APPROVER_NOT_ACTIVE",
    "EPOCH_CONFLICT",
  ]),
  reason: Schema.String,
}) {}

export const DeviceKeyBundleUploadInputSchema = Schema.Struct({
  targetId: Schema.String,
  targetKind: Schema.optional(E2eeBundleTargetKindSchema),
  wrappedKeyEnvelopeB64: Schema.String,
});

export const RevokeE2eeDeviceResultSchema = Schema.Struct({
  device: devicesTable.Doc,
  epoch: accountKeyEpochsTable.Doc,
  uploadedBundles: Schema.Number,
  revokedSessionCount: Schema.Number,
});

export default GroupSpec.make()
  .middleware(RequireAccount)
  .addFunction(
    FunctionSpec.publicMutation({
      name: "registerE2eeDevice",
      args: () => ({
        deviceId: Schema.String,
        name: Schema.String,
        platform: Schema.String,
        kemPublicKeyB64: Schema.String,
        sigPublicKeyB64: Schema.String,
        /** Optional founding-device bootstrap: initializes Epoch 1 if no active devices exist yet. */
        bootstrapInitialEpoch: Schema.optional(
          Schema.Struct({
            epochDirectoryJson: Schema.String,
            directorySig: Schema.String,
            bundles: Schema.optional(Schema.Array(DeviceKeyBundleUploadInputSchema)),
          }),
        ),
      }),
      returns: () => devicesTable.Doc,
      error: () => E2eeDeviceError,
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "approveE2eeDevice",
      args: () => ({
        deviceId: Schema.String,
        approvedByDeviceId: Schema.String,
        approvalSig: Schema.String,
        /** Optional updated epoch directory + wrapped key bundle for the newly approved device */
        epochUpdate: Schema.optional(
          Schema.Struct({
            epoch: Schema.Number,
            minWriteEpoch: Schema.optional(Schema.Number),
            prevEpochHash: Schema.String,
            epochDirectoryJson: Schema.String,
            directorySig: Schema.String,
            epochHistoryBoxEnc: Schema.optional(Schema.String),
          }),
        ),
        keyBundle: Schema.optional(
          Schema.Struct({
            epoch: Schema.Number,
            wrappedKeyEnvelopeB64: Schema.String,
          }),
        ),
      }),
      returns: () => devicesTable.Doc,
      error: () => E2eeDeviceError,
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "revokeE2eeDevice",
      args: () => ({
        deviceId: Schema.String,
        revokedByDeviceId: Schema.String,
        prevEpochHash: Schema.String,
        epochDirectoryJson: Schema.String,
        directorySig: Schema.String,
        epochHistoryBoxEnc: Schema.optional(Schema.String),
        replacementBundles: Schema.Array(DeviceKeyBundleUploadInputSchema),
        revokedSids: Schema.optional(Schema.Array(Schema.String)),
        reason: Schema.optional(Schema.String),
      }),
      returns: () => RevokeE2eeDeviceResultSchema,
      error: () => E2eeDeviceError,
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listE2eeDevices",
      args: () => ({
        includeRevoked: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(devicesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getEpochChain",
      args: () => ({
        afterEpoch: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(accountKeyEpochsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getDeviceKeyBundle",
      args: () => ({
        epoch: Schema.optional(Schema.Number),
        targetId: Schema.String,
      }),
      returns: () => Schema.NullOr(deviceKeyBundlesTable.Doc),
      error: () => E2eeDeviceError,
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "uploadDeviceKeyBundle",
      args: () => ({
        epoch: Schema.Number,
        targetId: Schema.String,
        targetKind: Schema.optional(E2eeBundleTargetKindSchema),
        wrappedKeyEnvelopeB64: Schema.String,
        createdByDeviceId: Schema.optional(Schema.String),
      }),
      returns: () => deviceKeyBundlesTable.Doc,
      error: () => E2eeDeviceError,
    }),
  );
