import { describe, expect, it } from "vitest";
import type { PsionicSkillSummary } from "./hostClient.ts";
import {
  buildHostSessionConfigPatch,
  buildSessionPrefsPatch,
  collectAvailableModels,
  filterPsionicPlugins,
  filterPsionicSkills,
  resolveExecutionStrategyLabel,
  type PsionicPluginItem,
} from "./psionicSettingsModel.ts";

describe("psionicSettingsModel", () => {
  describe("collectAvailableModels", () => {
    it("deduplicates models across session, capabilities, and prefs in priority order", () => {
      const models = collectAvailableModels({
        activeSessionModels: ["psionic/zeratul", "local/pq4a"],
        capabilityModels: ["local/pq4a", "claude-sonnet-4-6"],
        activeSessionModel: "psionic/zeratul",
        defaultModel: "gpt-5.4",
      });

      expect(models).toEqual([
        "psionic/zeratul",
        "local/pq4a",
        "claude-sonnet-4-6",
        "gpt-5.4",
      ]);
    });

    it("falls back to psionic/zeratul when no models are present", () => {
      expect(collectAvailableModels({})).toEqual(["psionic/zeratul"]);
      expect(
        collectAvailableModels({
          activeSessionModels: [],
          capabilityModels: [],
          activeSessionModel: "",
          defaultModel: "",
        }),
      ).toEqual(["psionic/zeratul"]);
    });
  });

  describe("buildSessionPrefsPatch", () => {
    it("maps only defined session patch fields onto pref keys", () => {
      expect(
        buildSessionPrefsPatch({
          model: "local/pq4a",
          reasoningEffort: "high",
        }),
      ).toEqual({
        defaultModel: "local/pq4a",
        defaultReasoningEffort: "high",
      });

      expect(
        buildSessionPrefsPatch({
          permissionMode: "plan",
          executionStrategy: "auto",
        }),
      ).toEqual({
        defaultPermissionMode: "plan",
        executionStrategy: "auto",
      });
    });
  });

  describe("buildHostSessionConfigPatch", () => {
    it("omits auto executionStrategy while preserving explicit strategies", () => {
      expect(
        buildHostSessionConfigPatch({
          model: "psionic/zeratul",
          executionStrategy: "auto",
        }),
      ).toEqual({
        model: "psionic/zeratul",
      });

      expect(
        buildHostSessionConfigPatch({
          permissionMode: "acceptEdits",
          executionStrategy: "kv-append",
        }),
      ).toEqual({
        permissionMode: "acceptEdits",
        executionStrategy: "kv-append",
      });
    });
  });

  describe("filterPsionicPlugins", () => {
    const plugins: ReadonlyArray<PsionicPluginItem> = [
      {
        pluginId: "psionic/oa-issue-closer",
        name: "oa-issue-closer",
        title: "Issue Closer",
        description: "Disjoint worktree waves",
        enabled: true,
        defaultEnabled: true,
        category: "core",
        trustTier: "builtin",
        startupEstimatedTokens: 120,
      },
      {
        pluginId: "psionic/oa-fleet-ops",
        name: "oa-fleet-ops",
        title: "Fleet Ops",
        description: "TPU, GCS, and GPU lease inspection",
        enabled: false,
        defaultEnabled: false,
        category: "installed",
        trustTier: "verified",
        startupEstimatedTokens: 90,
      },
    ];

    it("returns all plugins for empty or whitespace queries", () => {
      expect(filterPsionicPlugins(plugins, "")).toEqual(plugins);
      expect(filterPsionicPlugins(plugins, "   ")).toEqual(plugins);
    });

    it("matches case-insensitively on title, pluginId, and description", () => {
      expect(filterPsionicPlugins(plugins, "closer").map((p) => p.pluginId)).toEqual([
        "psionic/oa-issue-closer",
      ]);
      expect(filterPsionicPlugins(plugins, "OA-FLEET").map((p) => p.pluginId)).toEqual([
        "psionic/oa-fleet-ops",
      ]);
      expect(filterPsionicPlugins(plugins, "gpu lease").map((p) => p.pluginId)).toEqual([
        "psionic/oa-fleet-ops",
      ]);
    });
  });

  describe("filterPsionicSkills", () => {
    const skills: ReadonlyArray<PsionicSkillSummary> = [
      {
        name: "rust-audit",
        displayName: "Rust Audit",
        description: "Inspect unsafe blocks and clippy warnings",
        skillPath: "/Users/dev/.psionic/skills/rust-audit/SKILL.md",
        scope: "user",
        source: "local",
        enabled: true,
      },
      {
        name: "mobile-release",
        description: "Build TestFlight IPA",
        skillPath: "/Users/dev/work/app/.psionic/skills/mobile-release/SKILL.md",
        scope: "repo",
        source: "repo",
        enabled: false,
      },
    ];

    it("returns all skills for blank queries", () => {
      expect(filterPsionicSkills(skills, "  ")).toEqual(skills);
    });

    it("matches case-insensitively on name and description", () => {
      expect(filterPsionicSkills(skills, "RUST").map((s) => s.name)).toEqual(["rust-audit"]);
      expect(filterPsionicSkills(skills, "testflight").map((s) => s.name)).toEqual([
        "mobile-release",
      ]);
    });
  });

  describe("resolveExecutionStrategyLabel", () => {
    it("returns the display label for known strategies and falls back to Auto", () => {
      expect(resolveExecutionStrategyLabel("auto")).toBe("Auto");
      expect(resolveExecutionStrategyLabel("kv-append")).toBe("KV Append");
      expect(resolveExecutionStrategyLabel("zeratul-crafted")).toBe("Zeratul Crafted");
    });
  });
});
