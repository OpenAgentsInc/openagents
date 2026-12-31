import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DesktopAuthManager } from "./desktopAuth.ts";
import {
  createLocalAesGcmCipher,
  DesktopSecureStore,
  type SafeStorageCipher,
} from "./secureStore.ts";

function createToggleableCipher(initiallyAvailable: boolean): {
  readonly cipher: SafeStorageCipher;
  setAvailable(next: boolean): void;
} {
  let available = initiallyAvailable;
  return {
    setAvailable(next: boolean) {
      available = next;
    },
    cipher: {
      isEncryptionAvailable: () => available,
      encryptString: (plainText: string) => Buffer.from(plainText, "utf8"),
      decryptString: (encrypted: Buffer) => encrypted.toString("utf8"),
    },
  };
}

function makeAbortableHangingFetch(): {
  readonly fetchImpl: typeof fetch;
  readonly sawSignal: () => boolean;
  readonly wasAborted: () => boolean;
} {
  let seenSignal = false;
  let aborted = false;
  const fetchImpl = ((_input: string | URL | Request, init?: RequestInit) => {
    const signal = init?.signal;
    seenSignal = Boolean(signal);
    return new Promise<Response>((_resolve, reject) => {
      if (signal?.aborted) {
        aborted = true;
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      signal?.addEventListener(
        "abort",
        () => {
          aborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true },
      );
    });
  }) as typeof fetch;
  return {
    fetchImpl,
    sawSignal: () => seenSignal,
    wasAborted: () => aborted,
  };
}

describe("DesktopAuthManager", () => {
  it("completes WorkOS PKCE loopback sign-in, persists encrypted session, and signs out cleanly", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-auth-"));
    try {
      const store = new DesktopSecureStore(
        path.join(tmpDir, "secure-store.v1.json"),
        createLocalAesGcmCipher(path.join(tmpDir, "local-vault.key")),
      );

      let openedUrl = "";
      let focused = false;

      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/auth/workos/config")) {
          return new Response(
            JSON.stringify({ enabled: true, client_id: "client_test_123" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/api/auth/workos/exchange")) {
          return new Response(
            JSON.stringify({
              access_token: "oa_tok_test_999",
              refresh_token: "oa_ref_test_888",
              expires_in: 3600,
              user: { id: "acct_1", email: "chris@openagents.com", label: "Christopher" },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/api/auth/me")) {
          return new Response(
            JSON.stringify({
              principal: {
                accountId: "acct_1",
                email: "chris@openagents.com",
                label: "Christopher David",
              },
              credits: { balanceUsdMicros: 5_000_000 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;

      const manager = new DesktopAuthManager({
        secureStore: store,
        fetchImpl: mockFetch,
        onSignedInFocus: () => {
          focused = true;
        },
        openExternal: async (authUrl) => {
          openedUrl = authUrl;
          const parsed = new URL(authUrl);
          const state = parsed.searchParams.get("state")!;
          const port = state.split(":")[1]!;
          await globalThis.fetch(
            `http://127.0.0.1:${port}/callback?code=auth_code_xyz&state=${encodeURIComponent(state)}`,
          );
        },
      });

      expect(manager.getSession()).toBeNull();
      const res = await manager.startBrowserSignIn();
      expect(res.ok).toBe(true);
      expect(openedUrl).toContain("https://api.workos.com/user_management/authorize");
      expect(focused).toBe(true);
      expect(res.session).toMatchObject({
        accountId: "acct_1",
        email: "chris@openagents.com",
        displayName: "Christopher David",
        usdCreditsMicros: 5_000_000,
      });
      expect(manager.getSession()?.email).toBe("chris@openagents.com");

      manager.signOut();
      expect(manager.getSession()).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("aborts hanging auth config fetch with bounded AbortController timeout", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-auth-"));
    try {
      const store = new DesktopSecureStore(
        path.join(tmpDir, "secure-store.v1.json"),
        createLocalAesGcmCipher(path.join(tmpDir, "local-vault.key")),
      );
      const hanging = makeAbortableHangingFetch();

      const manager = new DesktopAuthManager({
        secureStore: store,
        fetchImpl: hanging.fetchImpl,
        requestTimeoutMs: 30,
        openExternal: async () => {},
      });

      const res = await manager.startBrowserSignIn();
      expect(hanging.sawSignal()).toBe(true);
      expect(hanging.wasAborted()).toBe(true);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/timed out after 30ms/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("redacts Bearer tokens, OAuth codes, and API keys from sign-in exchange errors", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-auth-"));
    try {
      const store = new DesktopSecureStore(
        path.join(tmpDir, "secure-store.v1.json"),
        createLocalAesGcmCipher(path.join(tmpDir, "local-vault.key")),
      );

      const leakedKey = "sk-ant-api03-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
      const leakedBearer = "oa_tok_leaked_exchange_12345";
      const leakedCode = "workos_oauth_code_999";

      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/auth/workos/config")) {
          return new Response(
            JSON.stringify({ enabled: true, client_id: "client_test_123" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/api/auth/workos/exchange")) {
          return new Response(
            JSON.stringify({
              message: `Exchange failed for Bearer ${leakedBearer} key=${leakedKey} https://openagents.com/auth/callback?code=${leakedCode}&state=xyz`,
            }),
            { status: 401, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;

      const manager = new DesktopAuthManager({
        secureStore: store,
        fetchImpl: mockFetch,
        requestTimeoutMs: 2000,
        openExternal: async (authUrl) => {
          const parsed = new URL(authUrl);
          const state = parsed.searchParams.get("state")!;
          const port = state.split(":")[1]!;
          await globalThis.fetch(
            `http://127.0.0.1:${port}/callback?code=${leakedCode}&state=${encodeURIComponent(state)}`,
          );
        },
      });

      const res = await manager.startBrowserSignIn();
      expect(res.ok).toBe(false);
      expect(res.error).toBeDefined();
      expect(res.error).not.toContain(leakedBearer);
      expect(res.error).not.toContain(leakedKey);
      expect(res.error).not.toContain(leakedCode);
      expect(res.error).toContain("[Redacted token]");
      expect(res.error).toContain("[Redacted Anthropic key]");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles SecureStorageUnavailableError gracefully during sign-in and token refresh", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-auth-"));
    try {
      const toggle = createToggleableCipher(false);
      const store = new DesktopSecureStore(
        path.join(tmpDir, "secure-store.v1.json"),
        toggle.cipher,
      );

      let focused = false;
      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/api/auth/workos/config")) {
          return new Response(
            JSON.stringify({ enabled: true, client_id: "client_test_123" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/api/auth/workos/exchange")) {
          return new Response(
            JSON.stringify({
              access_token: "oa_tok_test_999",
              refresh_token: "oa_ref_test_888",
              expires_in: 60,
              user: { id: "acct_1", email: "chris@openagents.com", label: "Christopher" },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/api/auth/me")) {
          return new Response(JSON.stringify({ email: "chris@openagents.com" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/api/auth/refresh")) {
          return new Response(
            JSON.stringify({
              access_token: "oa_tok_refreshed_1000",
              refresh_token: "oa_ref_test_999",
              expires_in: 3600,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;

      const manager = new DesktopAuthManager({
        secureStore: store,
        fetchImpl: mockFetch,
        requestTimeoutMs: 2000,
        onSignedInFocus: () => {
          focused = true;
        },
        openExternal: async (authUrl) => {
          const parsed = new URL(authUrl);
          const state = parsed.searchParams.get("state")!;
          const port = state.split(":")[1]!;
          await globalThis.fetch(
            `http://127.0.0.1:${port}/callback?code=auth_code_xyz&state=${encodeURIComponent(state)}`,
          );
        },
      });

      // Sign-in fails closed with structured error when encryption is unavailable
      const failedSignIn = await manager.startBrowserSignIn();
      expect(failedSignIn.ok).toBe(false);
      expect(failedSignIn.error).toMatch(/encrypted credential storage is unavailable/i);
      expect(focused).toBe(false);
      expect(manager.getSession()).toBeNull();

      // Enable encryption to persist a near-expiry session, then disable encryption before refresh
      toggle.setAvailable(true);
      const okSignIn = await manager.startBrowserSignIn();
      expect(okSignIn.ok).toBe(true);

      toggle.setAvailable(false);
      const refreshed = await manager.getFreshAccessToken(true);
      expect(refreshed).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
