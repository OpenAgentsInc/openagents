// Firm reason: 6 (Typed Effect v4 Config & Config.Redacted parser for APNs/FCM push notifications in Confect #14544).
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { type ApsEnvironment, DEFAULT_IOS_BUNDLE_ID } from "./notifications";

const optString = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (v) => {
        const t = v.trim();
        return t.length > 0 ? Option.some(t) : Option.none();
      }),
    ),
  );

const optRedacted = (
  name: string,
): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (r) => {
        const t = Redacted.value(r).trim();
        return t.length > 0 ? Option.some(Redacted.make(t)) : Option.none();
      }),
    ),
  );

const toEnvRecord = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
};

export interface ApnsPushEnvConfig {
  readonly keyId: Option.Option<string>;
  readonly teamId: Option.Option<string>;
  readonly privateKeyPem: Option.Option<Redacted.Redacted<string>>;
  readonly defaultBundleId: string;
  readonly defaultEnvironment: ApsEnvironment;
}

export const apnsPushEnvConfig: Config.Config<ApnsPushEnvConfig> = Config.all({
  keyId: optString("OA_APNS_KEY_ID"),
  teamId: optString("OA_APNS_TEAM_ID"),
  privateKeyPem: optRedacted("OA_APNS_PRIVATE_KEY"),
  defaultBundleId: optString("OA_APNS_BUNDLE_ID").pipe(
    Config.map((o) => Option.getOrElse(o, () => DEFAULT_IOS_BUNDLE_ID)),
  ),
  defaultEnvironment: optString("OA_APNS_ENVIRONMENT").pipe(
    Config.map(
      (o): ApsEnvironment =>
        Option.getOrElse(o, () => "").toLowerCase() === "sandbox"
          ? "sandbox"
          : "production",
    ),
  ),
});

export const loadApnsPushEnvConfigEffect = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): Effect.Effect<ApnsPushEnvConfig> =>
  apnsPushEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie);

export const loadApnsPushEnvConfig = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): ApnsPushEnvConfig => Effect.runSync(loadApnsPushEnvConfigEffect(env));

export interface FcmPushEnvConfig {
  readonly projectId: Option.Option<string>;
  readonly accessToken: Option.Option<Redacted.Redacted<string>>;
}

export const fcmPushEnvConfig: Config.Config<FcmPushEnvConfig> = Config.all({
  projectId: optString("OA_FCM_PROJECT_ID"),
  accessToken: optRedacted("OA_FCM_ACCESS_TOKEN"),
});

export const loadFcmPushEnvConfigEffect = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): Effect.Effect<FcmPushEnvConfig> =>
  fcmPushEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie);

export const loadFcmPushEnvConfig = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): FcmPushEnvConfig => Effect.runSync(loadFcmPushEnvConfigEffect(env));
