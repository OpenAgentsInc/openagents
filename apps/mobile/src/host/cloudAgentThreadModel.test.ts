import type { CloudAgentDetail, CloudAgentDiffResponse } from "@openagentsinc/app-contracts";
import { describe, expect, it } from "vitest";
import {
  buildOptimisticUserTurn,
  canSubmitCloudAgentDraft,
  CLOUD_AGENT_IDLE_POLL_MS,
  CLOUD_AGENT_RUNNING_POLL_MS,
  formatCloudAgentDiffPreview,
  formatCloudAgentError,
  formatToolCallLabel,
  formatToolCallOutputPreview,
  getCloudAgentPollIntervalMs,
  getPlanStepGlyph,
  getToolCallStatusTone,
  isCloudAgentRunning,
  isCloudAgentUnauthorizedError,
  resolveCloudAgentHeaderTitle,
  rollbackOptimisticUserTurn,
} from "./cloudAgentThreadModel.ts";

function makeAgent(overrides: Partial<CloudAgentDetail> = {}): CloudAgentDetail {
  return {
    id: "agent-1",
    name: "Sandbox Worker",
    status: "ready",
    activeActivity: null,
    lastError: null,
    updatedAt: "2026-12-31T10:00:00.000Z",
    messages: [
      {
        id: "m1",
        role: "assistant",
        content: "Ready.",
        createdAt: "2026-12-31T09:59:00.000Z",
      },
    ],
    ...overrides,
  } as CloudAgentDetail;
}

describe("cloudAgentThreadModel", () => {
  describe("isCloudAgentRunning & getCloudAgentPollIntervalMs", () => {
    it("identifies running and creating states as active with fast polling", () => {
      expect(isCloudAgentRunning(makeAgent({ status: "running" }))).toBe(true);
      expect(isCloudAgentRunning(makeAgent({ status: "creating" }))).toBe(true);
      expect(getCloudAgentPollIntervalMs(makeAgent({ status: "running" }))).toBe(
        CLOUD_AGENT_RUNNING_POLL_MS,
      );
      expect(getCloudAgentPollIntervalMs(makeAgent({ status: "creating" }))).toBe(
        CLOUD_AGENT_RUNNING_POLL_MS,
      );
    });

    it("treats ready, error, and null agents as idle with slower polling", () => {
      expect(isCloudAgentRunning(makeAgent({ status: "ready" }))).toBe(false);
      expect(isCloudAgentRunning(makeAgent({ status: "error" }))).toBe(false);
      expect(isCloudAgentRunning(null)).toBe(false);
      expect(getCloudAgentPollIntervalMs(makeAgent({ status: "ready" }))).toBe(
        CLOUD_AGENT_IDLE_POLL_MS,
      );
      expect(getCloudAgentPollIntervalMs(null)).toBe(CLOUD_AGENT_IDLE_POLL_MS);
    });
  });

  describe("resolveCloudAgentHeaderTitle", () => {
    it("shows activeActivity or fallback when running", () => {
      expect(
        resolveCloudAgentHeaderTitle(
          makeAgent({ status: "running", activeActivity: "Running tests…" }),
          "Initial",
        ),
      ).toBe("Running tests…");
      expect(
        resolveCloudAgentHeaderTitle(
          makeAgent({ status: "creating", activeActivity: null }),
          "Initial",
        ),
      ).toBe("Working…");
    });

    it("falls back from agent name to initialName to default when idle", () => {
      expect(resolveCloudAgentHeaderTitle(makeAgent({ name: "Deploy Bot" }), "Initial")).toBe(
        "Deploy Bot",
      );
      expect(resolveCloudAgentHeaderTitle(makeAgent({ name: "" }), "Initial")).toBe("Initial");
      expect(resolveCloudAgentHeaderTitle(null, "Initial")).toBe("Initial");
      expect(resolveCloudAgentHeaderTitle(null)).toBe("Cloud Agent");
    });
  });

  describe("error helpers", () => {
    it("detects 401 and unauthorized errors", () => {
      expect(isCloudAgentUnauthorizedError(new Error("HTTP 401"))).toBe(true);
      expect(isCloudAgentUnauthorizedError(new Error("Unauthorized token"))).toBe(true);
      expect(isCloudAgentUnauthorizedError(new Error("500 Internal Server Error"))).toBe(false);
      expect(isCloudAgentUnauthorizedError("401")).toBe(false);
    });

    it("formats unknown errors cleanly", () => {
      expect(formatCloudAgentError(new Error("boom"))).toBe("boom");
      expect(formatCloudAgentError("raw error")).toBe("raw error");
    });
  });

  describe("canSubmitCloudAgentDraft", () => {
    it("requires non-empty trimmed draft and not currently sending", () => {
      expect(canSubmitCloudAgentDraft("hello", false)).toBe(true);
      expect(canSubmitCloudAgentDraft("   ", false)).toBe(false);
      expect(canSubmitCloudAgentDraft("hello", true)).toBe(false);
    });
  });

  describe("optimistic user turn helpers", () => {
    it("appends optimistic user message and sets running activity", () => {
      const base = makeAgent({ lastError: "old error" });
      const next = buildOptimisticUserTurn(
        base,
        "Run build",
        false,
        "2026-12-31T10:05:00.000Z",
        "opt_1",
      );
      expect(next?.status).toBe("running");
      expect(next?.activeActivity).toBe("Thinking…");
      expect(next?.lastError).toBeNull();
      expect(next?.updatedAt).toBe("2026-12-31T10:05:00.000Z");
      expect(next?.messages).toHaveLength(2);
      expect(next?.messages[1]).toEqual({
        id: "opt_1",
        role: "user",
        content: "Run build",
        createdAt: "2026-12-31T10:05:00.000Z",
      });

      const steered = buildOptimisticUserTurn(
        base,
        "Stop and switch",
        true,
        "2026-12-31T10:06:00.000Z",
        "opt_2",
      );
      expect(steered?.activeActivity).toBe("Interrupting and steering…");
      expect(buildOptimisticUserTurn(null, "hi", false, "2026-12-31T10:06:00.000Z", "opt_3")).toBe(
        null,
      );
    });

    it("rolls back only the matching optimistic message id", () => {
      const base = makeAgent();
      const withOpt = buildOptimisticUserTurn(
        base,
        "Run build",
        false,
        "2026-12-31T10:05:00.000Z",
        "opt_1",
      );
      const rolledBack = rollbackOptimisticUserTurn(withOpt, "opt_1");
      expect(rolledBack?.messages.map((m) => m.id)).toEqual(["m1"]);
      expect(rollbackOptimisticUserTurn(null, "opt_1")).toBeNull();
    });
  });

  describe("formatCloudAgentDiffPreview", () => {
    it("combines statusShort and fullDiff when available", () => {
      const diff = {
        gitSummary: { statusShort: " M src/app.ts" },
        fullDiff: "diff --git a/src/app.ts b/src/app.ts",
      } as CloudAgentDiffResponse;
      expect(formatCloudAgentDiffPreview(diff)).toBe(
        "M src/app.ts\n\ndiff --git a/src/app.ts b/src/app.ts",
      );
    });

    it("returns empty-state copy when no diff content exists", () => {
      expect(formatCloudAgentDiffPreview(null)).toBe("No modified files yet.");
      expect(
        formatCloudAgentDiffPreview({
          gitSummary: { statusShort: "" },
          fullDiff: "",
        } as CloudAgentDiffResponse),
      ).toBe("No modified files yet.");
    });
  });

  describe("plan step & tool call presentation helpers", () => {
    it("maps plan step statuses to glyphs", () => {
      expect(getPlanStepGlyph("completed")).toBe("✓");
      expect(getPlanStepGlyph("in_progress")).toBe("●");
      expect(getPlanStepGlyph("pending")).toBe("○");
    });

    it("maps tool call statuses to semantic tones", () => {
      expect(getToolCallStatusTone("in_progress")).toBe("accent");
      expect(getToolCallStatusTone("pending")).toBe("accent");
      expect(getToolCallStatusTone("failed")).toBe("danger");
      expect(getToolCallStatusTone("completed")).toBe("ok");
    });

    it("formats tool call labels and truncates long output previews", () => {
      expect(formatToolCallLabel({ command: "pnpm test", title: "Run tests" })).toBe("$ pnpm test");
      expect(formatToolCallLabel({ title: "Read file" })).toBe("Read file");
      expect(formatToolCallOutputPreview("abcdef", 4)).toBe("abcd");
    });
  });
});
