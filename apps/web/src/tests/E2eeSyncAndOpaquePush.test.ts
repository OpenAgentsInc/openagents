import { describe, expect, it } from "@effect/vitest";
import {
  base64ToBytes,
  bytesToBase64,
  deriveConversationDek,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  openOa3e,
  randomBytes,
  sealOa3e,
} from "@openagentsinc/shared/e2ee-v3.ts";
import { nodeOa3eCryptoProvider } from "@openagentsinc/shared/node/e2ee-v3-node.ts";
import { utf8Encode } from "@openagentsinc/shared/sha256.ts";
import * as Effect from "effect/Effect";
import {
  createEffuseWebSyncRuntime,
  dispatchEffuseSyncRpc,
  SyncRpcHttpError,
} from "../server/createServerLayer.ts";

const aliceIdentity = {
  subject: "acct_e2ee_alice",
  email: "alice-e2ee@openagents.com",
  sid: "sid_e2ee_alice_mac",
};

describe("Wave E3B Effuse E2EE devices, sync epoch/opSeq enforcement", () => {
  it.effect(
    "enforces e2eeDevices lifecycle, atomic revocation + epoch rotation, DEVICE_REVOKED, EPOCH_STALE, >30d deviceOpSeq replay, and discrete framed ciphertext deltas",
    () =>
      Effect.gen(function* () {
        const syncRuntime = createEffuseWebSyncRuntime({ env: { APP_ENV: "development" } });
        try {
          const booted = yield* syncRuntime.ensureBooted;
          const aliceActor = {
            id: aliceIdentity.subject,
            accountId: aliceIdentity.subject,
            email: aliceIdentity.email,
            sessionId: aliceIdentity.sid,
            isInternalAdmin: false,
            authMethod: "session_cookie" as const,
          };
          const q = booted.db.quoteIdent;

          const callQuery = <T = unknown>(path: string, args: Record<string, unknown> = {}) =>
            dispatchEffuseSyncRpc({
              kind: "query",
              path,
              args,
              actor: aliceActor,
              booted,
              requestOrigin: "http://localhost",
            }) as Effect.Effect<T, SyncRpcHttpError>;

          const callMutate = <T = unknown>(path: string, args: Record<string, unknown> = {}) =>
            dispatchEffuseSyncRpc({
              kind: "mutate",
              path,
              args,
              actor: aliceActor,
              booted,
              requestOrigin: "http://localhost",
            }) as Effect.Effect<T, SyncRpcHttpError>;

          // Generate real X25519 + ML-KEM-768 and Ed25519 + ML-DSA-65 keys for 3 devices
          const macKem = nodeOa3eCryptoProvider.generateKemKeyPair("x25519-ml-kem-768");
          const macSig = nodeOa3eCryptoProvider.generateSigKeyPair("ed25519-ml-dsa-65");
          const iphoneKem = nodeOa3eCryptoProvider.generateKemKeyPair("x25519-ml-kem-768");
          const iphoneSig = nodeOa3eCryptoProvider.generateSigKeyPair("ed25519-ml-dsa-65");
          const webBKem = nodeOa3eCryptoProvider.generateKemKeyPair("x25519-ml-kem-768");
          const webBSig = nodeOa3eCryptoProvider.generateSigKeyPair("ed25519-ml-dsa-65");

          const ask1 = randomBytes(32);
          const ask2 = randomBytes(32);

          const wrapAsk = (ask: Uint8Array, epoch: number, recipPub: Uint8Array) =>
            bytesToBase64(
              sealOa3e(ask, {
                suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
                epochId: epoch,
                recipientPublicKeys: [recipPub],
                aad: `ask:${aliceIdentity.subject}:e${epoch}`,
                provider: nodeOa3eCryptoProvider,
              }),
            );

          // 1. Register founding Mac (active) + Epoch 1 bootstrap
          const macDoc = yield* callMutate<{ readonly status: string }>(
            "e2eeDevices:registerE2eeDevice",
            {
              deviceId: "dev_mac",
              name: "MacBook Pro",
              platform: "desktop_mac",
              kemPublicKeyB64: bytesToBase64(macKem.publicKey),
              sigPublicKeyB64: bytesToBase64(macSig.publicKey),
              bootstrapInitialEpoch: {
                epochDirectoryJson: JSON.stringify(["dev_mac"]),
                directorySig: "sig_epoch_1_hybrid",
                bundles: [
                  {
                    targetId: "dev:dev_mac",
                    targetKind: "device",
                    wrappedKeyEnvelopeB64: wrapAsk(ask1, 1, macKem.publicKey),
                  },
                ],
              },
            },
          );
          expect(macDoc.status).toBe("active");

          // 2. Register pending iPhone + Web B, then Mac approves both with Epoch 1 bundles
          const iphonePending = yield* callMutate<{ readonly status: string }>(
            "e2eeDevices:registerE2eeDevice",
            {
              deviceId: "dev_iphone",
              name: "iPhone 17 Pro",
              platform: "ios",
              kemPublicKeyB64: bytesToBase64(iphoneKem.publicKey),
              sigPublicKeyB64: bytesToBase64(iphoneSig.publicKey),
            },
          );
          expect(iphonePending.status).toBe("pending");

          const webBPending = yield* callMutate<{ readonly status: string }>(
            "e2eeDevices:registerE2eeDevice",
            {
              deviceId: "dev_web_b",
              name: "Borrowed Browser",
              platform: "web",
              kemPublicKeyB64: bytesToBase64(webBKem.publicKey),
              sigPublicKeyB64: bytesToBase64(webBSig.publicKey),
            },
          );
          expect(webBPending.status).toBe("pending");

          const iphoneActive = yield* callMutate<{
            readonly status: string;
            readonly approvedByDeviceId?: string;
          }>("e2eeDevices:approveE2eeDevice", {
            deviceId: "dev_iphone",
            approvedByDeviceId: "dev_mac",
            approvalSig: "sig_approve_iphone",
            keyBundle: {
              epoch: 1,
              wrappedKeyEnvelopeB64: wrapAsk(ask1, 1, iphoneKem.publicKey),
            },
          });
          expect(iphoneActive.status).toBe("active");
          expect(iphoneActive.approvedByDeviceId).toBe("dev_mac");

          yield* callMutate("e2eeDevices:approveE2eeDevice", {
            deviceId: "dev_web_b",
            approvedByDeviceId: "dev_mac",
            approvalSig: "sig_approve_web_b",
            keyBundle: {
              epoch: 1,
              wrappedKeyEnvelopeB64: wrapAsk(ask1, 1, webBKem.publicKey),
            },
          });

          const allDevs = yield* callQuery<ReadonlyArray<unknown>>("e2eeDevices:listE2eeDevices");
          expect(allDevs).toHaveLength(3);

          // 3. Mac revokes Web B -> atomic tombstone + Epoch 1->2 + replacement bundles + revoked_sessions
          const revokeRes = yield* callMutate<{
            readonly device: { readonly status: string; readonly revokedAtMs?: number };
            readonly epoch: { readonly epoch: number; readonly minWriteEpoch: number };
            readonly uploadedBundles: number;
            readonly revokedSessionCount: number;
          }>("e2eeDevices:revokeE2eeDevice", {
            deviceId: "dev_web_b",
            revokedByDeviceId: "dev_mac",
            prevEpochHash: "hash_epoch_1",
            epochDirectoryJson: JSON.stringify(["dev_mac", "dev_iphone"]),
            directorySig: "sig_epoch_2_hybrid",
            epochHistoryBoxEnc: bytesToBase64(
              sealOa3e(ask1, {
                suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
                epochId: 2,
                epochBaseKey: ask2,
                aad: "history-box:e2",
              }),
            ),
            replacementBundles: [
              {
                targetId: "dev:dev_mac",
                targetKind: "device",
                wrappedKeyEnvelopeB64: wrapAsk(ask2, 2, macKem.publicKey),
              },
              {
                targetId: "dev:dev_iphone",
                targetKind: "device",
                wrappedKeyEnvelopeB64: wrapAsk(ask2, 2, iphoneKem.publicKey),
              },
            ],
            revokedSids: ["sid_web_b_lost"],
          });
          expect(revokeRes.device.status).toBe("revoked");
          expect(typeof revokeRes.device.revokedAtMs).toBe("number");
          expect(revokeRes.epoch.epoch).toBe(2);
          expect(revokeRes.epoch.minWriteEpoch).toBe(2);
          expect(revokeRes.uploadedBundles).toBe(2);
          expect(revokeRes.revokedSessionCount).toBe(1);

          // Verify revoked_sessions tombstone was inserted in SQL
          const revokedRows = yield* booted.db.query<Record<string, unknown>>(
            `SELECT * FROM ${q("revoked_sessions")} WHERE ${q("sid")} = ? LIMIT 1`,
            ["sid_web_b_lost"],
          );
          expect(revokedRows[0]?.["account_id"]).toBe(aliceIdentity.subject);

          // Revoked Web B CANNOT re-register or fetch bundles
          const reregisterExit = yield* Effect.exit(
            callMutate("e2eeDevices:registerE2eeDevice", {
              deviceId: "dev_web_b",
              name: "Resurrection Attempt",
              platform: "web",
              kemPublicKeyB64: bytesToBase64(webBKem.publicKey),
              sigPublicKeyB64: bytesToBase64(webBSig.publicKey),
            }),
          );
          expect(reregisterExit._tag).toBe("Failure");

          const webBBundleExit = yield* Effect.exit(
            callQuery("e2eeDevices:getDeviceKeyBundle", {
              epoch: 2,
              targetId: "dev:dev_web_b",
            }),
          );
          expect(webBBundleExit._tag).toBe("Failure");

          // 4. Revoked Web B sync attempt -> rejected with DEVICE_REVOKED (401)
          const cdek2 = deriveConversationDek(ask2, "conv_e2ee_1", 2);
          const env1 = bytesToBase64(
            sealOa3e(utf8Encode("delta-frame-1"), {
              suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
              epochId: 2,
              epochBaseKey: cdek2,
              aad: "conv_e2ee_1:d1",
            }),
          );
          const env2 = bytesToBase64(
            sealOa3e(utf8Encode("delta-frame-2"), {
              suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
              epochId: 2,
              epochBaseKey: cdek2,
              aad: "conv_e2ee_1:d2",
            }),
          );

          const revokedErr = yield* Effect.flip(
            callMutate("sync:applySync", {
              operation: "op_revoked_web_b",
              conversation: "conv_e2ee_1",
              compute: "local",
              encryptionTier: "e2ee_pq",
              keyEpoch: 2,
              ciphertextEnvelope: env1,
              deviceId: "dev_web_b",
              deviceOpSeq: 1,
            }),
          );
          expect(revokedErr.status).toBe(401);
          expect((revokedErr.errorData as Record<string, unknown>)?.["code"]).toBe("DEVICE_REVOKED");

          // 5. Desynced iPhone writes at stale keyEpoch=1 -> rejected with 409 EPOCH_STALE
          const staleErr = yield* Effect.flip(
            callMutate("sync:applySync", {
              operation: "op_iphone_stale_1",
              conversation: "conv_e2ee_1",
              compute: "local",
              encryptionTier: "e2ee_pq",
              keyEpoch: 1,
              ciphertextEnvelope: env1,
              deviceId: "dev_iphone",
              deviceOpSeq: 1,
            }),
          );
          expect(staleErr.status).toBe(409);
          const staleData = staleErr.errorData as Record<string, unknown>;
          expect(staleData?.["code"]).toBe("EPOCH_STALE");
          expect(staleData?.["minWriteEpoch"]).toBe(2);
          expect(staleData?.["currentEpoch"]).toBe(2);

          // iPhone catches up via getEpochChain + getDeviceKeyBundle and decapsulates ASK_2
          const chain = yield* callQuery<ReadonlyArray<{ readonly epoch: number }>>(
            "e2eeDevices:getEpochChain",
            { afterEpoch: 1 },
          );
          expect(chain).toHaveLength(1);
          expect(chain[0]!.epoch).toBe(2);

          const iphoneBundle = yield* callQuery<{ readonly wrappedKeyEnvelopeB64: string } | null>(
            "e2eeDevices:getDeviceKeyBundle",
            { epoch: 2, targetId: "dev:dev_iphone" },
          );
          expect(iphoneBundle).not.toBeNull();
          const unwrappedAsk2 = openOa3e(base64ToBytes(iphoneBundle!.wrappedKeyEnvelopeB64), {
            recipientKeyPair: iphoneKem,
            aad: `ask:${aliceIdentity.subject}:e2`,
            provider: nodeOa3eCryptoProvider,
          }).plaintext;
          expect(Buffer.from(unwrappedAsk2).equals(Buffer.from(ask2))).toBe(true);

          // 6. iPhone writes 2 discrete framed ciphertextEnvelope text_delta events at Epoch 2 -> NEVER concatenated!
          const okSync = yield* callMutate<{ readonly replayed: boolean }>("sync:applySync", {
            operation: "op_iphone_e2_seq1",
            conversation: "conv_e2ee_1",
            turn: "turn_e2ee_1",
            compute: "local",
            encryptionTier: "e2ee_pq",
            keyEpoch: 2,
            ciphertextEnvelope: env1,
            deviceId: "dev_iphone",
            deviceOpSeq: 1,
            events: [
              {
                kind: "text_delta",
                text: "plaintext-should-be-cleared",
                encryptionTier: "e2ee_pq",
                keyEpoch: 2,
                ciphertextEnvelope: env1,
              },
              {
                kind: "text_delta",
                text: "plaintext-should-be-cleared-2",
                encryptionTier: "e2ee_pq",
                keyEpoch: 2,
                ciphertextEnvelope: env2,
              },
            ],
          });
          expect(okSync.replayed).toBe(false);

          const savedEvents = yield* callQuery<
            ReadonlyArray<{
              readonly text: string;
              readonly ciphertextEnvelope?: string;
            }>
          >("events:listEvents", { conversationId: "conv_e2ee_1", limit: 50 });
          expect(savedEvents).toHaveLength(2);
          expect(savedEvents[0]!.ciphertextEnvelope).toBe(env1);
          expect(savedEvents[1]!.ciphertextEnvelope).toBe(env2);
          expect(savedEvents[0]!.text).toBe("");
          expect(savedEvents[1]!.text).toBe("");

          expect(
            new TextDecoder().decode(
              openOa3e(base64ToBytes(savedEvents[0]!.ciphertextEnvelope!), {
                epochBaseKey: cdek2,
                aad: "conv_e2ee_1:d1",
              }).plaintext,
            ),
          ).toBe("delta-frame-1");
          expect(
            new TextDecoder().decode(
              openOa3e(base64ToBytes(savedEvents[1]!.ciphertextEnvelope!), {
                epochBaseKey: cdek2,
                aad: "conv_e2ee_1:d2",
              }).plaintext,
            ),
          ).toBe("delta-frame-2");

          // 7. Permanent >30-day deduplication via devices.last_committed_device_op_seq:
          //    Prune ALL sync_operations rows, then replay deviceOpSeq=1 with a new opId -> STILL replayed: true!
          yield* booted.db.exec(`DELETE FROM ${q("sync_operations")}`, [], { role: "write" });

          const replayAfterPrune = yield* callMutate<{ readonly replayed: boolean }>(
            "sync:applySync",
            {
              operation: "op_iphone_e2_seq1_retried_after_45d",
              conversation: "conv_e2ee_1",
              turn: "turn_e2ee_1",
              compute: "local",
              encryptionTier: "e2ee_pq",
              keyEpoch: 2,
              ciphertextEnvelope: env1,
              deviceId: "dev_iphone",
              deviceOpSeq: 1,
            },
          );
          expect(replayAfterPrune.replayed).toBe(true);
          const afterPruneEvents = yield* callQuery<ReadonlyArray<unknown>>("events:listEvents", {
            conversationId: "conv_e2ee_1",
            limit: 50,
          });
          expect(afterPruneEvents).toHaveLength(2);

          // 8. Discrete framed streamDeltas -> compactStreamDeltas NEVER concatenates ciphertexts!
          yield* callMutate("events:appendStreamDelta", {
            conversationId: "conv_e2ee_1",
            turnId: "turn_stream_e2ee",
            kind: "text_delta",
            text: "",
            encryptionTier: "e2ee_pq",
            keyEpoch: 2,
            ciphertextEnvelope: env1,
            deviceId: "dev_iphone",
            deviceOpSeq: 2,
          });
          yield* callMutate("events:appendStreamDelta", {
            conversationId: "conv_e2ee_1",
            turnId: "turn_stream_e2ee",
            kind: "text_delta",
            text: "",
            encryptionTier: "e2ee_pq",
            keyEpoch: 2,
            ciphertextEnvelope: env2,
            deviceId: "dev_iphone",
            deviceOpSeq: 3,
          });
          const compacted = yield* callMutate<{
            readonly compactedDeltas: number;
            readonly createdEvents: number;
          }>("events:compactStreamDeltas", {
            conversationId: "conv_e2ee_1",
            turnId: "turn_stream_e2ee",
            compute: "local",
          });
          expect(compacted.compactedDeltas).toBe(2);
          expect(compacted.createdEvents).toBe(2);
        } finally {
          yield* Effect.promise(() => syncRuntime.close());
        }
      }),
  );
});
