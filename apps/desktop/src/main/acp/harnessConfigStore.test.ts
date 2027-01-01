import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopAcpManager } from "../acpBridge.ts";
import { DesktopSecureStore, createLocalAesGcmCipher } from "../secureStore.ts";
import { HarnessConfigStore, isAllowedHarnessEnvKey } from "./harnessConfigStore.ts";
import { parseAgyLoginStatusOutput } from "./sessionHelpers.ts";
import { buildAntigravityProfileEnv, getAcpAgentSpecs } from "./specs.ts";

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

  it("persists dual Antigravity profiles (OAuth + GCP ADC) and isolates their launch environments", async () => {
    const dir = makeTempDir();
    const cipher = createLocalAesGcmCipher(path.join(dir, "key.bin"));
    const storeFile = path.join(dir, "secure.json");
    const secureStore1 = new DesktopSecureStore(storeFile, cipher);
    const cfg1 = new HarnessConfigStore(secureStore1);

    const openAgentsProfile = cfg1.upsertAntigravityProfile({
      id: "antigravity",
      label: "OpenAgents",
      authMode: "adc",
      gcpProject: "openagentsgemini",
      gcpLocation: "global",
      adcCredentialsPath: "~/.openagents/adc/openagents.json",
    });
    const cd2028Profile = cfg1.upsertAntigravityProfile({
      label: "CD2028",
      authMode: "oauth",
    });

    expect(openAgentsProfile.id).toBe("antigravity");
    expect(cd2028Profile.id).toBe("antigravity:cd2028");

    // Reload from encrypted store and verify persistence.
    const secureStore2 = new DesktopSecureStore(storeFile, cipher);
    const cfg2 = new HarnessConfigStore(secureStore2);
    expect(cfg2.listAntigravityProfiles()).toHaveLength(2);
    expect(cfg2.getAntigravityProfile("antigravity")).toEqual({
      id: "antigravity",
      label: "OpenAgents",
      authMode: "adc",
      gcpProject: "openagentsgemini",
      gcpLocation: "global",
      adcCredentialsPath: path.join(os.homedir(), ".openagents/adc/openagents.json"),
    });
    expect(cfg2.getAntigravityProfile("antigravity:cd2028")).toEqual({
      id: "antigravity:cd2028",
      label: "CD2028",
      authMode: "oauth",
    });

    // Ambient ADC env vars must never leak into the OAuth profile.
    const ambientEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      AGY_ADC_AUTH: "true",
      GOOGLE_APPLICATION_CREDENTIALS: "/ambient/adc.json",
      GOOGLE_CLOUD_QUOTA_PROJECT: "ambient-proj",
      GOOGLE_CLOUD_LOCATION: "us",
    };
    const oauthEnv = buildAntigravityProfileEnv(cd2028Profile, ambientEnv);
    expect(oauthEnv.AGY_ADC_AUTH).toBeUndefined();
    expect(oauthEnv.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    expect(oauthEnv.GOOGLE_CLOUD_QUOTA_PROJECT).toBeUndefined();
    expect(oauthEnv.GOOGLE_CLOUD_LOCATION).toBeUndefined();

    const adcEnv = buildAntigravityProfileEnv(openAgentsProfile, ambientEnv);
    expect(adcEnv.AGY_ADC_AUTH).toBe("true");
    expect(adcEnv.GOOGLE_CLOUD_QUOTA_PROJECT).toBe("openagentsgemini");
    expect(adcEnv.GOOGLE_CLOUD_PROJECT).toBe("openagentsgemini");
    expect(adcEnv.GOOGLE_CLOUD_LOCATION).toBe("global");
    expect(adcEnv.GOOGLE_APPLICATION_CREDENTIALS).toBe(
      path.join(os.homedir(), ".openagents/adc/openagents.json"),
    );

    // Specs include both named profiles at the front of the list.
    const specs = getAcpAgentSpecs(cfg2.listAntigravityProfiles());
    expect(specs[0]?.id).toBe("antigravity");
    expect(specs[0]?.name).toBe("Antigravity · OpenAgents");
    expect(specs[0]?.preferredMode).toBeUndefined();
    expect(specs[1]?.id).toBe("antigravity:cd2028");
    expect(specs[1]?.name).toBe("Antigravity · CD2028");
    expect(specs[1]?.preferredMode).toBe("auto");

    // Manager dynamically surfaces and removes profiles.
    const manager = new DesktopAcpManager({
      configStore: cfg2,
      resolveExecutable: () => null,
    });
    const listed = await manager.listAgents(true);
    expect(listed.map((a) => a.id).slice(0, 2)).toEqual(["antigravity", "antigravity:cd2028"]);
    expect(listed[0]?.antigravityProfile?.label).toBe("OpenAgents");
    expect(listed[1]?.antigravityProfile?.label).toBe("CD2028");

    const afterDelete = await manager.deleteAntigravityProfile("antigravity:cd2028");
    expect(afterDelete.some((a) => a.id === "antigravity:cd2028")).toBe(false);
    expect(afterDelete[0]?.id).toBe("antigravity");
  });

  it("parses agy login --status output into account email and plan", () => {
    expect(
      parseAgyLoginStatusOutput(
        "Signed in as chris@openagents.com (Google Cloud / Enterprise, project: openagentsgemini).\n",
      ),
    ).toEqual({
      accountEmail: "chris@openagents.com",
      accountPlan: "Google Cloud / Enterprise, project: openagentsgemini",
    });
    expect(
      parseAgyLoginStatusOutput(
        "Signed in as chris@openagents.com (Application Default Credentials (ADC), project: openagentsgemini).\n",
      ),
    ).toEqual({
      accountEmail: "chris@openagents.com",
      accountPlan: "Application Default Credentials (ADC), project: openagentsgemini",
    });
    expect(parseAgyLoginStatusOutput("Signed in as chris@cd2028.com.\n")).toEqual({
      accountEmail: "chris@cd2028.com",
      accountPlan: null,
    });
    expect(parseAgyLoginStatusOutput("Error: not signed in")).toEqual({
      accountEmail: null,
      accountPlan: null,
    });
  });
});
