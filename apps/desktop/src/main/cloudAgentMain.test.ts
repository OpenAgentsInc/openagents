import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CLOUD_AGENT_URL } from "@openagentsinc/app-contracts";
import { describe, expect, it } from "vitest";
import {
  getDesktopCloudAgentConfig,
  liftLocalAgyAuthToCloud,
  normalizeDesktopCloudAgentUrl,
  setDesktopCloudAgentConfig,
} from "./cloudAgentMain.ts";
import {
  createLocalAesGcmCipher,
  DesktopSecureStore,
  type SafeStorageCipher,
} from "./secureStore.ts";

function createUnavailableCipher(): SafeStorageCipher {
  return {
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error("Encryption unavailable");
    },
    decryptString: () => {
      throw new Error("Encryption unavailable");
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

describe("cloudAgentMain", () => {
  it("fails closed without throwing when secure storage is unavailable in setDesktopCloudAgentConfig", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cloud-agent-"));
    try {
      const store = new DesktopSecureStore(
        path.join(tmpDir, "secure-store.v1.json"),
        createUnavailableCipher(),
      );

      const res = setDesktopCloudAgentConfig(
        store,
        {
          url: "https://cloud-test.example.com/",
          token: "oa_tok_secret_123456",
        },
        { fallbackConfigPath: path.join(tmpDir, "cloud-agent.json") },
      );

      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/encrypted credential storage is unavailable/i);
      expect(res.url).toBe("https://cloud-test.example.com");
      expect(store.get("openagents.cloud_agent_config.v1")).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("saves encrypted config cleanly when secure storage is available without polluting user home", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cloud-agent-"));
    try {
      const store = new DesktopSecureStore(
        path.join(tmpDir, "secure-store.v1.json"),
        createLocalAesGcmCipher(path.join(tmpDir, "local-vault.key")),
      );
      const fallbackPath = path.join(tmpDir, "cloud-agent.json");

      const saved = setDesktopCloudAgentConfig(
        store,
        {
          url: "https://cloud-test.example.com///",
          token: "oa_tok_custom_123",
        },
        { fallbackConfigPath: fallbackPath },
      );

      expect(saved.ok).toBe(true);
      expect(saved.error).toBeUndefined();
      expect(getDesktopCloudAgentConfig(store, null, { fallbackConfigPath: fallbackPath })).toEqual({
        url: "https://cloud-test.example.com",
        token: "oa_tok_custom_123",
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("self-heals retired cloud.openagents.com URLs and ignores legacy test-polluted fallback files", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cloud-agent-heal-"));
    try {
      const store = new DesktopSecureStore(
        path.join(tmpDir, "secure-store.v1.json"),
        createLocalAesGcmCipher(path.join(tmpDir, "local-vault.key")),
      );
      const fallbackPath = path.join(tmpDir, "cloud-agent.json");
      fs.writeFileSync(
        fallbackPath,
        JSON.stringify({ url: "https://cloud.openagents.com", token: "oa_tok_valid_999" }),
        "utf8",
      );

      expect(normalizeDesktopCloudAgentUrl("https://cloud.openagents.com/")).toBe(
        DEFAULT_CLOUD_AGENT_URL,
      );
      expect(getDesktopCloudAgentConfig(store, "oa_live_token", { fallbackConfigPath: fallbackPath })).toEqual({
        url: DEFAULT_CLOUD_AGENT_URL,
        token: "oa_live_token",
      });
      expect(getDesktopCloudAgentConfig(store, null, { fallbackConfigPath: fallbackPath })).toEqual({
        url: DEFAULT_CLOUD_AGENT_URL,
        token: "",
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("aborts hanging liftLocalAgyAuthToCloud fetch calls after bounded timeout", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cloud-agent-"));
    try {
      const store = new DesktopSecureStore(
        path.join(tmpDir, "secure-store.v1.json"),
        createLocalAesGcmCipher(path.join(tmpDir, "local-vault.key")),
      );
      const hanging = makeAbortableHangingFetch();

      const res = await liftLocalAgyAuthToCloud(
        store,
        { url: "https://cloud.openagents.com", token: "oa_tok_test_timeout" },
        null,
        {
          fetchImpl: hanging.fetchImpl,
          timeoutMs: 30,
          readLocalTokenPayloadJson: () => '{"token":"dummy"}',
          readOptionalConfigJson: () => null,
          readOptionalGithubAuth: () => ({ token: null, user: null }),
        },
      );

      expect(hanging.sawSignal()).toBe(true);
      expect(hanging.wasAborted()).toBe(true);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/timed out after 30ms/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("redacts Bearer tokens, API keys, and OAuth query params from HTTP and network errors", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cloud-agent-"));
    try {
      const store = new DesktopSecureStore(
        path.join(tmpDir, "secure-store.v1.json"),
        createLocalAesGcmCipher(path.join(tmpDir, "local-vault.key")),
      );

      const leakedApiKey = "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
      const leakedBearer = "oa_secret_bearer_token_987654321";
      const leakedCode = "workos_code_secret_xyz";

      const errorResponseFetch = (async () =>
        new Response(
          JSON.stringify({
            error: `Upstream rejected Bearer ${leakedBearer} with key ${leakedApiKey} at https://openagents.com/auth/callback?code=${leakedCode}&state=abc`,
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        )) as typeof fetch;

      const httpRes = await liftLocalAgyAuthToCloud(
        store,
        { url: "https://cloud.openagents.com", token: leakedBearer },
        null,
        {
          fetchImpl: errorResponseFetch,
          timeoutMs: 1000,
          readLocalTokenPayloadJson: () => '{"token":"dummy"}',
          readOptionalConfigJson: () => null,
          readOptionalGithubAuth: () => ({ token: null, user: null }),
        },
      );

      expect(httpRes.ok).toBe(false);
      expect(httpRes.error).toBeDefined();
      expect(httpRes.error).not.toContain(leakedBearer);
      expect(httpRes.error).not.toContain(leakedApiKey);
      expect(httpRes.error).not.toContain(leakedCode);
      expect(httpRes.error).toContain("[Redacted token]");
      expect(httpRes.error).toContain("[Redacted Anthropic key]");

      const throwingFetch = (async () => {
        throw new Error(
          `connect failed for Bearer ${leakedBearer} https://openagents.com/api/auth/lift?access_token=tok_secret_111`,
        );
      }) as typeof fetch;

      const netRes = await liftLocalAgyAuthToCloud(
        store,
        { url: "https://cloud.openagents.com", token: leakedBearer },
        null,
        {
          fetchImpl: throwingFetch,
          timeoutMs: 1000,
          readLocalTokenPayloadJson: () => '{"token":"dummy"}',
          readOptionalConfigJson: () => null,
          readOptionalGithubAuth: () => ({ token: null, user: null }),
        },
      );

      expect(netRes.ok).toBe(false);
      expect(netRes.error).toBeDefined();
      expect(netRes.error).not.toContain(leakedBearer);
      expect(netRes.error).not.toContain("tok_secret_111");
      expect(netRes.error).toContain("access_token=:redacted");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
