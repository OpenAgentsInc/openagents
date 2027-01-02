import { describe, expect, it } from "vitest";
import type { HostHarnessDescriptor } from "./hostClient.ts";
import {
  canSubmitNewChatDraft,
  DEFAULT_LOCAL_CHAT_MODEL,
  isUnauthorizedCloudError,
  repoLabelFromUrl,
  resolveActiveCwd,
  resolveDefaultHarnessId,
  resolveEffectiveLocalModel,
  resolveInitialNewChatMode,
  resolveModelForHarness,
  resolveModelLabelForHarness,
  resolveNewChatCanvasTitle,
  resolveNewChatComposerPlaceholder,
  resolveNewChatExecutionStrategy,
  resolveNewChatWorkspaceSubtitle,
  resolveNextHarnessModelId,
  resolveSelectableHarnesses,
} from "./newChatModel.ts";

describe("newChatModel", () => {
  describe("repoLabelFromUrl", () => {
    it("strips protocol, .git suffix, and trailing slashes", () => {
      expect(repoLabelFromUrl("https://github.com/OpenAgentsInc/openagents.git")).toBe(
        "github.com/OpenAgentsInc/openagents",
      );
      expect(repoLabelFromUrl("  http://github.com/org/repo///  ")).toBe("github.com/org/repo");
    });

    it("returns null for empty or nullish inputs", () => {
      expect(repoLabelFromUrl(null)).toBeNull();
      expect(repoLabelFromUrl(undefined)).toBeNull();
      expect(repoLabelFromUrl("   ")).toBeNull();
      expect(repoLabelFromUrl("https://")).toBeNull();
    });
  });

  describe("resolveInitialNewChatMode", () => {
    it("honors explicit initialMode over connection state", () => {
      expect(
        resolveInitialNewChatMode({
          initialMode: "local",
          hasHost: false,
          hasCloudToken: true,
        }),
      ).toBe("local");
      expect(
        resolveInitialNewChatMode({
          initialMode: "cloud",
          hasHost: true,
          hasCloudToken: false,
        }),
      ).toBe("cloud");
    });

    it("defaults to cloud when no host is paired and a cloud token exists", () => {
      expect(
        resolveInitialNewChatMode({
          hasHost: false,
          hasCloudToken: true,
        }),
      ).toBe("cloud");
    });

    it("defaults to local when a host is paired or no cloud token exists", () => {
      expect(resolveInitialNewChatMode({ hasHost: true, hasCloudToken: true })).toBe("local");
      expect(resolveInitialNewChatMode({ hasHost: false, hasCloudToken: false })).toBe("local");
    });
  });

  describe("resolveActiveCwd", () => {
    it("prefers defaultCwd when present", () => {
      expect(resolveActiveCwd("/Users/dev/work", [{ cwd: "/Users/dev/other" }])).toBe(
        "/Users/dev/work",
      );
    });

    it("falls back to the first session with a non-empty cwd", () => {
      expect(
        resolveActiveCwd("", [{ cwd: "" }, { cwd: "   " }, { cwd: "/Users/dev/app" }]),
      ).toBe("/Users/dev/app");
      expect(resolveActiveCwd(undefined, [{ cwd: null }])).toBe("");
    });
  });

  describe("resolveEffectiveLocalModel", () => {
    it("uses defaultModel or fallback when no available models are advertised", () => {
      expect(resolveEffectiveLocalModel([], "custom/model")).toBe("custom/model");
      expect(resolveEffectiveLocalModel(undefined, "")).toBe(DEFAULT_LOCAL_CHAT_MODEL);
    });

    it("keeps defaultModel when available, otherwise picks the first available model", () => {
      expect(resolveEffectiveLocalModel(["m1", "m2"], "m2")).toBe("m2");
      expect(resolveEffectiveLocalModel(["m1", "m2"], "missing")).toBe("m1");
    });
  });

  describe("resolveNewChatExecutionStrategy", () => {
    it("accepts zeratul-crafted and defaults all other values to kv-append", () => {
      expect(resolveNewChatExecutionStrategy("zeratul-crafted")).toBe("zeratul-crafted");
      expect(resolveNewChatExecutionStrategy("kv-append")).toBe("kv-append");
      expect(resolveNewChatExecutionStrategy(undefined)).toBe("kv-append");
      expect(resolveNewChatExecutionStrategy("unknown")).toBe("kv-append");
    });
  });

  describe("resolveNewChatWorkspaceSubtitle", () => {
    it("formats cloud mode subtitle from repo URL or Sandbox fallback", () => {
      expect(
        resolveNewChatWorkspaceSubtitle({
          mode: "cloud",
          detectedRepoUrl: "https://github.com/OpenAgentsInc/app.git",
          activeCwd: "/Users/dev/app",
          hostName: "MacBook",
        }),
      ).toBe("github.com/OpenAgentsInc/app");
      expect(
        resolveNewChatWorkspaceSubtitle({
          mode: "cloud",
          detectedRepoUrl: null,
          activeCwd: "/Users/dev/app",
          hostName: "MacBook",
        }),
      ).toBe("Sandbox");
    });

    it("formats local mode subtitle from cwd, hostName, or default fallback", () => {
      expect(
        resolveNewChatWorkspaceSubtitle({
          mode: "local",
          detectedRepoUrl: null,
          activeCwd: "/Users/dev/work/app",
          hostName: "MacBook",
        }),
      ).toBe("work/app");
      expect(
        resolveNewChatWorkspaceSubtitle({
          mode: "local",
          detectedRepoUrl: null,
          activeCwd: "",
          hostName: "MacBook",
        }),
      ).toBe("MacBook");
      expect(
        resolveNewChatWorkspaceSubtitle({
          mode: "local",
          detectedRepoUrl: null,
          activeCwd: "",
          hostName: null,
        }),
      ).toBe("Local computer");
    });
  });

  describe("titles, placeholders, and submit guards", () => {
    it("returns expected canvas titles for idle and submitting states", () => {
      expect(resolveNewChatCanvasTitle("local", false)).toBe("New Local Chat");
      expect(resolveNewChatCanvasTitle("cloud", false)).toBe("New Cloud Chat");
      expect(resolveNewChatCanvasTitle("local", true)).toBe("Starting chat…");
      expect(resolveNewChatCanvasTitle("cloud", true)).toBe("Starting sandbox…");
    });

    it("returns expected composer placeholder per mode", () => {
      expect(resolveNewChatComposerPlaceholder("local")).toBe("Message…");
      expect(resolveNewChatComposerPlaceholder("cloud")).toBe("Message cloud agent…");
    });

    it("gates submission on non-empty trimmed draft and non-submitting state", () => {
      expect(canSubmitNewChatDraft("hello", false)).toBe(true);
      expect(canSubmitNewChatDraft("   ", false)).toBe(false);
      expect(canSubmitNewChatDraft("hello", true)).toBe(false);
    });

    it("detects 401 and unauthorized cloud errors", () => {
      expect(isUnauthorizedCloudError(new Error("HTTP 401"))).toBe(true);
      expect(isUnauthorizedCloudError(new Error("Unauthorized token"))).toBe(true);
      expect(isUnauthorizedCloudError(new Error("Network error"))).toBe(false);
      expect(isUnauthorizedCloudError("401")).toBe(false);
    });
  });

  describe("multi-harness selection helpers", () => {
    const sampleAgents: ReadonlyArray<HostHarnessDescriptor> = [
      {
        id: "droid",
        name: "Factory Droid",
        installed: true,
        ready: false,
        version: "0.5.0",
        defaultModel: null,
        models: [],
        supportsEffort: false,
        statusDetail: "Authentication required",
      },
      {
        id: "antigravity",
        name: "Antigravity",
        installed: true,
        ready: true,
        version: "1.6.6",
        defaultModel: "gemini-4-neon-medium",
        models: [{ id: "gemini-4-neon-medium", label: "Gemini Neon" }],
        supportsEffort: true,
        statusDetail: "Ready",
      },
      {
        id: "psionic",
        name: "Psionic Code",
        installed: true,
        ready: true,
        version: "0.7.0",
        defaultModel: "psionic/zeratul",
        models: [
          { id: "psionic/zeratul", label: "Zeratul (3-Tier)" },
          { id: "local/pq4a", label: "PQ4A (Local)" },
        ],
        supportsEffort: true,
        statusDetail: "Ready · 2 models",
      },
      {
        id: "maple",
        name: "Maple",
        installed: true,
        ready: true,
        version: "0.0.35",
        defaultModel: "deepseek-v4-1-flash-1214",
        models: [
          { id: "deepseek-v4-1-flash-1214", label: "DeepSeek V4.1 Flash" },
          { id: "glm-5-3-flash", label: "GLM 5.3 Flash" },
          { id: "kimi-k3-1-pro", label: "Kimi K3.1 Pro" },
        ],
        supportsEffort: true,
        statusDetail: "Ready · 3 models",
      },
      {
        id: "opencode",
        name: "OpenCode",
        installed: true,
        ready: true,
        version: "1.0.0",
        defaultModel: null,
        models: [{ id: "opencode/big-pickle", label: "Big Pickle" }],
        supportsEffort: false,
        statusDetail: "Ready",
      },
      {
        id: "uninstalled-cli",
        name: "Missing Harness",
        installed: false,
        ready: false,
        version: null,
        defaultModel: null,
        models: [],
        supportsEffort: false,
        statusDetail: "Not installed",
      },
    ];

    it("filters installed harnesses and sorts ready harnesses ahead of unauthenticated ones", () => {
      const selectable = resolveSelectableHarnesses(sampleAgents);
      expect(selectable.map((h) => h.id)).toEqual([
        "antigravity",
        "psionic",
        "maple",
        "opencode",
        "droid",
      ]);
      expect(resolveSelectableHarnesses(undefined)).toEqual([]);
    });

    it("picks preferred ready harness or falls back to the first ready harness", () => {
      expect(resolveDefaultHarnessId(sampleAgents, "maple")).toBe("maple");
      expect(resolveDefaultHarnessId(sampleAgents, "psionic")).toBe("psionic");
      expect(resolveDefaultHarnessId(sampleAgents, "droid")).toBe("antigravity");
      expect(resolveDefaultHarnessId(sampleAgents)).toBe("antigravity");
      expect(resolveDefaultHarnessId([sampleAgents[0]!])).toBeUndefined();
    });

    it("resolves harness defaultModel, first harness model, preferred override, and never leaks psionic models to external harnesses", () => {
      const maple = sampleAgents.find((a) => a.id === "maple");
      const psionic = sampleAgents.find((a) => a.id === "psionic");
      const opencode = sampleAgents.find((a) => a.id === "opencode");
      const droid = sampleAgents.find((a) => a.id === "droid");

      expect(resolveModelForHarness(maple, ["psionic/zeratul"], "psionic/zeratul")).toBe(
        "deepseek-v4-1-flash-1214",
      );
      expect(
        resolveModelForHarness(maple, ["psionic/zeratul"], "psionic/zeratul", "kimi-k3-1-pro"),
      ).toBe("kimi-k3-1-pro");
      expect(
        resolveModelForHarness(maple, ["psionic/zeratul"], "psionic/zeratul", "nonexistent"),
      ).toBe("deepseek-v4-1-flash-1214");
      expect(resolveModelForHarness(psionic, ["gemini-4-neon-medium"], "gemini-4-neon-medium")).toBe(
        "psionic/zeratul",
      );
      expect(resolveModelForHarness(opencode, ["psionic/zeratul"], "psionic/zeratul")).toBe(
        "opencode/big-pickle",
      );
      expect(resolveModelForHarness(droid, ["psionic/zeratul"], "psionic/zeratul")).toBeUndefined();
      expect(resolveModelForHarness(undefined, ["m1", "m2"], "m2")).toBe("m2");

      expect(resolveModelLabelForHarness(maple, "glm-5-3-flash")).toBe("GLM 5.3 Flash");
      expect(resolveModelLabelForHarness(maple, "custom-id")).toBe("custom-id");
      expect(resolveModelLabelForHarness(maple, undefined)).toBeUndefined();

      expect(resolveNextHarnessModelId(maple, "deepseek-v4-1-flash-1214")).toBe("glm-5-3-flash");
      expect(resolveNextHarnessModelId(maple, "kimi-k3-1-pro")).toBe("deepseek-v4-1-flash-1214");
      expect(resolveNextHarnessModelId(opencode, "opencode/big-pickle")).toBe("opencode/big-pickle");
    });
  });
});
