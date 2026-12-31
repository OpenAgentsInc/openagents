import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopAcpManager } from "../acpBridge.ts";
import { DesktopSecureStore, createLocalAesGcmCipher } from "../secureStore.ts";
import { HarnessConfigStore, isAllowedHarnessEnvKey } from "./harnessConfigStore.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-harness-cfg-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("HarnessConfigStore", () => {
  it("persists custom binary paths and encrypted env vars across reloads", () => {
    const dir = makeTempDir();
    const cipher = createLocalAesGcmCipher(path.join(dir, "key.bin"));
    const storeFile = path.join(dir, "secure.json");
    const secureStore1 = new DesktopSecureStore(storeFile, cipher);
    const cfg1 = new HarnessConfigStore(secureStore1);

    cfg1.applyPatch({
      agentId: "droid",
      binaryPath: "~/bin/droid",
      env: { FACTORY_API_KEY: "fk-secret-123", CUSTOM_FLAG: "1" },
    });

    // Reload from disk with a fresh store instance.
    const secureStore2 = new DesktopSecureStore(storeFile, cipher);
    const cfg2 = new HarnessConfigStore(secureStore2);
    const loaded = cfg2.getConfig("droid");
    expect(loaded.binaryPath).toBe(path.join(os.homedir(), "bin", "droid"));
    expect(loaded.env).toEqual({ FACTORY_API_KEY: "fk-secret-123", CUSTOM_FLAG: "1" });
    expect(cfg2.getConfiguredEnvKeys("droid")).toEqual(["CUSTOM_FLAG", "FACTORY_API_KEY"]);

    // Verify secret value is encrypted on disk (not plaintext).
    const rawDisk = fs.readFileSync(storeFile, "utf8");
    expect(rawDisk).not.toContain("fk-secret-123");

    // Remove one key and clear binary path.
    cfg2.applyPatch({
      agentId: "droid",
      binaryPath: null,
      env: { FACTORY_API_KEY: null },
    });
    expect(cfg2.getConfig("droid")).toEqual({ env: { CUSTOM_FLAG: "1" } });
    expect(cfg2.getConfiguredEnvKeys("droid")).toEqual(["CUSTOM_FLAG"]);
  });

  it("rejects dangerous or malformed environment variable keys", () => {
    expect(isAllowedHarnessEnvKey("FACTORY_API_KEY")).toBe(true);
    expect(isAllowedHarnessEnvKey("OPENAI_API_KEY")).toBe(true);
    expect(isAllowedHarnessEnvKey("LD_PRELOAD")).toBe(false);
    expect(isAllowedHarnessEnvKey("DYLD_INSERT_LIBRARIES")).toBe(false);
    expect(isAllowedHarnessEnvKey("NODE_OPTIONS")).toBe(false);
    expect(isAllowedHarnessEnvKey("__proto__")).toBe(false);
    expect(isAllowedHarnessEnvKey("123_INVALID")).toBe(false);
    expect(isAllowedHarnessEnvKey("BAD KEY")).toBe(false);
  });
});

describe("DesktopAcpManager harness config integration", () => {
  it("reports custom binary path errors and configuredEnvKeys when re-probing", async () => {
    const cfgStore = new HarnessConfigStore();
    const manager = new DesktopAcpManager({
      configStore: cfgStore,
      specs: [
        {
          id: "droid",
          name: "Factory Droid",
          command: "droid",
          args: ["exec", "--output-format", "acp"],
          candidatePaths: [],
          supportsEffort: false,
        },
      ],
      resolveExecutable: () => null,
    });

    const initial = await manager.listAgents();
    expect(initial).toHaveLength(1);
    expect(initial[0]!.installed).toBe(false);
    expect(initial[0]!.ready).toBe(false);
    expect(initial[0]!.command).toBe("droid");
    expect(initial[0]!.args).toEqual(["exec", "--output-format", "acp"]);
    expect(initial[0]!.configuredEnvKeys).toEqual([]);

    const updated = await manager.saveHarnessConfig({
      agentId: "droid",
      binaryPath: "/nonexistent/path/to/droid",
      env: { FACTORY_API_KEY: "test-token" },
    });
    expect(updated).toHaveLength(1);
    expect(updated[0]!.installed).toBe(false);
    expect(updated[0]!.customBinaryPath).toBe("/nonexistent/path/to/droid");
    expect(updated[0]!.configuredEnvKeys).toEqual(["FACTORY_API_KEY"]);
    expect(updated[0]!.statusDetail).toContain("Custom binary path not found");
    expect(updated[0]!.diagnosticError).toContain("/nonexistent/path/to/droid");
  });
});
