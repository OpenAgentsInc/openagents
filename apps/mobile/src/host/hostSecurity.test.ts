import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createMemoryPlatformBridge,
  registerPlatformBridge,
  registerPlatformFetch,
} from "@openagentsinc/app-contracts";
import { describe, expect, it } from "vitest";
import { parsePairingQrPayload, redeemPairingCode } from "./hostClient.ts";
import {
  buildAuthenticatedHeadersIfVerified,
  buildHostProofMessage,
  bytesToBase64Url,
  bytesToHex,
  computeHostKeyFingerprint,
  configureSecurePinStorage,
  createInMemoryPinStorage,
  decodeEd25519PublicKey,
  getHostPin,
  HOST_PINS_STORAGE_KEY,
  hexToBytes,
  loadHostPins,
  mintHostChallengeNonce,
  parseHostProofHeader,
  pinHostPublicKey,
  removeHostPin,
  repinHostPublicKey,
  runConnectionDoctor,
  sha256,
  sha512,
  utf8Encode,
  validateCandidateRouteUrl,
  verifyEd25519HostProof,
  verifyEd25519RawSync,
  verifyHostIdentityBeforeAuth,
} from "./hostSecurity.ts";

function makeEd25519HostIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ format: "der", type: "spki" });
  const raw32 = new Uint8Array(spkiDer.subarray(12, 44));
  const publicKeyBase64Url = bytesToBase64Url(raw32);
  const spkiBase64Url = bytesToBase64Url(new Uint8Array(spkiDer));
  const publicKeyHex = bytesToHex(raw32);

  const signProofHeader = (serverId: string, timestampSec: number, challenge: string): string => {
    const msg = buildHostProofMessage(serverId, timestampSec, challenge);
    const sig = new Uint8Array(sign(null, msg, privateKey));
    return `${timestampSec}.${challenge}.${bytesToBase64Url(sig)}`;
  };

  return {
    raw32,
    publicKeyBase64Url,
    spkiBase64Url,
    publicKeyHex,
    privateKey,
    signProofHeader,
  };
}

describe("hostSecurity — cryptographic primitives & RFC 8032 Ed25519 parity", () => {
  it("matches node:crypto SHA-256 and SHA-512 bit-for-bit across empty and multi-block inputs", () => {
    for (const sample of ["", "abc", "psionic-host-proof-v1:srv_1:1700000000:nonce", "A".repeat(300)]) {
      const bytes = utf8Encode(sample);
      const expected256 = createHash("sha256").update(bytes).digest("hex");
      const expected512 = createHash("sha512").update(bytes).digest("hex");
      expect(bytesToHex(sha256(bytes))).toBe(expected256);
      expect(bytesToHex(sha512(bytes))).toBe(expected512);
    }
  });

  it("verifies official RFC 8032 Section 7.1 test vectors via pure-JS Ed25519 fallback", () => {
    // RFC 8032 Section 7.1 TEST 1 (empty message)
    const pk1 = hexToBytes("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")!;
    const sig1 = hexToBytes(
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155" +
        "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
    )!;
    expect(verifyEd25519RawSync(sig1, new Uint8Array(0), pk1)).toBe(true);

    // Tampered 1 bit in signature MUST fail
    const badSig1 = new Uint8Array(sig1);
    badSig1[0] = badSig1[0]! ^ 0x01;
    expect(verifyEd25519RawSync(badSig1, new Uint8Array(0), pk1)).toBe(false);

    // RFC 8032 Section 7.1 TEST 2 (1-byte message 0x72)
    const pk2 = hexToBytes("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c")!;
    const sig2 = hexToBytes(
      "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da" +
        "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
    )!;
    expect(verifyEd25519RawSync(sig2, new Uint8Array([0x72]), pk2)).toBe(true);
    expect(verifyEd25519RawSync(sig2, new Uint8Array([0x73]), pk2)).toBe(false);
  });

  it("verifies live node:crypto Ed25519 signatures via both WebCrypto and pure-JS fallback", async () => {
    const id = makeEd25519HostIdentity();
    const message = buildHostProofMessage("srv_mac_studio", 1_767_000_000, "ch_abc123");
    const sigBytes = new Uint8Array(sign(null, message, id.privateKey));

    // Direct pure-JS check
    expect(verifyEd25519RawSync(sigBytes, message, id.raw32)).toBe(true);

    // Async verifyEd25519HostProof accepts raw base64url, SPKI base64url, and hex
    expect(
      await verifyEd25519HostProof({
        publicKey: id.publicKeyBase64Url,
        message,
        signature: bytesToBase64Url(sigBytes),
      }),
    ).toBe(true);
    expect(
      await verifyEd25519HostProof({
        publicKey: id.spkiBase64Url,
        message,
        signature: bytesToHex(sigBytes),
      }),
    ).toBe(true);
    expect(
      await verifyEd25519HostProof({
        publicKey: id.publicKeyHex,
        message,
        signature: sigBytes,
      }),
    ).toBe(true);

    // Verify pure-JS fallback explicitly when globalThis.crypto.subtle is absent (Hermes path)
    const originalCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
    try {
      expect(
        await verifyEd25519HostProof({
          publicKey: id.spkiBase64Url,
          message,
          signature: bytesToBase64Url(sigBytes),
        }),
      ).toBe(true);
      const tampered = new Uint8Array(sigBytes);
      tampered[33] = tampered[33]! ^ 0x80;
      expect(
        await verifyEd25519HostProof({
          publicKey: id.spkiBase64Url,
          message,
          signature: bytesToBase64Url(tampered),
        }),
      ).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: originalCrypto, configurable: true });
    }
  });
});

describe("hostSecurity — Ed25519HostProof pinning & MITM protection", () => {
  it("stores pins under openagents.host_pins.v1, refuses silent overwrite, and supports explicit repinHostPublicKey", () => {
    const storage = createInMemoryPinStorage();
    const hostA = makeEd25519HostIdentity();
    const hostB = makeEd25519HostIdentity();

    const firstPin = pinHostPublicKey("srv_studio", hostA.spkiBase64Url, storage);
    expect(firstPin.ok).toBe(true);
    if (!firstPin.ok) return;

    expect(firstPin.pin.rawPublicKeyHex).toBe(hostA.publicKeyHex);
    expect(firstPin.pin.fingerprint).toBe(computeHostKeyFingerprint(hostA.raw32));
    expect(storage.getItem(HOST_PINS_STORAGE_KEY)).toContain("srv_studio");

    // Attempting to pin a different key silently MUST fail and preserve original pin
    const conflict = pinHostPublicKey("srv_studio", hostB.publicKeyHex, storage);
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.reason).toBe("pin_conflict");
    }
    expect(getHostPin("srv_studio", storage)?.rawPublicKeyHex).toBe(hostA.publicKeyHex);

    // Explicit owner re-trust updates the pin cleanly
    const repinned = repinHostPublicKey("srv_studio", hostB.publicKeyBase64Url, storage);
    expect(repinned.rawPublicKeyHex).toBe(hostB.publicKeyHex);
    expect(repinned.repinnedAt).toBeDefined();
    expect(getHostPin("srv_studio", storage)?.rawPublicKeyHex).toBe(hostB.publicKeyHex);

    removeHostPin("srv_studio", storage);
    expect(getHostPin("srv_studio", storage)).toBeNull();
  });

  it("verifies valid host proof and releases sessionToken only after proof succeeds", async () => {
    const storage = createInMemoryPinStorage();
    const genuine = makeEd25519HostIdentity();
    pinHostPublicKey("srv_studio", genuine.publicKeyBase64Url, storage);

    const nowSec = 1_767_000_000;
    const challenge = mintHostChallengeNonce();
    const proofHeader = genuine.signProofHeader("srv_studio", nowSec - 2, challenge);

    const result = await verifyHostIdentityBeforeAuth(
      { serverId: "srv_studio", routeKind: "public" },
      {
        serverId: "srv_studio",
        challenge,
        hostProofHeader: proofHeader,
        hostPublicKey: genuine.spkiBase64Url,
        nowUnixSec: nowSec,
      },
      { storage },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.status).toBe("verified");
      expect(result.allowSessionToken).toBe(true);
    }

    const authHeaders = await buildAuthenticatedHeadersIfVerified(
      { serverId: "srv_studio", sessionToken: "pss1.secret_token", routeKind: "public" },
      {
        serverId: "srv_studio",
        challenge,
        hostProofHeader: proofHeader,
        hostPublicKey: genuine.spkiBase64Url,
        nowUnixSec: nowSec,
      },
      { storage },
    );
    expect(authHeaders.ok).toBe(true);
    if (authHeaders.ok) {
      expect(authHeaders.headers.Authorization).toBe("Bearer pss1.secret_token");
    }
  });

  it("fails CLOSED on simulated MITM / mismatched server key without leaking sessionToken or overwriting pin", async () => {
    const storage = createInMemoryPinStorage();
    const genuine = makeEd25519HostIdentity();
    const mitm = makeEd25519HostIdentity();
    pinHostPublicKey("srv_studio", genuine.publicKeyBase64Url, storage);

    const nowSec = 1_767_000_000;
    const challenge = "ch_mitm_test_nonce";
    const mitmProof = mitm.signProofHeader("srv_studio", nowSec, challenge);

    // Case 1: MITM presents its own public key + valid signature for its own key
    const keyMismatch = await buildAuthenticatedHeadersIfVerified(
      { serverId: "srv_studio", sessionToken: "pss1.NEVER_LEAK_THIS", routeKind: "public" },
      {
        serverId: "srv_studio",
        challenge,
        hostProofHeader: mitmProof,
        hostPublicKey: mitm.publicKeyBase64Url,
        nowUnixSec: nowSec,
      },
      { storage },
    );
    expect(keyMismatch.ok).toBe(false);
    expect(keyMismatch.headers).toBeNull();
    if (!keyMismatch.ok) {
      expect(keyMismatch.verification.reason).toBe("key_mismatch");
      expect(keyMismatch.verification.allowSessionToken).toBe(false);
      expect(JSON.stringify(keyMismatch)).not.toContain("pss1.NEVER_LEAK_THIS");
    }
    // Pin MUST remain untouched (never silently overwritten!)
    expect(getHostPin("srv_studio", storage)?.rawPublicKeyHex).toBe(genuine.publicKeyHex);

    // Case 2: MITM omits hostPublicKey header and tries to pass signature signed by attacker's key
    const badSig = await verifyHostIdentityBeforeAuth(
      { serverId: "srv_studio", routeKind: "lan" },
      {
        serverId: "srv_studio",
        challenge,
        hostProofHeader: mitmProof,
        nowUnixSec: nowSec,
      },
      { storage },
    );
    expect(badSig.ok).toBe(false);
    if (!badSig.ok) {
      expect(badSig.reason).toBe("invalid_signature");
      expect(badSig.allowSessionToken).toBe(false);
    }

    // Case 3: Pinned host omits X-Psionic-Host-Proof completely
    const missingProof = await verifyHostIdentityBeforeAuth(
      { serverId: "srv_studio", routeKind: "lan" },
      {
        serverId: "srv_studio",
        challenge,
        hostProofHeader: null,
        nowUnixSec: nowSec,
      },
      { storage },
    );
    expect(missingProof.ok).toBe(false);
    if (!missingProof.ok) {
      expect(missingProof.reason).toBe("missing_proof");
      expect(missingProof.allowSessionToken).toBe(false);
    }

    // Case 3b: Pinned host returns a malformed/corrupt proof header
    const malformedProof = await verifyHostIdentityBeforeAuth(
      { serverId: "srv_studio", routeKind: "lan" },
      {
        serverId: "srv_studio",
        challenge,
        hostProofHeader: "corrupt-proof-header",
        nowUnixSec: nowSec,
      },
      { storage },
    );
    expect(malformedProof.ok).toBe(false);
    if (!malformedProof.ok) {
      expect(malformedProof.reason).toBe("invalid_signature");
      expect(malformedProof.allowSessionToken).toBe(false);
    }

    // Case 4: Expired proof outside [-30, 120]s clock skew window fails closed
    const staleProof = genuine.signProofHeader("srv_studio", nowSec - 121, challenge);
    const staleResult = await verifyHostIdentityBeforeAuth(
      { serverId: "srv_studio", routeKind: "public" },
      {
        serverId: "srv_studio",
        challenge,
        hostProofHeader: staleProof,
        nowUnixSec: nowSec,
      },
      { storage },
    );
    expect(staleResult.ok).toBe(false);
    if (!staleResult.ok) {
      expect(staleResult.reason).toBe("invalid_signature");
    }

    // Case 5: Unpinned remote/public route fails closed with missing_proof
    const unpinnedPublic = await verifyHostIdentityBeforeAuth(
      { serverId: "srv_unpinned", routeKind: "public" },
      {
        serverId: "srv_unpinned",
        challenge,
        nowUnixSec: nowSec,
      },
      { storage },
    );
    expect(unpinnedPublic.ok).toBe(false);
    if (!unpinnedPublic.ok) {
      expect(unpinnedPublic.reason).toBe("missing_proof");
    }
  });
});

describe("hostSecurity — Coax #authority candidate URL validation", () => {
  it("admits http:// strictly on loopback, RFC 1918 LAN, and WireGuard Tailnet", () => {
    const allowedHttp: ReadonlyArray<readonly [string, string]> = [
      ["http://127.0.0.1:49375", "loopback"],
      ["http://localhost:49375", "loopback"],
      ["http://[::1]:49375", "loopback"],
      ["http://10.0.0.5:49375", "lan"],
      ["http://10.0.2.2:49375", "lan"],
      ["http://172.16.0.1:49375", "lan"],
      ["http://172.31.255.254:49375", "lan"],
      ["http://192.168.1.42:49375", "lan"],
      ["http://mac-studio.local:49375", "lan"],
      ["http://100.64.0.1:49375", "tailscale"],
      ["http://100.127.255.254:49375", "tailscale"],
      ["http://mac-studio.tail1234.ts.net:49375", "tailscale"],
    ];

    for (const [url, expectedKind] of allowedHttp) {
      const res = validateCandidateRouteUrl(url);
      expect(res.ok, `Expected ${url} to be admitted`).toBe(true);
      if (res.ok) {
        expect(res.kind).toBe(expectedKind);
        expect(res.tls).toBe(false);
      }
    }
  });

  it("admits https:// for any valid non-credential host including public/relay origins", () => {
    const allowedHttps = [
      "https://relay.openagents.com",
      "https://9f4b21c80e77a3d1.tunnel.openagents.com:443",
      "https://mac-studio.tail1234.ts.net",
      "https://192.168.1.10:8443",
      "https://8.8.8.8",
    ];
    for (const url of allowedHttps) {
      const res = validateCandidateRouteUrl(url);
      expect(res.ok, `Expected ${url} to be admitted`).toBe(true);
      if (res.ok) {
        expect(res.tls).toBe(true);
      }
    }
  });

  it("rejects public http://, non-RFC1918/non-CGNAT http://, embedded credentials, bad schemes, and malformed IP/port", () => {
    const rejected: ReadonlyArray<readonly [string, string]> = [
      // Public / unverified HTTP origins MUST be rejected
      ["http://openagents.com:49375", "cleartext_public_origin"],
      ["http://8.8.8.8:49375", "cleartext_public_origin"],
      ["http://[2001:db8::1]:49375", "cleartext_public_origin"],
      ["http://172.15.0.1:49375", "cleartext_public_origin"],
      ["http://172.32.0.1:49375", "cleartext_public_origin"],
      ["http://100.63.0.1:49375", "cleartext_public_origin"],
      ["http://100.128.0.1:49375", "cleartext_public_origin"],
      ["http://evil-ts.net:49375", "cleartext_public_origin"],
      ["http://ts.net:49375", "cleartext_public_origin"],
      // Embedded credentials MUST be rejected
      ["https://user:pass@relay.openagents.com", "embedded_credentials"],
      ["http://admin@192.168.1.10:49375", "embedded_credentials"],
      // Non-http(s) schemes MUST be rejected
      ["file:///etc/passwd", "unsupported_scheme"],
      ["javascript:alert(1)", "unsupported_scheme"],
      ["ftp://192.168.1.10:21", "unsupported_scheme"],
      ["ws://127.0.0.1:49375", "unsupported_scheme"],
      // Malformed IP / host / port / characters MUST be rejected
      ["http://192.168.1.999:49375", "malformed_host"],
      ["http://0177.0.0.1:49375", "malformed_host"],
      ["http://2130706433:49375", "malformed_host"],
      ["http://127.0.0.1:0", "invalid_port"],
      ["http://127.0.0.1:70000", "invalid_port"],
      ["http://127.0.0.1:abc", "invalid_port"],
      ["http://127.0.0.1:", "invalid_port"],
      ["http:///api/health", "malformed_host"],
      ["http://192.168.1.12\\evil", "invalid_characters"],
      ["http://192.168.1.12 :49375", "invalid_characters"],
    ];

    for (const [url, expectedReason] of rejected) {
      const res = validateCandidateRouteUrl(url);
      expect(res.ok, `Expected ${url} to be rejected`).toBe(false);
      if (!res.ok) {
        expect(res.reason, `Wrong rejection reason for ${url}`).toBe(expectedReason);
      }
    }
  });

  it("checks decodeEd25519PublicKey rejects malformed or non-32-byte keys", () => {
    expect(decodeEd25519PublicKey("")).toBeNull();
    expect(decodeEd25519PublicKey("not-a-key!")).toBeNull();
    expect(decodeEd25519PublicKey("deadbeef")).toBeNull();
    expect(decodeEd25519PublicKey(null as unknown as string)).toBeNull();
    expect(computeHostKeyFingerprint(undefined as unknown as string)).toBeNull();
    expect(parseHostProofHeader(null)).toBeNull();
    expect(parseHostProofHeader("1767000000.bad\nchallenge.AAAA")).toBeNull();
  });

  it("normalizes uppercase schemes and hostnames and rejects control chars and non-string URLs", () => {
    const normalizedCases: ReadonlyArray<readonly [string, string, string, boolean]> = [
      ["HTTP://LOCALHOST:49375", "http://localhost:49375", "loopback", false],
      ["HTTP://LOCALHOST.:49375", "http://localhost:49375", "loopback", false],
      ["HTTP://Mac-Studio.LOCAL:49375", "http://mac-studio.local:49375", "lan", false],
      [
        "HTTP://Mac-Studio.Tail1234.TS.NET:49375",
        "http://mac-studio.tail1234.ts.net:49375",
        "tailscale",
        false,
      ],
      ["HTTPS://RELAY.OpenAgents.COM:443", "https://relay.openagents.com", "public", true],
      ["HTTPS://[2001:DB8::1]:8443", "https://[2001:db8::1]:8443", "public", true],
    ];
    for (const [input, expectedUrl, expectedKind, expectedTls] of normalizedCases) {
      const res = validateCandidateRouteUrl(input);
      expect(res.ok, `Expected ${input} to be admitted`).toBe(true);
      if (res.ok) {
        expect(res.normalizedUrl).toBe(expectedUrl);
        expect(res.kind).toBe(expectedKind);
        expect(res.tls).toBe(expectedTls);
      }
    }

    // Leading/trailing control chars (\r, \n, \t, \0) MUST be rejected rather than trimmed away.
    const controlCases = [
      "http://127.0.0.1:49375\r\n",
      "\nhttp://127.0.0.1:49375",
      "\thttp://127.0.0.1:49375",
      "http://127.0.0.1:49375\0",
      "https://relay.openagents.com/\x1f",
    ];
    for (const bad of controlCases) {
      const res = validateCandidateRouteUrl(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe("invalid_characters");
      }
    }

    // Empty, non-string, and oversized URLs never throw.
    expect(validateCandidateRouteUrl("").ok).toBe(false);
    expect(validateCandidateRouteUrl("   ").ok).toBe(false);
    expect(validateCandidateRouteUrl(undefined as unknown as string).ok).toBe(false);
    expect(validateCandidateRouteUrl(null as unknown as string).ok).toBe(false);
    const tooLong = validateCandidateRouteUrl(`https://relay.openagents.com/${"a".repeat(520)}`);
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.reason).toBe("url_too_long");
    }
  });

  it("handles corrupt, array, tampered, and prototype-polluting stored pins without throwing", async () => {
    const genuine = makeEd25519HostIdentity();

    for (const corrupt of ["{not-json", "[]", '"string"', "123", "null"]) {
      const st = createInMemoryPinStorage();
      st.setItem(HOST_PINS_STORAGE_KEY, corrupt);
      expect(loadHostPins(st)).toEqual({});
      expect(getHostPin("srv_1", st)).toBeNull();
    }

    // Storage that throws on get/set/delete never causes uncaught exceptions.
    const brokenStorage = {
      getItem: () => {
        throw new Error("Keychain locked");
      },
      setItem: () => {
        throw new Error("Keychain locked");
      },
      deleteItem: () => {
        throw new Error("Keychain locked");
      },
    };
    expect(loadHostPins(brokenStorage)).toEqual({});
    expect(getHostPin("srv_1", brokenStorage)).toBeNull();
    expect(() => removeHostPin("srv_1", brokenStorage)).not.toThrow();

    // Tampered rawPublicKeyHex, mismatched serverId, and prototype keys are ignored while valid pins load.
    const mixed = createInMemoryPinStorage();
    mixed.setItem(
      HOST_PINS_STORAGE_KEY,
      JSON.stringify({
        __proto__: { serverId: "__proto__", hostPublicKey: genuine.publicKeyBase64Url },
        constructor: { serverId: "constructor", hostPublicKey: genuine.publicKeyBase64Url },
        srv_tampered: {
          serverId: "srv_tampered",
          hostPublicKey: genuine.publicKeyBase64Url,
          rawPublicKeyHex: "00".repeat(32),
          fingerprint: "sha256:0000:0000:0000:0000",
          pinnedAt: "2026-12-30T00:00:00.000Z",
        },
        srv_mismatch_id: {
          serverId: "other_id",
          hostPublicKey: genuine.publicKeyBase64Url,
          rawPublicKeyHex: genuine.publicKeyHex,
          fingerprint: computeHostKeyFingerprint(genuine.raw32),
          pinnedAt: "2026-12-30T00:00:00.000Z",
        },
        srv_good: {
          serverId: "srv_good",
          hostPublicKey: genuine.publicKeyBase64Url,
          rawPublicKeyHex: genuine.publicKeyHex,
          fingerprint: computeHostKeyFingerprint(genuine.raw32),
          pinnedAt: "2026-12-30T00:00:00.000Z",
        },
      }),
    );
    const loaded = loadHostPins(mixed);
    expect(Object.keys(loaded)).toEqual(["srv_good"]);
    expect(getHostPin("toString", mixed)).toBeNull();
    expect(getHostPin("__proto__", mixed)).toBeNull();
    expect(getHostPin("srv_tampered", mixed)).toBeNull();
    expect(getHostPin("srv_good", mixed)?.rawPublicKeyHex).toBe(genuine.publicKeyHex);

    // Empty/whitespace serverId or nullish verifyEd25519HostProof params fail closed without throwing.
    expect(
      await verifyEd25519HostProof({
        publicKey: null as unknown as string,
        message: "hi",
        signature: "sig",
      }),
    ).toBe(false);
    const emptyServer = await verifyHostIdentityBeforeAuth(
      { serverId: "   ", routeKind: "lan" },
      { serverId: "   ", challenge: "ch_1" },
      { storage: mixed },
    );
    expect(emptyServer.ok).toBe(false);
  });
});

describe("hostSecurity — Connection Doctor multi-route diagnostics", () => {
  it("probes every admitted route, blocks disallowed URLs before network I/O, and flags MITM mismatch", async () => {
    const storage = createInMemoryPinStorage();
    const genuine = makeEd25519HostIdentity();
    const mitm = makeEd25519HostIdentity();
    pinHostPublicKey("srv_studio", genuine.publicKeyBase64Url, storage);

    const probedUrls: Array<string> = [];
    const nowSec = 1_767_000_000;

    const report = await runConnectionDoctor(
      {
        serverId: "srv_studio",
        hostName: "Mac Studio",
        candidateUrls: [
          { kind: "lan", url: "http://192.168.1.50:49375" },
          { kind: "tailscale", url: "http://mac-studio.tail1234.ts.net:49375" },
          { kind: "loopback", url: "http://127.0.0.1:49375" },
          { kind: "public", url: "https://relay.openagents.com" },
          { kind: "public", url: "http://insecure-public.example.com:49375" },
        ],
      },
      async ({ url, challenge }) => {
        probedUrls.push(url);
        if (url === "http://192.168.1.50:49375") {
          return {
            reachable: true,
            rttMs: 8,
            serverId: "srv_studio",
            hostProofHeader: genuine.signProofHeader("srv_studio", nowSec, challenge),
            hostPublicKey: genuine.publicKeyBase64Url,
          };
        }
        if (url === "http://mac-studio.tail1234.ts.net:49375") {
          return {
            reachable: true,
            rttMs: 24,
            serverId: "srv_studio",
            hostProofHeader: genuine.signProofHeader("srv_studio", nowSec, challenge),
            hostPublicKey: genuine.spkiBase64Url,
          };
        }
        if (url === "http://127.0.0.1:49375") {
          return { reachable: false, rttMs: null, error: "Connection refused" };
        }
        // Public relay returns attacker's MITM key!
        return {
          reachable: true,
          rttMs: 42,
          serverId: "srv_studio",
          hostProofHeader: mitm.signProofHeader("srv_studio", nowSec, challenge),
          hostPublicKey: mitm.publicKeyBase64Url,
        };
      },
      { storage, nowUnixSec: nowSec },
    );

    // Public cleartext HTTP URL must NEVER be probed over the network
    expect(probedUrls).not.toContain("http://insecure-public.example.com:49375");

    expect(report.hasMismatch).toBe(true);
    expect(report.healthyRouteCount).toBe(2);
    expect(report.routes).toHaveLength(5);

    const lan = report.routes.find((r) => r.kind === "lan");
    expect(lan).toMatchObject({
      reachable: true,
      rttMs: 8,
      tls: false,
      proofStatus: "verified",
      policyAllowed: true,
    });

    const tailscale = report.routes.find((r) => r.kind === "tailscale");
    expect(tailscale).toMatchObject({
      reachable: true,
      rttMs: 24,
      tls: false,
      proofStatus: "verified",
      policyAllowed: true,
    });

    const loopback = report.routes.find((r) => r.kind === "loopback");
    expect(loopback).toMatchObject({
      reachable: false,
      proofStatus: "error",
      policyAllowed: true,
    });

    const publicHttps = report.routes.find((r) => r.url === "https://relay.openagents.com");
    expect(publicHttps).toMatchObject({
      reachable: true,
      rttMs: 42,
      tls: true,
      proofStatus: "mismatch",
      policyAllowed: true,
    });

    const publicHttp = report.routes.find(
      (r) => r.url === "http://insecure-public.example.com:49375",
    );
    expect(publicHttp).toMatchObject({
      reachable: false,
      tls: false,
      proofStatus: "error",
      policyAllowed: false,
    });
    expect(publicHttp?.policyReason).toContain("Cleartext http:// is forbidden");
  });
});

describe("ATS & Android network_security_config static parity gates", () => {
  const repoRoot = resolve(import.meta.dirname, "../..");

  it("ios/OpenAgents/Info.plist has ZERO NSAllowsArbitraryLoads and restricts ATS to local networking + ts.net", () => {
    const plistPath = resolve(repoRoot, "ios/OpenAgents/Info.plist");
    const content = readFileSync(plistPath, "utf8");

    expect(content).not.toMatch(/<key>\s*NSAllowsArbitraryLoads\s*<\/key>/);
    expect(content).not.toMatch(/<key>\s*NSAllowsArbitraryLoadsInWebContent\s*<\/key>/);
    expect(content).toMatch(/<key>\s*NSAppTransportSecurity\s*<\/key>/);
    expect(content).toMatch(/<key>\s*NSAllowsLocalNetworking\s*<\/key>\s*<true\s*\/>/);
  });

  it("android network_security_config.xml has ZERO user CA trust and forbids global cleartext", () => {
    const xmlPath = resolve(
      repoRoot,
      "android/app/src/main/res/xml/network_security_config.xml",
    );
    const content = readFileSync(xmlPath, "utf8");

    // Zero user-installed CA trust anywhere in the file
    expect(content).not.toMatch(/<certificates\s+[^>]*src\s*=\s*["']user["']/i);
    // Base config must strictly disallow cleartext traffic
    expect(content).toMatch(/<base-config\s+[^>]*cleartextTrafficPermitted\s*=\s*["']false["']/);
    expect(content).not.toMatch(/<base-config\s+[^>]*cleartextTrafficPermitted\s*=\s*["']true["']/);
    // System trust anchor present
    expect(content).toMatch(/<certificates\s+[^>]*src\s*=\s*["']system["']/);
    // Every cleartext domain must be strictly local or Tailnet
    const domainMatches = [...content.matchAll(/<domain[^>]*>([^<]+)<\/domain>/g)].map((m) =>
      m[1]!.trim(),
    );
    expect(domainMatches.length).toBeGreaterThan(0);
    for (const domain of domainMatches) {
      expect(["localhost", "127.0.0.1", "10.0.2.2", "local", "ts.net"]).toContain(domain);
    }
  });
});

describe("Desktop :49377 Ed25519HostProof pairing URI & host key pinning", () => {
  it("parses openagents://pair URI with pubkey & serverId and pins host Ed25519 key on redeem", async () => {
    const genuine = makeEd25519HostIdentity();
    const mitm = makeEd25519HostIdentity();
    const storage = createInMemoryPinStorage();
    configureSecurePinStorage(storage);
    registerPlatformBridge(createMemoryPlatformBridge("iPhone 17 Pro Max"));

    const uri = `openagents://pair?url=${encodeURIComponent("http://macbook-pro-m5.tail.ts.net:49377")}&code=AB12CD&pubkey=${encodeURIComponent(genuine.publicKeyBase64Url)}&serverId=srv_desktop_1`;
    const parsed = parsePairingQrPayload(uri);
    expect(parsed).toEqual({
      url: "http://macbook-pro-m5.tail.ts.net:49377",
      code: "AB12CD",
      hostPublicKey: genuine.publicKeyBase64Url,
      serverId: "srv_desktop_1",
    });

    try {
      // Reject mismatched hostPublicKey returned by bridge
      registerPlatformFetch((async () =>
        new Response(
          JSON.stringify({
            ok: true,
            serverId: "srv_desktop_1",
            hostName: "MacBook Pro",
            version: "1.0.0",
            deviceId: "dev_1",
            sessionToken: "oa_pair_bad",
            expiresAt: "2027-01-01T00:00:00.000Z",
            hostPublicKey: mitm.publicKeyBase64Url,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as unknown as typeof globalThis.fetch);

      const mismatch = await redeemPairingCode(parsed!.url, parsed!.code, parsed!.hostPublicKey);
      expect(mismatch.ok).toBe(false);
      expect(getHostPin("srv_desktop_1", storage)).toBeNull();

      // Accept matching hostPublicKey and pin it cleanly
      registerPlatformFetch((async () =>
        new Response(
          JSON.stringify({
            ok: true,
            serverId: "srv_desktop_1",
            hostName: "MacBook Pro",
            version: "1.0.0",
            deviceId: "dev_1",
            sessionToken: "oa_pair_good",
            expiresAt: "2027-01-01T00:00:00.000Z",
            hostPublicKey: genuine.publicKeyBase64Url,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as unknown as typeof globalThis.fetch);

      const redeemed = await redeemPairingCode(parsed!.url, parsed!.code, parsed!.hostPublicKey);
      expect(redeemed.ok).toBe(true);
      const pin = getHostPin("srv_desktop_1", storage);
      expect(pin?.hostPublicKey).toBe(genuine.publicKeyBase64Url);
    } finally {
      configureSecurePinStorage(null);
      registerPlatformFetch(null);
      registerPlatformBridge(null);
    }
  });
});
