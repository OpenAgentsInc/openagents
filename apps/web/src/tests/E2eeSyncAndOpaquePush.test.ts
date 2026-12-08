import { generateKeyPairSync } from "node:crypto";
import { Ref } from "@confect/core";
import workpoolTest from "@convex-dev/workpool/test";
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
import { convexTest } from "convex-test";
import type { UserIdentity } from "convex/server";
import * as Effect from "effect/Effect";
import { afterEach, vi } from "vitest";
import convexSchema from "../../confect/_generated/convexSchema";
import refs from "../../confect/_generated/refs";

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*",
  ]),
  "../../convex/_generated/api.js": async () => ({}),
};

const aliceIdentity: Partial<UserIdentity> = {
  subject: "acct_e2ee_alice",
  issuer: "https://openagents.com",
  email: "alice-e2ee@openagents.com",
  sid: "sid_e2ee_alice_mac",
  tokenIdentifier: "https://openagents.com|acct_e2ee_alice",
};

const { privateKey: TEST_EC_PRIVATE_PEM } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const makeHarness = () => {
  const t = convexTest(convexSchema, confectModules);
  workpoolTest.register(t, "workpool");

  const wrap = (tc: ReturnType<typeof t.withIdentity> | typeof t) => ({
    query: <Q extends Ref.AnyQuery>(ref: Q, ...args: Ref.OptionalArgs<Q>) =>
      Ref.runWithCodec(
        ref,
        (args[0] ?? {}) as Ref.Args<Q>,
        (fnRef, encodedArgs) =>
          (tc.query as (fn: unknown, a: unknown) => Promise<unknown>)(
            fnRef,
            encodedArgs,
          ),
      ),
    mutation: <M extends Ref.AnyMutation>(
      ref: M,
      ...args: Ref.OptionalArgs<M>
    ) =>
      Ref.runWithCodec(
        ref,
        (args[0] ?? {}) as Ref.Args<M>,
        (fnRef, encodedArgs) =>
          (tc.mutation as (fn: unknown, a: unknown) => Promise<unknown>)(
            fnRef,
            encodedArgs,
          ),
      ),
    finishAllScheduledFunctions: (advanceTimers: () => void) =>
      Effect.promise(() => t.finishAllScheduledFunctions(advanceTimers)),
  });

  return {
    ...wrap(t),
    withIdentity: (id: Partial<UserIdentity>) => wrap(t.withIdentity(id)),
    raw: t,
  };
};

interface CapturedFetch {
  readonly url: string;
  readonly body: Record<string, unknown>;
}

const originalFetch = globalThis.fetch;
const savedEnv = { ...process.env };

const restoreTestEnv = () => {
  globalThis.fetch = originalFetch;
  for (const key of [
    "OA_APNS_KEY_ID",
    "OA_APNS_TEAM_ID",
    "OA_APNS_PRIVATE_KEY",
    "OA_APNS_BUNDLE_ID",
    "OA_APNS_ENVIRONMENT",
    "OA_FCM_PROJECT_ID",
    "OA_FCM_ACCESS_TOKEN",
  ]) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.useRealTimers();
};

const configurePushEnv = () => {
  process.env["OA_APNS_KEY_ID"] = "KEY1234567";
  process.env["OA_APNS_TEAM_ID"] = "TEAM123456";
  process.env["OA_APNS_PRIVATE_KEY"] = String(TEST_EC_PRIVATE_PEM);
  process.env["OA_APNS_BUNDLE_ID"] = "com.openagents.mobile";
  process.env["OA_APNS_ENVIRONMENT"] = "production";
  process.env["OA_FCM_PROJECT_ID"] = "openagents-mobile-prod";
  process.env["OA_FCM_ACCESS_TOKEN"] = "fcm_test_token";
};

afterEach(() => {
  restoreTestEnv();
});

describe("Wave E3B Confect E2EE devices, sync epoch/opSeq enforcement & opaque wake push", () => {
  it.effect(
    "enforces e2eeDevices lifecycle, atomic revocation + epoch rotation, DEVICE_REVOKED, EPOCH_STALE, >30d deviceOpSeq replay, and discrete framed ciphertext deltas",
    () =>
      Effect.gen(function* () {
        const h = makeHarness();
        const alice = h.withIdentity(aliceIdentity);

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
        const macDoc = yield* alice.mutation(refs.public.e2eeDevices.registerE2eeDevice, {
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
        });
        expect(macDoc.status).toBe("active");

        // 2. Register pending iPhone + Web B, then Mac approves both with Epoch 1 bundles
        const iphonePending = yield* alice.mutation(
          refs.public.e2eeDevices.registerE2eeDevice,
          {
            deviceId: "dev_iphone",
            name: "iPhone 17 Pro",
            platform: "ios",
            kemPublicKeyB64: bytesToBase64(iphoneKem.publicKey),
            sigPublicKeyB64: bytesToBase64(iphoneSig.publicKey),
          },
        );
        expect(iphonePending.status).toBe("pending");

        const webBPending = yield* alice.mutation(
          refs.public.e2eeDevices.registerE2eeDevice,
          {
            deviceId: "dev_web_b",
            name: "Borrowed Browser",
            platform: "web",
            kemPublicKeyB64: bytesToBase64(webBKem.publicKey),
            sigPublicKeyB64: bytesToBase64(webBSig.publicKey),
          },
        );
        expect(webBPending.status).toBe("pending");

        const iphoneActive = yield* alice.mutation(
          refs.public.e2eeDevices.approveE2eeDevice,
          {
            deviceId: "dev_iphone",
            approvedByDeviceId: "dev_mac",
            approvalSig: "sig_approve_iphone",
            keyBundle: {
              epoch: 1,
              wrappedKeyEnvelopeB64: wrapAsk(ask1, 1, iphoneKem.publicKey),
            },
          },
        );
        expect(iphoneActive.status).toBe("active");
        expect(iphoneActive.approvedByDeviceId).toBe("dev_mac");

        yield* alice.mutation(refs.public.e2eeDevices.approveE2eeDevice, {
          deviceId: "dev_web_b",
          approvedByDeviceId: "dev_mac",
          approvalSig: "sig_approve_web_b",
          keyBundle: {
            epoch: 1,
            wrappedKeyEnvelopeB64: wrapAsk(ask1, 1, webBKem.publicKey),
          },
        });

        const allDevs = yield* alice.query(refs.public.e2eeDevices.listE2eeDevices, {});
        expect(allDevs).toHaveLength(3);

        // 3. Mac revokes Web B -> atomic tombstone + Epoch 1->2 + replacement bundles + revokedSessions
        const revokeRes = yield* alice.mutation(
          refs.public.e2eeDevices.revokeE2eeDevice,
          {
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
          },
        );
        expect(revokeRes.device.status).toBe("revoked");
        expect(typeof revokeRes.device.revokedAtMs).toBe("number");
        expect(revokeRes.epoch.epoch).toBe(2);
        expect(revokeRes.epoch.minWriteEpoch).toBe(2);
        expect(revokeRes.uploadedBundles).toBe(2);
        expect(revokeRes.revokedSessionCount).toBe(1);

        // Verify revokedSessions tombstone was inserted
        const revokedSessionRow = yield* Effect.promise(() =>
          h.raw.run(async (ctx) =>
            ctx.db
              .query("revokedSessions")
              .withIndex("by_sid", (q) => q.eq("sid", "sid_web_b_lost"))
              .first(),
          ),
        );
        expect(revokedSessionRow?.accountId).toBe(aliceIdentity.subject);

        // Revoked Web B CANNOT re-register or fetch bundles
        const reregisterExit = yield* Effect.exit(
          alice.mutation(refs.public.e2eeDevices.registerE2eeDevice, {
            deviceId: "dev_web_b",
            name: "Resurrection Attempt",
            platform: "web",
            kemPublicKeyB64: bytesToBase64(webBKem.publicKey),
            sigPublicKeyB64: bytesToBase64(webBSig.publicKey),
          }),
        );
        expect(reregisterExit._tag).toBe("Failure");

        const webBBundleExit = yield* Effect.exit(
          alice.query(refs.public.e2eeDevices.getDeviceKeyBundle, {
            epoch: 2,
            targetId: "dev:dev_web_b",
          }),
        );
        expect(webBBundleExit._tag).toBe("Failure");

        // 4. Revoked Web B sync attempt -> rejected with DEVICE_REVOKED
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

        const revokedSyncInternal = yield* h.mutation(
          refs.internal.snapshots.applySyncInternal,
          {
            accountId: aliceIdentity.subject!,
            operation: "op_revoked_web_b",
            conversation: "conv_e2ee_1",
            compute: "local",
            encryptionTier: "e2ee_pq",
            keyEpoch: 2,
            ciphertextEnvelope: env1,
            deviceId: "dev_web_b",
            deviceOpSeq: 1,
          },
        );
        expect(revokedSyncInternal.ok).toBe(false);
        expect(revokedSyncInternal.status).toBe(401);
        expect(revokedSyncInternal.code).toBe("DEVICE_REVOKED");

        const revokedPublicSyncExit = yield* Effect.exit(
          alice.mutation(refs.public.sync.applySync, {
            operation: "op_revoked_public",
            conversation: "conv_e2ee_1",
            compute: "local",
            encryptionTier: "e2ee_pq",
            keyEpoch: 2,
            ciphertextEnvelope: env1,
            deviceId: "dev_web_b",
            deviceOpSeq: 1,
          }),
        );
        expect(revokedPublicSyncExit._tag).toBe("Failure");

        // 5. Desynced iPhone writes at stale keyEpoch=1 -> rejected with 409 EPOCH_STALE
        const staleSync = yield* h.mutation(
          refs.internal.snapshots.applySyncInternal,
          {
            accountId: aliceIdentity.subject!,
            operation: "op_iphone_stale_1",
            conversation: "conv_e2ee_1",
            compute: "local",
            encryptionTier: "e2ee_pq",
            keyEpoch: 1,
            ciphertextEnvelope: env1,
            deviceId: "dev_iphone",
            deviceOpSeq: 1,
          },
        );
        expect(staleSync.ok).toBe(false);
        expect(staleSync.status).toBe(409);
        expect(staleSync.code).toBe("EPOCH_STALE");
        expect(staleSync.minWriteEpoch).toBe(2);
        expect(staleSync.currentEpoch).toBe(2);

        // iPhone catches up via getEpochChain + getDeviceKeyBundle and decapsulates ASK_2
        const chain = yield* alice.query(refs.public.e2eeDevices.getEpochChain, {
          afterEpoch: 1,
        });
        expect(chain).toHaveLength(1);
        expect(chain[0]!.epoch).toBe(2);

        const iphoneBundle = yield* alice.query(
          refs.public.e2eeDevices.getDeviceKeyBundle,
          { epoch: 2, targetId: "dev:dev_iphone" },
        );
        expect(iphoneBundle).not.toBeNull();
        const unwrappedAsk2 = openOa3e(
          base64ToBytes(iphoneBundle!.wrappedKeyEnvelopeB64),
          {
            recipientKeyPair: iphoneKem,
            aad: `ask:${aliceIdentity.subject}:e2`,
            provider: nodeOa3eCryptoProvider,
          },
        ).plaintext;
        expect(Buffer.from(unwrappedAsk2).equals(Buffer.from(ask2))).toBe(true);

        // 6. iPhone writes 2 discrete framed ciphertextEnvelope text_delta events at Epoch 2 -> NEVER concatenated!
        const okSync = yield* h.mutation(refs.internal.snapshots.applySyncInternal, {
          accountId: aliceIdentity.subject!,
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
        expect(okSync.ok).toBe(true);
        expect(okSync.reply?.replayed).toBe(false);
        expect(okSync.events).toHaveLength(2);
        expect(okSync.events[0]!.ciphertextEnvelope).toBe(env1);
        expect(okSync.events[1]!.ciphertextEnvelope).toBe(env2);
        expect(okSync.events[0]!.text).toBe("");
        expect(okSync.events[1]!.text).toBe("");

        // Verify both discrete OA3E frames decrypt intact
        expect(
          new TextDecoder().decode(
            openOa3e(base64ToBytes(okSync.events[0]!.ciphertextEnvelope!), {
              epochBaseKey: cdek2,
              aad: "conv_e2ee_1:d1",
            }).plaintext,
          ),
        ).toBe("delta-frame-1");
        expect(
          new TextDecoder().decode(
            openOa3e(base64ToBytes(okSync.events[1]!.ciphertextEnvelope!), {
              epochBaseKey: cdek2,
              aad: "conv_e2ee_1:d2",
            }).plaintext,
          ),
        ).toBe("delta-frame-2");

        // 7. Permanent >30-day deduplication via devices.lastCommittedDeviceOpSeq:
        //    Prune ALL syncOperations rows, then replay deviceOpSeq=1 with a new opId -> STILL replayed: true!
        yield* Effect.promise(() =>
          h.raw.run(async (ctx) => {
            const ops = await ctx.db.query("syncOperations").collect();
            for (const op of ops) await ctx.db.delete(op._id);
          }),
        );

        const replayAfterPrune = yield* h.mutation(
          refs.internal.snapshots.applySyncInternal,
          {
            accountId: aliceIdentity.subject!,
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
        expect(replayAfterPrune.ok).toBe(true);
        expect(replayAfterPrune.reply?.replayed).toBe(true);
        expect(replayAfterPrune.events).toHaveLength(0);

        // 8. Discrete framed streamDeltas -> compactStreamDeltas NEVER concatenates ciphertexts!
        yield* alice.mutation(refs.public.events.appendStreamDelta, {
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
        yield* alice.mutation(refs.public.events.appendStreamDelta, {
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
        const compacted = yield* alice.mutation(
          refs.public.events.compactStreamDeltas,
          {
            conversationId: "conv_e2ee_1",
            turnId: "turn_stream_e2ee",
            compute: "local",
          },
        );
        expect(compacted.compactedDeltas).toBe(2);
        expect(compacted.createdEvents).toBe(2);
      }),
  );

  it.effect(
    "strips all plaintext threadTitle, ev.text, and ev.toolName and emits strictly opaque_wake push payloads for e2ee_pq / ciphertextEnvelope events",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers();
        configurePushEnv();

        const captured: Array<CapturedFetch> = [];
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input.toString();
          const body =
            typeof init?.body === "string"
              ? (JSON.parse(init.body) as Record<string, unknown>)
              : {};
          captured.push({ url, body });
          return new Response(JSON.stringify({ name: "projects/test/messages/1" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as typeof globalThis.fetch;

        const h = makeHarness();
        const alice = h.withIdentity(aliceIdentity);

        // Register iOS + Android mobile push devices
        yield* alice.mutation(refs.public.notifications.registerDevice, {
          deviceId: "ios_e2ee_push",
          platform: "ios",
          bundleId: "com.openagents.mobile",
          apsEnvironment: "production",
          pushToken: "a".repeat(64),
          liveActivityUpdateToken: "b".repeat(64),
        });
        yield* alice.mutation(refs.public.notifications.registerDevice, {
          deviceId: "android_e2ee_push",
          platform: "android",
          pushToken: "fcm_token_e2ee_12345",
        });

        const ask = randomBytes(32);
        const env = bytesToBase64(
          sealOa3e(utf8Encode("secret approval payload"), {
            suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
            epochId: 1,
            epochBaseKey: ask,
            aad: "conv_secret_e2ee",
          }),
        );

        const SECRET_TITLE = "Top Secret Acquisition Plan";
        const SECRET_TEXT = "Authorize wire transfer of $5M";
        const SECRET_TOOL = "wire_transfer_secret_tool";

        // Trigger approval_pending notification on an e2ee_pq conversation
        const syncRes = yield* h.mutation(
          refs.internal.snapshots.applySyncInternal,
          {
            accountId: aliceIdentity.subject!,
            operation: "op_e2ee_push_1",
            conversation: "conv_secret_e2ee",
            turn: "turn_secret_1",
            title: SECRET_TITLE,
            compute: "local",
            encryptionTier: "e2ee_pq",
            keyEpoch: 1,
            ciphertextEnvelope: env,
            events: [
              {
                kind: "approval",
                approvalStatus: "requested",
                ticket: 42,
                text: SECRET_TEXT,
                toolName: SECRET_TOOL,
                encryptionTier: "e2ee_pq",
                keyEpoch: 1,
                ciphertextEnvelope: env,
              },
            ],
          },
        );
        expect(syncRes.ok).toBe(true);
        const expectedEventSeq = syncRes.events[0]!.sequence;

        yield* h.finishAllScheduledFunctions(() => {
          vi.advanceTimersByTime(10_000);
        });

        // 1. Inspect stored notificationDispatches row: zero plaintext!
        const dispatches = yield* Effect.promise(() =>
          h.raw.run(async (ctx) =>
            ctx.db.query("notificationDispatches").collect(),
          ),
        );
        expect(dispatches).toHaveLength(1);
        const dispatch = dispatches[0]!;
        expect(dispatch.deliveryMode).toBe("opaque_wake");
        expect(dispatch.threadTitle).toBe("");
        expect(dispatch.title).toBe("");
        expect(dispatch.body).toBe("");
        expect(JSON.parse(dispatch.opaquePayloadJson!)).toEqual({
          mode: "opaque_wake",
          conversationId: "conv_secret_e2ee",
          eventSeq: expectedEventSeq,
          triggerKind: "approval_pending",
        });

        // 2. Inspect ALL captured APNs + FCM HTTP payloads: zero plaintext leaks!
        expect(captured.length).toBeGreaterThanOrEqual(2);
        const apnsCall = captured.find((c) => c.url.includes("push.apple.com"));
        const fcmCall = captured.find((c) => c.url.includes("fcm.googleapis.com"));
        expect(apnsCall).toBeDefined();
        expect(fcmCall).toBeDefined();

        const serializedAll = JSON.stringify(captured);
        expect(serializedAll).not.toContain(SECRET_TITLE);
        expect(serializedAll).not.toContain(SECRET_TEXT);
        expect(serializedAll).not.toContain(SECRET_TOOL);

        // APNs payload has no alert plaintext and exact opaque_wake openagents block
        expect((apnsCall!.body["aps"] as Record<string, unknown>)["alert"]).toBeUndefined();
        expect(apnsCall!.body["openagents"]).toEqual({
          mode: "opaque_wake",
          conversationId: "conv_secret_e2ee",
          eventSeq: expectedEventSeq,
          triggerKind: "approval_pending",
        });

        // FCM payload is data-only with zero notification block and exact opaque_wake fields
        const fcmMsg = fcmCall!.body["message"] as Record<string, unknown>;
        expect(fcmMsg["notification"]).toBeUndefined();
        expect(fcmMsg["data"]).toEqual({
          mode: "opaque_wake",
          conversationId: "conv_secret_e2ee",
          eventSeq: String(expectedEventSeq),
          triggerKind: "approval_pending",
        });
      }),
  );
});
