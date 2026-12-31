import crypto from "node:crypto";
import http from "node:http";
import type { DesktopAuthResult, DesktopAuthSession } from "@openagentsinc/app-contracts";
import { redactSecrets, scrubDiagnosticRoute } from "@openagentsinc/shared/app";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { type DesktopSecureStore, SecureStorageUnavailableError } from "./secureStore.ts";

const AUTH_STORAGE_KEY = "openagents.desktop.auth.v1";
const OPENAGENTS_ORIGIN = "https://openagents.com";
const WORKOS_AUTHORIZE_ORIGIN = "https://api.workos.com";
const OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_DESKTOP_AUTH_FETCH_TIMEOUT_MS = 15_000;

const BEARER_TOKEN_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{4,}/gi;

const DesktopAuthSessionSchema = Schema.Struct({
  accountId: Schema.String,
  email: Schema.String,
  displayName: Schema.String,
  origin: Schema.String,
  signedInAt: Schema.String,
  usdCreditsMicros: Schema.optional(Schema.Number),
});

const StoredDesktopAuthRecordSchema = Schema.Struct({
  accessToken: Schema.String,
  refreshToken: Schema.optional(Schema.String),
  expiresAtMs: Schema.optional(Schema.Number),
  session: DesktopAuthSessionSchema,
});

type StoredDesktopAuthRecord = Schema.Schema.Type<typeof StoredDesktopAuthRecordSchema>;

const WorkosConfigResponseSchema = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  client_id: Schema.optional(Schema.String),
});

const RefreshResponseSchema = Schema.Struct({
  access_token: Schema.optional(Schema.String),
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Number),
});

const ExchangeResponseSchema = Schema.Struct({
  access_token: Schema.optional(Schema.String),
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Number),
  account: Schema.optional(Schema.String),
  usd_credits_micros: Schema.optional(Schema.Number),
  user: Schema.optional(
    Schema.Struct({
      id: Schema.optional(Schema.String),
      email: Schema.optional(Schema.String),
      label: Schema.optional(Schema.String),
    }),
  ),
  error: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});

const AuthMeResponseSchema = Schema.Struct({
  email: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  account: Schema.optional(Schema.String),
  accountId: Schema.optional(Schema.String),
  usd_credits_micros: Schema.optional(Schema.Number),
  principal: Schema.optional(
    Schema.Struct({
      accountId: Schema.optional(Schema.String),
      email: Schema.optional(Schema.String),
      label: Schema.optional(Schema.String),
    }),
  ),
  user: Schema.optional(
    Schema.Struct({
      id: Schema.optional(Schema.String),
      email: Schema.optional(Schema.String),
      label: Schema.optional(Schema.String),
    }),
  ),
  credits: Schema.optional(
    Schema.Struct({
      balanceUsdMicros: Schema.optional(Schema.Number),
    }),
  ),
});

const decodeStoredAuthOption = Schema.decodeUnknownOption(StoredDesktopAuthRecordSchema);
const decodeWorkosConfigOption = Schema.decodeUnknownOption(WorkosConfigResponseSchema);
const decodeRefreshOption = Schema.decodeUnknownOption(RefreshResponseSchema);
const decodeExchangeOption = Schema.decodeUnknownOption(ExchangeResponseSchema);
const decodeAuthMeOption = Schema.decodeUnknownOption(AuthMeResponseSchema);

export class DesktopAuthHttpError extends Data.TaggedError("DesktopAuthHttpError")<{
  readonly reason: string;
  readonly timedOut?: boolean;
  readonly cause?: unknown;
}> {
  override get message(): string {
    return this.reason;
  }
}

/**
 * Redacts 11-class secrets, OAuth callback routes/query params, and opaque
 * Bearer tokens before surfacing auth error messages to the renderer or logs.
 */
export function sanitizeDesktopAuthError(input: unknown, fallback: string): string {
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

function fetchWithTimeoutEffect<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  consume: (res: Response) => Promise<T>,
): Effect.Effect<T, DesktopAuthHttpError> {
  const controller = new AbortController();
  const attempt = Effect.tryPromise({
    try: async () => {
      const res = await fetchImpl(url, { ...init, signal: controller.signal });
      return await consume(res);
    },
    catch: (cause) =>
      new DesktopAuthHttpError({
        reason: controller.signal.aborted
          ? `Request timed out after ${timeoutMs}ms`
          : cause instanceof Error
            ? cause.message
            : String(cause),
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

  return attempt.pipe(
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.flatMap((opt) => {
      if (Option.isSome(opt)) {
        return Effect.succeed(opt.value);
      }
      controller.abort();
      return Effect.fail(
        new DesktopAuthHttpError({
          reason: `Request timed out after ${timeoutMs}ms`,
          timedOut: true,
        }),
      );
    }),
  );
}

const OAUTH_DONE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>OpenAgents — Signed in</title></head>
<body style="background:#000;color:#f4f6f8;font-family:'Psionic Sans',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
  <div style="text-align:center;max-width:400px;padding:32px;border:1px solid #22262e;border-radius:14px;background:#0b0d10">
    <h1 style="font-size:18px;font-weight:600;margin:0 0 8px">Signed in to OpenAgents</h1>
    <p style="color:#9aa4b2;font-size:14px;margin:0">You can close this tab and return to OpenAgents Desktop.</p>
  </div>
</body>
</html>`;

function toBase64Url(buf: Buffer): string {
  return buf.toString("base64").replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function generateDesktopPkcePair(): {
  readonly verifier: string;
  readonly challenge: string;
  readonly nonce: string;
} {
  const verifier = toBase64Url(crypto.randomBytes(32));
  const challenge = toBase64Url(crypto.createHash("sha256").update(verifier).digest());
  const nonce = toBase64Url(crypto.randomBytes(24));
  return { verifier, challenge, nonce };
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ab.length > 0 && ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export interface DesktopAuthManagerOptions {
  readonly secureStore: DesktopSecureStore;
  readonly openExternal: (url: string) => Promise<void> | void;
  readonly onSignedInFocus?: () => void;
  readonly origin?: string;
  readonly fetchImpl?: typeof fetch;
  readonly requestTimeoutMs?: number;
}

/**
 * Production OpenAgents Desktop WorkOS PKCE browser OAuth manager backed by Effect `4.2.0`
 * (`Semaphore` single-flight refresh lock, `Scope` loopback server cleanup, `effect/Schema`
 * boundary decoding, and interruption-linked `Effect.timeoutOption`).
 */
export class DesktopAuthManager {
  readonly #store: DesktopSecureStore;
  readonly #openExternal: (url: string) => Promise<void> | void;
  readonly #onSignedInFocus?: () => void;
  readonly #origin: string;
  readonly #fetch: typeof fetch;
  readonly #requestTimeoutMs: number;
  readonly #refreshSemaphore = Semaphore.makeUnsafe(1);
  readonly #runtime = ManagedRuntime.make(Layer.empty);
  #activeCancel: (() => void) | null = null;

  constructor(options: DesktopAuthManagerOptions) {
    this.#store = options.secureStore;
    this.#openExternal = options.openExternal;
    this.#onSignedInFocus = options.onSignedInFocus;
    this.#origin = (options.origin ?? OPENAGENTS_ORIGIN).replace(/\/+$/, "");
    this.#fetch = options.fetchImpl ?? globalThis.fetch;
    this.#requestTimeoutMs = Math.max(
      1,
      options.requestTimeoutMs ?? DEFAULT_DESKTOP_AUTH_FETCH_TIMEOUT_MS,
    );
  }

  #readStoredRecord(): StoredDesktopAuthRecord | null {
    try {
      const raw = this.#store.get(AUTH_STORAGE_KEY);
      if (!raw) return null;
      const decoded = decodeStoredAuthOption(JSON.parse(raw) as unknown);
      if (Option.isNone(decoded)) return null;
      const rec = decoded.value;
      if (!rec.accessToken.trim()) return null;
      return rec;
    } catch {
      return null;
    }
  }

  getSession(): DesktopAuthSession | null {
    return this.#readStoredRecord()?.session ?? null;
  }

  getAccessToken(): string | null {
    const rec = this.#readStoredRecord();
    return rec ? rec.accessToken.trim() : null;
  }

  /**
   * Effect-native single-flight token refresh serialized via `Semaphore(1)`.
   */
  getFreshAccessTokenEffect(forceRefresh = false): Effect.Effect<string | null> {
    const self = this;
    const refreshBufferMs = 2 * 60 * 1000;

    return Effect.gen(function* () {
      const initial = self.#readStoredRecord();
      if (!initial) return null;
      const initialToken = initial.accessToken.trim();
      const initialNearExpiry =
        typeof initial.expiresAtMs === "number" &&
        initial.expiresAtMs - Date.now() <= refreshBufferMs;
      if (!forceRefresh && !initialNearExpiry) {
        return initialToken;
      }

      return yield* self.#refreshSemaphore.withPermits(1)(
        Effect.gen(function* () {
          // Re-read inside the single-flight lock so concurrent callers observe the rotated token.
          const latest = self.#readStoredRecord();
          if (!latest) return null;
          const token = latest.accessToken.trim();
          const isNearExpiry =
            typeof latest.expiresAtMs === "number" &&
            latest.expiresAtMs - Date.now() <= refreshBufferMs;

          if (!forceRefresh && !isNearExpiry) {
            return token;
          }

          const refreshToken = latest.refreshToken?.trim() ?? "";
          if (!refreshToken) {
            return isNearExpiry ? null : token;
          }

          const refreshRes = yield* fetchWithTimeoutEffect(
            self.#fetch,
            `${self.#origin}/api/auth/refresh`,
            {
              method: "POST",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                refresh_token: refreshToken,
                client: "app",
              }),
            },
            self.#requestTimeoutMs,
            async (res) => {
              if (!res.ok) return null;
              const raw: unknown = await res.json();
              const decoded = decodeRefreshOption(raw);
              return Option.isSome(decoded) ? decoded.value : null;
            },
          ).pipe(Effect.catch(() => Effect.succeed(null)));

          if (!refreshRes) {
            return isNearExpiry ? null : token;
          }

          const nextAccess = refreshRes.access_token?.trim() ?? "";
          if (!nextAccess) {
            return isNearExpiry ? null : token;
          }

          const updated: StoredDesktopAuthRecord = {
            accessToken: nextAccess,
            refreshToken: refreshRes.refresh_token?.trim() || refreshToken,
            ...(typeof refreshRes.expires_in === "number"
              ? { expiresAtMs: Date.now() + refreshRes.expires_in * 1000 }
              : latest.expiresAtMs !== undefined
                ? { expiresAtMs: latest.expiresAtMs }
                : {}),
            session: latest.session,
          };

          try {
            self.#store.set(AUTH_STORAGE_KEY, JSON.stringify(updated));
          } catch (err) {
            if (err instanceof SecureStorageUnavailableError) {
              return isNearExpiry ? null : token;
            }
            return isNearExpiry ? null : token;
          }
          return nextAccess;
        }),
      );
    });
  }

  /**
   * Returns a valid OpenAgents access token, automatically rotating via
   * `POST /api/auth/refresh` when within 2 minutes of `expiresAtMs`.
   */
  async getFreshAccessToken(forceRefresh = false): Promise<string | null> {
    return this.#runtime.runPromise(this.getFreshAccessTokenEffect(forceRefresh));
  }

  signOut(): boolean {
    this.cancelSignIn();
    try {
      this.#store.delete(AUTH_STORAGE_KEY);
      return true;
    } catch {
      return false;
    }
  }

  cancelSignIn(): boolean {
    if (!this.#activeCancel) return false;
    const cancel = this.#activeCancel;
    this.#activeCancel = null;
    cancel();
    return true;
  }

  startBrowserSignInEffect(): Effect.Effect<DesktopAuthResult> {
    const self = this;
    return Effect.scoped(
      Effect.gen(function* () {
        self.cancelSignIn();

        // 1. Discover live WorkOS client ID from OpenAgents.
        const cfgExit = yield* Effect.result(
          fetchWithTimeoutEffect(
            self.#fetch,
            `${self.#origin}/api/auth/workos/config`,
            {
              method: "GET",
              headers: { Accept: "application/json" },
            },
            self.#requestTimeoutMs,
            async (cfgRes) => {
              if (!cfgRes.ok) {
                return { ok: false as const, status: cfgRes.status };
              }
              const raw: unknown = await cfgRes.json();
              const decoded = decodeWorkosConfigOption(raw);
              return {
                ok: true as const,
                cfg: Option.isSome(decoded) ? decoded.value : {},
              };
            },
          ),
        );

        if (cfgExit._tag === "Failure") {
          return {
            ok: false,
            error: sanitizeDesktopAuthError(cfgExit.failure, "Could not reach openagents.com"),
          };
        }
        const cfgResult = cfgExit.success;
        if (!cfgResult.ok) {
          return {
            ok: false,
            error: `OpenAgents auth service returned HTTP ${cfgResult.status}`,
          };
        }
        if (!cfgResult.cfg.enabled || !cfgResult.cfg.client_id) {
          return { ok: false, error: "OpenAgents sign-in is currently unavailable." };
        }
        const clientId = cfgResult.cfg.client_id;
        const { verifier, challenge, nonce } = generateDesktopPkcePair();

        // 2. Bind ephemeral loopback OAuth callback server managed by Effect Scope.
        const callbackDeferred = yield* Deferred.make<URL | null>();
        let cancelled = false;
        let boundPort = 0;

        const serverResource = yield* Effect.result(
          Effect.acquireRelease(
            Effect.tryPromise({
              try: () =>
                new Promise<{ readonly server: http.Server; readonly port: number }>(
                  (resolve, reject) => {
                    const server = http.createServer((req, res) => {
                      const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${boundPort}`);
                      if (reqUrl.pathname === "/favicon.ico") {
                        res.writeHead(204, { "cache-control": "no-store" });
                        res.end();
                        return;
                      }
                      const isCallbackPath =
                        reqUrl.pathname === "/auth/callback" || reqUrl.pathname === "/callback";
                      const hasCodeOrError =
                        Boolean(reqUrl.searchParams.get("code")?.trim()) ||
                        Boolean(reqUrl.searchParams.get("error")?.trim());
                      if (!isCallbackPath || !hasCodeOrError) {
                        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
                        res.end("Ignored non-callback request.");
                        return;
                      }
                      res.writeHead(200, {
                        "content-type": "text/html; charset=utf-8",
                        "cache-control": "no-store",
                      });
                      res.end(OAUTH_DONE_HTML);
                      self.#runtime.runFork(Deferred.succeed(callbackDeferred, reqUrl).pipe(Effect.asVoid));
                    });
                    server.once("error", reject);
                    server.listen(0, "127.0.0.1", () => {
                      const addr = server.address();
                      if (!addr || typeof addr === "string") {
                        server.close();
                        reject(new Error("Could not bind local OAuth callback port."));
                        return;
                      }
                      boundPort = addr.port;
                      resolve({ server, port: addr.port });
                    });
                  },
                ),
              catch: (cause) =>
                new DesktopAuthHttpError({
                  reason: sanitizeDesktopAuthError(
                    cause,
                    "Failed to start local sign-in callback.",
                  ),
                  cause,
                }),
            }),
            ({ server }) =>
              Effect.sync(() => {
                self.#activeCancel = null;
                try {
                  server.close();
                } catch {
                  // Ignore already-closed server.
                }
              }),
          ),
        );

        if (serverResource._tag === "Failure") {
          return {
            ok: false,
            error: sanitizeDesktopAuthError(
              serverResource.failure,
              "Failed to start local sign-in callback.",
            ),
          };
        }

        const port = serverResource.success.port;
        const state = `oa_loopback:${port}:${nonce}`;
        const redirectUri = `${self.#origin}/api/auth/workos/callback`;
        const authorizeUrl = new URL(`${WORKOS_AUTHORIZE_ORIGIN}/user_management/authorize`);
        authorizeUrl.searchParams.set("client_id", clientId);
        authorizeUrl.searchParams.set("redirect_uri", redirectUri);
        authorizeUrl.searchParams.set("response_type", "code");
        authorizeUrl.searchParams.set("code_challenge", challenge);
        authorizeUrl.searchParams.set("code_challenge_method", "S256");
        authorizeUrl.searchParams.set("state", state);
        authorizeUrl.searchParams.set("provider", "authkit");

        self.#activeCancel = () => {
          cancelled = true;
          self.#runtime.runFork(Deferred.succeed(callbackDeferred, null).pipe(Effect.asVoid));
        };

        const openExit = yield* Effect.result(
          Effect.tryPromise({
            try: async () => {
              await self.#openExternal(authorizeUrl.toString());
            },
            catch: (cause) =>
              new DesktopAuthHttpError({
                reason: sanitizeDesktopAuthError(cause, "Failed to open browser for sign-in."),
                cause,
              }),
          }),
        );
        if (openExit._tag === "Failure") {
          return {
            ok: false,
            error: sanitizeDesktopAuthError(openExit.failure, "Failed to open browser for sign-in."),
          };
        }

        const maybeCallback = yield* Deferred.await(callbackDeferred).pipe(
          Effect.timeoutOption(Duration.millis(OAUTH_TIMEOUT_MS)),
        );
        self.#activeCancel = null;

        if (cancelled) {
          return { ok: false, cancelled: true };
        }
        const callbackUrl = Option.isSome(maybeCallback) ? maybeCallback.value : null;
        if (!callbackUrl) {
          return { ok: false, error: "Sign-in timed out before browser approval." };
        }

        const errParam = callbackUrl.searchParams.get("error");
        if (errParam) {
          return {
            ok: false,
            error: sanitizeDesktopAuthError(
              callbackUrl.searchParams.get("error_description") ?? `Sign-in denied: ${errParam}`,
              "Sign-in denied.",
            ),
          };
        }

        const gotState = callbackUrl.searchParams.get("state") ?? "";
        if (!timingSafeEqualStr(gotState, state)) {
          return { ok: false, error: "Sign-in state mismatch. Please try again." };
        }

        const code = callbackUrl.searchParams.get("code")?.trim() ?? "";
        if (!code) {
          return { ok: false, error: "Missing authorization code in callback." };
        }

        // 3. Exchange authorization code for OpenAgents tokens.
        const exExit = yield* Effect.result(
          fetchWithTimeoutEffect(
            self.#fetch,
            `${self.#origin}/api/auth/workos/exchange`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
              },
              body: JSON.stringify({
                client: "app",
                code,
                code_verifier: verifier,
                redirect_uri: redirectUri,
              }),
            },
            self.#requestTimeoutMs,
            async (exRes) => {
              const raw: unknown = await exRes.json().catch(() => ({}));
              const decoded = decodeExchangeOption(raw);
              return {
                ok: exRes.ok,
                status: exRes.status,
                payload: Option.isSome(decoded) ? decoded.value : {},
              };
            },
          ),
        );

        if (exExit._tag === "Failure") {
          return {
            ok: false,
            error: sanitizeDesktopAuthError(exExit.failure, "Failed to exchange sign-in token."),
          };
        }
        const exResult = exExit.success;
        const tokenPayload = exResult.payload;
        if (!exResult.ok || !tokenPayload.access_token) {
          const fallbackError = `Sign-in exchange failed (HTTP ${exResult.status})`;
          return {
            ok: false,
            error: sanitizeDesktopAuthError(
              tokenPayload.message ?? tokenPayload.error ?? fallbackError,
              fallbackError,
            ),
          };
        }

        const accessToken = tokenPayload.access_token.trim();
        let email = tokenPayload.user?.email?.trim() ?? "";
        let displayName = tokenPayload.user?.label?.trim() ?? "";
        let accountId = tokenPayload.user?.id?.trim() ?? tokenPayload.account?.trim() ?? "";
        let usdCreditsMicros =
          typeof tokenPayload.usd_credits_micros === "number"
            ? tokenPayload.usd_credits_micros
            : undefined;

        // 4. Hydrate live profile & credits from `/api/auth/me`.
        const me = yield* fetchWithTimeoutEffect(
          self.#fetch,
          `${self.#origin}/api/auth/me`,
          {
            method: "GET",
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${accessToken}`,
            },
          },
          self.#requestTimeoutMs,
          async (meRes) => {
            if (!meRes.ok) return null;
            const raw: unknown = await meRes.json();
            const decoded = decodeAuthMeOption(raw);
            return Option.isSome(decoded) ? decoded.value : null;
          },
        ).pipe(Effect.catch(() => Effect.succeed(null)));

        if (me) {
          email = me.principal?.email ?? me.user?.email ?? me.email ?? email;
          displayName = me.principal?.label ?? me.user?.label ?? me.label ?? displayName;
          accountId =
            me.principal?.accountId ?? me.user?.id ?? me.accountId ?? me.account ?? accountId;
          const rawMicros = me.credits?.balanceUsdMicros ?? me.usd_credits_micros;
          if (typeof rawMicros === "number") usdCreditsMicros = rawMicros;
        }

        const session: DesktopAuthSession = {
          accountId: accountId || email || "openagents-user",
          email,
          displayName: displayName || email || "OpenAgents User",
          origin: self.#origin,
          signedInAt: new Date().toISOString(),
          ...(usdCreditsMicros !== undefined ? { usdCreditsMicros } : {}),
        };

        const stored: StoredDesktopAuthRecord = {
          accessToken,
          ...(tokenPayload.refresh_token ? { refreshToken: tokenPayload.refresh_token } : {}),
          ...(typeof tokenPayload.expires_in === "number"
            ? { expiresAtMs: Date.now() + tokenPayload.expires_in * 1000 }
            : {}),
          session,
        };

        try {
          self.#store.set(AUTH_STORAGE_KEY, JSON.stringify(stored));
        } catch (err) {
          if (err instanceof SecureStorageUnavailableError) {
            return {
              ok: false,
              error:
                "Encrypted credential storage is unavailable; sign-in session could not be saved securely.",
            };
          }
          return {
            ok: false,
            error: sanitizeDesktopAuthError(err, "Failed to save sign-in session securely."),
          };
        }

        self.#onSignedInFocus?.();
        return { ok: true, session };
      }),
    );
  }

  async startBrowserSignIn(): Promise<DesktopAuthResult> {
    return this.#runtime.runPromise(this.startBrowserSignInEffect());
  }
}
