import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createLocalAesGcmCipher,
  DesktopSecureStore,
  resolveDesktopVaultCipher,
  SecureStorageUnavailableError,
  type ElectronSafeStorageLike,
  type SafeStorageCipher,
} from "./secureStore.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-secure-store-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeMockCipher(available = true): SafeStorageCipher {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`ENC:${plain}`, "utf8"),
    decryptString: (buf) => {
      const s = buf.toString("utf8");
      if (!s.startsWith("ENC:")) throw new Error("bad ciphertext");
      return s.slice(4);
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("DesktopSecureStore — fail-closed security", () => {
  it("fails closed by default when cipher is null and never writes plaintext to disk", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "secure-store.v1.json");
    const store = new DesktopSecureStore(filePath, null);

    expect(store.isEncrypted()).toBe(false);
    expect(() => store.set("oauth.token", "oa_live_secret_123")).toThrow(
      SecureStorageUnavailableError,
    );
    expect(store.get("oauth.token")).toBeUndefined();
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it("fails closed by default when cipher reports isEncryptionAvailable() === false", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "secure-store.v1.json");

    // Seed an existing encrypted entry while encryption is available.
    const store1 = new DesktopSecureStore(filePath, makeMockCipher(true));
    store1.set("existing.key", "top-secret");

    // Reopen when OS encryption becomes unavailable.
    const store2 = new DesktopSecureStore(filePath, makeMockCipher(false));
    expect(store2.isEncrypted()).toBe(false);
    expect(store2.get("existing.key")).toBeUndefined();

    expect(() => store2.set("new.key", "should-not-write")).toThrow(
      SecureStorageUnavailableError,
    );
    expect(() =>
      store2.set("existing.key", "overwrite-attempt", { requireEncrypted: false }),
    ).toThrow(SecureStorageUnavailableError);

    // Original encrypted file must remain intact and contain no plaintext.
    const raw = fs.readFileSync(filePath, "utf8");
    expect(raw).not.toContain("should-not-write");
    expect(raw).not.toContain("overwrite-attempt");
    expect(raw).not.toContain("top-secret");

    // Once encryption returns, the original entry is still decryptable.
    const store3 = new DesktopSecureStore(filePath, makeMockCipher(true));
    expect(store3.get("existing.key")).toBe("top-secret");
    expect(store3.get("new.key")).toBeUndefined();
  });

  it("does not mutate in-memory state or disk when encryptString throws", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "secure-store.v1.json");
    let shouldFail = false;
    const flakyCipher: SafeStorageCipher = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => {
        if (shouldFail) throw new Error("keychain locked");
        return Buffer.from(`ENC:${plain}`, "utf8");
      },
      decryptString: (buf) => buf.toString("utf8").slice(4),
    };

    const store = new DesktopSecureStore(filePath, flakyCipher);
    store.set("api.key", "good-secret");

    shouldFail = true;
    expect(() => store.set("api.key", "bad-secret")).toThrow("keychain locked");
    expect(() => store.set("second.key", "bad-secret-2")).toThrow("keychain locked");

    expect(store.get("api.key")).toBe("good-secret");
    expect(store.get("second.key")).toBeUndefined();
  });

  it("ignores empty and prototype-pollution keys safely", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "secure-store.v1.json");
    const store = new DesktopSecureStore(filePath, makeMockCipher(true));

    store.set("", "nope");
    store.set("__proto__", "nope");
    store.set("constructor", "nope");
    store.set("prototype", "nope");

    expect(store.get("")).toBeUndefined();
    expect(store.get("__proto__")).toBeUndefined();
    expect(store.get("constructor")).toBeUndefined();
    expect(store.get("prototype")).toBeUndefined();
    expect(fs.existsSync(filePath)).toBe(false);
  });
});

describe("DesktopSecureStore — atomic persistence & permissions", () => {
  it("writes 0600 files atomically with no leftover temp files", () => {
    const dir = makeTempDir();
    const keyPath = path.join(dir, "local-vault.key");
    const filePath = path.join(dir, "secure-store.v1.json");
    const store = new DesktopSecureStore(filePath, createLocalAesGcmCipher(keyPath));

    store.set("spark.seed", "word1 word2 word3");
    store.set("cloud.token", "tok_live_abc");
    store.delete("cloud.token");

    const files = fs.readdirSync(dir);
    expect(files.filter((f) => f.endsWith(".tmp"))).toEqual([]);

    if (process.platform !== "win32") {
      expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
    }
  });

  it("rolls back in-memory state and cleans up temp file if atomic rename fails", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "secure-store.v1.json");
    const store = new DesktopSecureStore(filePath, makeMockCipher(true));

    // Create a directory at filePath so renameSync fails with EISDIR/EPERM.
    fs.mkdirSync(filePath);
    expect(() => store.set("api.key", "secret")).toThrow();
    expect(store.get("api.key")).toBeUndefined();

    const leftoverTmp = fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"));
    expect(leftoverTmp).toEqual([]);
  });
});

describe("DesktopSecureStore — corrupted JSON recovery", () => {
  it("quarantines truncated/corrupt JSON on startup and recovers cleanly", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "secure-store.v1.json");
    fs.writeFileSync(filePath, '{"version": 1, "entries": { "broken": ', "utf8");

    const store = new DesktopSecureStore(filePath, makeMockCipher(true));
    const recovery = store.getRecoveryInfo();

    expect(recovery.recoveredFromCorruption).toBe(true);
    expect(recovery.quarantinedPath).toBeTruthy();
    expect(fs.existsSync(recovery.quarantinedPath!)).toBe(true);
    expect(fs.existsSync(filePath)).toBe(false);

    // Subsequent writes succeed cleanly into a fresh valid store.
    store.set("recovered.key", "fresh-secret");
    expect(store.get("recovered.key")).toBe("fresh-secret");

    const reloaded = new DesktopSecureStore(filePath, makeMockCipher(true));
    expect(reloaded.get("recovered.key")).toBe("fresh-secret");
    expect(reloaded.getRecoveryInfo().recoveredFromCorruption).toBe(false);
  });

  it("quarantines 0-byte files and invalid schema versions without crashing", () => {
    const dir1 = makeTempDir();
    const emptyPath = path.join(dir1, "secure-store.v1.json");
    fs.writeFileSync(emptyPath, "", "utf8");
    const store1 = new DesktopSecureStore(emptyPath, makeMockCipher(true));
    expect(store1.getRecoveryInfo().recoveredFromCorruption).toBe(true);
    expect(store1.getRecoveryInfo().quarantinedPath).toBeTruthy();

    const dir2 = makeTempDir();
    const badVersionPath = path.join(dir2, "secure-store.v1.json");
    fs.writeFileSync(badVersionPath, JSON.stringify({ version: 99, entries: {} }), "utf8");
    const store2 = new DesktopSecureStore(badVersionPath, makeMockCipher(true));
    expect(store2.getRecoveryInfo().recoveredFromCorruption).toBe(true);
    expect(store2.getRecoveryInfo().quarantinedPath).toBeTruthy();

    const dir3 = makeTempDir();
    const arrayEntriesPath = path.join(dir3, "secure-store.v1.json");
    fs.writeFileSync(arrayEntriesPath, JSON.stringify({ version: 1, entries: [] }), "utf8");
    const store3 = new DesktopSecureStore(arrayEntriesPath, makeMockCipher(true));
    expect(store3.getRecoveryInfo().recoveredFromCorruption).toBe(true);
    expect(store3.getRecoveryInfo().quarantinedPath).toBeTruthy();
  });

  it("preserves valid entries while dropping malformed entries from a partially damaged store", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "secure-store.v1.json");
    const cipher = makeMockCipher(true);
    const validValue = cipher.encryptString("keep-me").toString("base64");

    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        entries: {
          "good.key": { encoding: "safeStorage", value: validValue },
          "null.entry": null,
          "bad.encoding": { encoding: "rot13", value: "abc" },
          "bad.value": { encoding: "safeStorage", value: 12345 },
          constructor: { encoding: "plain", value: "polluted" },
        },
      }),
      "utf8",
    );

    const store = new DesktopSecureStore(filePath, cipher);
    expect(store.get("good.key")).toBe("keep-me");
    expect(store.get("null.entry")).toBeUndefined();
    expect(store.get("bad.encoding")).toBeUndefined();
    expect(store.get("bad.value")).toBeUndefined();
    expect(store.getRecoveryInfo().droppedMalformedEntries).toBe(4);
  });

  it("reads legacy plain entries and upgrades them to encrypted on next set()", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "secure-store.v1.json");
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        entries: {
          "legacy.key": { encoding: "plain", value: "old-plaintext-val" },
        },
      }),
      "utf8",
    );

    const store = new DesktopSecureStore(filePath, makeMockCipher(true));
    expect(store.get("legacy.key")).toBe("old-plaintext-val");

    store.set("legacy.key", "upgraded-secret");
    const raw = fs.readFileSync(filePath, "utf8");
    expect(raw).not.toContain("upgraded-secret");
    expect(raw).not.toContain('"plain"');
    expect(store.get("legacy.key")).toBe("upgraded-secret");
  });
});

describe("createLocalAesGcmCipher", () => {
  it("produces unique ciphertexts per encryption and rejects tampered payloads", () => {
    const dir = makeTempDir();
    const keyPath = path.join(dir, "local-vault.key");
    const cipher = createLocalAesGcmCipher(keyPath);

    const ct1 = cipher.encryptString("same-secret");
    const ct2 = cipher.encryptString("same-secret");
    expect(ct1.equals(ct2)).toBe(false);
    expect(cipher.decryptString(ct1)).toBe("same-secret");
    expect(cipher.decryptString(ct2)).toBe("same-secret");

    // Tamper with ciphertext body -> GCM auth tag must reject.
    const tampered = Buffer.from(ct1);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => cipher.decryptString(tampered)).toThrow();

    // Truncated payload (< 28 bytes) must reject.
    expect(() => cipher.decryptString(Buffer.alloc(16))).toThrow();
  });

  it("returns undefined from store.get() when ciphertext is tampered on disk", () => {
    const dir = makeTempDir();
    const keyPath = path.join(dir, "local-vault.key");
    const filePath = path.join(dir, "secure-store.v1.json");

    const store1 = new DesktopSecureStore(filePath, createLocalAesGcmCipher(keyPath));
    store1.set("wallet.key", "mnemonic-secret");

    // Tamper with stored ciphertext on disk.
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
      version: 1;
      entries: Record<string, { encoding: string; value: string }>;
    };
    const buf = Buffer.from(parsed.entries["wallet.key"]!.value, "base64");
    buf[buf.length - 1] ^= 0x01;
    parsed.entries["wallet.key"]!.value = buf.toString("base64");
    fs.writeFileSync(filePath, JSON.stringify(parsed), "utf8");

    const store2 = new DesktopSecureStore(filePath, createLocalAesGcmCipher(keyPath));
    expect(store2.get("wallet.key")).toBeUndefined();
  });
});

describe("resolveDesktopVaultCipher", () => {
  function makeOsSafeStorage(
    available: boolean,
    backend?: string,
  ): ElectronSafeStorageLike & { calls: number } {
    const mock = {
      calls: 0,
      isEncryptionAvailable: () => {
        mock.calls += 1;
        return available;
      },
      encryptString: (plain: string) => Buffer.from(`OS:${plain}`, "utf8"),
      decryptString: (buf: Buffer) => buf.toString("utf8").slice(3),
      ...(backend !== undefined ? { getSelectedStorageBackend: () => backend } : {}),
    };
    return mock;
  }

  it("always uses local AES-256-GCM vault on macOS (never touches Keychain)", () => {
    const dir = makeTempDir();
    const osStorage = makeOsSafeStorage(true);
    const cipher = resolveDesktopVaultCipher({
      isPackaged: true,
      platform: "darwin",
      userDataDir: dir,
      osSafeStorage: osStorage,
    });
    expect(osStorage.calls).toBe(0);
    expect(cipher).not.toBe(osStorage);
    const ct = cipher.encryptString("mac-secret");
    expect(cipher.decryptString(ct)).toBe("mac-secret");
    expect(fs.existsSync(path.join(dir, "local-vault.key"))).toBe(true);
  });

  it("uses local vault on unpackaged dev builds across all platforms", () => {
    const dir = makeTempDir();
    const osStorage = makeOsSafeStorage(true, "gnome_libsecret");
    const cipher = resolveDesktopVaultCipher({
      isPackaged: false,
      platform: "linux",
      userDataDir: dir,
      osSafeStorage: osStorage,
    });
    expect(cipher).not.toBe(osStorage);
  });

  it("uses OS safeStorage on packaged Linux when a real keyring backend is active", () => {
    const dir = makeTempDir();
    const gnome = makeOsSafeStorage(true, "gnome_libsecret");
    expect(
      resolveDesktopVaultCipher({
        isPackaged: true,
        platform: "linux",
        userDataDir: dir,
        osSafeStorage: gnome,
      }),
    ).toBe(gnome);

    const kwallet = makeOsSafeStorage(true, "kwallet6");
    expect(
      resolveDesktopVaultCipher({
        isPackaged: true,
        platform: "linux",
        userDataDir: dir,
        osSafeStorage: kwallet,
      }),
    ).toBe(kwallet);
  });

  it("falls back to local AES-256-GCM vault on headless/minimal Linux (basic_text, unknown, or unavailable)", () => {
    for (const [avail, backend] of [
      [false, "gnome_libsecret"],
      [true, "basic_text"],
      [true, "unknown"],
      [true, undefined],
    ] as const) {
      const dir = makeTempDir();
      const osStorage = makeOsSafeStorage(avail, backend);
      const cipher = resolveDesktopVaultCipher({
        isPackaged: true,
        platform: "linux",
        userDataDir: dir,
        osSafeStorage: osStorage,
      });
      expect(cipher).not.toBe(osStorage);
      expect(cipher.isEncryptionAvailable()).toBe(true);
      const store = new DesktopSecureStore(path.join(dir, "secure-store.v1.json"), cipher);
      store.set("linux.token", "tok_headless_123");
      expect(store.get("linux.token")).toBe("tok_headless_123");
      expect(fs.existsSync(path.join(dir, "local-vault.key"))).toBe(true);
    }
  });

  it("keeps using existing local-vault.key on Linux even if a keyring later becomes available", () => {
    const dir = makeTempDir();
    const localCipher = createLocalAesGcmCipher(path.join(dir, "local-vault.key"));
    const store1 = new DesktopSecureStore(path.join(dir, "secure-store.v1.json"), localCipher);
    store1.set("persisted.key", "stay-readable");

    const gnome = makeOsSafeStorage(true, "gnome_libsecret");
    const cipher2 = resolveDesktopVaultCipher({
      isPackaged: true,
      platform: "linux",
      userDataDir: dir,
      osSafeStorage: gnome,
    });
    expect(cipher2).not.toBe(gnome);
    const store2 = new DesktopSecureStore(path.join(dir, "secure-store.v1.json"), cipher2);
    expect(store2.get("persisted.key")).toBe("stay-readable");
  });

  it("uses DPAPI safeStorage on packaged Windows when available, falling back if unavailable", () => {
    const dir = makeTempDir();
    const dpapi = makeOsSafeStorage(true);
    expect(
      resolveDesktopVaultCipher({
        isPackaged: true,
        platform: "win32",
        userDataDir: dir,
        osSafeStorage: dpapi,
      }),
    ).toBe(dpapi);

    const broken = makeOsSafeStorage(false);
    const fallback = resolveDesktopVaultCipher({
      isPackaged: true,
      platform: "win32",
      userDataDir: dir,
      osSafeStorage: broken,
    });
    expect(fallback).not.toBe(broken);
    expect(fallback.isEncryptionAvailable()).toBe(true);
  });
});
