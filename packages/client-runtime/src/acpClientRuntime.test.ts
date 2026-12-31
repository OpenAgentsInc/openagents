import {
  createMemoryPlatformBridge,
  registerPlatformBridge,
} from "@openagentsinc/app-contracts";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it } from "vitest";
import {
  acpAgentsAtom,
  activeEffectiveCwdAtom,
  activeThreadAtom,
  activeThreadIdAtom,
  hydrateAcpAtoms,
  modelFamiliesAtom,
  sidebarThreadSummariesAtom,
  threadsAtom,
} from "./acpAtoms.ts";
import {
  appendOptimisticTurn,
  applyAgyStreamEvent,
  buildEffectiveTurnPayload,
  buildResumeInterruptedPrompt,
  createProject,
  createThread,
  loadSavedProjects,
  loadSavedThreads,
  persistProjects,
  persistThreads,
  reconcileInterruptedThreads,
  removeThreadFromList,
} from "./acpThreadState.ts";
import { parseSseChunkBuffer } from "./acpTransport.ts";

describe("@openagentsinc/client-runtime", () => {
  afterEach(() => {
    registerPlatformBridge(null);
  });

  it("reduces live ACP stream events (init, thought, tool_call merge, delta, title, result, done)", () => {
    const initial = createThread("/Users/dev/app", "antigravity");
    let threads = appendOptimisticTurn([initial], {
      threadId: initial.id,
      runId: "run-1",
      prompt: "Inspect package.json",
      modelLabel: "Gemini Neon · Medium",
    });
    let state = {
      threads,
      activeRunByThread: { [initial.id]: "run-1" } as Readonly<Record<string, string>>,
    };

    state = applyAgyStreamEvent(state, {
      type: "init",
      runId: "run-1",
      threadId: initial.id,
      conversationId: "conv-42",
    });
    state = applyAgyStreamEvent(state, {
      type: "thought",
      runId: "run-1",
      threadId: initial.id,
      text: "Checking package.json...",
    });
    state = applyAgyStreamEvent(state, {
      type: "tool_call",
      runId: "run-1",
      threadId: initial.id,
      toolCall: {
        id: "tc-1",
        name: "read_file",
        kind: "read",
        title: "Read package.json",
        status: "in_progress",
        target: "package.json",
      },
    });
    state = applyAgyStreamEvent(state, {
      type: "tool_call",
      runId: "run-1",
      threadId: initial.id,
      toolCall: {
        id: "tc-1",
        name: "read_file",
        kind: "read",
        title: "Read package.json",
        status: "completed",
        outputPreview: '{"name":"@openagentsinc/app"}',
      },
    });
    state = applyAgyStreamEvent(state, {
      type: "delta",
      runId: "run-1",
      threadId: initial.id,
      text: "Package name is `@openagentsinc/app`.",
    });
    state = applyAgyStreamEvent(state, {
      type: "title",
      runId: "run-1",
      threadId: initial.id,
      title: "Check package name",
    });
    state = applyAgyStreamEvent(state, {
      type: "done",
      runId: "run-1",
      threadId: initial.id,
      exitCode: 0,
    });

    const updated = state.threads[0]!;
    expect(updated.conversationId).toBe("conv-42");
    expect(updated.title).toBe("Check package name");
    expect(state.activeRunByThread[initial.id]).toBeUndefined();

    const assistant = updated.messages[1]!;
    expect(assistant.streaming).toBe(false);
    expect(assistant.thought).toBe("Checking package.json...");
    expect(assistant.text).toBe("Package name is `@openagentsinc/app`.");
    expect(assistant.toolCalls).toHaveLength(1);
    expect(assistant.toolCalls![0]).toMatchObject({
      id: "tc-1",
      status: "completed",
      target: "package.json",
      outputPreview: '{"name":"@openagentsinc/app"}',
    });
  });

  it("persists and hydrates Effect AtomRegistry state cleanly via PlatformBridge", () => {
    registerPlatformBridge(createMemoryPlatformBridge("Test Host"));

    const t1 = createThread("/Users/dev/re", "antigravity");
    const t2 = createThread("/Users/dev/app", "opencode");
    persistThreads([t1, t2]);
    persistProjects([createProject("/Users/dev/re"), createProject("/Users/dev/app")]);

    expect(loadSavedThreads()).toHaveLength(2);
    expect(loadSavedProjects([t1, t2]).map((p) => p.name)).toEqual(["re", "app"]);

    const registry = AtomRegistry.make();
    hydrateAcpAtoms(registry);

    expect(registry.get(threadsAtom)).toHaveLength(2);
    expect(registry.get(activeThreadAtom)?.id).toBe(t1.id);
    expect(registry.get(activeEffectiveCwdAtom)).toBe("/Users/dev/re");

    registry.set(acpAgentsAtom, [
      {
        id: "antigravity",
        name: "Antigravity",
        installed: true,
        ready: true,
        binaryPath: "/usr/local/bin/agy",
        version: "1.6.6",
        defaultModel: "gemini-4-neon-medium",
        models: [
          { id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" },
          { id: "gemini-4-argon-high", label: "Gemini Argon (High)" },
        ],
        supportsEffort: true,
        statusDetail: "Ready",
      },
    ]);
    expect(registry.get(modelFamiliesAtom).map((f) => f.familyId)).toEqual(["gemini-4-neon"]);

    const summaries = registry.get(sidebarThreadSummariesAtom);
    expect(summaries).toHaveLength(2);

    const afterDelete = removeThreadFromList(registry.get(threadsAtom), t1.id, t1.id, "/Users/dev");
    registry.set(threadsAtom, afterDelete.threads);
    registry.set(activeThreadIdAtom, afterDelete.activeThreadId);
    expect(registry.get(activeThreadAtom)?.id).toBe(t2.id);
  });

  it("parses chunked SSE frames with heartbeats cleanly", () => {
    const chunk1 = ': heartbeat\n\ndata: {"type":"delta","runId":"r1","threadId":"t1","text":"hi"}\n\ndata: {"type":"do';
    const r1 = parseSseChunkBuffer(chunk1);
    expect(r1.events).toHaveLength(1);
    expect(r1.events[0]).toMatchObject({ type: "delta", text: "hi" });

    const r2 = parseSseChunkBuffer(r1.remainder + 'ne","runId":"r1","threadId":"t1","text":""}\n\n');
    expect(r2.events).toHaveLength(1);
    expect(r2.events[0]).toMatchObject({ type: "done" });
    expect(r2.remainder).toBe("");
  });

  it("replays prior unsent user message and image attachments when Turn 1 failed before creating a session", () => {
    const screenshot = {
      id: "img-1",
      kind: "image" as const,
      name: "pasted-image.png",
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,AAAA",
    };
    const thread = {
      ...createThread("/Users/dev/app", "antigravity"),
      conversationId: undefined,
      messages: [
        {
          id: "u-1",
          role: "user" as const,
          text: "remove the bars next to thinking level",
          attachments: [screenshot],
        },
        {
          id: "a-1",
          role: "assistant" as const,
          text: "Failed to fetch",
          error: true,
        },
      ],
    };

    const effective = buildEffectiveTurnPayload(thread, "go", []);
    expect(effective.prompt).toContain("remove the bars next to thinking level");
    expect(effective.prompt).toContain("go");
    expect(effective.attachments).toEqual([screenshot]);

    // Also replays trailing undelivered error turn when a conversationId already exists.
    const existingConvThread = {
      ...thread,
      conversationId: "conv-existing",
    };
    const effectiveExisting = buildEffectiveTurnPayload(existingConvThread, "try again", []);
    expect(effectiveExisting.prompt).toContain("remove the bars next to thinking level");
    expect(effectiveExisting.prompt).toContain("try again");
    expect(effectiveExisting.attachments).toEqual([screenshot]);

    // Normal healthy thread with existing conversationId passes through unchanged.
    const healthyThread = {
      ...createThread("/Users/dev/app", "antigravity"),
      conversationId: "conv-healthy",
      messages: [
        { id: "u-1", role: "user" as const, text: "hello" },
        { id: "a-1", role: "assistant" as const, text: "hi!", durationSeconds: 1.2 },
      ],
    };
    const normal = buildEffectiveTurnPayload(healthyThread, "next step", []);
    expect(normal).toEqual({ prompt: "next step", attachments: [] });
  });

  it("reconciles streaming turns interrupted by an app restart and flags recent ones for auto-resume", () => {
    const now = 1_700_000_000_000;
    const recentThread = {
      ...createThread("/Users/dev/app", "antigravity"),
      conversationId: "conv-recent",
      updatedAt: now - 30_000,
      messages: [
        { id: "u-1", role: "user" as const, text: "fix the composer" },
        {
          id: "a-1",
          role: "assistant" as const,
          text: "",
          streaming: true,
          toolCalls: [
            {
              id: "tc-1",
              name: "run_command",
              kind: "execute" as const,
              title: "Running pnpm run test:all",
              command: "pnpm run test:all",
              status: "in_progress" as const,
            },
          ],
        },
      ],
    };
    const staleThread = {
      ...createThread("/Users/dev/re", "antigravity"),
      conversationId: "conv-stale",
      updatedAt: now - 25 * 60 * 60 * 1000,
      messages: [
        { id: "u-2", role: "user" as const, text: "old run" },
        { id: "a-2", role: "assistant" as const, text: "", streaming: true, focus: "Scanning repo" },
      ],
    };
    const delayedRestartThread = {
      ...createThread("/Users/dev/autopilot", "antigravity"),
      conversationId: "conv-autopilot",
      updatedAt: now - 15 * 60 * 1000,
      messages: [
        { id: "u-3", role: "user" as const, text: "overnight build" },
        {
          id: "a-3",
          role: "assistant" as const,
          text: "W42 started",
          streaming: false,
          interrupted: true,
          interruptedLastStep: "Run schedule",
        },
      ],
    };

    const res = reconcileInterruptedThreads([recentThread, staleThread, delayedRestartThread], now);
    expect(res.interruptedThreads).toHaveLength(3);
    expect(res.interruptedThreads[0]).toMatchObject({
      threadId: recentThread.id,
      conversationId: "conv-recent",
      lastStep: "pnpm run test:all",
      shouldAutoResume: true,
    });
    expect(res.interruptedThreads[1]).toMatchObject({
      threadId: staleThread.id,
      lastStep: "Scanning repo",
      shouldAutoResume: false,
    });
    expect(res.interruptedThreads[2]).toMatchObject({
      threadId: delayedRestartThread.id,
      conversationId: "conv-autopilot",
      lastStep: "Run schedule",
      shouldAutoResume: true,
    });

    const settledMsg = res.threads[0]!.messages[1]!;
    expect(settledMsg.streaming).toBe(false);
    expect(settledMsg.interrupted).toBe(true);
    expect(settledMsg.toolCalls?.[0]?.status).toBe("failed");
    expect(settledMsg.toolCalls?.[0]?.outputPreview).toContain("restarted");
    expect(buildResumeInterruptedPrompt("pnpm run test:all")).toContain("pnpm run test:all");
  });

  it("interleaves work blocks and prose segments in exact chronological order", () => {
    const base = createThread("/Users/dev/autopilot", "antigravity");
    let state = {
      threads: appendOptimisticTurn([base], {
        threadId: base.id,
        runId: "run-interleave",
        prompt: "run 2 check-ins",
        modelLabel: "Autopilot",
      }),
      activeRunByThread: { [base.id]: "run-interleave" },
    };

    state = applyAgyStreamEvent(state, {
      type: "thought",
      runId: "run-interleave",
      threadId: base.id,
      text: "Scheduling check-ins.",
    });
    state = applyAgyStreamEvent(state, {
      type: "tool_call",
      runId: "run-interleave",
      threadId: base.id,
      toolCall: {
        id: "tc-sched",
        name: "schedule",
        kind: "other",
        title: "Run schedule",
        status: "completed",
      },
    });
    state = applyAgyStreamEvent(state, {
      type: "delta",
      runId: "run-interleave",
      threadId: base.id,
      text: "Scheduled 2 check-ins.",
    });
    state = applyAgyStreamEvent(state, {
      type: "tool_call",
      runId: "run-interleave",
      threadId: base.id,
      toolCall: {
        id: "tc-git-1",
        name: "run_command",
        kind: "execute",
        title: "git status",
        command: "git status",
        status: "in_progress",
      },
    });
    state = applyAgyStreamEvent(state, {
      type: "tool_call",
      runId: "run-interleave",
      threadId: base.id,
      toolCall: {
        id: "tc-git-1",
        name: "run_command",
        kind: "execute",
        title: "git status",
        command: "git status",
        status: "completed",
        outputPreview: "clean",
      },
    });
    state = applyAgyStreamEvent(state, {
      type: "delta",
      runId: "run-interleave",
      threadId: base.id,
      text: "Check-in 1/2: clean.",
    });
    state = applyAgyStreamEvent(state, {
      type: "done",
      runId: "run-interleave",
      threadId: base.id,
      exitCode: 0,
    });

    const assistant = state.threads[0]!.messages[1]!;
    expect(assistant.parts?.map((p) => p.kind)).toEqual(["work", "text", "work", "text"]);
    expect(assistant.parts?.[0]?.kind === "work" ? assistant.parts[0].toolCalls.map((t) => t.id) : []).toEqual([
      "tc-sched",
    ]);
    expect(assistant.parts?.[1]?.kind === "text" ? assistant.parts[1].text : "").toBe(
      "Scheduled 2 check-ins.",
    );
    expect(assistant.parts?.[2]?.kind === "work" ? assistant.parts[2].toolCalls.map((t) => t.id) : []).toEqual([
      "tc-git-1",
    ]);
    expect(assistant.parts?.[3]?.kind === "text" ? assistant.parts[3].text : "").toBe(
      "Check-in 1/2: clean.",
    );
  });

  it("preserves interleaved parts and stores errorMessage separately when a turn errors mid-stream", () => {
    const base = createThread("/Users/dev/autopilot", "antigravity");
    let state = {
      threads: appendOptimisticTurn([base], {
        threadId: base.id,
        runId: "run-err",
        prompt: "run long loop",
        modelLabel: "Autopilot",
      }),
      activeRunByThread: { [base.id]: "run-err" },
    };

    state = applyAgyStreamEvent(state, {
      type: "tool_call",
      runId: "run-err",
      threadId: base.id,
      toolCall: {
        id: "tc-1",
        name: "schedule",
        kind: "other",
        title: "Run schedule",
        status: "in_progress",
      },
    });
    state = applyAgyStreamEvent(state, {
      type: "delta",
      runId: "run-err",
      threadId: base.id,
      text: "**Window 1/4 — Done**",
    });
    state = applyAgyStreamEvent(state, {
      type: "error",
      runId: "run-err",
      threadId: base.id,
      message: "ACP agent process exited unexpectedly",
    });

    const assistant = state.threads[0]!.messages[1]!;
    expect(assistant.error).toBe(true);
    expect(assistant.errorMessage).toBe("ACP agent process exited unexpectedly");
    expect(assistant.text).toBe("**Window 1/4 — Done**");
    expect(assistant.parts?.map((p) => p.kind)).toEqual(["work", "text"]);
    expect(assistant.parts?.[0]?.kind === "work" ? assistant.parts[0].toolCalls[0]?.status : null).toBe(
      "failed",
    );
  });
});
