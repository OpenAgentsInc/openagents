import { describe, expect, it } from "vitest";
import { parseAgyModelsOutput, parseAgyStreamLine } from "./agyBridge.ts";

describe("parseAgyModelsOutput", () => {
  it("parses tab-delimited agy models output", () => {
    const raw = [
      "Fetching available models...",
      "gemini-4-neon-high\tGemini Neon (High)",
      "gemini-4-carbon-medium\tGemini Carbon (Medium)",
    ].join("\n");
    expect(parseAgyModelsOutput(raw)).toEqual([
      { id: "gemini-4-neon-high", label: "Gemini Neon (High)" },
      { id: "gemini-4-carbon-medium", label: "Gemini Carbon (Medium)" },
    ]);
  });
});

describe("parseAgyStreamLine", () => {
  it("parses init, delta, activity, and result NDJSON events", () => {
    const initLine = JSON.stringify({
      event: "init",
      conversation_id: "conv-123",
      init: { cwd: "/Users/test/work", permission_mode: "always-proceed" },
    });
    expect(parseAgyStreamLine(initLine, "run-1", "thread-1")).toEqual({
      type: "init",
      runId: "run-1",
      threadId: "thread-1",
      conversationId: "conv-123",
      cwd: "/Users/test/work",
      permissionMode: "always-proceed",
    });

    const deltaLine = JSON.stringify({
      event: "step_update",
      step_update: {
        step_type: "agent_response",
        state: "ACTIVE",
        text_delta: "Hello world",
      },
    });
    expect(parseAgyStreamLine(deltaLine, "run-1", "thread-1")).toEqual({
      type: "delta",
      runId: "run-1",
      threadId: "thread-1",
      text: "Hello world",
    });

    const resultLine = JSON.stringify({
      event: "result",
      result: {
        conversation_id: "conv-123",
        status: "SUCCESS",
        response: "Hello world\n",
        duration_seconds: 1.5,
      },
    });
    expect(parseAgyStreamLine(resultLine, "run-1", "thread-1")).toEqual({
      type: "result",
      runId: "run-1",
      threadId: "thread-1",
      conversationId: "conv-123",
      status: "SUCCESS",
      response: "Hello world\n",
      durationSeconds: 1.5,
    });
  });

  it("ignores non-JSON lines cleanly", () => {
    expect(parseAgyStreamLine("not json", "run-1", "thread-1")).toBeNull();
  });
});
