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
  prepareSilentResumeTurn,
  reconcileInterruptedThreads,
  removeThreadFromList,
  replayActiveRunEvents,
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

  it("prepareSilentResumeTurn reopens interrupted assistant message in place without injecting a fake user message and preserves prior prose/work across delta + result + done", () => {
    const base = createThread("/Users/dev/autopilot", "antigravity");
    const preRestartMsg = {
      id: "a-pre",
      role: "assistant" as const,
      text: "Window 1 complete.",
      thought: "Inspecting workspace.",
      runId: "run-old",
      streaming: false,
      startedAt: 1_700_000_000_000,
      interrupted: true,
      interruptedReason: "Interrupted when OpenAgents restarted",
      interruptedLastStep: "Run schedule",
      toolCalls: [
        {
          id: "tc-old",
          name: "run_command",
          kind: "execute" as const,
          title: "git status",
          status: "failed" as const,
          outputPreview: "Interrupted when OpenAgents restarted",
        },
      ],
      parts: [
        {
          kind: "work" as const,
          id: "work-0",
          startedAt: 1_700_000_000_000,
          completedAt: 1_700_000_001_000,
          thought: "Inspecting workspace.",
          toolCalls: [
            {
              id: "tc-old",
              name: "run_command",
              kind: "execute" as const,
              title: "git status",
              status: "failed" as const,
              outputPreview: "Interrupted when OpenAgents restarted",
            },
          ],
        },
        {
          kind: "text" as const,
          id: "text-1",
          text: "Window 1 complete.",
        },
      ],
      planSteps: [{ title: "Step 1", status: "completed" as const }],
    };
    const thread = {
      ...base,
      conversationId: "conv-1",
      messages: [
        { id: "u-1", role: "user" as const, text: "Run overnight loop" },
        preRestartMsg,
      ],
    };

    const resumedThreads = prepareSilentResumeTurn([thread], {
      threadId: thread.id,
      runId: "run-resumed",
      modelLabel: "Autopilot",
    });

    // Zero new user messages injected!
    expect(resumedThreads[0]!.messages).toHaveLength(2);
    expect(resumedThreads[0]!.messages.filter((m) => m.role === "user")).toHaveLength(1);

    const reopened = resumedThreads[0]!.messages[1]!;
    expect(reopened.id).toBe("a-pre");
    expect(reopened.runId).toBe("run-resumed");
    expect(reopened.streaming).toBe(true);
    expect(reopened.interrupted).toBe(false);
    expect(reopened.interruptedAutoResumed).toBe(true);
    expect(reopened.activity).toBe("Resuming…");
    expect(reopened.text).toBe("Window 1 complete.");
    expect(reopened.startedAt).toBe(1_700_000_000_000);
    expect(reopened.planSteps).toEqual([{ title: "Step 1", status: "completed" }]);

    // Subsequent events append chronologically and `result` does NOT wipe pre-restart prose.
    let state = {
      threads: resumedThreads,
      activeRunByThread: { [thread.id]: "run-resumed" } as Readonly<Record<string, string>>,
    };
    state = applyAgyStreamEvent(state, {
      type: "init",
      runId: "run-resumed",
      threadId: thread.id,
      conversationId: "conv-1",
    });
    expect(state.threads[0]!.messages[1]!.activity).toBe("Thinking…");

    state = applyAgyStreamEvent(state, {
      type: "tool_call",
      runId: "run-resumed",
      threadId: thread.id,
      toolCall: {
        id: "tc-new",
        name: "run_command",
        kind: "execute",
        title: "pnpm test",
        status: "completed",
        outputPreview: "pass",
      },
    });
    state = applyAgyStreamEvent(state, {
      type: "delta",
      runId: "run-resumed",
      threadId: thread.id,
      text: "Window 2 complete.",
    });
    state = applyAgyStreamEvent(state, {
      type: "result",
      runId: "run-resumed",
      threadId: thread.id,
      conversationId: "conv-1",
      status: "end_turn",
      response: "Window 2 complete.",
      durationSeconds: 4.2,
    });
    state = applyAgyStreamEvent(state, {
      type: "done",
      runId: "run-resumed",
      threadId: thread.id,
      exitCode: 0,
    });

    const finalMsg = state.threads[0]!.messages[1]!;
    expect(finalMsg.streaming).toBe(false);
    expect(finalMsg.text).toBe("Window 1 complete.\n\nWindow 2 complete.");
    expect(finalMsg.toolCalls?.map((tc) => tc.id)).toEqual(["tc-old", "tc-new"]);
    expect(finalMsg.parts?.map((p) => p.kind)).toEqual(["work", "text", "work", "text"]);
    expect(finalMsg.parts?.[1]?.kind === "text" ? finalMsg.parts[1].text : "").toBe(
      "Window 1 complete.",
    );
    expect(finalMsg.parts?.[3]?.kind === "text" ? finalMsg.parts[3].text : "").toBe(
      "Window 2 complete.",
    );
    expect(state.activeRunByThread[thread.id]).toBeUndefined();

    // Also verify non-delta `result.response` appends without wiping pre-restart text on a legacy message without `parts`.
    const legacyThread = {
      ...base,
      id: "t-legacy",
      messages: [
        { id: "u-legacy", role: "user" as const, text: "continue" },
        {
          id: "a-legacy",
          role: "assistant" as const,
          text: "First half.",
          interrupted: true,
        },
      ],
    };
    const legacyResumed = prepareSilentResumeTurn([legacyThread], {
      threadId: "t-legacy",
      runId: "run-legacy-2",
    });
    const legacyAfterResult = applyAgyStreamEvent(
      { threads: legacyResumed, activeRunByThread: { "t-legacy": "run-legacy-2" } },
      {
        type: "result",
        runId: "run-legacy-2",
        threadId: "t-legacy",
        status: "end_turn",
        response: "Second half.",
      },
    );
    const legacyFinal = legacyAfterResult.threads[0]!.messages[1]!;
    expect(legacyFinal.text).toBe("First half.\n\nSecond half.");
    expect(legacyFinal.parts?.map((p) => (p.kind === "text" ? p.text : ""))).toEqual([
      "First half.",
      "Second half.",
    ]);
  });

  it("reconcileInterruptedThreads skips live main-process runs and replayActiveRunEvents catches up without duplicating persisted deltas", () => {
    const now = 1_700_000_000_000;
    const liveThread = {
      ...createThread("/Users/dev/app", "antigravity"),
      conversationId: "conv-live",
      updatedAt: now - 5_000,
      messages: [
        { id: "u-1", role: "user" as const, text: "run checks" },
        {
          id: "a-1",
          role: "assistant" as const,
          text: "Hello ",
          runId: "run-live-1",
          streaming: true,
          activity: "Thinking…",
          parts: [{ kind: "text" as const, id: "text-run-live-1-0-1", text: "Hello " }],
        },
      ],
    };
    const deadThread = {
      ...createThread("/Users/dev/other", "antigravity"),
      conversationId: "conv-dead",
      updatedAt: now - 10_000,
      messages: [
        { id: "u-2", role: "user" as const, text: "build" },
        { id: "a-2", role: "assistant" as const, text: "", runId: "run-dead", streaming: true },
      ],
    };

    // 1. Set form skips liveThread cleanly.
    const resSet = reconcileInterruptedThreads(
      [liveThread, deadThread],
      now,
      new Set([liveThread.id]),
    );
    expect(resSet.interruptedThreads.map((i) => i.threadId)).toEqual([deadThread.id]);
    expect(resSet.threads[0]!.messages[1]!.streaming).toBe(true);
    expect(resSet.threads[0]!.messages[1]!.interrupted).toBeUndefined();
    expect(resSet.threads[1]!.messages[1]!.interrupted).toBe(true);

    // 2. Map form + replayActiveRunEvents rebinds activeRunByThread and skips already-persisted deltas.
    const liveSnapshot = {
      runId: "run-live-1",
      threadId: liveThread.id,
      conversationId: "conv-live",
      agentId: "antigravity",
      startedAt: now - 5_000,
      bufferedEvents: [
        {
          type: "init" as const,
          runId: "run-live-1",
          threadId: liveThread.id,
          conversationId: "conv-live",
        },
        { type: "delta" as const, runId: "run-live-1", threadId: liveThread.id, text: "Hel" },
        { type: "delta" as const, runId: "run-live-1", threadId: liveThread.id, text: "lo " },
        { type: "delta" as const, runId: "run-live-1", threadId: liveThread.id, text: "world!" },
      ],
    };
    const resMap = reconcileInterruptedThreads(
      [liveThread, deadThread],
      now,
      new Map([[liveThread.id, liveSnapshot]]),
    );
    const reattached = replayActiveRunEvents(
      { threads: resMap.threads, activeRunByThread: {} },
      [liveSnapshot],
    );

    expect(reattached.activeRunByThread[liveThread.id]).toBe("run-live-1");
    expect(reattached.threads[0]!.messages[1]!.streaming).toBe(true);
    expect(reattached.threads[0]!.messages[1]!.text).toBe("Hello world!");
  });

  it("reconcileInterruptedThreads self-heals stuck legacy synthetic restart user/assistant pairs and flags preceding assistant message for silent resume", () => {
    const now = 1_700_000_000_000;
    const stuckThread = {
      ...createThread("/Users/dev/app", "antigravity"),
      conversationId: "conv-stuck",
      updatedAt: now - 60_000,
      messages: [
        { id: "u-real", role: "user" as const, text: "Ship the release" },
        {
          id: "a-real",
          role: "assistant" as const,
          text: "Ran unit tests, starting build.",
          streaming: false,
          interrupted: false,
          interruptedAutoResumed: true,
        },
        {
          id: "u-fake-1",
          role: "user" as const,
          text: buildResumeInterruptedPrompt("pnpm run build"),
        },
        {
          id: "a-fake-1",
          role: "assistant" as const,
          text: "",
          streaming: true,
          activity: "Starting turn…",
        },
      ],
    };

    const res = reconcileInterruptedThreads([stuckThread], now);
    expect(res.interruptedThreads).toHaveLength(1);
    expect(res.interruptedThreads[0]).toMatchObject({
      threadId: stuckThread.id,
      conversationId: "conv-stuck",
      lastStep: "pnpm run build",
      shouldAutoResume: true,
    });

    const healedMessages = res.threads[0]!.messages;
    expect(healedMessages).toHaveLength(2);
    expect(healedMessages[0]!.id).toBe("u-real");
    expect(healedMessages[1]!).toMatchObject({
      id: "a-real",
      text: "Ran unit tests, starting build.",
      interrupted: true,
      interruptedAutoResumed: false,
      interruptedLastStep: "pnpm run build",
    });

    // Also heals settled (`streaming: false`) synthetic restart pairs left behind after cancellation.
    const settledStuckThread = {
      ...stuckThread,
      id: "t-settled-stuck",
      messages: [
        stuckThread.messages[0]!,
        stuckThread.messages[1]!,
        stuckThread.messages[2]!,
        {
          id: "a-fake-settled",
          role: "assistant" as const,
          text: "",
          streaming: false,
        },
      ],
    };
    const settledRes = reconcileInterruptedThreads([settledStuckThread], now);
    expect(settledRes.interruptedThreads).toHaveLength(1);
    expect(settledRes.threads[0]!.messages).toHaveLength(2);
    expect(settledRes.threads[0]!.messages[1]!.interrupted).toBe(true);
  });

  it("ingests external/headless routine deltas into autopilot-main and locks Autopilot title against ACP renames", () => {
    const initial = {
      threads: [
        {
          id: "autopilot-main",
          title: "Autopilot",
          agentId: "maple",
          projectCwd: "/tmp/autopilot",
          worktreePath: null,
          envMode: "local" as const,
          baseBranch: null,
          model: "deepseek-v4-1-flash-1214",
          effort: "medium" as const,
          updatedAt: 1000,
          messages: [],
        },
      ],
      activeRunByThread: {},
    };

    const afterTitle = applyAgyStreamEvent(initial, {
      type: "title",
      runId: "rtn_ext_1",
      threadId: "autopilot-main",
      title: "Autopilot Chief of Staff Setup",
    });
    expect(afterTitle.threads[0]?.title).toBe("Autopilot");

    const afterDelta1 = applyAgyStreamEvent(afterTitle, {
      type: "delta",
      runId: "rtn_ext_1",
      threadId: "autopilot-main",
      text: "Morning brief: ",
    });
    const afterDelta2 = applyAgyStreamEvent(afterDelta1, {
      type: "delta",
      runId: "rtn_ext_1",
      threadId: "autopilot-main",
      text: "all checks green.",
    });
    const afterDone = applyAgyStreamEvent(afterDelta2, {
      type: "done",
      runId: "rtn_ext_1",
      threadId: "autopilot-main",
      exitCode: 0,
      cancelled: false,
    });

    expect(afterDone.threads[0]?.messages).toHaveLength(1);
    expect(afterDone.threads[0]?.messages[0]).toMatchObject({
      role: "assistant",
      runId: "rtn_ext_1",
      text: "Morning brief: all checks green.",
      streaming: false,
    });
  });
});
