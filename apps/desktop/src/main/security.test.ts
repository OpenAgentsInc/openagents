import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopDocumentStore } from "./documentStore.ts";
import {
  createLocalAesGcmCipher,
  DesktopSecureStore,
  SecureStorageUnavailableError,
  type SafeStorageCipher,
} from "./secureStore.ts";
import { validateExternalUrl } from "./urlGuard.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("validateExternalUrl", () => {
  it("allows https and http URLs", () => {
    expect(validateExternalUrl("https://openagents.com/docs")?.hostname).toBe("openagents.com");
    expect(validateExternalUrl("http://127.0.0.1:49375/api/info")?.port).toBe("49375");
  });

  it("blocks file, javascript, smb, and malformed URLs", () => {
    expect(validateExternalUrl("file:///etc/passwd")).toBeNull();
    expect(validateExternalUrl("javascript:alert(1)")).toBeNull();
    expect(validateExternalUrl("smb://evil.local/share")).toBeNull();
    expect(validateExternalUrl("   ")).toBeNull();
  });
});

describe("DesktopDocumentStore", () => {
  it("reads and atomically writes confined relative files", () => {
    const store = new DesktopDocumentStore(makeTempDir());
    store.writeSync("outbox/pending.json", JSON.stringify({ ok: true }));
    expect(store.readSync("outbox/pending.json")).toBe('{"ok":true}');
    expect(store.readSync("outbox/missing.json")).toBeUndefined();
  });

  it("blocks path traversal, absolute paths, and NUL bytes", () => {
    const store = new DesktopDocumentStore(makeTempDir());
    expect(() => store.resolveConfinedPath("../secret.txt")).toThrow();
    expect(() => store.resolveConfinedPath("nested/../../etc/passwd")).toThrow();
    expect(() => store.resolveConfinedPath("/etc/passwd")).toThrow();
    expect(() => store.resolveConfinedPath("foo\0bar")).toThrow();
  });
});

describe("DesktopSecureStore", () => {
  it("encrypts values via safeStorage cipher and persists across reloads", () => {
    const filePath = path.join(makeTempDir(), "secure-store.v1.json");
    const mockCipher: SafeStorageCipher = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`ENC:${plain}`, "utf8"),
      decryptString: (buf) => {
        const s = buf.toString("utf8");
        if (!s.startsWith("ENC:")) throw new Error("bad ciphertext");
        return s.slice(4);
      },
    };

    const store1 = new DesktopSecureStore(filePath, mockCipher);
    store1.set("api.key", "sk-secret-123");
    expect(store1.get("api.key")).toBe("sk-secret-123");

    // Plaintext must never appear on disk.
    const rawDisk = fs.readFileSync(filePath, "utf8");
    expect(rawDisk).not.toContain("sk-secret-123");

    // Reloaded store decrypts cleanly and supports deletion.
    const store2 = new DesktopSecureStore(filePath, mockCipher);
    expect(store2.get("api.key")).toBe("sk-secret-123");
    store2.delete("api.key");
    expect(store2.get("api.key")).toBeUndefined();
  });

  it("fails closed when requireEncrypted is set and safeStorage is unavailable", () => {
    const filePath = path.join(makeTempDir(), "secure-store.v1.json");
    const store = new DesktopSecureStore(filePath, null);
    expect(() =>
      store.set("wallet.mnemonic", "abandon abandon abandon", { requireEncrypted: true }),
    ).toThrow(SecureStorageUnavailableError);
    expect(store.get("wallet.mnemonic")).toBeUndefined();
  });

  it("encrypts and authenticates values with createLocalAesGcmCipher without OS Keychain prompts", () => {
    const dir = makeTempDir();
    const keyPath = path.join(dir, "local-vault.key");
    const storePath = path.join(dir, "secure-store.v1.json");

    const store1 = new DesktopSecureStore(storePath, createLocalAesGcmCipher(keyPath));
    store1.set("token.api", "oa_live_super_secret", { requireEncrypted: true });
    expect(store1.get("token.api")).toBe("oa_live_super_secret");

    // Plaintext must never appear on disk.
    expect(fs.readFileSync(storePath, "utf8")).not.toContain("oa_live_super_secret");

    // Reload with fresh cipher instance decrypts cleanly.
    const store2 = new DesktopSecureStore(storePath, createLocalAesGcmCipher(keyPath));
    expect(store2.get("token.api")).toBe("oa_live_super_secret");
  });
});
