import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PUSH_ACTION_APPROVE,
  PUSH_ACTION_DENY,
  PUSH_CATEGORY_AGENT_UPDATE,
  PUSH_CATEGORY_APPROVAL_REQUIRED,
  PUSH_FAIL_CLOSED_BODY,
  PUSH_FAIL_CLOSED_TITLE,
  PUSH_HKDF_INFO_V2,
  PUSH_REGISTER_TIMEOUT_MS,
  PUSH_REGISTRATION_STORAGE_KEY,
  createEmptyPushRegistrationState,
  decodeBase64Url,
  decryptPushEnvelopeFailClosed,
  enableNotificationsAndRegisterHosts,
  isValidP256SpkiBase64Url,
  loadPushRegistrationState,
  parseNotificationDeepLink,
  registerPushForAllHosts,
  sanitizePushError,
  savePushRegistrationState,
  validateZeroPlaintextEnvelope,
  type OAPushNativeBridge,
  type PushEnvelopeV2,
  type PushHostTarget,
  type PushPayloadV2,
  type PushStateStorage,
} from "./pushNotifications.ts";

function toBase64Url(buf: Uint8Array): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function hkdfSha256(ikm: Buffer, salt: Buffer, info: Buffer): Buffer {
  const prk = createHmac("sha256", salt).update(ikm).digest();
  return createHmac("sha256", prk)
    .update(Buffer.concat([info, Buffer.from([0x01])]))
    .digest();
}

function generateDeviceP256KeyPair(): {
  publicKeySpkiBase64Url: string;
  privateKeyDer: Buffer;
} {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const spki = publicKey.export({ format: "der", type: "spki" });
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" });
  return {
    publicKeySpkiBase64Url: toBase64Url(spki),
    privateKeyDer: pkcs8,
  };
}

function encryptTestPayloadV2(
  recipientSpkiBase64Url: string,
  payload: Record<string, unknown>,
): PushEnvelopeV2 {
  const recipientDer = Buffer.from(decodeBase64Url(recipientSpkiBase64Url)!);
  const recipientKey = createPublicKey({ key: recipientDer, format: "der", type: "spki" });

  const ephemeral = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const epkDer = ephemeral.publicKey.export({ format: "der", type: "spki" });
  const shared = diffieHellman({
    privateKey: ephemeral.privateKey,
    publicKey: recipientKey,
  });
  const aesKey = hkdfSha256(shared, epkDer, Buffer.from(PUSH_HKDF_INFO_V2, "utf8"));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", aesKey, iv);
  cipher.setAAD(epkDer);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(payload), "utf8")),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    v: 2,
    epk: toBase64Url(epkDer),
    iv: toBase64Url(iv),
    box: toBase64Url(Buffer.concat([ciphertext, tag])),
  };
}

function decryptWithDevicePrivateKey(
  privateKeyDer: Buffer,
  envelope: PushEnvelopeV2,
): PushPayloadV2 | null {
  const epkDer = Buffer.from(decodeBase64Url(envelope.epk)!);
  const iv = Buffer.from(decodeBase64Url(envelope.iv)!);
  const box = Buffer.from(decodeBase64Url(envelope.box)!);
  const senderKey = createPublicKey({ key: epkDer, format: "der", type: "spki" });
  const privKey = createPrivateKey({ key: privateKeyDer, format: "der", type: "pkcs8" });
  const shared = diffieHellman({ privateKey: privKey, publicKey: senderKey });
  const aesKey = hkdfSha256(shared, epkDer, Buffer.from(PUSH_HKDF_INFO_V2, "utf8"));

  const ciphertext = box.subarray(0, box.length - 16);
  const tag = box.subarray(box.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", aesKey, iv);
  decipher.setAAD(epkDer);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plain.toString("utf8")) as PushPayloadV2;
}

describe("pushNotifications — zero-plaintext E2EE envelope validation", () => {
  it("accepts a valid V2 E2EE envelope with P-256 SPKI epk, 12B iv, and AES-GCM box", () => {
    const device = generateDeviceP256KeyPair();
    expect(isValidP256SpkiBase64Url(device.publicKeySpkiBase64Url)).toBe(true);

    const envelope = encryptTestPayloadV2(device.publicKeySpkiBase64Url, {
      v: 2,
      kind: "ready",
      hostId: "host-1",
      hostName: "Mac Studio",
      sessionId: "sess_1",
      summary: "All tests passed.",
      truncated: false,
      createdAtMs: Date.now(),
    });

    const result = validateZeroPlaintextEnvelope({
      aps: { "mutable-content": 1, alert: { title: PUSH_FAIL_CLOSED_TITLE } },
      openagents: envelope,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.envelope.epk).toBe(envelope.epk);
      expect(result.envelope.iv).toBe(envelope.iv);
      expect(result.envelope.box).toBe(envelope.box);
    }
  });

  it("rejects envelopes that leak plaintext title, body, summary, or commandPreview", () => {
    const device = generateDeviceP256KeyPair();
    const envelope = encryptTestPayloadV2(device.publicKeySpkiBase64Url, {
      v: 2,
      kind: "approval",
      hostId: "host-1",
      hostName: "Mac Studio",
      sessionId: "sess_1",
      approvalId: "apr_1",
      truncated: false,
      createdAtMs: Date.now(),
    });

    const leakedTopLevel = validateZeroPlaintextEnvelope({
      ...envelope,
      commandPreview: "rm -rf /tmp/build",
    });
    expect(leakedTopLevel.ok).toBe(false);

    const leakedApsAlert = validateZeroPlaintextEnvelope({
      aps: { alert: { title: "Secret repo name", body: "Run migration?" } },
      openagents: envelope,
    });
    expect(leakedApsAlert.ok).toBe(false);

    const plaintextOnly = validateZeroPlaintextEnvelope({
      title: "Agent finished",
      body: "Plaintext secret output",
    });
    expect(plaintextOnly.ok).toBe(false);
  });

  it("rejects malformed IV, short ciphertext, and non-P256 epk", () => {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const rawUnwrappedPub = toBase64Url(ecdh.getPublicKey());

    expect(
      validateZeroPlaintextEnvelope({
        epk: rawUnwrappedPub,
        iv: toBase64Url(randomBytes(12)),
        box: toBase64Url(randomBytes(32)),
      }).ok,
    ).toBe(false);

    const device = generateDeviceP256KeyPair();
    expect(
      validateZeroPlaintextEnvelope({
        epk: device.publicKeySpkiBase64Url,
        iv: toBase64Url(randomBytes(8)),
        box: toBase64Url(randomBytes(32)),
      }).ok,
    ).toBe(false);

    expect(
      validateZeroPlaintextEnvelope({
        epk: device.publicKeySpkiBase64Url,
        iv: toBase64Url(randomBytes(12)),
        box: toBase64Url(randomBytes(10)),
      }).ok,
    ).toBe(false);
  });
});

describe("pushNotifications — V2 E2EE decryption & fail-closed fallback", () => {
  it("decrypts approval payloads and enables Lock Screen APPROVAL_REQUIRED category", () => {
    const device = generateDeviceP256KeyPair();
    const envelope = encryptTestPayloadV2(device.publicKeySpkiBase64Url, {
      v: 2,
      kind: "approval",
      hostId: "mac-studio",
      hostName: "Mac Studio",
      sessionId: "sess_42",
      approvalId: "apr_99",
      title: "Deploy release",
      toolName: "bash",
      commandPreview: "pnpm run release",
      truncated: false,
      createdAtMs: 1_767_000_000_000,
    });

    const out = decryptPushEnvelopeFailClosed(envelope as unknown as Record<string, unknown>, {
      decryptPayload: (env) => decryptWithDevicePrivateKey(device.privateKeyDer, env),
    });

    expect(out.ok).toBe(true);
    expect(out.fallback).toBe(false);
    expect(out.canInlineApprove).toBe(true);
    expect(out.categoryIdentifier).toBe(PUSH_CATEGORY_APPROVAL_REQUIRED);
    expect(out.title).toBe("Mac Studio · Deploy release");
    expect(out.body).toBe("pnpm run release");
    if (out.ok) {
      expect(out.deepLink).toBe("openagents://session/sess_42");
    }
  });

  it("disables inline Lock Screen approval when approval command preview is truncated", () => {
    const device = generateDeviceP256KeyPair();
    const envelope = encryptTestPayloadV2(device.publicKeySpkiBase64Url, {
      v: 2,
      kind: "approval",
      hostId: "mac-studio",
      hostName: "Mac Studio",
      sessionId: "sess_43",
      approvalId: "apr_100",
      commandPreview: "git apply ...",
      truncated: true,
      createdAtMs: 1_767_000_000_000,
    });

    const out = decryptPushEnvelopeFailClosed(envelope as unknown as Record<string, unknown>, {
      decryptPayload: (env) => decryptWithDevicePrivateKey(device.privateKeyDer, env),
    });

    expect(out.ok).toBe(true);
    expect(out.canInlineApprove).toBe(false);
    expect(out.categoryIdentifier).toBe(PUSH_CATEGORY_AGENT_UPDATE);
    expect(out.body).toContain("Open in OpenAgents");
  });

  it("fails closed to generic 'Agent update' on corrupt ciphertext, wrong key, or tampered AAD", () => {
    const device = generateDeviceP256KeyPair();
    const wrongDevice = generateDeviceP256KeyPair();
    const envelope = encryptTestPayloadV2(device.publicKeySpkiBase64Url, {
      v: 2,
      kind: "approval",
      hostId: "mac-studio",
      hostName: "Mac Studio",
      sessionId: "sess_secret",
      approvalId: "apr_secret",
      summary: "Sensitive private prompt",
      truncated: false,
      createdAtMs: 1_767_000_000_000,
    });

    // 1. Corrupt ciphertext (flip last byte of auth tag)
    const rawBox = Buffer.from(decodeBase64Url(envelope.box)!);
    rawBox[rawBox.length - 1] = rawBox[rawBox.length - 1]! ^ 0xff;
    const corrupted: PushEnvelopeV2 = { ...envelope, box: toBase64Url(rawBox) };

    const resCorrupt = decryptPushEnvelopeFailClosed(corrupted as unknown as Record<string, unknown>, {
      decryptPayload: (env) => decryptWithDevicePrivateKey(device.privateKeyDer, env),
    });
    expect(resCorrupt.ok).toBe(false);
    expect(resCorrupt.fallback).toBe(true);
    expect(resCorrupt.title).toBe(PUSH_FAIL_CLOSED_TITLE);
    expect(resCorrupt.body).toBe(PUSH_FAIL_CLOSED_BODY);
    expect(resCorrupt.categoryIdentifier).toBe(PUSH_CATEGORY_AGENT_UPDATE);
    expect(resCorrupt.canInlineApprove).toBe(false);

    // 2. Wrong device private key
    const resWrongKey = decryptPushEnvelopeFailClosed(envelope as unknown as Record<string, unknown>, {
      decryptPayload: (env) => decryptWithDevicePrivateKey(wrongDevice.privateKeyDer, env),
    });
    expect(resWrongKey.ok).toBe(false);
    expect(resWrongKey.title).toBe("Agent update");

    // 3. Unsupported payload version (v: 1)
    const legacyEnvelope = encryptTestPayloadV2(device.publicKeySpkiBase64Url, {
      v: 1,
      kind: "ready",
      hostId: "h1",
      hostName: "Host",
      sessionId: "s1",
      truncated: false,
      createdAtMs: 1,
    });
    const resLegacy = decryptPushEnvelopeFailClosed(
      legacyEnvelope as unknown as Record<string, unknown>,
      {
        decryptPayload: (env) => decryptWithDevicePrivateKey(device.privateKeyDer, env),
      },
    );
    expect(resLegacy.ok).toBe(false);
    expect(resLegacy.title).toBe("Agent update");
  });
});

describe("pushNotifications — deep-link routing", () => {
  it("parses openagents://session/<id> with and without query params", () => {
    expect(parseNotificationDeepLink("openagents://session/sess_abc123")).toEqual({
      route: "Chat",
      sessionId: "sess_abc123",
    });

    expect(
      parseNotificationDeepLink(
        "openagents://session/sess_99?hostId=mac-pro&approvalId=apr_7",
      ),
    ).toEqual({
      route: "Chat",
      sessionId: "sess_99",
      hostId: "mac-pro",
      approvalId: "apr_7",
    });

    expect(
      parseNotificationDeepLink("openagents://session?sessionId=sess_q&hostId=h2"),
    ).toEqual({
      route: "Chat",
      sessionId: "sess_q",
      hostId: "h2",
    });
  });

  it("parses OpenAgents Universal Links and rejects unsafe or unknown URLs", () => {
    expect(parseNotificationDeepLink("https://openagents.com/session/sess_ul_1")).toEqual({
      route: "Chat",
      sessionId: "sess_ul_1",
    });
    expect(parseNotificationDeepLink("https://app.openagents.com/session/sess_ul_2")).toEqual({
      route: "Chat",
      sessionId: "sess_ul_2",
    });

    expect(parseNotificationDeepLink("openagents://session/")).toBeNull();
    expect(parseNotificationDeepLink("openagents://session/..")).toBeNull();
    expect(parseNotificationDeepLink("openagents://session/a/b")).toBeNull();
    expect(parseNotificationDeepLink("https://evil.example/session/sess_1")).toBeNull();
    expect(parseNotificationDeepLink("javascript:alert(1)")).toBeNull();
    expect(parseNotificationDeepLink("")).toBeNull();
  });
});

describe("pushNotifications — multi-host POST /api/push/register & token rotation", () => {
  const hostA: PushHostTarget = {
    serverId: "mac-studio",
    hostName: "Mac Studio",
    activeUrl: "https://mac.tail.ts.net:49375",
    sessionToken: "pss1.tokenA",
    deviceId: "iphone-1",
  };
  const hostB: PushHostTarget = {
    serverId: "linux-box",
    hostName: "Linux Box",
    activeUrl: "http://100.64.0.9:49375/",
    sessionToken: "pss1.tokenB",
    deviceId: "iphone-1",
  };

  it("registers across all paired hosts, skips unchanged hosts, and re-registers on token rotation", async () => {
    const device = generateDeviceP256KeyPair();
    const calls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        auth: headers.get("authorization"),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof globalThis.fetch;

    // 1. Initial registration across both paired hosts
    const first = await registerPushForAllHosts({
      hosts: [hostA, hostB],
      platform: "apns",
      pushToken: "apns-token-v1",
      devicePublicKeyBase64: device.publicKeySpkiBase64Url,
      state: createEmptyPushRegistrationState(),
      fetchImpl: mockFetch,
      nowIso: () => "2026-12-30T06:00:00.000Z",
    });

    expect(first.report.registeredHostIds).toEqual(["mac-studio", "linux-box"]);
    expect(first.report.skippedHostIds).toEqual([]);
    expect(first.report.failedHosts).toEqual([]);
    expect(first.report.rotated).toBe(false);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe("https://mac.tail.ts.net:49375/api/push/register");
    expect(calls[0]?.auth).toBe("Bearer pss1.tokenA");
    expect(calls[0]?.body).toMatchObject({
      deviceId: "iphone-1",
      platform: "apns",
      pushToken: "apns-token-v1",
      devicePublicKeyBase64: device.publicKeySpkiBase64Url,
      encryptionVersion: 2,
      categories: [PUSH_CATEGORY_APPROVAL_REQUIRED, PUSH_CATEGORY_AGENT_UPDATE],
      actions: [PUSH_ACTION_APPROVE, PUSH_ACTION_DENY],
      rotated: false,
    });
    expect(calls[1]?.url).toBe("http://100.64.0.9:49375/api/push/register");

    // 2. Re-sync with same token & key → skips both hosts (0 HTTP calls)
    const second = await registerPushForAllHosts({
      hosts: [hostA, hostB],
      platform: "apns",
      pushToken: "apns-token-v1",
      devicePublicKeyBase64: device.publicKeySpkiBase64Url,
      state: first.nextState,
      fetchImpl: mockFetch,
    });
    expect(second.report.registeredHostIds).toEqual([]);
    expect(second.report.skippedHostIds).toEqual(["mac-studio", "linux-box"]);
    expect(calls).toHaveLength(2);

    // 3. Token rotates → re-registers BOTH hosts with rotated: true
    const third = await registerPushForAllHosts({
      hosts: [hostA, hostB],
      platform: "apns",
      pushToken: "apns-token-v2-rotated",
      devicePublicKeyBase64: device.publicKeySpkiBase64Url,
      state: second.nextState,
      fetchImpl: mockFetch,
    });
    expect(third.report.registeredHostIds).toEqual(["mac-studio", "linux-box"]);
    expect(third.report.rotated).toBe(true);
    expect(calls).toHaveLength(4);
    expect(calls[2]?.body.rotated).toBe(true);
    expect(calls[2]?.body.pushToken).toBe("apns-token-v2-rotated");
    expect(calls[3]?.body.rotated).toBe(true);
  });

  it("handles partial host failure cleanly and integrates with OAPush native bridge priming flow", async () => {
    const device = generateDeviceP256KeyPair();
    let categoriesRegistered = 0;

    const mockBridge: OAPushNativeBridge = {
      getDevicePublicKeyBase64: () => device.publicKeySpkiBase64Url,
      getPermissionStatus: async () => "authorized",
      requestPermission: async () => true,
      getPushToken: async () => "fcm-token-abc",
      registerNotificationCategories: () => {
        categoriesRegistered += 1;
      },
      decryptTestEnvelope: () =>
        JSON.stringify({ ok: false, fallback: true, title: PUSH_FAIL_CLOSED_TITLE }),
    };

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const partialFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("100.64.0.9")) {
        return new Response("offline", { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof globalThis.fetch;

    const flow = await enableNotificationsAndRegisterHosts({
      hosts: [hostA, hostB],
      platform: "fcm",
      storage,
      nativeBridge: mockBridge,
      fetchImpl: partialFetch,
    });

    expect(flow.granted).toBe(true);
    expect(flow.status).toBe("authorized");
    expect(categoriesRegistered).toBeGreaterThanOrEqual(1);
    expect(flow.report?.registeredHostIds).toEqual(["mac-studio"]);
    expect(flow.report?.failedHosts).toEqual([
      { serverId: "linux-box", status: 503, error: "HTTP 503" },
    ]);

    // Next sync retries ONLY the previously failed host when it comes back online.
    const retriedUrls: string[] = [];
    const retry = await registerPushForAllHosts({
      hosts: [hostA, hostB],
      platform: "fcm",
      nativeBridge: mockBridge,
      state: JSON.parse(store.get("openagents.push_registration.v1")!) as ReturnType<
        typeof createEmptyPushRegistrationState
      >,
      fetchImpl: (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        retriedUrls.push(url);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof globalThis.fetch,
    });

    expect(retry.report.skippedHostIds).toEqual(["mac-studio"]);
    expect(retry.report.registeredHostIds).toEqual(["linux-box"]);
    expect(retriedUrls).toEqual(["http://100.64.0.9:49375/api/push/register"]);
  });
});

describe("pushNotifications — corrupt local storage recovery", () => {
  it("recovers gracefully from corrupt, truncated, non-object, or throwing storage", () => {
    const cases: Array<string | null> = [
      "{truncated json",
      "null",
      "[]",
      '"just a string"',
      "42",
      JSON.stringify({ byHost: [] }),
      JSON.stringify({ byHost: "not-an-object" }),
      "",
      null,
    ];

    for (const raw of cases) {
      const storage: PushStateStorage = {
        getItem: () => raw,
        setItem: () => {},
      };
      expect(loadPushRegistrationState(storage)).toEqual({ byHost: {} });
    }

    const throwingStorage: PushStateStorage = {
      getItem: () => {
        throw new Error("Keychain locked");
      },
      setItem: () => {
        throw new Error("Disk full");
      },
    };
    expect(loadPushRegistrationState(throwingStorage)).toEqual({ byHost: {} });
    expect(() =>
      savePushRegistrationState(throwingStorage, createEmptyPushRegistrationState()),
    ).not.toThrow();
  });

  it("drops corrupt per-host entries and prototype-pollution keys while preserving valid hosts", () => {
    const device = generateDeviceP256KeyPair();
    const raw = JSON.stringify({
      byHost: {
        "valid-host": {
          token: "apns-good-token",
          devicePublicKeyBase64: device.publicKeySpkiBase64Url,
          platform: "apns",
          registeredAt: "2026-12-30T00:00:00.000Z",
        },
        "bad-key-host": {
          token: "apns-token",
          devicePublicKeyBase64: "not-a-valid-p256-key",
          platform: "apns",
          registeredAt: "2026-12-30T00:00:00.000Z",
        },
        "bad-platform-host": {
          token: "apns-token",
          devicePublicKeyBase64: device.publicKeySpkiBase64Url,
          platform: "webpush",
          registeredAt: "2026-12-30T00:00:00.000Z",
        },
        "null-entry": null,
        constructor: {
          token: "evil",
          devicePublicKeyBase64: device.publicKeySpkiBase64Url,
          platform: "apns",
          registeredAt: "2026-12-30T00:00:00.000Z",
        },
      },
    });

    const storage: PushStateStorage = {
      getItem: (key) => (key === PUSH_REGISTRATION_STORAGE_KEY ? raw : null),
      setItem: () => {},
    };

    const loaded = loadPushRegistrationState(storage);
    expect(Object.keys(loaded.byHost)).toEqual(["valid-host"]);
    expect(loaded.byHost["valid-host"]?.token).toBe("apns-good-token");
  });
});

describe("pushNotifications — bounded network timeouts & secret-safe errors", () => {
  const hostSlow: PushHostTarget = {
    serverId: "slow-relay",
    hostName: "Slow Relay",
    activeUrl: "https://slow.example.test:49375",
    sessionToken: "pss1.superSecretSessionToken12345",
    deviceId: "iphone-1",
  };
  const hostHealthy: PushHostTarget = {
    serverId: "healthy-host",
    hostName: "Healthy Host",
    activeUrl: "https://healthy.example.test:49375",
    sessionToken: "pss1.healthySessionToken67890",
    deviceId: "iphone-1",
  };

  it("aborts hung /api/push/register requests via AbortController and proceeds to healthy hosts", async () => {
    expect(PUSH_REGISTER_TIMEOUT_MS).toBeGreaterThan(0);
    const device = generateDeviceP256KeyPair();
    let slowSignalAborted = false;

    const mockFetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("slow.example.test")) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            slowSignalAborted = true;
            reject(new Error("aborted"));
          });
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }) as typeof globalThis.fetch;

    const result = await registerPushForAllHosts({
      hosts: [hostSlow, hostHealthy],
      platform: "apns",
      pushToken: "apns-token-timeout-test",
      devicePublicKeyBase64: device.publicKeySpkiBase64Url,
      timeoutMs: 30,
      fetchImpl: mockFetch,
    });

    expect(slowSignalAborted).toBe(true);
    expect(result.report.failedHosts).toHaveLength(1);
    expect(result.report.failedHosts[0]?.serverId).toBe("slow-relay");
    expect(result.report.failedHosts[0]?.error).toContain("timed out");
    expect(result.report.registeredHostIds).toEqual(["healthy-host"]);
  });

  it("scrubs secrets from error messages via redactSecrets", async () => {
    const device = generateDeviceP256KeyPair();
    const leakedError =
      "fetch failed Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secret " +
      "token=pss1.mySecretHostToken999 apiKey=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";

    const scrubbed = sanitizePushError(new Error(leakedError));
    expect(scrubbed).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(scrubbed).not.toContain("pss1.mySecretHostToken999");
    expect(scrubbed).not.toContain("sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");

    const throwingFetch = (async () => {
      throw new Error(leakedError);
    }) as unknown as typeof globalThis.fetch;

    const res = await registerPushForAllHosts({
      hosts: [hostSlow],
      platform: "apns",
      pushToken: "apns-token-secret-test",
      devicePublicKeyBase64: device.publicKeySpkiBase64Url,
      fetchImpl: throwingFetch,
    });

    expect(res.report.failedHosts).toHaveLength(1);
    const surfaced = res.report.failedHosts[0]?.error ?? "";
    expect(surfaced).not.toContain("pss1.mySecretHostToken999");
    expect(surfaced).not.toContain("sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");
    expect(surfaced).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
  });

  it("handles throwing native bridge methods without crashing registration", async () => {
    const throwingBridge: OAPushNativeBridge = {
      getDevicePublicKeyBase64: () => {
        throw new Error("Secure Enclave unavailable");
      },
      getPermissionStatus: async () => "authorized",
      requestPermission: async () => true,
      getPushToken: async () => {
        throw new Error("APNs token unavailable");
      },
      registerNotificationCategories: () => {
        throw new Error("Notification center unavailable");
      },
      decryptTestEnvelope: () => {
        throw new Error("Decryptor unavailable");
      },
    };

    const res = await registerPushForAllHosts({
      hosts: [hostHealthy],
      platform: "apns",
      nativeBridge: throwingBridge,
    });

    expect(res.report.registeredHostIds).toEqual([]);
    expect(res.report.failedHosts).toHaveLength(1);
    expect(res.report.failedHosts[0]?.error).toBe("Push device token unavailable");
  });
});

describe("pushNotifications — strict V2 envelope & malformed approval fail-closed checks", () => {
  it("rejects plaintext leaks inside arrays, case-variant keys, deep nesting, and unsupported versions", () => {
    const device = generateDeviceP256KeyPair();
    const envelope = encryptTestPayloadV2(device.publicKeySpkiBase64Url, {
      v: 2,
      kind: "ready",
      hostId: "host-1",
      hostName: "Mac Studio",
      sessionId: "sess_1",
      truncated: false,
      createdAtMs: Date.now(),
    });

    // Plaintext hidden inside an array
    expect(
      validateZeroPlaintextEnvelope({
        openagents: envelope,
        items: [{ body: "leaked inside array" }],
      }).ok,
    ).toBe(false);

    // Case-variant forbidden key
    expect(
      validateZeroPlaintextEnvelope({
        ...envelope,
        CommandPreview: "rm -rf /",
      }).ok,
    ).toBe(false);

    // Unsupported envelope version
    expect(
      validateZeroPlaintextEnvelope({
        ...envelope,
        v: 1,
      }).ok,
    ).toBe(false);

    // Excessive nesting depth fails closed
    let deeplyNested: Record<string, unknown> = { leaf: "ok" };
    for (let i = 0; i < 12; i++) {
      deeplyNested = { next: deeplyNested };
    }
    expect(
      validateZeroPlaintextEnvelope({
        openagents: envelope,
        meta: deeplyNested,
      }).ok,
    ).toBe(false);
  });

  it("fails closed on malformed approvals (missing truncated boolean, missing approvalId, unsafe sessionId)", () => {
    const device = generateDeviceP256KeyPair();

    // 1. Missing `truncated` boolean MUST fail closed (never fail open to canInlineApprove: true)
    const missingTruncated = encryptTestPayloadV2(device.publicKeySpkiBase64Url, {
      v: 2,
      kind: "approval",
      hostId: "mac-studio",
      hostName: "Mac Studio",
      sessionId: "sess_malformed_1",
      approvalId: "apr_1",
      commandPreview: "rm -rf /",
      createdAtMs: 1_767_000_000_000,
    });
    const resMissingTruncated = decryptPushEnvelopeFailClosed(
      missingTruncated as unknown as Record<string, unknown>,
      {
        decryptPayload: (env) => decryptWithDevicePrivateKey(device.privateKeyDer, env),
      },
    );
    expect(resMissingTruncated.ok).toBe(false);
    expect(resMissingTruncated.fallback).toBe(true);
    expect(resMissingTruncated.canInlineApprove).toBe(false);
    expect(resMissingTruncated.title).toBe(PUSH_FAIL_CLOSED_TITLE);

    // 2. Approval missing `approvalId` MUST fail closed
    const missingApprovalId = encryptTestPayloadV2(device.publicKeySpkiBase64Url, {
      v: 2,
      kind: "approval",
      hostId: "mac-studio",
      hostName: "Mac Studio",
      sessionId: "sess_malformed_2",
      truncated: false,
      createdAtMs: 1_767_000_000_000,
    });
    const resMissingApprovalId = decryptPushEnvelopeFailClosed(
      missingApprovalId as unknown as Record<string, unknown>,
      {
        decryptPayload: (env) => decryptWithDevicePrivateKey(device.privateKeyDer, env),
      },
    );
    expect(resMissingApprovalId.ok).toBe(false);
    expect(resMissingApprovalId.canInlineApprove).toBe(false);

    // 3. Path traversal in sessionId MUST fail closed
    const badSessionId = encryptTestPayloadV2(device.publicKeySpkiBase64Url, {
      v: 2,
      kind: "ready",
      hostId: "mac-studio",
      hostName: "Mac Studio",
      sessionId: "../escape",
      truncated: false,
      createdAtMs: 1_767_000_000_000,
    });
    const resBadSessionId = decryptPushEnvelopeFailClosed(
      badSessionId as unknown as Record<string, unknown>,
      {
        decryptPayload: (env) => decryptWithDevicePrivateKey(device.privateKeyDer, env),
      },
    );
    expect(resBadSessionId.ok).toBe(false);
    expect(resBadSessionId.title).toBe(PUSH_FAIL_CLOSED_TITLE);
  });
});
