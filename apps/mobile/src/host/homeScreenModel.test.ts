import type { CloudAgentSummary } from "@openagentsinc/app-contracts";
import { describe, expect, it } from "vitest";
import type { RemoteSessionSummary } from "./hostClient.ts";
import {
  filterHomeCloudAgents,
  filterHomeSessions,
  formatCloudAgentSubtitle,
  getCloudAgentStatusTone,
  resolveHomeEmptyStateCopy,
  shouldShowHomeEmptyState,
  shouldShowHomeSearchBar,
} from "./homeScreenModel.ts";

function makeSession(overrides: Partial<RemoteSessionSummary> & { id: string }): RemoteSessionSummary {
  return {
    title: "Untitled",
    cwd: "/Users/dev/project",
    model: "claude-sonnet",
    status: "idle",
    turns: 1,
    updatedAt: "2026-12-31T10:00:00.000Z",
    ...overrides,
  };
}

function makeCloudAgent(overrides: Partial<CloudAgentSummary> & { id: string; name: string }): CloudAgentSummary {
  return {
    status: "ready",
    model: "gemini-2.5-pro",
    updatedAt: "2026-12-31T10:00:00.000Z",
    ...overrides,
  } as CloudAgentSummary;
}

describe("homeScreenModel", () => {
  describe("getCloudAgentStatusTone", () => {
    it("maps each cloud agent status to its semantic tone", () => {
      expect(getCloudAgentStatusTone("running")).toBe("accent");
      expect(getCloudAgentStatusTone("creating")).toBe("accent");
      expect(getCloudAgentStatusTone("error")).toBe("danger");
      expect(getCloudAgentStatusTone("ready")).toBe("ok");
      expect(getCloudAgentStatusTone("stopped" as CloudAgentSummary["status"])).toBe("muted");
    });
  });

  describe("filterHomeSessions", () => {
    const sessions: RemoteSessionSummary[] = [
      makeSession({ id: "s1", title: "Fix auth", cwd: "/work/app", updatedAt: "2026-12-31T08:00:00.000Z" }),
      makeSession({ id: "s2", title: "Build UI", cwd: "/work/web", model: "gpt-5", updatedAt: "2026-12-31T09:00:00.000Z" }),
      makeSession({ id: "s3", title: "Hidden chat", cwd: "/work/old", updatedAt: "2026-12-31T10:00:00.000Z" }),
    ];

    it("excludes hidden triage ids and places pinned sessions first", () => {
      const result = filterHomeSessions(sessions, new Set(["s1"]), new Set(["s3"]), "");
      expect(result.map((s) => s.id)).toEqual(["s1", "s2"]);
    });

    it("matches case-insensitively across title, cwd, and model", () => {
      expect(filterHomeSessions(sessions, new Set(), new Set(), "  AUTH ").map((s) => s.id)).toEqual(["s1"]);
      expect(filterHomeSessions(sessions, new Set(), new Set(), "/work/web").map((s) => s.id)).toEqual(["s2"]);
      expect(filterHomeSessions(sessions, new Set(), new Set(), "GPT-5").map((s) => s.id)).toEqual(["s2"]);
    });

    it("hides empty 0-turn placeholder sessions like idle 'New session' probes unless pinned or running", () => {
      const noisy: RemoteSessionSummary[] = [
        ...sessions,
        makeSession({ id: "blank-1", title: "New session", turns: 0, status: "idle" }),
        makeSession({ id: "blank-2", title: "New chat", turns: 0, status: "idle" }),
        makeSession({ id: "blank-running", title: "New session", turns: 0, status: "running" }),
        makeSession({ id: "blank-pinned", title: "New session", turns: 0, status: "idle" }),
        makeSession({ id: "real-untitled", title: "New session", turns: 1, status: "idle" }),
      ];
      const result = filterHomeSessions(noisy, new Set(["blank-pinned"]), new Set(["s3"]), "");
      expect(result.map((s) => s.id)).toEqual([
        "blank-pinned",
        "blank-running",
        "real-untitled",
        "s2",
        "s1",
      ]);
    });
  });

  describe("filterHomeCloudAgents", () => {
    const agents: CloudAgentSummary[] = [
      makeCloudAgent({ id: "a1", name: "PR Reviewer", lastMessagePreview: "All checks passed" }),
      makeCloudAgent({ id: "a2", name: "Deploy Bot", activeActivity: "Running migrations" }),
    ];

    it("returns all agents when query is blank and filters across name, preview, and activity", () => {
      expect(filterHomeCloudAgents(agents, "   ").map((a) => a.id)).toEqual(["a1", "a2"]);
      expect(filterHomeCloudAgents(agents, "reviewer").map((a) => a.id)).toEqual(["a1"]);
      expect(filterHomeCloudAgents(agents, "checks").map((a) => a.id)).toEqual(["a1"]);
      expect(filterHomeCloudAgents(agents, "MIGRATIONS").map((a) => a.id)).toEqual(["a2"]);
    });
  });

  describe("formatCloudAgentSubtitle", () => {
    it("prefers activeActivity over lastMessagePreview and model", () => {
      expect(
        formatCloudAgentSubtitle({
          activeActivity: "Editing files",
          lastMessagePreview: "Done",
          model: "gemini-2.5-pro",
        }),
      ).toBe("Editing files");
      expect(
        formatCloudAgentSubtitle({
          activeActivity: "",
          lastMessagePreview: "Done",
          model: "gemini-2.5-pro",
        }),
      ).toBe("Done");
      expect(
        formatCloudAgentSubtitle({
          activeActivity: null,
          lastMessagePreview: "",
          model: "gemini-2.5-pro",
        }),
      ).toBe("gemini-2.5-pro");
    });
  });

  describe("visibility helpers", () => {
    it("shows search bar when local sessions or cloud agents exist", () => {
      expect(shouldShowHomeSearchBar({ hasHost: false, sessionCount: 5, cloudAgentCount: 0 })).toBe(false);
      expect(shouldShowHomeSearchBar({ hasHost: true, sessionCount: 0, cloudAgentCount: 0 })).toBe(false);
      expect(shouldShowHomeSearchBar({ hasHost: true, sessionCount: 1, cloudAgentCount: 0 })).toBe(true);
      expect(shouldShowHomeSearchBar({ hasHost: false, sessionCount: 0, cloudAgentCount: 2 })).toBe(true);
    });

    it("shows empty state only when no host, no cloud agents, and manual form is closed", () => {
      expect(shouldShowHomeEmptyState({ hasHost: false, cloudAgentCount: 0, showManual: false })).toBe(true);
      expect(shouldShowHomeEmptyState({ hasHost: true, cloudAgentCount: 0, showManual: false })).toBe(false);
      expect(shouldShowHomeEmptyState({ hasHost: false, cloudAgentCount: 1, showManual: false })).toBe(false);
      expect(shouldShowHomeEmptyState({ hasHost: false, cloudAgentCount: 0, showManual: true })).toBe(false);
    });
  });

  describe("resolveHomeEmptyStateCopy", () => {
    it("returns cloud copy when signed in with cloud token", () => {
      expect(resolveHomeEmptyStateCopy({ hasCloudToken: true, connecting: false })).toEqual({
        iconName: "cloud",
        title: "No chats yet",
        body: "Launch a Cloud Agent synced to your account, or pair a local Mac.",
        primaryLabel: "Start a chat",
      });
    });

    it("returns local pairing copy when disconnected without cloud token", () => {
      expect(resolveHomeEmptyStateCopy({ hasCloudToken: false, connecting: false })).toEqual({
        iconName: "laptopcomputer",
        title: "No computer connected",
        body: "Start Psionic Code on your Mac, or pair with a URL or QR code.",
        primaryLabel: "Connect",
      });
    });

    it("overrides title and primary label while connecting", () => {
      const copy = resolveHomeEmptyStateCopy({ hasCloudToken: false, connecting: true });
      expect(copy.title).toBe("Connecting…");
      expect(copy.primaryLabel).toBe("Connecting…");
    });
  });
});
