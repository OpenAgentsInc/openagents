import type { AcpAgentDescriptor } from "@openagentsinc/app-contracts";
import { describe, expect, it } from "vitest";
import {
  formatHarnessCommand,
  getHarnessCatalogEntry,
  getHarnessStatusKind,
  getHarnessStatusLabel,
  summarizeHarnesses,
} from "./harnessCatalog.ts";

function makeAgent(overrides: Partial<AcpAgentDescriptor>): AcpAgentDescriptor {
  return {
    id: "droid",
    name: "Factory Droid",
    installed: true,
    ready: false,
    binaryPath: "/Users/dev/.local/bin/droid",
    version: "0.9.1",
    defaultModel: null,
    models: [],
    supportsEffort: false,
    statusDetail: "Authentication required",
    command: "droid",
    args: ["exec", "--output-format", "acp"],
    ...overrides,
  };
}

describe("harnessCatalog", () => {
  it("classifies ready, needs_setup, and not_installed harnesses accurately", () => {
    const ready = makeAgent({ id: "antigravity", name: "Antigravity", ready: true });
    const yellow = makeAgent({ id: "droid", installed: true, ready: false });
    const missing = makeAgent({ id: "codex", name: "Codex", installed: false, ready: false, binaryPath: null });

    expect(getHarnessStatusKind(ready)).toBe("ready");
    expect(getHarnessStatusLabel("ready")).toBe("Ready");

    expect(getHarnessStatusKind(yellow)).toBe("needs_setup");
    expect(getHarnessStatusLabel("needs_setup")).toBe("Needs setup");

    expect(getHarnessStatusKind(missing)).toBe("not_installed");
    expect(getHarnessStatusLabel("not_installed")).toBe("Not installed");

    expect(summarizeHarnesses([ready, yellow, missing])).toEqual({
      ready: 1,
      needsSetup: 1,
      notInstalled: 1,
      total: 3,
    });
  });

  it("formats ACP command and returns catalog guidance for known and unknown harnesses", () => {
    const droid = makeAgent({});
    expect(formatHarnessCommand(droid)).toBe("droid exec --output-format acp");
    const entry = getHarnessCatalogEntry(droid);
    expect(entry.recommendedEnvKeys).toContain("FACTORY_API_KEY");
    expect(entry.installCommand).toBeTruthy();

    const maple = makeAgent({
      id: "maple",
      name: "Maple",
      command: "maple-agent",
      args: ["acp"],
      supportsEffort: true,
    });
    expect(formatHarnessCommand(maple)).toBe("maple-agent acp");
    const mapleEntry = getHarnessCatalogEntry(maple);
    expect(mapleEntry.defaultCommand).toBe("maple-agent acp");
    expect(mapleEntry.authCommand).toBe("maple-agent login");
    expect(mapleEntry.docsUrl).toBe("https://maple.ai");
    expect(mapleEntry.canInstallInApp).toBe(true);
    expect(mapleEntry.recommendedEnvKeys).toContain("MAPLE_AGENT_BIN");

    const codexEntry = getHarnessCatalogEntry(
      makeAgent({ id: "codex", name: "Codex", command: "codex-acp", args: [] }),
    );
    expect(codexEntry.canInstallInApp).toBe(true);
    expect(codexEntry.installCommand).toBe("npm install -g @agentclientprotocol/codex-acp");

    const claudeEntry = getHarnessCatalogEntry(
      makeAgent({ id: "claude", name: "Claude Code", command: "claude-agent-acp", args: [] }),
    );
    expect(claudeEntry.canInstallInApp).toBe(true);
    expect(claudeEntry.installCommand).toBe("npm install -g @agentclientprotocol/claude-agent-acp");

    const custom = makeAgent({ id: "custom-cli", name: "Custom CLI", command: "custom", args: ["acp"] });
    const fallback = getHarnessCatalogEntry(custom);
    expect(fallback.defaultCommand).toBe("custom acp");
    expect(fallback.canInstallInApp).toBeUndefined();
    expect(fallback.recommendedEnvKeys).toEqual([]);

    const agyAdc = getHarnessCatalogEntry(
      makeAgent({
        id: "antigravity",
        name: "Antigravity · OpenAgents",
        command: "agy",
        args: ["acp"],
        antigravityProfile: {
          id: "antigravity",
          label: "OpenAgents",
          authMode: "adc",
          gcpProject: "openagentsgemini",
          gcpLocation: "global",
        },
      }),
    );
    expect(agyAdc.authCommand).toBe(
      "gcloud auth application-default login --project openagentsgemini",
    );
    expect(agyAdc.canInstallInApp).toBe(true);

    const agyOauth = getHarnessCatalogEntry(
      makeAgent({
        id: "antigravity:cd2028",
        name: "Antigravity · CD2028",
        command: "agy",
        args: ["acp"],
        antigravityProfile: {
          id: "antigravity:cd2028",
          label: "CD2028",
          authMode: "oauth",
        },
      }),
    );
    expect(agyOauth.authCommand).toBe("agy server stop && agy logout && agy login --no-browser");
    expect(agyOauth.canInstallInApp).toBe(true);
  });
});
