import { generateKeyPairSync } from "node:crypto";
import {
  deriveConversationDek,
  generateDeviceKeyPair,
  generateRecoveryKey256,
  unwrapDeviceEpochKey,
} from "@openagentsinc/shared/e2ee-key-hierarchy.ts";
import {
  base64ToBytes,
  openOa3e,
  randomBytes,
} from "@openagentsinc/shared/e2ee-v3.ts";
import { createNodeOa3eCryptoProvider } from "@openagentsinc/shared/node/e2ee-v3-node.ts";
import type { OutboxDeliveryOutcome } from "@openagentsinc/shared/offline-outbox-core.ts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  E2eeDeviceManager,
  encodeEncryptedTurnPayload,
  type E2eeApplySyncInput,
  type E2eeDeviceDoc,
  type E2eeEpochDoc,
  type E2eeKeyBundleDoc,
  type E2eeRpcTransport,
} from "../client/services/E2eeDeviceManager.ts";
import {
  createEffuseWebSyncRuntime,
  dispatchEffuseSyncRpc,
  SyncRpcHttpError,
} from "../server/createServerLayer.ts";
import {
  decodeRowFromSql,
  deviceKeyBundlesTable,
  devicesTable,
  turnEventsTable,
} from "../server/db/index.ts";

const aliceIdentity = {
  subject: "acct_wave_e4_alice",
  issuer: "https://openagents.com",
  email: "alice-wave-e4@openagents.com",
  sid: "sid_desktop_a",
  tokenIdentifier: "https://openagents.com|acct_wave_e4_alice",
};

const { privateKey: TEST_EC_PRIVATE_PEM } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

interface CapturedPushRequest {
  readonly url: string;
  readonly body: Record<string, unknown>;
}

const originalFetch = globalThis.fetch;
const savedEnv = { ...process.env };

const configureOpaquePushEnv = () => {
  process.env["OA_APNS_KEY_ID"] = "KEYE412345";
  process.env["OA_APNS_TEAM_ID"] = "TEAME41234";
  process.env["OA_APNS_PRIVATE_KEY"] = String(TEST_EC_PRIVATE_PEM);
  process.env["OA_APNS_BUNDLE_ID"] = "com.openagents.mobile";
  process.env["OA_APNS_ENVIRONMENT"] = "production";
  process.env["OA_FCM_PROJECT_ID"] = "openagents-mobile-prod";
  process.env["OA_FCM_ACCESS_TOKEN"] = "fcm_e4_token";
};

afterEach(() => {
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
});

const makeHarness = async () => {
  const syncRuntime = createEffuseWebSyncRuntime({ env: { APP_ENV: "development" } });
  const booted = await Effect.runPromise(syncRuntime.ensureBooted);

  const makeClient = (subject: string) => {
    const actor = {
      id: subject,
      accountId: subject,
      email: aliceIdentity.email,
      sessionId: aliceIdentity.sid,
      isInternalAdmin: false,
      authMethod: "session_cookie" as const,
    };
    return {
      query: <T = unknown>(path: string, args: Record<string, unknown> = {}) =>
        dispatchEffuseSyncRpc({
          kind: "query",
          path,
          args,
          actor,
          booted,
          requestOrigin: "http://localhost",
        }) as Effect.Effect<T, SyncRpcHttpError>,
      mutation: <T = unknown>(path: string, args: Record<string, unknown> = {}) =>
        dispatchEffuseSyncRpc({
          kind: "mutate",
          path,
          args,
          actor,
          booted,
          requestOrigin: "http://localhost",
        }) as Effect.Effect<T, SyncRpcHttpError>,
    };
  };

  return {
    booted,
    withIdentity: (id: { readonly subject?: string | undefined }) =>
      makeClient(id.subject ?? aliceIdentity.subject),
    close: () => syncRuntime.close(),
  };
};

type Harness = Awaited<ReturnType<typeof makeHarness>>;
type ScopedClient = ReturnType<Harness["withIdentity"]>;

const extractTaggedError = (cause: Cause.Cause<unknown>): Record<string, unknown> | null => {
  const squashed = Cause.squash(cause);
  if (squashed instanceof SyncRpcHttpError && typeof squashed.errorData === "object" && squashed.errorData !== null) {
    return squashed.errorData as Record<string, unknown>;
  }
  if (typeof squashed === "object" && squashed !== null) {
    return squashed as Record<string, unknown>;
  }
  return null;
};

/**
 * Bridges real `E2eeDeviceManager` RPC calls directly onto the live Effuse
 * `e2eeDevices:*` and `sync:applySync` public mutations/queries.
 */
const makeConvexE2eeRpc = (
  client: ScopedClient,
  opts?: {
    readonly isOnline?: () => boolean;
    readonly onOutcome?: (outcome: OutboxDeliveryOutcome) => void;
  },
): E2eeRpcTransport => ({
  registerE2eeDevice: async (args) =>
    (await Effect.runPromise(
      client.mutation("e2eeDevices:registerE2eeDevice", args as unknown as Record<string, unknown>),
    )) as unknown as E2eeDeviceDoc,

  approveE2eeDevice: async (args) =>
    (await Effect.runPromise(
      client.mutation("e2eeDevices:approveE2eeDevice", args as unknown as Record<string, unknown>),
    )) as unknown as E2eeDeviceDoc,

  revokeE2eeDevice: async (args) =>
    (await Effect.runPromise(
      client.mutation("e2eeDevices:revokeE2eeDevice", args as unknown as Record<string, unknown>),
    )) as unknown as {
      readonly device: E2eeDeviceDoc;
      readonly epoch: E2eeEpochDoc;
      readonly uploadedBundles: number;
      readonly revokedSessionCount: number;
    },

  listE2eeDevices: async (args) =>
    (await Effect.runPromise(
      client.query("e2eeDevices:listE2eeDevices", (args ?? {}) as Record<string, unknown>),
    )) as unknown as ReadonlyArray<E2eeDeviceDoc>,

  getEpochChain: async (args) =>
    (await Effect.runPromise(
      client.query("e2eeDevices:getEpochChain", (args ?? {}) as Record<string, unknown>),
    )) as unknown as ReadonlyArray<E2eeEpochDoc>,

  getDeviceKeyBundle: async (args) =>
    (await Effect.runPromise(
      client.query("e2eeDevices:getDeviceKeyBundle", args as unknown as Record<string, unknown>),
    )) as unknown as E2eeKeyBundleDoc | null,

  uploadDeviceKeyBundle: async (args) =>
    (await Effect.runPromise(
      client.mutation("e2eeDevices:uploadDeviceKeyBundle", args as unknown as Record<string, unknown>),
    )) as unknown as E2eeKeyBundleDoc,

  applyEncryptedSync: async (args: E2eeApplySyncInput): Promise<OutboxDeliveryOutcome> => {
    if (opts?.isOnline && !opts.isOnline()) {
      const offline: OutboxDeliveryOutcome = {
        kind: "retryable_error",
        message: "DEVICE_OFFLINE",
      };
      opts.onOutcome?.(offline);
      return offline;
    }

    const exit = await Effect.runPromise(
      Effect.exit(
        client.mutation<{ readonly replayed: boolean }>(
          "sync:applySync",
          args as unknown as Record<string, unknown>,
        ),
      ),
    );
    if (Exit.isSuccess(exit)) {
      const ok: OutboxDeliveryOutcome = { kind: "ok", replayed: exit.value.replayed };
      opts?.onOutcome?.(ok);
      return ok;
    }
    const errObj = extractTaggedError(exit.cause);
    if (errObj?.["code"] === "EPOCH_STALE" || errObj?.["_tag"] === "EpochStaleError") {
      const stale: OutboxDeliveryOutcome = {
        kind: "epoch_stale",
        minWriteEpoch: Number(errObj["minWriteEpoch"] ?? 2),
        currentEpoch: Number(errObj["currentEpoch"] ?? errObj["minWriteEpoch"] ?? 2),
      };
      opts?.onOutcome?.(stale);
      return stale;
    }
    if (errObj?.["code"] === "DEVICE_REVOKED" || errObj?.["_tag"] === "DeviceRevokedError") {
      const revoked: OutboxDeliveryOutcome = {
        kind: "device_revoked",
        reason: String(errObj["reason"] ?? "DEVICE_REVOKED"),
      };
      opts?.onOutcome?.(revoked);
      return revoked;
    }
    const retry: OutboxDeliveryOutcome = {
      kind: "retryable_error",
      message: String(errObj?.["message"] ?? errObj?.["reason"] ?? "UNKNOWN_SYNC_ERROR"),
    };
    opts?.onOutcome?.(retry);
    return retry;
  },
});

interface DecryptedTurnView {
  readonly sequence: number;
  readonly turnId: string;
  readonly keyEpoch: number;
  readonly deviceId: string;
  readonly text: string;
}

const pullAndDecryptConversation = async (
  client: ScopedClient,
  manager: E2eeDeviceManager,
  conversationId: string,
): Promise<ReadonlyArray<DecryptedTurnView>> => {
  const rows = await Effect.runPromise(
    client.query<
      ReadonlyArray<{
        readonly sequence: number;
        readonly conversationId: string;
        readonly turnId: string;
        readonly keyEpoch?: number;
        readonly deviceId?: string;
        readonly deviceOpSeq?: number;
        readonly ciphertextEnvelope?: string;
      }>
    >("events:listEvents", { conversationId, limit: 200 }),
  );
  const out: Array<DecryptedTurnView> = [];
  for (const ev of rows) {
    if (!ev.ciphertextEnvelope || !ev.keyEpoch || !ev.deviceId || !ev.deviceOpSeq) {
      throw new Error(`Expected E2EE ciphertext fields on turnEvent seq=${ev.sequence}`);
    }
    const aad = `${ev.conversationId}:${ev.turnId}:${ev.keyEpoch}:${ev.deviceId}:${ev.deviceOpSeq}`;
    const rawJson = manager.decryptConversationEnvelope({
      conversationId: ev.conversationId,
      keyEpoch: ev.keyEpoch,
      ciphertextEnvelopeB64: ev.ciphertextEnvelope,
      aad,
    });
    const parsed = JSON.parse(rawJson) as { readonly text: string };
    out.push({
      sequence: ev.sequence,
      turnId: ev.turnId,
      keyEpoch: ev.keyEpoch,
      deviceId: ev.deviceId,
      text: parsed.text,
    });
  }
  return out;
};

describe("Wave E4 Mandatory 3-Device Offline/Desynced E2E Drill", () => {
  it("completes the full 6-step Desktop A + Web B + iOS C E2EE drill with Passkey PRF, 6-digit SAS, Epoch 1->2 revocation, automatic EPOCH_STALE catchup, opaque wake push, and 45-day replay dedup", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    configureOpaquePushEnv();

    const capturedPush: Array<CapturedPushRequest> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};
      capturedPush.push({ url, body });
      return new Response(JSON.stringify({ name: "projects/test/messages/e4" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof globalThis.fetch;

    const provider = createNodeOa3eCryptoProvider();
    const h = await makeHarness();
    const q = h.booted.db.quoteIdent;
    try {
    const alice = h.withIdentity(aliceIdentity);
    const accountId = aliceIdentity.subject!;
    const conversationId = "conv_e4_3device_drill";

    const passkeyPrfSecret = randomBytes(32);
    const recoveryKit = generateRecoveryKey256();
    let iosCOnline = true;
    const iosCSeenOutcomes: Array<OutboxDeliveryOutcome> = [];

    // -----------------------------------------------------------------------
    // STEP 1: Enroll Desktop A (founding), Web B (Passkey PRF), iOS C (6-digit SAS)
    //         Sync 10 encrypted turns across A, B, and C -> assert bit-for-bit convergence
    //         and ZERO plaintext substrings in raw Convex DB rows!
    // -----------------------------------------------------------------------
    const desktopA = new E2eeDeviceManager({
      accountId,
      deviceKeyPair: generateDeviceKeyPair("dev_desktop_a", { provider }),
      deviceName: "MacBook Pro (Desktop A)",
      platform: "desktop_mac",
      rpc: makeConvexE2eeRpc(alice),
      provider,
    });
    const bootstrap = await desktopA.bootstrapFoundingDevice({
      passkeyPrfSlots: [{ credentialId: "cred_passkey_main", prfOutput32: passkeyPrfSecret }],
      recoveryKitSlots: [{ recoveryKey: recoveryKit.formatted }],
    });
    expect(bootstrap.device.status).toBe("active");
    expect(bootstrap.epoch).toBe(1);

    // Web B enrolls via Passkey PRF (zero peer round-trip!)
    const webB = new E2eeDeviceManager({
      accountId,
      deviceKeyPair: generateDeviceKeyPair("dev_web_b", { provider }),
      deviceName: "Chrome Browser (Web B)",
      platform: "web",
      rpc: makeConvexE2eeRpc(alice),
      provider,
    });
    const webBEnrolled = await webB.enrollWithPasskeyPrf({
      credentialId: "cred_passkey_main",
      prfOutput32: passkeyPrfSecret,
    });
    expect(webBEnrolled.device.status).toBe("active");
    expect(webBEnrolled.epoch).toBe(1);

    // iOS C registers pending -> Desktop A approves via 6-digit SAS + signed QR -> iOS C unwraps ASK_1
    const iosC = new E2eeDeviceManager({
      accountId,
      deviceKeyPair: generateDeviceKeyPair("dev_ios_c", { provider }),
      deviceName: "iPhone 17 Pro (iOS C)",
      platform: "ios",
      rpc: makeConvexE2eeRpc(alice, {
        isOnline: () => iosCOnline,
        onOutcome: (o) => iosCSeenOutcomes.push(o),
      }),
      provider,
    });
    const iosPending = await iosC.registerPendingForSasApproval();
    expect(iosPending.device.status).toBe("pending");
    expect(iosPending.sasCode).toMatch(/^\d{3}-\d{3}$/);

    const approvedIos = await desktopA.approvePendingDeviceBySas({
      qrString: iosPending.qrString,
      expectedSasCode: iosPending.sasCode,
    });
    expect(approvedIos.device.status).toBe("active");
    expect(approvedIos.device.approvedByDeviceId).toBe("dev_desktop_a");

    const iosEpoch = await iosC.completeEnrollmentAfterApproval(bootstrap.aikPublicKey);
    expect(iosEpoch).toBe(1);

    // Sync 10 turns across Desktop A (4), Web B (3), and iOS C (3)
    const step1Sentinels: Array<string> = [];
    const authors: ReadonlyArray<E2eeDeviceManager> = [desktopA, webB, iosC];
    for (let i = 1; i <= 10; i++) {
      const author = authors[(i - 1) % 3]!;
      const secretText = `STEP1_TURN_${i}_CONFIDENTIAL_SENTINEL_${author.deviceId}`;
      step1Sentinels.push(secretText);
      await author.enqueueConversationOp({
        opId: `op_step1_t${i}`,
        conversationId,
        turnId: `turn_s1_${i}`,
        plaintext: encodeEncryptedTurnPayload({
          text: secretText,
          role: "user",
          deviceId: author.deviceId,
          clientCreatedMs: 1_700_000_000_000 + i * 1000,
        }),
      });
      const flush = await author.flushOutbox();
      expect(flush.flushed).toBe(1);
      expect(flush.remaining).toBe(0);
    }

    const viewA1 = await pullAndDecryptConversation(alice, desktopA, conversationId);
    const viewB1 = await pullAndDecryptConversation(alice, webB, conversationId);
    const viewC1 = await pullAndDecryptConversation(alice, iosC, conversationId);
    expect(viewA1).toHaveLength(10);
    expect(viewB1).toEqual(viewA1);
    expect(viewC1).toEqual(viewA1);
    expect(viewA1.map((v) => v.text)).toEqual(step1Sentinels);

    // Raw Effuse SQL DB inspection: ZERO plaintext substrings anywhere in stored tables!
    const rawDumpStep1 = await Effect.runPromise(
      Effect.gen(function* () {
        const [convs, turns, events, ops, epochs, bundles] = yield* Effect.all([
          h.booted.db.query(`SELECT * FROM ${q("conversations")}`),
          h.booted.db.query(`SELECT * FROM ${q("turns")}`),
          h.booted.db.query(`SELECT * FROM ${q("turn_events")}`),
          h.booted.db.query(`SELECT * FROM ${q("sync_operations")}`),
          h.booted.db.query(`SELECT * FROM ${q("account_key_epochs")}`),
          h.booted.db.query(`SELECT * FROM ${q("device_key_bundles")}`),
        ]);
        return JSON.stringify({ convs, turns, events, ops, epochs, bundles });
      }),
    );
    for (const s of step1Sentinels) {
      expect(rawDumpStep1).not.toContain(s);
    }

    // -----------------------------------------------------------------------
    // STEP 2: Take iOS C completely offline; queue 5 new encrypted ops on iOS C,
    //         5 on Desktop A, and 2 on Web B.
    // -----------------------------------------------------------------------
    iosCOnline = false;

    const iosOfflineTexts: Array<string> = [];
    for (let i = 1; i <= 5; i++) {
      const text = `IOS_OFFLINE_OP_${i}_SECRET_FLIGHT_MODE_SENTINEL`;
      iosOfflineTexts.push(text);
      await iosC.enqueueConversationOp({
        opId: `op_ios_offline_${i}`,
        conversationId,
        turnId: `turn_ios_off_${i}`,
        plaintext: encodeEncryptedTurnPayload({
          text,
          role: "user",
          deviceId: iosC.deviceId,
          clientCreatedMs: 1_700_000_100_000 + i * 1000,
        }),
      });
    }
    // Attempting flush while offline leaves all 5 safely queued
    const iosOfflineFlush = await iosC.flushOutbox();
    expect(iosOfflineFlush.flushed).toBe(0);
    expect(iosOfflineFlush.remaining).toBe(5);

    const desktopBatchTexts: Array<string> = [];
    for (let i = 1; i <= 5; i++) {
      const text = `DESKTOP_A_BATCH_OP_${i}_SECRET_SENTINEL`;
      desktopBatchTexts.push(text);
      await desktopA.enqueueConversationOp({
        opId: `op_desktop_batch_${i}`,
        conversationId,
        turnId: `turn_desktop_b_${i}`,
        plaintext: encodeEncryptedTurnPayload({
          text,
          role: "user",
          deviceId: desktopA.deviceId,
          clientCreatedMs: 1_700_000_200_000 + i * 1000,
        }),
      });
    }
    const desktopBatchFlush = await desktopA.flushOutbox();
    expect(desktopBatchFlush.flushed).toBe(5);
    expect(desktopBatchFlush.remaining).toBe(0);

    // Queue 2 ops on Web B BEFORE revocation (Web B has not flushed them yet)
    // Snapshot Web B's Epoch 1 ASK before wipe so in Step 4 we can prove cryptographic
    // inability to decrypt Epoch 2 rows even with stolen pre-revocation key material!
    const stolenWebBAsk1 = webB.getEpochKey(1)!;
    expect(stolenWebBAsk1).toHaveLength(32);

    for (let i = 1; i <= 2; i++) {
      await webB.enqueueConversationOp({
        opId: `op_web_b_queued_${i}`,
        conversationId,
        turnId: `turn_web_b_q_${i}`,
        plaintext: encodeEncryptedTurnPayload({
          text: `WEB_B_QUEUED_OP_${i}_MUST_BE_REJECTED`,
          role: "user",
          deviceId: webB.deviceId,
          clientCreatedMs: 1_700_000_250_000 + i * 1000,
        }),
      });
    }
    expect(await webB.outbox.listPending()).toHaveLength(2);

    // -----------------------------------------------------------------------
    // STEP 3: On Desktop A, click Remove Device -> Web B
    //         (Epoch 1 -> Epoch 2 rotation + permanent revokedAtMs tombstone
    //          + wrapped ASK_2 ONLY for Desktop A, iOS C, and Recovery Kit)
    // -----------------------------------------------------------------------
    const revokeRes = await desktopA.revokeDeviceAndRotateEpoch({
      targetDeviceId: "dev_web_b",
      revokedSids: ["sid_web_b_compromised"],
      reason: "user_removed_borrowed_browser",
      recoveryKitSlots: [{ recoveryKey: recoveryKit.formatted }],
    });
    expect(revokeRes.newEpoch).toBe(2);
    expect(revokeRes.uploadedBundles).toBe(3); // dev:dev_desktop_a, dev:dev_ios_c, recovery_kit
    expect(revokeRes.revokedSessionCount).toBe(1);
    expect(desktopA.getCurrentEpoch()).toBe(2);

    // Confirm permanent tombstone in DB & zero bundle for Web B at Epoch 2
    const webBDeviceRow = await Effect.runPromise(
      h.booted.db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("devices")} WHERE ${q("account_id")} = ? AND ${q("device_id")} = ? LIMIT 1`,
          [accountId, "dev_web_b"],
        )
        .pipe(Effect.map((rs) => (rs[0] ? (decodeRowFromSql(devicesTable, rs[0]) as unknown as E2eeDeviceDoc) : null))),
    );
    expect(webBDeviceRow?.status).toBe("revoked");
    expect(typeof webBDeviceRow?.revokedAtMs).toBe("number");

    const epoch2Bundles = await Effect.runPromise(
      h.booted.db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("device_key_bundles")} WHERE ${q("account_id")} = ? AND ${q("epoch")} = ?`,
          [accountId, 2],
        )
        .pipe(Effect.map((rs) => rs.map((r) => decodeRowFromSql(deviceKeyBundlesTable, r) as unknown as E2eeKeyBundleDoc))),
    );
    expect(epoch2Bundles.map((b) => b.targetId).sort()).toEqual([
      "dev:dev_desktop_a",
      "dev:dev_ios_c",
      "recovery_kit",
    ]);

    // Desktop A writes an Epoch 2 turn (with an approval event to also trigger opaque wake push!)
    const EPOCH2_SECRET_TEXT = "EPOCH2_POST_REVOCATION_BOARD_ACQUISITION_SECRET";
    const epoch2Op = await desktopA.enqueueConversationOp({
      opId: "op_desktop_epoch2_approval",
      conversationId,
      turnId: "turn_e2_approval",
      plaintext: encodeEncryptedTurnPayload({
        text: EPOCH2_SECRET_TEXT,
        role: "user",
        deviceId: desktopA.deviceId,
        clientCreatedMs: 1_700_000_300_000,
      }),
    });
    expect(epoch2Op.keyEpoch).toBe(2);

    const epoch2Flush = await desktopA.flushOutbox({
      buildSyncInput: (entry) => ({
        operation: entry.opId,
        conversation: entry.conversationId,
        turn: entry.turnId,
        compute: entry.compute,
        encryptionTier: "e2ee_pq",
        keyEpoch: entry.keyEpoch,
        ciphertextEnvelope: entry.ciphertextEnvelopeB64,
        deviceId: entry.deviceId,
        deviceOpSeq: entry.deviceOpSeq,
        events: [
          {
            kind: "approval",
            approvalStatus: "requested",
            ticket: 99,
            text: "PLAINTEXT_MUST_BE_STRIPPED_BY_SERVER",
            encryptionTier: "e2ee_pq",
            keyEpoch: entry.keyEpoch,
            ciphertextEnvelope: entry.ciphertextEnvelopeB64,
            deviceId: entry.deviceId,
            deviceOpSeq: entry.deviceOpSeq,
            createdMs: entry.createdAtMs,
          },
        ],
      }),
    });
    expect(epoch2Flush.flushed).toBe(1);

    vi.advanceTimersByTime(10_000);

    // -----------------------------------------------------------------------
    // STEP 4: Attempt sync from Web B -> assert DEVICE_REVOKED, zero access
    //         to deviceKeyBundles(2), keys wiped, AND prove Web B mathematically
    //         fails to decrypt Epoch 2 rows even when handed raw DB ciphertexts!
    // -----------------------------------------------------------------------
    const webBFlush = await webB.flushOutbox();
    expect(webBFlush.deviceRevoked).toBe(true);
    expect(webBFlush.flushed).toBe(0);
    expect(webB.isRevoked()).toBe(true);
    expect(webB.getEpochKey(1)).toBeNull();
    expect(webB.getEpochKey(2)).toBeNull();

    // Server refuses deviceKeyBundles(2) for revoked Web B
    const webBBundleExit = await Effect.runPromise(
      Effect.exit(
        alice.query("e2eeDevices:getDeviceKeyBundle", {
          epoch: 2,
          targetId: "dev:dev_web_b",
        }),
      ),
    );
    expect(Exit.isFailure(webBBundleExit)).toBe(true);

    // Even if Web B steals ALL raw Epoch 2 bundles & raw Epoch 2 turnEvent ciphertexts from Effuse DB:
    //   a) Web B's KEM private key CANNOT decapsulate any Epoch 2 deviceKeyBundle
    for (const b of epoch2Bundles) {
      if (b.targetKind !== "device") continue;
      expect(() =>
        unwrapDeviceEpochKey(b.wrappedKeyEnvelopeB64, webB.deviceKeyPair.kem, 2, {
          accountId,
          deviceId: b.targetId.slice(4),
          provider,
        }),
      ).toThrow();
    }
    //   b) Web B's stolen ASK_1 CANNOT decrypt the raw Epoch 2 turnEvent ciphertext
    const rawEpoch2Events = await Effect.runPromise(
      h.booted.db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("turn_events")} WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ?`,
          [accountId, conversationId],
        )
        .pipe(
          Effect.map((rs) =>
            rs.map(
              (r) =>
                decodeRowFromSql<{
                  readonly turnId: string;
                  readonly text: string;
                  readonly keyEpoch?: number;
                  readonly deviceId?: string;
                  readonly deviceOpSeq?: number;
                  readonly ciphertextEnvelope?: string;
                }>(turnEventsTable, r),
            ),
          ),
        ),
    );
    const epoch2EventRow = rawEpoch2Events.find((ev) => ev.keyEpoch === 2)!;
    expect(epoch2EventRow).toBeDefined();
    expect(epoch2EventRow.text).toBe(""); // server stripped plaintext!
    const wrongCdekFromAsk1 = deriveConversationDek(stolenWebBAsk1, conversationId, 2);
    expect(() =>
      openOa3e(base64ToBytes(epoch2EventRow.ciphertextEnvelope!), {
        epochBaseKey: wrongCdekFromAsk1,
        aad: `${conversationId}:${epoch2EventRow.turnId}:2:${epoch2EventRow.deviceId}:${epoch2EventRow.deviceOpSeq}`,
      }),
    ).toThrow(/key commitment verification failed/i);

    // -----------------------------------------------------------------------
    // STEP 5: Bring iOS C back online -> automatic EPOCH_STALE catchup ->
    //         EpochDirectory(2) hybrid Ed25519+ML-DSA-65 + prevEpochHash verification ->
    //         ASK_2 ML-KEM-768 decapsulation -> silent re-seal & flush of all 5 queued ops
    //         with 0 duplicate events & 0 user prompts -> Desktop A & iOS C converge
    //         identically across BOTH Epoch 1 and Epoch 2 history + opaque wake push check!
    // -----------------------------------------------------------------------
    iosCOnline = true;
    expect(iosC.getCurrentEpoch()).toBe(1);

    const iosCatchupFlush = await iosC.flushOutbox();
    expect(iosCatchupFlush.deviceRevoked).toBe(false);
    expect(iosCatchupFlush.epochStale).toBeNull();
    expect(iosCatchupFlush.flushed).toBe(5);
    expect(iosCatchupFlush.replayed).toBe(0);
    expect(iosCatchupFlush.remaining).toBe(0);

    // Confirm iOS C actually encountered EPOCH_STALE from Convex and self-healed to Epoch 2!
    expect(iosCSeenOutcomes.some((o) => o.kind === "epoch_stale" && o.currentEpoch === 2)).toBe(
      true,
    );
    expect(iosC.getCurrentEpoch()).toBe(2);
    expect(iosC.getEpochKey(1)).not.toBeNull();
    expect(iosC.getEpochKey(2)).not.toBeNull();

    // Verify bit-for-bit convergence between Desktop A and iOS C across BOTH Epoch 1 & Epoch 2!
    // Total expected events: 10 (Step 1) + 5 (Desktop A Step 2) + 1 (Desktop A Epoch 2) + 5 (iOS C re-sealed to Epoch 2) = 21
    const finalViewA = await pullAndDecryptConversation(alice, desktopA, conversationId);
    const finalViewC = await pullAndDecryptConversation(alice, iosC, conversationId);
    expect(finalViewA).toHaveLength(21);
    expect(finalViewC).toEqual(finalViewA);

    // Verify all Epoch 1 turns (15) and Epoch 2 turns (6) are present with zero duplicates
    const epoch1Turns = finalViewC.filter((v) => v.keyEpoch === 1);
    const epoch2Turns = finalViewC.filter((v) => v.keyEpoch === 2);
    expect(epoch1Turns).toHaveLength(15);
    expect(epoch2Turns).toHaveLength(6);
    expect(new Set(finalViewC.map((v) => v.turnId)).size).toBe(21);
    for (const expectedText of [...step1Sentinels, ...desktopBatchTexts, EPOCH2_SECRET_TEXT, ...iosOfflineTexts]) {
      expect(finalViewC.some((v) => v.text === expectedText)).toBe(true);
    }

    // Verify raw Effuse SQL DB STILL contains ZERO plaintext across all 21 turns!
    const rawDumpFinal = await Effect.runPromise(
      h.booted.db.query(`SELECT * FROM ${q("turn_events")}`),
    );
    const rawEventsJson = JSON.stringify(rawDumpFinal);
    for (const s of [...step1Sentinels, ...desktopBatchTexts, EPOCH2_SECRET_TEXT, ...iosOfflineTexts]) {
      expect(rawEventsJson).not.toContain(s);
    }
    const serializedPush = JSON.stringify(capturedPush);
    expect(serializedPush).not.toContain(EPOCH2_SECRET_TEXT);
    expect(serializedPush).not.toContain("PLAINTEXT_MUST_BE_STRIPPED_BY_SERVER");

    // -----------------------------------------------------------------------
    // STEP 6: Simulate 45-day offline replay: prune sync_operations table completely,
    //         then replay an already-committed deviceOpSeq from iOS C with a fresh opId ->
    //         assert permanent lastCommittedDeviceOpSeq returns replayed: true & 0 duplicates!
    // -----------------------------------------------------------------------
    const iosDeviceRow = await Effect.runPromise(
      h.booted.db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("devices")} WHERE ${q("account_id")} = ? AND ${q("device_id")} = ? LIMIT 1`,
          [accountId, "dev_ios_c"],
        )
        .pipe(
          Effect.map((rs) =>
            rs[0]
              ? decodeRowFromSql<{ readonly lastCommittedDeviceOpSeq?: number }>(devicesTable, rs[0])
              : null,
          ),
        ),
    );
    const committedSeq = iosDeviceRow?.lastCommittedDeviceOpSeq ?? 0;
    expect(committedSeq).toBeGreaterThanOrEqual(8); // 3 from Step 1 + 5 from Step 5

    // Completely prune sync_operations (simulating >30-day retention expiration)
    const opRowsBefore = await Effect.runPromise(
      h.booted.db.query(`SELECT ${q("id")} FROM ${q("sync_operations")}`),
    );
    expect(opRowsBefore.length).toBeGreaterThan(0);
    await Effect.runPromise(
      h.booted.db.exec(`DELETE FROM ${q("sync_operations")}`, [], { role: "write" }),
    );

    const replayReply = await Effect.runPromise(
      alice.mutation<{ readonly replayed: boolean }>("sync:applySync", {
        operation: "op_ios_45day_replay_fresh_id",
        conversation: conversationId,
        turn: "turn_ios_off_5",
        compute: "local",
        encryptionTier: "e2ee_pq",
        keyEpoch: 2,
        ciphertextEnvelope: epoch2EventRow.ciphertextEnvelope!,
        deviceId: "dev_ios_c",
        deviceOpSeq: committedSeq,
        events: [
          {
            kind: "user_message",
            encryptionTier: "e2ee_pq",
            keyEpoch: 2,
            ciphertextEnvelope: epoch2EventRow.ciphertextEnvelope!,
            deviceId: "dev_ios_c",
            deviceOpSeq: committedSeq,
          },
        ],
      }),
    );
    expect(replayReply.replayed).toBe(true);

    // Confirm ZERO duplicate turnEvents were created (still exactly 21!)
    const afterReplayEvents = await pullAndDecryptConversation(alice, iosC, conversationId);
    expect(afterReplayEvents).toHaveLength(21);
    } finally {
      await h.close();
    }
  });
});
