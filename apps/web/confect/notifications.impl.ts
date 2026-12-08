import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import refs from "./_generated/refs";
import schema from "./_generated/schema";
import {
  DatabaseReader,
  DatabaseWriter,
  MutationRunner,
  QueryRunner,
} from "./_generated/services";
import type mobilePushDevicesTable from "./_generated/tables/mobilePushDevices";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import notificationsSpec, {
  type DispatchDeliveryReceipt,
  InvalidPushRegistrationError,
  type MobilePushDevicePublic,
  type MobilePushSettingsResult,
} from "./notifications.spec";
import {
  type ApsEnvironment,
  buildApnsLiveActivityPayload,
  buildLiveActivityAggregate,
  buildResolvedApnsAlertPayload,
  buildResolvedFcmMessagePayload,
  DEFAULT_IOS_BUNDLE_ID,
  DEFAULT_NOTIFICATION_PREFERENCES,
  isAlertableTrigger,
  isTriggerAllowedByPreferences,
  isWithinQuietHours,
  LIVE_ACTIVITY_FRESHLY_ARMED_GRACE_MS,
  type LiveActivityAggregateState,
  maskTokenSuffix,
  type MobilePushPlatform,
  normalizeNotificationPreferences,
  NOTIFICATION_RETENTION_MS,
  type NotificationPreferences,
  type NotificationPreferencesPatch,
  PERMANENT_APNS_TOKEN_REASONS,
  shouldUpdateLiveActivity,
} from "./shared/notifications";
import { scheduleNotificationTransition } from "./shared/notificationTrigger";
import { MAINTENANCE_DELETE_BATCH_SIZE } from "./shared/schemas";

type MobilePushDeviceDoc = typeof mobilePushDevicesTable.Doc.Type;

const cleanOptionalString = (
  raw: string | null | undefined,
  maxLen: number,
): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : undefined;
};

const toPublicDevice = (doc: MobilePushDeviceDoc): MobilePushDevicePublic => ({
  deviceId: doc.deviceId,
  platform: doc.platform,
  deviceName: doc.deviceName ?? null,
  appVersion: doc.appVersion ?? null,
  bundleId: doc.bundleId ?? null,
  apsEnvironment: doc.apsEnvironment ?? null,
  hasPushToken: Boolean(doc.pushToken && doc.pushToken.length > 0),
  pushTokenSuffix: maskTokenSuffix(doc.pushToken),
  hasLiveActivityPushToStartToken: Boolean(
    doc.liveActivityPushToStartToken &&
      doc.liveActivityPushToStartToken.length > 0,
  ),
  hasLiveActivityUpdateToken: Boolean(
    doc.liveActivityUpdateToken && doc.liveActivityUpdateToken.length > 0,
  ),
  liveActivityId: doc.liveActivityId ?? null,
  preferences: doc.preferences,
  lastSeenMs: doc.lastSeenMs,
  updatedMs: doc.updatedMs,
});

const readAccountNotificationPrefs = (accountId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const acct = yield* reader
      .table("accounts")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isSome(acct) && acct.value.preferences?.notifications) {
      return normalizeNotificationPreferences(
        acct.value.preferences.notifications,
      );
    }
    return DEFAULT_NOTIFICATION_PREFERENCES;
  });

const writeAccountNotificationPrefs = (
  accountId: string,
  prefs: NotificationPreferences,
  nowMs: number,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const acct = yield* reader
      .table("accounts")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isSome(acct)) {
      yield* writer
        .table("accounts")
        .patch(acct.value._id, {
          preferences: {
            ...(acct.value.preferences ?? {}),
            notifications: prefs,
          },
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);
    } else {
      yield* writer
        .table("accounts")
        .insert({
          accountId,
          preferences: {
            notifications: prefs,
          },
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);
    }
  });

const getSettingsCore = (
  accountId: string,
): Effect.Effect<MobilePushSettingsResult, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const [accountPrefs, docs] = yield* Effect.all([
      readAccountNotificationPrefs(accountId),
      reader
        .table("mobilePushDevices")
        .index("by_account", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie),
    ]);
    const sorted = [...docs].sort((a, b) => b.updatedMs - a.updatedMs);
    const effectivePrefs =
      sorted[0]?.preferences !== undefined
        ? normalizeNotificationPreferences(sorted[0].preferences)
        : accountPrefs;
    return {
      preferences: effectivePrefs,
      devices: sorted.map(toPublicDevice),
      updatedAtMs: sorted[0]?.updatedMs ?? Date.now(),
    };
  });

const claimUniqueTokens = (params: {
  readonly keepId?: MobilePushDeviceDoc["_id"] | undefined;
  readonly pushToken?: string | undefined;
  readonly liveActivityUpdateToken?: string | undefined;
  readonly nowMs: number;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    if (params.pushToken !== undefined && params.pushToken.length > 0) {
      const duplicates = yield* reader
        .table("mobilePushDevices")
        .index("by_push_token", (q) => q.eq("pushToken", params.pushToken))
        .collect()
        .pipe(Effect.orDie);
      for (const dup of duplicates) {
        if (params.keepId !== undefined && dup._id === params.keepId) continue;
        yield* writer
          .table("mobilePushDevices")
          .patch(dup._id, {
            pushToken: undefined,
            updatedMs: params.nowMs,
          })
          .pipe(Effect.orDie);
      }
    }
    if (
      params.liveActivityUpdateToken !== undefined &&
      params.liveActivityUpdateToken.length > 0
    ) {
      const duplicates = yield* reader
        .table("mobilePushDevices")
        .index("by_live_activity_token", (q) =>
          q.eq("liveActivityUpdateToken", params.liveActivityUpdateToken),
        )
        .collect()
        .pipe(Effect.orDie);
      for (const dup of duplicates) {
        if (params.keepId !== undefined && dup._id === params.keepId) continue;
        yield* writer
          .table("mobilePushDevices")
          .patch(dup._id, {
            liveActivityUpdateToken: undefined,
            liveActivityArmedAtMs: undefined,
            liveActivityEndedAtMs: params.nowMs,
            updatedMs: params.nowMs,
          })
          .pipe(Effect.orDie);
      }
    }
  });

const registerDeviceCore = (params: {
  readonly accountId: string;
  readonly deviceId: string;
  readonly platform: MobilePushPlatform;
  readonly deviceName?: string | undefined;
  readonly appVersion?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly apsEnvironment?: ApsEnvironment | undefined;
  readonly pushToken?: string | null | undefined;
  readonly liveActivityPushToStartToken?: string | null | undefined;
  readonly liveActivityUpdateToken?: string | null | undefined;
  readonly liveActivityId?: string | null | undefined;
  readonly preferences?: NotificationPreferencesPatch | undefined;
}) =>
  Effect.gen(function* () {
    const cleanDeviceId = params.deviceId.trim();
    if (cleanDeviceId.length === 0 || cleanDeviceId.length > 160) {
      return yield* InvalidPushRegistrationError.make({
        reason: "deviceId must be between 1 and 160 characters.",
      });
    }

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = Date.now();

    const existingOpt = yield* reader
      .table("mobilePushDevices")
      .index("by_account_device", (q) =>
        q.eq("accountId", params.accountId).eq("deviceId", cleanDeviceId),
      )
      .first()
      .pipe(Effect.orDie);

    const accountDefaults = yield* readAccountNotificationPrefs(
      params.accountId,
    );

    const pushToken =
      params.pushToken === null
        ? undefined
        : params.pushToken !== undefined
          ? cleanOptionalString(params.pushToken, 512)
          : Option.isSome(existingOpt)
            ? existingOpt.value.pushToken
            : undefined;

    const liveActivityPushToStartToken =
      params.liveActivityPushToStartToken === null
        ? undefined
        : params.liveActivityPushToStartToken !== undefined
          ? cleanOptionalString(params.liveActivityPushToStartToken, 512)
          : Option.isSome(existingOpt)
            ? existingOpt.value.liveActivityPushToStartToken
            : undefined;

    const liveActivityUpdateToken =
      params.liveActivityUpdateToken === null
        ? undefined
        : params.liveActivityUpdateToken !== undefined
          ? cleanOptionalString(params.liveActivityUpdateToken, 512)
          : Option.isSome(existingOpt)
            ? existingOpt.value.liveActivityUpdateToken
            : undefined;

    const liveActivityId =
      params.liveActivityId === null
        ? undefined
        : params.liveActivityId !== undefined
          ? cleanOptionalString(params.liveActivityId, 160)
          : Option.isSome(existingOpt)
            ? existingOpt.value.liveActivityId
            : undefined;

    const deviceName =
      cleanOptionalString(params.deviceName, 120) ??
      (Option.isSome(existingOpt) ? existingOpt.value.deviceName : undefined);
    const appVersion =
      cleanOptionalString(params.appVersion, 64) ??
      (Option.isSome(existingOpt) ? existingOpt.value.appVersion : undefined);
    const bundleId =
      cleanOptionalString(params.bundleId, 160) ??
      (Option.isSome(existingOpt) ? existingOpt.value.bundleId : undefined);
    const apsEnvironment =
      params.apsEnvironment ??
      (Option.isSome(existingOpt)
        ? existingOpt.value.apsEnvironment
        : undefined);

    const basePrefs = Option.isSome(existingOpt)
      ? existingOpt.value.preferences
      : accountDefaults;
    const preferences = normalizeNotificationPreferences(
      basePrefs,
      params.preferences,
    );

    // Preserve original armedAtMs on foreground token refresh for an unchanged Live Activity token
    const prevArmed = Option.isSome(existingOpt)
      ? existingOpt.value.liveActivityArmedAtMs
      : undefined;
    const sameLiveToken =
      Option.isSome(existingOpt) &&
      existingOpt.value.liveActivityUpdateToken !== undefined &&
      existingOpt.value.liveActivityUpdateToken === liveActivityUpdateToken;
    const liveActivityArmedAtMs =
      liveActivityUpdateToken !== undefined
        ? sameLiveToken && prevArmed !== undefined
          ? prevArmed
          : now
        : undefined;

    yield* claimUniqueTokens({
      keepId: Option.isSome(existingOpt) ? existingOpt.value._id : undefined,
      pushToken,
      liveActivityUpdateToken,
      nowMs: now,
    });

    if (Option.isSome(existingOpt)) {
      const tokenChanged =
        existingOpt.value.liveActivityUpdateToken !== liveActivityUpdateToken;
      yield* writer
        .table("mobilePushDevices")
        .patch(existingOpt.value._id, {
          platform: params.platform,
          ...(deviceName !== undefined ? { deviceName } : {}),
          ...(appVersion !== undefined ? { appVersion } : {}),
          ...(bundleId !== undefined ? { bundleId } : {}),
          ...(apsEnvironment !== undefined ? { apsEnvironment } : {}),
          pushToken,
          liveActivityPushToStartToken,
          liveActivityUpdateToken,
          liveActivityId,
          liveActivityArmedAtMs,
          ...(liveActivityUpdateToken !== undefined
            ? { liveActivityEndedAtMs: undefined }
            : {}),
          ...(tokenChanged
            ? {
                lastAggregateJson: undefined,
                lastLiveActivityDeliveryMs: undefined,
              }
            : {}),
          preferences,
          tokenInvalidatedAtMs: undefined,
          lastSeenMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      const updated = yield* reader
        .table("mobilePushDevices")
        .get(existingOpt.value._id)
        .pipe(Effect.orDie);
      return toPublicDevice(updated);
    }

    const id = yield* writer
      .table("mobilePushDevices")
      .insert({
        accountId: params.accountId,
        deviceId: cleanDeviceId,
        platform: params.platform,
        ...(deviceName !== undefined ? { deviceName } : {}),
        ...(appVersion !== undefined ? { appVersion } : {}),
        ...(bundleId !== undefined ? { bundleId } : {}),
        ...(apsEnvironment !== undefined ? { apsEnvironment } : {}),
        ...(pushToken !== undefined ? { pushToken } : {}),
        ...(liveActivityPushToStartToken !== undefined
          ? { liveActivityPushToStartToken }
          : {}),
        ...(liveActivityUpdateToken !== undefined
          ? { liveActivityUpdateToken }
          : {}),
        ...(liveActivityId !== undefined ? { liveActivityId } : {}),
        ...(liveActivityArmedAtMs !== undefined
          ? { liveActivityArmedAtMs }
          : {}),
        preferences,
        lastSeenMs: now,
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    const inserted = yield* reader
      .table("mobilePushDevices")
      .get(id)
      .pipe(Effect.orDie);
    return toPublicDevice(inserted);
  });

const rotateTokensCore = (params: {
  readonly accountId: string;
  readonly deviceId: string;
  readonly pushToken?: string | null | undefined;
  readonly liveActivityPushToStartToken?: string | null | undefined;
  readonly liveActivityUpdateToken?: string | null | undefined;
  readonly liveActivityId?: string | null | undefined;
  readonly apsEnvironment?: ApsEnvironment | undefined;
  readonly bundleId?: string | undefined;
  readonly appVersion?: string | undefined;
}) =>
  Effect.gen(function* () {
    const cleanDeviceId = params.deviceId.trim();
    if (cleanDeviceId.length === 0 || cleanDeviceId.length > 160) {
      return yield* InvalidPushRegistrationError.make({
        reason: "deviceId must be between 1 and 160 characters.",
      });
    }
    const reader = yield* DatabaseReader;
    const existingOpt = yield* reader
      .table("mobilePushDevices")
      .index("by_account_device", (q) =>
        q.eq("accountId", params.accountId).eq("deviceId", cleanDeviceId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(existingOpt)) {
      return yield* InvalidPushRegistrationError.make({
        reason: `Device '${cleanDeviceId}' is not registered.`,
      });
    }

    return yield* registerDeviceCore({
      accountId: params.accountId,
      deviceId: cleanDeviceId,
      platform: existingOpt.value.platform,
      ...(params.appVersion !== undefined
        ? { appVersion: params.appVersion }
        : {}),
      ...(params.bundleId !== undefined ? { bundleId: params.bundleId } : {}),
      ...(params.apsEnvironment !== undefined
        ? { apsEnvironment: params.apsEnvironment }
        : {}),
      ...(params.pushToken !== undefined
        ? { pushToken: params.pushToken }
        : {}),
      ...(params.liveActivityPushToStartToken !== undefined
        ? { liveActivityPushToStartToken: params.liveActivityPushToStartToken }
        : {}),
      ...(params.liveActivityUpdateToken !== undefined
        ? { liveActivityUpdateToken: params.liveActivityUpdateToken }
        : {}),
      ...(params.liveActivityId !== undefined
        ? { liveActivityId: params.liveActivityId }
        : {}),
    });
  });

const updatePreferencesCore = (params: {
  readonly accountId: string;
  readonly deviceId?: string | undefined;
  readonly preferences: NotificationPreferencesPatch;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = Date.now();

    const accountPrefs = yield* readAccountNotificationPrefs(params.accountId);
    const mergedAccountPrefs = normalizeNotificationPreferences(
      accountPrefs,
      params.preferences,
    );

    const targetDeviceId = cleanOptionalString(params.deviceId, 160);
    if (targetDeviceId !== undefined) {
      const existingOpt = yield* reader
        .table("mobilePushDevices")
        .index("by_account_device", (q) =>
          q.eq("accountId", params.accountId).eq("deviceId", targetDeviceId),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existingOpt)) {
        const nextDevicePrefs = normalizeNotificationPreferences(
          existingOpt.value.preferences,
          params.preferences,
        );
        yield* writer
          .table("mobilePushDevices")
          .patch(existingOpt.value._id, {
            preferences: nextDevicePrefs,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }
    } else {
      yield* writeAccountNotificationPrefs(
        params.accountId,
        mergedAccountPrefs,
        now,
      );
      const devices = yield* reader
        .table("mobilePushDevices")
        .index("by_account", (q) => q.eq("accountId", params.accountId))
        .collect()
        .pipe(Effect.orDie);
      for (const dev of devices) {
        const nextDevicePrefs = normalizeNotificationPreferences(
          dev.preferences,
          params.preferences,
        );
        yield* writer
          .table("mobilePushDevices")
          .patch(dev._id, {
            preferences: nextDevicePrefs,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }
    }

    return yield* getSettingsCore(params.accountId);
  });

const unregisterDeviceCore = (accountId: string, deviceId: string) =>
  Effect.gen(function* () {
    const cleanDeviceId = deviceId.trim();
    if (cleanDeviceId.length === 0) return { removed: false };
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("mobilePushDevices")
      .index("by_account_device", (q) =>
        q.eq("accountId", accountId).eq("deviceId", cleanDeviceId),
      )
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return { removed: false };
    yield* writer.table("mobilePushDevices").delete(existing.value._id);
    return { removed: true };
  });

// ---- APNs ES256 JWT & HTTP Transport Helpers (pure WebCrypto, V8 isolate safe) ----

const base64UrlEncode = (bytes: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
};

const base64ToBytes = (b64: string): Uint8Array => {
  const cleaned = b64.replace(/\s+/g, "");
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
};

const pemToPkcs8Bytes = (pem: string): Uint8Array => {
  const stripped = pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
    .replace(/-----END [A-Z0-9 ]+-----/g, "")
    .replace(/\\n/g, "")
    .replace(/\s+/g, "");
  return base64ToBytes(stripped);
};

interface ApnsEnvConfig {
  readonly keyId: string;
  readonly teamId: string;
  readonly privateKeyPem: string;
  readonly defaultBundleId: string;
  readonly defaultEnvironment: ApsEnvironment;
}

const readApnsEnvConfig = (): ApnsEnvConfig | null => {
  const keyId = (process.env["OA_APNS_KEY_ID"] ?? "").trim();
  const teamId = (process.env["OA_APNS_TEAM_ID"] ?? "").trim();
  const privateKeyPem = (process.env["OA_APNS_PRIVATE_KEY"] ?? "").trim();
  if (
    keyId.length === 0 ||
    teamId.length === 0 ||
    privateKeyPem.length === 0
  ) {
    return null;
  }
  const defaultBundleId =
    (process.env["OA_APNS_BUNDLE_ID"] ?? "").trim() || DEFAULT_IOS_BUNDLE_ID;
  const rawEnv = (process.env["OA_APNS_ENVIRONMENT"] ?? "")
    .trim()
    .toLowerCase();
  const defaultEnvironment: ApsEnvironment =
    rawEnv === "sandbox" ? "sandbox" : "production";
  return {
    keyId,
    teamId,
    privateKeyPem,
    defaultBundleId,
    defaultEnvironment,
  };
};

interface FcmEnvConfig {
  readonly projectId: string;
  readonly accessToken: string;
}

const readFcmEnvConfig = (): FcmEnvConfig | null => {
  const projectId = (process.env["OA_FCM_PROJECT_ID"] ?? "").trim();
  const accessToken = (process.env["OA_FCM_ACCESS_TOKEN"] ?? "").trim();
  if (projectId.length === 0 || accessToken.length === 0) {
    return null;
  }
  return { projectId, accessToken };
};

const signApnsJwt = async (
  cfg: ApnsEnvConfig,
  issuedAtEpochSec: number,
): Promise<string> => {
  const encoder = new TextEncoder();
  const headerB64 = base64UrlEncode(
    encoder.encode(JSON.stringify({ alg: "ES256", kid: cfg.keyId })),
  );
  const payloadB64 = base64UrlEncode(
    encoder.encode(
      JSON.stringify({ iss: cfg.teamId, iat: issuedAtEpochSec }),
    ),
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const pkcs8 = pemToPkcs8Bytes(cfg.privateKeyPem);
  const keyBuf = pkcs8.buffer.slice(
    pkcs8.byteOffset,
    pkcs8.byteOffset + pkcs8.byteLength,
  ) as ArrayBuffer;
  const key = await globalThis.crypto.subtle.importKey(
    "pkcs8",
    keyBuf,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const sigBuf = await globalThis.crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(signingInput),
  );
  const sigB64 = base64UrlEncode(new Uint8Array(sigBuf));
  return `${signingInput}.${sigB64}`;
};

const sendApnsRequest = async (input: {
  readonly cfg: ApnsEnvConfig | null;
  readonly token: string;
  readonly bundleId: string | null;
  readonly apsEnvironment: ApsEnvironment | null;
  readonly pushType: "alert" | "liveactivity" | "background";
  readonly priority: "5" | "10";
  readonly collapseId?: string | undefined;
  readonly payload: Record<string, unknown>;
  readonly nowEpochSeconds: number;
}): Promise<{
  readonly transport: "apns" | "dry_run";
  readonly ok: boolean;
  readonly status: number | null;
  readonly reason: string | null;
  readonly tokenInvalidated: boolean;
}> => {
  if (input.cfg === null) {
    return {
      transport: "dry_run",
      ok: true,
      status: 200,
      reason: "dry_run_unconfigured_apns",
      tokenInvalidated: false,
    };
  }
  const env = input.apsEnvironment ?? input.cfg.defaultEnvironment;
  const bundle = input.bundleId?.trim() || input.cfg.defaultBundleId;
  const topic =
    input.pushType === "liveactivity"
      ? `${bundle}.push-type.liveactivity`
      : bundle;
  const host =
    env === "sandbox"
      ? "https://api.sandbox.push.apple.com"
      : "https://api.push.apple.com";

  try {
    const jwt = await signApnsJwt(input.cfg, input.nowEpochSeconds);
    const headers: Record<string, string> = {
      authorization: `bearer ${jwt}`,
      "content-type": "application/json",
      "apns-push-type": input.pushType,
      "apns-priority": input.priority,
      "apns-topic": topic,
      ...(input.collapseId
        ? { "apns-collapse-id": input.collapseId.slice(0, 64) }
        : {}),
    };
    const res = await fetch(`${host}/3/device/${encodeURIComponent(input.token)}`, {
      method: "POST",
      headers,
      body: JSON.stringify(input.payload),
    });
    const text = await res.text().catch(() => "");
    let reason: string | null = null;
    if (text.trim().length > 0) {
      try {
        const parsed = JSON.parse(text) as { reason?: unknown };
        reason = typeof parsed.reason === "string" ? parsed.reason : text;
      } catch {
        reason = text.slice(0, 200);
      }
    }
    const ok = res.status >= 200 && res.status < 300;
    const tokenInvalidated =
      !ok &&
      (res.status === 410 ||
        (res.status === 400 &&
          reason !== null &&
          PERMANENT_APNS_TOKEN_REASONS.has(reason)));
    return {
      transport: "apns",
      ok,
      status: res.status,
      reason,
      tokenInvalidated,
    };
  } catch (err) {
    return {
      transport: "apns",
      ok: false,
      status: null,
      reason: err instanceof Error ? err.message : String(err),
      tokenInvalidated: false,
    };
  }
};

const sendFcmRequest = async (input: {
  readonly cfg: FcmEnvConfig | null;
  readonly payload: Record<string, unknown>;
}): Promise<{
  readonly transport: "fcm" | "dry_run";
  readonly ok: boolean;
  readonly status: number | null;
  readonly reason: string | null;
  readonly tokenInvalidated: boolean;
}> => {
  if (input.cfg === null) {
    return {
      transport: "dry_run",
      ok: true,
      status: 200,
      reason: "dry_run_unconfigured_fcm",
      tokenInvalidated: false,
    };
  }
  try {
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(input.cfg.projectId)}/messages:send`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${input.cfg.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(input.payload),
      },
    );
    const text = await res.text().catch(() => "");
    const ok = res.status >= 200 && res.status < 300;
    const tokenInvalidated =
      !ok &&
      (res.status === 404 ||
        text.includes("UNREGISTERED") ||
        text.includes("INVALID_ARGUMENT"));
    return {
      transport: "fcm",
      ok,
      status: res.status,
      reason: ok ? null : text.slice(0, 200) || `HTTP ${res.status}`,
      tokenInvalidated,
    };
  } catch (err) {
    return {
      transport: "fcm",
      ok: false,
      status: null,
      reason: err instanceof Error ? err.message : String(err),
      tokenInvalidated: false,
    };
  }
};

const JsonUnknownArraySchema = Schema.fromJsonString(Schema.Array(Schema.Unknown));
const JsonObjectSchema = Schema.fromJsonString(Schema.Unknown);

const parsePreviousAggregate = (
  raw: string | null,
): LiveActivityAggregateState | null => {
  if (!raw) return null;
  const decoded = Schema.decodeUnknownOption(JsonObjectSchema)(raw);
  if (Option.isNone(decoded)) return null;
  const parsed = decoded.value as LiveActivityAggregateState | null;
  return parsed && Array.isArray(parsed.activities) ? parsed : null;
};

// ---- Registered Confect Functions ----

const getSettings = FunctionImpl.make(
  schema,
  notificationsSpec,
  "getSettings",
  () =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* getSettingsCore(account.accountId);
    }),
);

const registerDevice = FunctionImpl.make(
  schema,
  notificationsSpec,
  "registerDevice",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* registerDeviceCore({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const rotateTokens = FunctionImpl.make(
  schema,
  notificationsSpec,
  "rotateTokens",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* rotateTokensCore({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const updatePreferences = FunctionImpl.make(
  schema,
  notificationsSpec,
  "updatePreferences",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* updatePreferencesCore({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const unregisterDevice = FunctionImpl.make(
  schema,
  notificationsSpec,
  "unregisterDevice",
  ({ deviceId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* unregisterDeviceCore(account.accountId, deviceId);
    }),
);

const getSettingsInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "getSettingsInternal",
  ({ accountId }) => getSettingsCore(accountId),
);

const registerDeviceInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "registerDeviceInternal",
  (args) => registerDeviceCore(args),
);

const rotateTokensInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "rotateTokensInternal",
  (args) => rotateTokensCore(args),
);

const updatePreferencesInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "updatePreferencesInternal",
  (args) => updatePreferencesCore(args),
);

const unregisterDeviceInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "unregisterDeviceInternal",
  ({ accountId, deviceId }) => unregisterDeviceCore(accountId, deviceId),
);

const enqueueStateTransitionInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "enqueueStateTransitionInternal",
  (args) => scheduleNotificationTransition(args),
);

const loadDispatchContextInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "loadDispatchContextInternal",
  ({ dispatchId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const dispatchOpt = yield* reader
        .table("notificationDispatches")
        .index("by_dispatchId", (q) => q.eq("dispatchId", dispatchId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(dispatchOpt)) return null;
      const d = dispatchOpt.value;

      const [devices, activities] = yield* Effect.all([
        reader
          .table("mobilePushDevices")
          .index("by_account", (q) => q.eq("accountId", d.accountId))
          .collect()
          .pipe(Effect.orDie),
        reader
          .table("mobileThreadActivities")
          .index("by_account", (q) => q.eq("accountId", d.accountId), "desc")
          .take(32)
          .pipe(Effect.orDie),
      ]);

      return {
        dispatchId: d.dispatchId,
        accountId: d.accountId,
        conversationId: d.conversationId,
        projectId: d.projectId ?? null,
        turnId: d.turnId ?? null,
        ticket: d.ticket ?? null,
        threadTitle: d.threadTitle,
        projectTitle: d.projectTitle ?? null,
        triggerKind: d.triggerKind,
        phase: d.phase,
        dedupeKey: d.dedupeKey,
        deepLink: d.deepLink,
        title: d.title,
        body: d.body,
        deliveryMode: d.deliveryMode ?? "standard",
        eventSeq: d.eventSeq ?? null,
        status: d.status,
        workId: d.workId ?? null,
        devices: devices.map((dev) => ({
          deviceId: dev.deviceId,
          platform: dev.platform,
          bundleId: dev.bundleId ?? null,
          apsEnvironment: dev.apsEnvironment ?? null,
          pushToken: dev.pushToken ?? null,
          liveActivityPushToStartToken:
            dev.liveActivityPushToStartToken ?? null,
          liveActivityUpdateToken: dev.liveActivityUpdateToken ?? null,
          liveActivityId: dev.liveActivityId ?? null,
          liveActivityArmedAtMs: dev.liveActivityArmedAtMs ?? null,
          lastAggregateJson: dev.lastAggregateJson ?? null,
          lastLiveActivityDeliveryMs: dev.lastLiveActivityDeliveryMs ?? null,
          preferences: dev.preferences,
        })),
        activities: activities.map((act) => ({
          conversationId: act.conversationId,
          projectId: act.projectId ?? null,
          threadTitle: act.threadTitle,
          projectTitle: act.projectTitle ?? null,
          phase: act.phase,
          status: act.status,
          detail: act.detail ?? null,
          deepLink: act.deepLink,
          updatedAtMs: act.updatedMs,
        })),
      };
    }),
);

const dispatchNotificationActionInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "dispatchNotificationActionInternal",
  ({ dispatchId, nowMs }) =>
    Effect.gen(function* () {
      const { runQuery } = yield* QueryRunner;
      const { runMutation } = yield* MutationRunner;

      const ctx = yield* runQuery(
        refs.internal.notifications.loadDispatchContextInternal,
        { dispatchId },
      ).pipe(Effect.orDie);

      if (ctx === null) {
        return {
          dispatchId,
          status: "suppressed" as const,
          suppressionReason: "missing_dispatch",
          alertCount: 0,
          liveActivityCount: 0,
          deliveriesCount: 0,
        };
      }

      if (ctx.status === "dispatched" || ctx.status === "suppressed") {
        return {
          dispatchId,
          status: ctx.status,
          suppressionReason: null,
          alertCount: 0,
          liveActivityCount: 0,
          deliveriesCount: 0,
        };
      }

      const now =
        nowMs !== undefined && Number.isFinite(nowMs)
          ? Math.floor(nowMs)
          : Date.now();
      const nowEpochSeconds = Math.floor(now / 1_000);
      const apnsCfg = readApnsEnvConfig();
      const fcmCfg = readFcmEnvConfig();

      const aggregate = buildLiveActivityAggregate(ctx.activities, now);
      const alertable = isAlertableTrigger(ctx.triggerKind);

      const deliveries: Array<DispatchDeliveryReceipt> = [];
      const deviceUpdates: Array<{
        readonly deviceId: string;
        readonly lastAggregateJson?: string | null;
        readonly lastLiveActivityDeliveryMs?: number;
        readonly liveActivityEndedAtMs?: number;
        readonly invalidatePushToken?: boolean;
        readonly invalidateLiveActivityToken?: boolean;
        readonly invalidatePushToStartToken?: boolean;
      }> = [];

      let alertCount = 0;
      let liveActivityCount = 0;
      let suppressedByQuietHours = false;
      let suppressedByOptOut = false;
      let suppressedByThrottle = false;

      for (const dev of ctx.devices) {
        const prefs = dev.preferences;
        const allowedByPrefs =
          alertable && isTriggerAllowedByPreferences(prefs, ctx.triggerKind);
        const quiet = isWithinQuietHours(prefs, now);

        if (alertable && !allowedByPrefs) {
          suppressedByOptOut = true;
        }
        if (allowedByPrefs && quiet) {
          suppressedByQuietHours = true;
        }

        const shouldAlertDevice = allowedByPrefs && !quiet;
        const alertDict = shouldAlertDevice
          ? { title: ctx.title, body: ctx.body }
          : null;

        if (dev.platform === "ios") {
          let alertDeliveredViaLiveActivity = false;

          // 1. Live Activity update / start / end (skipped for E2EE opaque wake)
          if (ctx.deliveryMode === "opaque_wake") {
            // Zero plaintext Live Activities for E2EE opaque wake
          } else if (!prefs.liveActivitiesEnabled) {
            if (dev.liveActivityUpdateToken) {
              const built = buildApnsLiveActivityPayload({
                event: "end",
                aggregate: null,
                alert: null,
                nowEpochSeconds,
              });
              const res = yield* Effect.promise(() =>
                sendApnsRequest({
                  cfg: apnsCfg,
                  token: dev.liveActivityUpdateToken!,
                  bundleId: dev.bundleId,
                  apsEnvironment: dev.apsEnvironment,
                  pushType: "liveactivity",
                  priority: built.priority,
                  payload: built.payload,
                  nowEpochSeconds,
                }),
              );
              deliveries.push({
                deviceId: dev.deviceId,
                platform: "ios",
                kind: "live_activity_end",
                transport: res.transport,
                ok: res.ok,
                status: res.status,
                reason: res.reason,
                tokenInvalidated: res.tokenInvalidated,
                payloadJson: JSON.stringify(built.payload),
              });
              if (res.ok) {
                liveActivityCount += 1;
                deviceUpdates.push({
                  deviceId: dev.deviceId,
                  lastAggregateJson: null,
                  lastLiveActivityDeliveryMs: now,
                  liveActivityEndedAtMs: now,
                  invalidateLiveActivityToken: true,
                });
              } else if (res.tokenInvalidated) {
                deviceUpdates.push({
                  deviceId: dev.deviceId,
                  invalidateLiveActivityToken: true,
                });
              }
            }
          } else if (dev.liveActivityUpdateToken) {
            const prevAgg = parsePreviousAggregate(dev.lastAggregateJson);
            if (aggregate === null) {
              const armedRecently =
                dev.liveActivityArmedAtMs !== null &&
                now - dev.liveActivityArmedAtMs <
                  LIVE_ACTIVITY_FRESHLY_ARMED_GRACE_MS;
              if (!armedRecently) {
                const built = buildApnsLiveActivityPayload({
                  event: "end",
                  aggregate: null,
                  alert: null,
                  nowEpochSeconds,
                });
                const res = yield* Effect.promise(() =>
                  sendApnsRequest({
                    cfg: apnsCfg,
                    token: dev.liveActivityUpdateToken!,
                    bundleId: dev.bundleId,
                    apsEnvironment: dev.apsEnvironment,
                    pushType: "liveactivity",
                    priority: built.priority,
                    payload: built.payload,
                    nowEpochSeconds,
                  }),
                );
                deliveries.push({
                  deviceId: dev.deviceId,
                  platform: "ios",
                  kind: "live_activity_end",
                  transport: res.transport,
                  ok: res.ok,
                  status: res.status,
                  reason: res.reason,
                  tokenInvalidated: res.tokenInvalidated,
                  payloadJson: JSON.stringify(built.payload),
                });
                if (res.ok) {
                  liveActivityCount += 1;
                  deviceUpdates.push({
                    deviceId: dev.deviceId,
                    lastAggregateJson: null,
                    lastLiveActivityDeliveryMs: now,
                    liveActivityEndedAtMs: now,
                    invalidateLiveActivityToken: true,
                  });
                } else if (res.tokenInvalidated) {
                  deviceUpdates.push({
                    deviceId: dev.deviceId,
                    invalidateLiveActivityToken: true,
                  });
                }
              }
            } else if (
              shouldUpdateLiveActivity({
                previousAggregate: prevAgg,
                nextAggregate: aggregate,
                lastDeliveryMs: dev.lastLiveActivityDeliveryMs,
                nowMs: now,
              })
            ) {
              const built = buildApnsLiveActivityPayload({
                event: "update",
                aggregate,
                alert: alertDict,
                nowEpochSeconds,
              });
              const res = yield* Effect.promise(() =>
                sendApnsRequest({
                  cfg: apnsCfg,
                  token: dev.liveActivityUpdateToken!,
                  bundleId: dev.bundleId,
                  apsEnvironment: dev.apsEnvironment,
                  pushType: "liveactivity",
                  priority: built.priority,
                  payload: built.payload,
                  nowEpochSeconds,
                }),
              );
              deliveries.push({
                deviceId: dev.deviceId,
                platform: "ios",
                kind: "live_activity_update",
                transport: res.transport,
                ok: res.ok,
                status: res.status,
                reason: res.reason,
                tokenInvalidated: res.tokenInvalidated,
                payloadJson: JSON.stringify(built.payload),
              });
              if (res.ok) {
                liveActivityCount += 1;
                if (alertDict !== null) {
                  alertCount += 1;
                  alertDeliveredViaLiveActivity = true;
                }
                deviceUpdates.push({
                  deviceId: dev.deviceId,
                  lastAggregateJson: JSON.stringify(aggregate),
                  lastLiveActivityDeliveryMs: now,
                });
              } else if (res.tokenInvalidated) {
                deviceUpdates.push({
                  deviceId: dev.deviceId,
                  invalidateLiveActivityToken: true,
                });
              }
            } else {
              suppressedByThrottle = true;
            }
          } else if (
            dev.liveActivityPushToStartToken &&
            aggregate !== null &&
            aggregate.activeCount > 0
          ) {
            const built = buildApnsLiveActivityPayload({
              event: "start",
              aggregate,
              alert: alertDict,
              nowEpochSeconds,
            });
            const res = yield* Effect.promise(() =>
              sendApnsRequest({
                cfg: apnsCfg,
                token: dev.liveActivityPushToStartToken!,
                bundleId: dev.bundleId,
                apsEnvironment: dev.apsEnvironment,
                pushType: "liveactivity",
                priority: built.priority,
                payload: built.payload,
                nowEpochSeconds,
              }),
            );
            deliveries.push({
              deviceId: dev.deviceId,
              platform: "ios",
              kind: "live_activity_start",
              transport: res.transport,
              ok: res.ok,
              status: res.status,
              reason: res.reason,
              tokenInvalidated: res.tokenInvalidated,
              payloadJson: JSON.stringify(built.payload),
            });
            if (res.ok) {
              liveActivityCount += 1;
              if (alertDict !== null) {
                alertCount += 1;
                alertDeliveredViaLiveActivity = true;
              }
              deviceUpdates.push({
                deviceId: dev.deviceId,
                lastAggregateJson: JSON.stringify(aggregate),
                lastLiveActivityDeliveryMs: now,
              });
            } else if (res.tokenInvalidated) {
              deviceUpdates.push({
                deviceId: dev.deviceId,
                invalidatePushToStartToken: true,
              });
            }
          }

          // 2. Standard APNs Push Notification Alert (if not already delivered on this device's Live Activity)
          if (
            dev.pushToken &&
            shouldAlertDevice &&
            !alertDeliveredViaLiveActivity
          ) {
            const resolved = buildResolvedApnsAlertPayload({
              deliveryMode: ctx.deliveryMode,
              eventSeq: ctx.eventSeq,
              title: ctx.title,
              body: ctx.body,
              conversationId: ctx.conversationId,
              projectId: ctx.projectId,
              turnId: ctx.turnId,
              triggerKind: ctx.triggerKind,
              phase: ctx.phase,
              deepLink: ctx.deepLink,
              ...(ctx.ticket !== null ? { ticket: ctx.ticket } : {}),
            });
            const res = yield* Effect.promise(() =>
              sendApnsRequest({
                cfg: apnsCfg,
                token: dev.pushToken!,
                bundleId: dev.bundleId,
                apsEnvironment: dev.apsEnvironment,
                pushType: resolved.pushType,
                priority: resolved.priority,
                collapseId: ctx.conversationId,
                payload: resolved.payload,
                nowEpochSeconds,
              }),
            );
            deliveries.push({
              deviceId: dev.deviceId,
              platform: "ios",
              kind: "push_notification",
              transport: res.transport,
              ok: res.ok,
              status: res.status,
              reason: res.reason,
              tokenInvalidated: res.tokenInvalidated,
              payloadJson: JSON.stringify(resolved.payload),
            });
            if (res.ok) {
              alertCount += 1;
            } else if (res.tokenInvalidated) {
              deviceUpdates.push({
                deviceId: dev.deviceId,
                invalidatePushToken: true,
              });
            }
          }
        } else if (dev.platform === "android" && dev.pushToken) {
          const shouldSendOngoing =
            prefs.liveActivitiesEnabled &&
            (aggregate !== null || dev.lastAggregateJson !== null);
          if (shouldAlertDevice || shouldSendOngoing) {
            const payload = buildResolvedFcmMessagePayload({
              deliveryMode: ctx.deliveryMode,
              eventSeq: ctx.eventSeq,
              token: dev.pushToken,
              title: ctx.title,
              body: ctx.body,
              conversationId: ctx.conversationId,
              projectId: ctx.projectId,
              turnId: ctx.turnId,
              triggerKind: ctx.triggerKind,
              phase: ctx.phase,
              deepLink: ctx.deepLink,
              alert: shouldAlertDevice,
              aggregate: prefs.liveActivitiesEnabled ? aggregate : null,
              nowMs: now,
            });
            const res = yield* Effect.promise(() =>
              sendFcmRequest({ cfg: fcmCfg, payload }),
            );
            deliveries.push({
              deviceId: dev.deviceId,
              platform: "android",
              kind: shouldAlertDevice
                ? "push_notification"
                : aggregate !== null
                  ? "live_activity_update"
                  : "live_activity_end",
              transport: res.transport,
              ok: res.ok,
              status: res.status,
              reason: res.reason,
              tokenInvalidated: res.tokenInvalidated,
              payloadJson: JSON.stringify(payload),
            });
            if (res.ok) {
              if (shouldAlertDevice) alertCount += 1;
              if (shouldSendOngoing) liveActivityCount += 1;
              deviceUpdates.push({
                deviceId: dev.deviceId,
                lastAggregateJson:
                  prefs.liveActivitiesEnabled && aggregate !== null
                    ? JSON.stringify(aggregate)
                    : null,
                lastLiveActivityDeliveryMs: now,
              });
            } else if (res.tokenInvalidated) {
              deviceUpdates.push({
                deviceId: dev.deviceId,
                invalidatePushToken: true,
              });
            }
          }
        }
      }

      const anySuccess = deliveries.some((r) => r.ok);
      const anyAttempt = deliveries.length > 0;
      const finalStatus: "dispatched" | "suppressed" | "failed" = anySuccess
        ? "dispatched"
        : anyAttempt
          ? "failed"
          : "suppressed";

      const suppressionReason: string | null =
        finalStatus === "suppressed"
          ? suppressedByQuietHours
            ? "quiet_hours"
            : suppressedByOptOut
              ? "opted_out"
              : suppressedByThrottle
                ? "throttled"
                : "no_eligible_devices"
          : null;

      yield* runMutation(
        refs.internal.notifications.recordDispatchOutcomeInternal,
        {
          dispatchId,
          status: finalStatus,
          suppressionReason,
          alertCount,
          liveActivityCount,
          deliveriesJson: JSON.stringify(deliveries),
          deviceUpdates,
          dispatchedMs: now,
        },
      ).pipe(Effect.orDie);

      return {
        dispatchId,
        status: finalStatus,
        suppressionReason,
        alertCount,
        liveActivityCount,
        deliveriesCount: deliveries.length,
      };
    }),
);

const recordDispatchOutcomeInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "recordDispatchOutcomeInternal",
  ({
    alertCount,
    deliveriesJson,
    deviceUpdates,
    dispatchedMs,
    dispatchId,
    liveActivityCount,
    status,
    suppressionReason,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const dispatchOpt = yield* reader
        .table("notificationDispatches")
        .index("by_dispatchId", (q) => q.eq("dispatchId", dispatchId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(dispatchOpt)) return null;
      const d = dispatchOpt.value;

      yield* writer
        .table("notificationDispatches")
        .patch(d._id, {
          status,
          ...(suppressionReason !== undefined && suppressionReason !== null
            ? { suppressionReason }
            : {}),
          alertCount,
          liveActivityCount,
          deliveriesJson,
          dispatchedMs,
          updatedMs: dispatchedMs,
        })
        .pipe(Effect.orDie);

      for (const upd of deviceUpdates) {
        const devOpt = yield* reader
          .table("mobilePushDevices")
          .index("by_account_device", (q) =>
            q.eq("accountId", d.accountId).eq("deviceId", upd.deviceId),
          )
          .first()
          .pipe(Effect.orDie);
        if (Option.isNone(devOpt)) continue;
        const endedAt = upd.invalidateLiveActivityToken ? dispatchedMs : upd.liveActivityEndedAtMs;
        const invAt = upd.invalidatePushToken || upd.invalidatePushToStartToken ? dispatchedMs : undefined;
        yield* writer.table("mobilePushDevices").patch(devOpt.value._id, {
          updatedMs: dispatchedMs,
          ...(upd.lastAggregateJson !== undefined
            ? { lastAggregateJson: upd.lastAggregateJson === null ? undefined : upd.lastAggregateJson }
            : {}),
          ...(upd.lastLiveActivityDeliveryMs !== undefined
            ? { lastLiveActivityDeliveryMs: upd.lastLiveActivityDeliveryMs }
            : {}),
          ...(endedAt !== undefined ? { liveActivityEndedAtMs: endedAt } : {}),
          ...(upd.invalidatePushToken ? { pushToken: undefined } : {}),
          ...(upd.invalidateLiveActivityToken
            ? { liveActivityUpdateToken: undefined, liveActivityArmedAtMs: undefined }
            : {}),
          ...(upd.invalidatePushToStartToken ? { liveActivityPushToStartToken: undefined } : {}),
          ...(invAt !== undefined ? { tokenInvalidatedAtMs: invAt } : {}),
        }).pipe(Effect.orDie);
      }

      return null;
    }),
);

const onDispatchWorkCompleteInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "onDispatchWorkCompleteInternal",
  ({ context, result, workId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const dispatchOpt = yield* reader
        .table("notificationDispatches")
        .index("by_dispatchId", (q) => q.eq("dispatchId", context.dispatchId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(dispatchOpt)) return null;
      const d = dispatchOpt.value;
      if (d.workId !== undefined && d.workId !== workId) return null;
      if (d.status === "dispatched" || d.status === "suppressed") return null;

      const now = Date.now();
      if (result.kind === "failed") {
        yield* writer
          .table("notificationDispatches")
          .patch(d._id, {
            status: "failed",
            suppressionReason: result.error.slice(0, 200),
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      } else if (result.kind === "canceled") {
        yield* writer
          .table("notificationDispatches")
          .patch(d._id, {
            status: "suppressed",
            suppressionReason: "canceled",
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }
      return null;
    }),
);

const listDispatchesInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "listDispatchesInternal",
  ({ accountId, conversationId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxItems =
        limit !== undefined && Number.isFinite(limit) && limit > 0
          ? Math.min(Math.floor(limit), 100)
          : 50;
      const docs =
        conversationId !== undefined && conversationId.trim().length > 0
          ? yield* reader
              .table("notificationDispatches")
              .index(
                "by_account_conv",
                (q) =>
                  q
                    .eq("accountId", accountId)
                    .eq("conversationId", conversationId.trim()),
                "desc",
              )
              .take(maxItems)
              .pipe(Effect.orDie)
          : yield* reader
              .table("notificationDispatches")
              .index(
                "by_account_conv",
                (q) => q.eq("accountId", accountId),
                "desc",
              )
              .take(maxItems)
              .pipe(Effect.orDie);

      return docs.map((d) => {
        const deliveries: Array<DispatchDeliveryReceipt> = d.deliveriesJson
          ? Option.match(Schema.decodeUnknownOption(JsonUnknownArraySchema)(d.deliveriesJson), {
              onNone: () => [],
              onSome: (arr) => [...(arr as ReadonlyArray<DispatchDeliveryReceipt>)],
            })
          : [];
        return {
          dispatchId: d.dispatchId,
          accountId: d.accountId,
          conversationId: d.conversationId,
          projectId: d.projectId ?? null,
          turnId: d.turnId ?? null,
          triggerKind: d.triggerKind,
          phase: d.phase,
          dedupeKey: d.dedupeKey,
          deepLink: d.deepLink,
          title: d.title,
          body: d.body,
          status: d.status,
          suppressionReason: d.suppressionReason ?? null,
          coalescedCount: d.coalescedCount,
          alertCount: d.alertCount,
          liveActivityCount: d.liveActivityCount,
          deliveries,
          createdMs: d.createdMs,
          updatedMs: d.updatedMs,
          dispatchedMs: d.dispatchedMs ?? null,
        };
      });
    }),
);

const cleanupStaleDispatchesInternal = FunctionImpl.make(
  schema,
  notificationsSpec,
  "cleanupStaleDispatchesInternal",
  ({ batchSize, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now =
        nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
      const cap =
        batchSize !== undefined && Number.isFinite(batchSize) && batchSize > 0
          ? Math.min(Math.floor(batchSize), MAINTENANCE_DELETE_BATCH_SIZE)
          : 200;
      const cutoff = now - NOTIFICATION_RETENTION_MS;

      const oldDispatches = yield* reader
        .table("notificationDispatches")
        .index("by_updatedMs", (q) => q.lt("updatedMs", cutoff))
        .take(cap)
        .pipe(Effect.orDie);
      for (const doc of oldDispatches) {
        yield* writer.table("notificationDispatches").delete(doc._id);
      }

      const oldActivities = yield* reader
        .table("mobileThreadActivities")
        .index("by_updatedMs", (q) => q.lt("updatedMs", cutoff))
        .take(cap)
        .pipe(Effect.orDie);
      for (const act of oldActivities) {
        yield* writer.table("mobileThreadActivities").delete(act._id);
      }

      return {
        deletedDispatches: oldDispatches.length,
        deletedActivities: oldActivities.length,
        hasMore: oldDispatches.length >= cap || oldActivities.length >= cap,
      };
    }),
);

export default GroupImpl.make(schema, notificationsSpec)
  .pipe(
    Layer.provide(getSettings),
    Layer.provide(registerDevice),
    Layer.provide(rotateTokens),
    Layer.provide(updatePreferences),
    Layer.provide(unregisterDevice),
    Layer.provide(getSettingsInternal),
    Layer.provide(registerDeviceInternal),
    Layer.provide(rotateTokensInternal),
    Layer.provide(updatePreferencesInternal),
    Layer.provide(unregisterDeviceInternal),
    Layer.provide(enqueueStateTransitionInternal),
    Layer.provide(loadDispatchContextInternal),
    Layer.provide(dispatchNotificationActionInternal),
    Layer.provide(recordDispatchOutcomeInternal),
    Layer.provide(onDispatchWorkCompleteInternal),
    Layer.provide(listDispatchesInternal),
    Layer.provide(cleanupStaleDispatchesInternal),
    Layer.provide(RequireAccount),
    GroupImpl.finalize,
  );
