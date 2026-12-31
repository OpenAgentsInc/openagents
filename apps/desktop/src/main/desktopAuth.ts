import crypto from "node:crypto";
import http from "node:http";
import type { DesktopAuthResult, DesktopAuthSession } from "@openagentsinc/app-contracts";
import { redactSecrets, scrubDiagnosticRoute } from "@openagentsinc/shared/app";
import { type DesktopSecureStore, SecureStorageUnavailableError } from "./secureStore.ts";

const AUTH_STORAGE_KEY = "openagents.desktop.auth.v1";
const OPENAGENTS_ORIGIN = "https://openagents.com";
const WORKOS_AUTHORIZE_ORIGIN = "https://api.workos.com";
const OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_DESKTOP_AUTH_FETCH_TIMEOUT_MS = 15_000;

const BEARER_TOKEN_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{4,}/gi;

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

async function fetchWithTimeout<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  consume: (res: Response) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    return await consume(res);
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

interface StoredDesktopAuthRecord {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly expiresAtMs?: number;
  readonly session: DesktopAuthSession;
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
 * Production OpenAgents Desktop WorkOS PKCE browser OAuth manager.
 * Authenticates against `https://openagents.com/api/auth/workos/{config,callback,exchange}`
 * + `/api/auth/me` and stores the session inside the encrypted `DesktopSecureStore`.
 */
export class DesktopAuthManager {
  readonly #store: DesktopSecureStore;
  readonly #openExternal: (url: string) => Promise<void> | void;
  readonly #onSignedInFocus?: () => void;
  readonly #origin: string;
  readonly #fetch: typeof fetch;
  readonly #requestTimeoutMs: number;
  #activeCancel: (() => void) | null = null;
  #refreshInFlight: Promise<string | null> | null = null;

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

  getSession(): DesktopAuthSession | null {
    try {
      const raw = this.#store.get(AUTH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<StoredDesktopAuthRecord>;
      if (
        !parsed ||
        typeof parsed.accessToken !== "string" ||
        !parsed.accessToken.trim() ||
        !parsed.session ||
        typeof parsed.session.email !== "string"
      ) {
        return null;
      }
      return parsed.session;
    } catch {
      return null;
    }
  }

  getAccessToken(): string | null {
    try {
      const raw = this.#store.get(AUTH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<StoredDesktopAuthRecord>;
      if (!parsed || typeof parsed.accessToken !== "string" || !parsed.accessToken.trim()) {
        return null;
      }
      return parsed.accessToken.trim();
    } catch {
      return null;
    }
  }

  /**
   * Returns a valid OpenAgents access token, automatically rotating via
   * `POST /api/auth/refresh` when within 2 minutes of `expiresAtMs`.
   */
  async getFreshAccessToken(forceRefresh = false): Promise<string | null> {
    let parsed: Partial<StoredDesktopAuthRecord> | null = null;
    try {
      const raw = this.#store.get(AUTH_STORAGE_KEY);
      if (!raw) return null;
      parsed = JSON.parse(raw) as Partial<StoredDesktopAuthRecord>;
    } catch {
      return null;
    }
    const token = typeof parsed?.accessToken === "string" ? parsed.accessToken.trim() : "";
    if (!token) return null;

    const refreshBufferMs = 2 * 60 * 1000;
    const isNearExpiry =
      typeof parsed?.expiresAtMs === "number" && parsed.expiresAtMs - Date.now() <= refreshBufferMs;
    if (!forceRefresh && !isNearExpiry) {
      return token;
    }

    const refreshToken =
      typeof parsed?.refreshToken === "string" ? parsed.refreshToken.trim() : "";
    if (!refreshToken) {
      return isNearExpiry ? null : token;
    }

    if (this.#refreshInFlight) {
      return this.#refreshInFlight;
    }

    const runRefresh = (async (): Promise<string | null> => {
      try {
        const result = await fetchWithTimeout(
          this.#fetch,
          `${this.#origin}/api/auth/refresh`,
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
          this.#requestTimeoutMs,
          async (res) => {
            if (!res.ok) return null;
            return (await res.json()) as {
              access_token?: string;
              refresh_token?: string;
              expires_in?: number;
            };
          },
        );
        if (!result) {
          return isNearExpiry ? null : token;
        }
        const nextAccess =
          typeof result.access_token === "string" ? result.access_token.trim() : "";
        if (!nextAccess) {
          return isNearExpiry ? null : token;
        }
        const updated: StoredDesktopAuthRecord = {
          accessToken: nextAccess,
          ...(typeof result.refresh_token === "string" && result.refresh_token.trim()
            ? { refreshToken: result.refresh_token.trim() }
            : { refreshToken }),
          ...(typeof result.expires_in === "number"
            ? { expiresAtMs: Date.now() + result.expires_in * 1000 }
            : parsed?.expiresAtMs
              ? { expiresAtMs: parsed.expiresAtMs }
              : {}),
          session: parsed!.session!,
        };
        try {
          this.#store.set(AUTH_STORAGE_KEY, JSON.stringify(updated));
        } catch (err) {
          if (err instanceof SecureStorageUnavailableError) {
            return isNearExpiry ? null : token;
          }
          return isNearExpiry ? null : token;
        }
        return nextAccess;
      } catch {
        return isNearExpiry ? null : token;
      } finally {
        this.#refreshInFlight = null;
      }
    })();

    this.#refreshInFlight = runRefresh;
    return runRefresh;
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

  async startBrowserSignIn(): Promise<DesktopAuthResult> {
    this.cancelSignIn();

    // 1. Discover live WorkOS client ID from OpenAgents.
    let clientId = "";
    try {
      const cfgResult = await fetchWithTimeout(
        this.#fetch,
        `${this.#origin}/api/auth/workos/config`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
        },
        this.#requestTimeoutMs,
        async (cfgRes) => {
          if (!cfgRes.ok) {
            return { ok: false as const, status: cfgRes.status };
          }
          const cfg = (await cfgRes.json()) as { enabled?: boolean; client_id?: string };
          return { ok: true as const, cfg };
        },
      );
      if (!cfgResult.ok) {
        return {
          ok: false,
          error: `OpenAgents auth service returned HTTP ${cfgResult.status}`,
        };
      }
      if (!cfgResult.cfg.enabled || !cfgResult.cfg.client_id) {
        return { ok: false, error: "OpenAgents sign-in is currently unavailable." };
      }
      clientId = cfgResult.cfg.client_id;
    } catch (err) {
      return {
        ok: false,
        error: sanitizeDesktopAuthError(err, "Could not reach openagents.com"),
      };
    }

    const { verifier, challenge, nonce } = generateDesktopPkcePair();

    // 2. Bind ephemeral loopback OAuth callback server.
    let callbackResolve: ((url: URL | null) => void) | null = null;
    let bufferedUrl: URL | null = null;
    let cancelled = false;
    let port = 0;

    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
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
      if (callbackResolve) {
        const resolve = callbackResolve;
        callbackResolve = null;
        resolve(reqUrl);
      } else {
        bufferedUrl = reqUrl;
      }
    });

    try {
      port = await new Promise<number>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          if (!addr || typeof addr === "string") {
            reject(new Error("Could not bind local OAuth callback port."));
            return;
          }
          resolve(addr.port);
        });
      });
    } catch (err) {
      server.close();
      return {
        ok: false,
        error: sanitizeDesktopAuthError(err, "Failed to start local sign-in callback."),
      };
    }

    const state = `oa_loopback:${port}:${nonce}`;
    const redirectUri = `${this.#origin}/api/auth/workos/callback`;
    const authorizeUrl = new URL(`${WORKOS_AUTHORIZE_ORIGIN}/user_management/authorize`);
    authorizeUrl.searchParams.set("client_id", clientId);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("code_challenge", challenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("provider", "authkit");

    let timeoutTimer: NodeJS.Timeout | null = null;
    const cleanup = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      this.#activeCancel = null;
      try {
        server.close();
      } catch {
        // Ignore already-closed server.
      }
    };

    const callbackPromise = new Promise<URL | null>((resolve) => {
      if (bufferedUrl) {
        resolve(bufferedUrl);
        return;
      }
      callbackResolve = resolve;
      timeoutTimer = setTimeout(() => {
        if (callbackResolve) {
          callbackResolve = null;
          resolve(null);
        }
      }, OAUTH_TIMEOUT_MS);
    });

    this.#activeCancel = () => {
      cancelled = true;
      if (callbackResolve) {
        const resolve = callbackResolve;
        callbackResolve = null;
        resolve(null);
      }
      cleanup();
    };

    try {
      await this.#openExternal(authorizeUrl.toString());
    } catch (err) {
      cleanup();
      return {
        ok: false,
        error: sanitizeDesktopAuthError(err, "Failed to open browser for sign-in."),
      };
    }

    const callbackUrl = await callbackPromise;
    cleanup();

    if (cancelled) {
      return { ok: false, cancelled: true };
    }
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
    let tokenPayload: {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      account?: string;
      usd_credits_micros?: number;
      user?: { id?: string; email?: string; label?: string };
      error?: string;
      message?: string;
    };
    try {
      const exResult = await fetchWithTimeout(
        this.#fetch,
        `${this.#origin}/api/auth/workos/exchange`,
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
        this.#requestTimeoutMs,
        async (exRes) => ({
          ok: exRes.ok,
          status: exRes.status,
          payload: (await exRes.json().catch(() => ({}))) as typeof tokenPayload,
        }),
      );
      tokenPayload = exResult.payload;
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
    } catch (err) {
      return {
        ok: false,
        error: sanitizeDesktopAuthError(err, "Failed to exchange sign-in token."),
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
    try {
      const me = await fetchWithTimeout(
        this.#fetch,
        `${this.#origin}/api/auth/me`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
        },
        this.#requestTimeoutMs,
        async (meRes) => {
          if (!meRes.ok) return null;
          return (await meRes.json()) as {
            email?: string;
            label?: string;
            account?: string;
            accountId?: string;
            usd_credits_micros?: number;
            principal?: { accountId?: string; email?: string; label?: string };
            user?: { id?: string; email?: string; label?: string };
            credits?: { balanceUsdMicros?: number };
          };
        },
      );
      if (me) {
        email = me.principal?.email ?? me.user?.email ?? me.email ?? email;
        displayName = me.principal?.label ?? me.user?.label ?? me.label ?? displayName;
        accountId =
          me.principal?.accountId ?? me.user?.id ?? me.accountId ?? me.account ?? accountId;
        const rawMicros = me.credits?.balanceUsdMicros ?? me.usd_credits_micros;
        if (typeof rawMicros === "number") usdCreditsMicros = rawMicros;
      }
    } catch {
      // Non-fatal; exchange payload already contains core identity.
    }

    const session: DesktopAuthSession = {
      accountId: accountId || email || "openagents-user",
      email,
      displayName: displayName || email || "OpenAgents User",
      origin: this.#origin,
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
      this.#store.set(AUTH_STORAGE_KEY, JSON.stringify(stored));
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

    this.#onSignedInFocus?.();
    return { ok: true, session };
  }
}
