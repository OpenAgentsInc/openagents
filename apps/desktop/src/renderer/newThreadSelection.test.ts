import { createThread } from "@openagentsinc/client-runtime";
import { describe, expect, it } from "vitest";
import { findReusableBlankThread, resolveNewThreadProjectCwd } from "./newThreadSelection.ts";

const AUTOPILOT_ID = "autopilot-main";

describe("newThreadSelection", () => {
  it("never reuses the empty Autopilot thread when starting a new conversation in a project", () => {
    const autopilot = {
      ...createThread("/Users/dev/work/openagents", "antigravity"),
      id: AUTOPILOT_ID,
      title: "Autopilot",
    };
    const activeProjectChat = {
      ...createThread("/Users/dev/work/openagents", "antigravity"),
      id: "t-proj-1",
      title: "Fix Cmd+W",
      messages: [{ id: "u1", role: "user" as const, text: "fix cmd+w" }],
    };

    const reusable = findReusableBlankThread(
      [autopilot, activeProjectChat],
      "/Users/dev/work/openagents",
      AUTOPILOT_ID,
    );
    expect(reusable).toBeUndefined();

    const realBlank = {
      ...createThread("/Users/dev/work/openagents", "antigravity"),
      id: "t-blank-1",
    };
    expect(
      findReusableBlankThread(
        [autopilot, realBlank, activeProjectChat],
        "/Users/dev/work/openagents",
        AUTOPILOT_ID,
      )?.id,
    ).toBe("t-blank-1");
  });

  it("stays in the currently selected project when invoked via Cmd+N without an explicit cwd", () => {
    const active = { id: "t-proj-1", projectCwd: "/Users/dev/work/openagents" };
    expect(
      resolveNewThreadProjectCwd({
        activeThread: active,
        autopilotThreadId: AUTOPILOT_ID,
        fallbackProjectCwd: "/Users/dev/work/other",
        defaultCwd: "/Users/dev/work",
      }),
    ).toBe("/Users/dev/work/openagents");

    // When currently on Autopilot, fall back to the first tracked project rather than Autopilot's dir.
    expect(
      resolveNewThreadProjectCwd({
        activeThread: { id: AUTOPILOT_ID, projectCwd: "/Users/dev/Library/Autopilot" },
        autopilotThreadId: AUTOPILOT_ID,
        fallbackProjectCwd: "/Users/dev/work/openagents",
        defaultCwd: "/Users/dev/work",
      }),
    ).toBe("/Users/dev/work/openagents");
  });
});
