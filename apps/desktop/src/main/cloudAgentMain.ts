import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_CLOUD_AGENT_URL,
  type CloudAgentAuthStatus,
  type CloudAgentConfig,
} from "@openagentsinc/app-contracts";
import { redactSecrets, scrubDiagnosticRoute } from "@openagentsinc/shared/app";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type DesktopSecureStore, SecureStorageUnavailableError } from "./secureStore.ts";

const CLOUD_CONFIG_VAULT_KEY = "openagents.cloud_agent_config.v1";
const RETIRED_CLOUD_AGENT_HOSTS = new Set(["cloud.openagents.com"]);
const LEGACY_TEST_POLLUTED_TOKEN = "oa_tok_valid_999";
export const DEFAULT_CLOUD_AGENT_FETCH_TIMEOUT_MS = 20_000;

export interface DesktopCloudAgentConfigOptions {
  /** Override the fallback config file path; pass `null` to disable fallback file I/O. */
  readonly fallbackConfigPath?: string | null | undefined;
}

export function normalizeDesktopCloudAgentUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_CLOUD_AGENT_URL;
  try {
    const parsed = new URL(trimmed);
    if (RETIRED_CLOUD_AGENT_HOSTS.has(parsed.hostname.toLowerCase())) {
      return DEFAULT_CLOUD_AGENT_URL;
    }
  } catch {
    // Keep non-URL override intact if invalid.
  }
  return trimmed;
}

const BEARER_TOKEN_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{4,}/gi;

const PartialCloudAgentConfigSchema = Schema.Struct({
  url: Schema.optional(Schema.String),
  token: Schema.optional(Schema.String),
});

const CloudAgentLiftResponseSchema = Schema.Struct({
  error: Schema.optional(Schema.String),
  email: Schema.optional(Schema.NullOr(Schema.String)),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  region: Schema.optional(Schema.NullOr(Schema.String)),
  authMethod: Schema.optional(Schema.NullOr(Schema.String)),
  sourceHost: Schema.optional(Schema.NullOr(Schema.String)),
  githubConfigured: Schema.optional(Schema.Boolean),
  githubUser: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
});

const decodePartialCloudConfigOption = Schema.decodeUnknownOption(PartialCloudAgentConfigSchema);
const decodeLiftResponseOption = Schema.decodeUnknownOption(CloudAgentLiftResponseSchema);

export class CloudAgentLiftError extends Data.TaggedError("CloudAgentLiftError")<{
  readonly reason: string;
  readonly status?: number;
  readonly timedOut?: boolean;
  readonly cause?: unknown;
}> {
  override get message(): string {
    return this.reason;
  }
}

export interface CloudAgentConfigSaveResult extends CloudAgentConfig {
  readonly ok: boolean;
  readonly error?: string;
}

export interface LiftLocalAgyAuthOptions {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly readLocalTokenPayloadJson?: () => string;
  readonly readOptionalConfigJson?: () => string | null;
  readonly readOptionalGithubAuth?: () => {
    readonly token: string | null;
    readonly user: string | null;
  };
}

/**
 * Redacts 11-class secrets, sensitive OAuth/callback routes/query params, and
 * opaque Bearer tokens before surfacing error messages to the renderer or logs.
 */
export function sanitizeCloudAgentError(input: unknown, fallback: string): string {
  const raw =
    input instanceof Error
      ? input.message
      : typeof input === "string"
        ? input
        : String(input ?? "");
  const cleaned = redactSecrets(scrubDiagnosticRoute(raw))
    .replace(BEARER_TOKEN_RE, "$1 [Redacted token]")
    .trim();
  return cleaned || fallback;
}

function resolveFallbackConfigFilePath(options?: DesktopCloudAgentConfigOptions): string | null {
  if (options && "fallbackConfigPath" in options) {
    return options.fallbackConfigPath ?? null;
  }
  // Never touch the developer's real ~/.config/openagents/cloud-agent.json during unit tests.
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return null;
  }
  return path.join(os.homedir(), ".config", "openagents", "cloud-agent.json");
}

function parsePartialConfigJson(raw: string): Partial<CloudAgentConfig> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    const decoded = decodePartialCloudConfigOption(parsed);
    return Option.isSome(decoded) ? decoded.value : null;
  } catch {
    return null;
  }
}

function readFallbackConfigFile(
  options?: DesktopCloudAgentConfigOptions,
): Partial<CloudAgentConfig> | null {
  const filePath = resolveFallbackConfigFilePath(options);
  if (!filePath) return null;
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = parsePartialConfigJson(raw);
    if (!parsed) return null;
    // Self-heal files previously polluted by legacy unit tests writing oa_tok_valid_999.
    if (parsed.token?.trim() === LEGACY_TEST_POLLUTED_TOKEN) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeFallbackConfigFile(
  config: CloudAgentConfig,
  options?: DesktopCloudAgentConfigOptions,
): void {
  const filePath = resolveFallbackConfigFilePath(options);
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(filePath, JSON.stringify(config, null, 2), { mode: 0o600 });
  } catch {
    // Non-fatal if home config dir is read-only.
  }
}

export function getDesktopCloudAgentConfig(
  secureStore: DesktopSecureStore,
  accountAccessToken?: string | null,
  options?: DesktopCloudAgentConfigOptions,
): CloudAgentConfig {
  let storedUrl = "";
  let storedToken = "";
  try {
    const raw = secureStore.get(CLOUD_CONFIG_VAULT_KEY);
    if (raw) {
      const parsed = parsePartialConfigJson(raw);
      if (parsed?.url && parsed.url.trim()) {
        storedUrl = normalizeDesktopCloudAgentUrl(parsed.url);
      }
      if (parsed?.token && parsed.token.trim()) {
        storedToken = parsed.token.trim();
      }
    }
  } catch {
    // Fall through to local config file.
  }

  const fileCfg = readFallbackConfigFile(options);
  const url =
    storedUrl ||
    (fileCfg?.url && fileCfg.url.trim()
      ? normalizeDesktopCloudAgentUrl(fileCfg.url)
      : DEFAULT_CLOUD_AGENT_URL);

  const accountToken = typeof accountAccessToken === "string" ? accountAccessToken.trim() : "";
  if (accountToken) {
    return { url, token: accountToken };
  }

  const token = storedToken || (fileCfg?.token ? fileCfg.token.trim() : "");
  return { url, token };
}

export function setDesktopCloudAgentConfig(
  secureStore: DesktopSecureStore,
  input: CloudAgentConfig,
  options?: DesktopCloudAgentConfigOptions,
): CloudAgentConfigSaveResult {
  const normalized: CloudAgentConfig = {
    url: normalizeDesktopCloudAgentUrl(input.url),
    token: input.token.trim(),
  };
  try {
    secureStore.set(CLOUD_CONFIG_VAULT_KEY, JSON.stringify(normalized));
  } catch (err) {
    if (err instanceof SecureStorageUnavailableError) {
      return {
        ...normalized,
        ok: false,
        error:
          "Encrypted credential storage is unavailable; Cloud Agent configuration was not saved.",
      };
    }
    return {
      ...normalized,
      ok: false,
      error: sanitizeCloudAgentError(err, "Failed to save Cloud Agent configuration."),
    };
  }
  writeFallbackConfigFile(normalized, options);
  return { ...normalized, ok: true };
}

function readLocalAgyTokenPayloadJson(): string {
  const home = os.homedir();
  if (process.platform === "darwin") {
    try {
      const raw = execFileSync(
        "security",
        ["find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 8000 },
      ).trim();
      if (raw) {
        if (raw.startsWith("go-keyring-base64:")) {
          return Buffer.from(raw.slice("go-keyring-base64:".length), "base64").toString("utf8");
        }
        return raw;
      }
    } catch {
      // Fall through to file-backed tokens.
    }
  }

  const candidates = [
    path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
    path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token-unified"),
    path.join(home, ".gemini", "antigravity-acp", "antigravity-oauth-token"),
  ];
  for (const candidate of candidates) {
    try {
      const content = fs.readFileSync(candidate, "utf8").trim();
      if (content) return content;
    } catch {
      // Try next candidate.
    }
  }

  throw new Error(
    "No local Antigravity credentials found. Sign in with `agy login` on this computer first.",
  );
}

function readOptionalGeminiConfigJson(): string | null {
  try {
    return fs.readFileSync(path.join(os.homedir(), ".gemini", "config", "config.json"), "utf8");
  } catch {
    return null;
  }
}

function resolveGhBinary(): string {
  const candidates = [
    "/opt/homebrew/bin/gh",
    "/usr/local/bin/gh",
    path.join(os.homedir(), ".local", "bin"),
    "/usr/bin/gh",
  ];
  for (const c of candidates) {
    const candidate = c.endsWith("/bin") ? path.join(c, "gh") : c;
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return "gh";
}

function readOptionalLocalGithubAuth(): {
  readonly token: string | null;
  readonly user: string | null;
} {
  const pathEnv = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(os.homedir(), ".local", "bin"),
    "/usr/bin",
    "/bin",
    process.env.PATH ?? "",
  ].join(":");
  const ghBin = resolveGhBinary();
  let token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "").trim() || null;
  if (!token) {
    try {
      token =
        execFileSync(ghBin, ["auth", "token"], {
          encoding: "utf8",
          env: { ...process.env, PATH: pathEnv },
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 5000,
        }).trim() || null;
    } catch {
      token = null;
    }
  }
  if (!token && process.platform === "darwin") {
    try {
      const raw = execFileSync(
        "/usr/bin/security",
        ["find-generic-password", "-s", "gh:github.com", "-w"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 },
      ).trim();
      if (raw) {
        token = raw.startsWith("go-keyring-base64:")
          ? Buffer.from(raw.slice("go-keyring-base64:".length), "base64").toString("utf8").trim()
          : raw;
      }
    } catch {
      // No gh keychain entry.
    }
  }
  let user: string | null = null;
  if (token) {
    try {
      user =
        execFileSync(ghBin, ["api", "user", "-q", ".login"], {
          encoding: "utf8",
          env: { ...process.env, PATH: pathEnv, GH_TOKEN: token },
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 5000,
        }).trim() || null;
    } catch {
      user = null;
    }
  }
  return { token, user };
}

function emptyLiftFailure(error: string): CloudAgentAuthStatus & {
  readonly ok: false;
  readonly error: string;
} {
  return {
    ok: false,
    configured: false,
    email: null,
    projectId: null,
    region: null,
    authMethod: null,
    sourceHost: null,
    updatedAt: null,
    error,
  };
}

/**
 * Effect-native credential lift onto Cloud Agent using Effect `4.2.0` interruption-linked
 * `AbortController`, `Effect.timeoutOption`, `effect/Schema` decoding, and typed `CloudAgentLiftError`.
 */
export function liftLocalAgyAuthToCloudEffect(
  secureStore: DesktopSecureStore,
  override?: Partial<CloudAgentConfig>,
  accountAccessToken?: string | null,
  options?: LiftLocalAgyAuthOptions,
): Effect.Effect<CloudAgentAuthStatus, CloudAgentLiftError> {
  return Effect.gen(function* () {
    const stored = getDesktopCloudAgentConfig(secureStore, accountAccessToken);
    const url = (override?.url?.trim() || stored.url || DEFAULT_CLOUD_AGENT_URL).replace(
      /\/+$/,
      "",
    );
    const token = (override?.token?.trim() || stored.token).trim();

    if (!token) {
      return yield* Effect.fail(
        new CloudAgentLiftError({ reason: "Cloud Agent API token is not set." }),
      );
    }

    const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
    const timeoutMs = Math.max(1, options?.timeoutMs ?? DEFAULT_CLOUD_AGENT_FETCH_TIMEOUT_MS);

    const payload = yield* Effect.try({
      try: () => {
        const tokenPayloadJson = (
          options?.readLocalTokenPayloadJson ?? readLocalAgyTokenPayloadJson
        )();
        const configJson = (options?.readOptionalConfigJson ?? readOptionalGeminiConfigJson)();
        const gh = (options?.readOptionalGithubAuth ?? readOptionalLocalGithubAuth)();
        return {
          tokenPayloadJson,
          configJson,
          githubToken: gh.token,
          githubUser: gh.user,
          sourceHost: os.hostname(),
        };
      },
      catch: (cause) =>
        new CloudAgentLiftError({
          reason: sanitizeCloudAgentError(cause, "Failed to read local credentials."),
          cause,
        }),
    });

    const controller = new AbortController();
    const fetchEffect = Effect.tryPromise({
      try: async () => {
        const res = await fetchImpl(`${url}/api/auth/lift`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const text = await res.text();
        return { ok: res.ok, status: res.status, text };
      },
      catch: (cause) =>
        new CloudAgentLiftError({
          reason: controller.signal.aborted
            ? `Cloud Agent auth lift timed out after ${timeoutMs}ms`
            : sanitizeCloudAgentError(cause, "Failed to lift credentials to Cloud Agent."),
          timedOut: controller.signal.aborted,
          cause,
        }),
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          controller.abort();
        }),
      ),
    );

    const maybeRes = yield* fetchEffect.pipe(Effect.timeoutOption(Duration.millis(timeoutMs)));
    if (Option.isNone(maybeRes)) {
      controller.abort();
      return yield* Effect.fail(
        new CloudAgentLiftError({
          reason: `Cloud Agent auth lift timed out after ${timeoutMs}ms`,
          timedOut: true,
        }),
      );
    }

    const res = maybeRes.value;
    let parsed: Schema.Schema.Type<typeof CloudAgentLiftResponseSchema> = {};
    if (res.text.trim()) {
      try {
        const raw: unknown = JSON.parse(res.text);
        const decoded = decodeLiftResponseOption(raw);
        if (Option.isSome(decoded)) {
          parsed = decoded.value;
        }
      } catch {
        // Non-JSON response body; fall through to HTTP status check.
      }
    }

    if (!res.ok) {
      const fallbackError = `Failed to lift credentials (HTTP ${res.status})`;
      return yield* Effect.fail(
        new CloudAgentLiftError({
          status: res.status,
          reason:
            typeof parsed.error === "string"
              ? sanitizeCloudAgentError(parsed.error, fallbackError)
              : fallbackError,
        }),
      );
    }

    return {
      configured: true,
      email: parsed.email ?? null,
      projectId: parsed.projectId ?? null,
      region: parsed.region ?? null,
      authMethod: parsed.authMethod ?? null,
      sourceHost: parsed.sourceHost ?? null,
      githubConfigured: Boolean(parsed.githubConfigured),
      githubUser: parsed.githubUser ?? null,
      updatedAt: parsed.updatedAt ?? null,
    };
  });
}

export async function liftLocalAgyAuthToCloud(
  secureStore: DesktopSecureStore,
  override?: Partial<CloudAgentConfig>,
  accountAccessToken?: string | null,
  options?: LiftLocalAgyAuthOptions,
): Promise<CloudAgentAuthStatus & { readonly ok: boolean; readonly error?: string }> {
  return Effect.runPromise(
    liftLocalAgyAuthToCloudEffect(secureStore, override, accountAccessToken, options).pipe(
      Effect.map((status) => ({ ...status, ok: true as const })),
      Effect.catchTag("CloudAgentLiftError", (err) => Effect.succeed(emptyLiftFailure(err.reason))),
    ),
  );
}
