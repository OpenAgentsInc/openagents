import { createProject, createThread } from "@openagentsinc/client-runtime";
import { describe, expect, it } from "vitest";
import {
  buildPaletteCommands,
  extractThreadMessageSnippet,
  findHighlightRanges,
  formatRelativeTime,
  type PaletteCommandContext,
  type PaletteCommandDescriptor,
  rankPaletteCommands,
  rankProjectsForPalette,
  rankThreadsForPalette,
  scoreFieldMatch,
  scoreSearchTerms,
} from "./commandPaletteLogic.ts";

const DEFAULT_CMD_CONTEXT: PaletteCommandContext = {
  activeProjectCwd: "/Users/dev/app",
  projectCount: 2,
  sidebarCollapsed: false,
  agentCount: 2,
  activeAgentName: "Antigravity",
  isGitRepo: true,
  branchCount: 3,
  currentBranch: "main",
};

describe("commandPaletteLogic", () => {
  it("ranks threads by title, project path, and message body content with snippets", () => {
    const t1 = {
      ...createThread("/Users/dev/openagents", "antigravity"),
      title: "Fix sidebar drag region",
      updatedAt: 2000,
      messages: [
        { id: "m1", role: "user" as const, text: "The collapsed sidebar click is blocked" },
        { id: "m2", role: "assistant" as const, text: "Split the webkit-app-region header." },
      ],
    };
    const t2 = {
      ...createThread("/Users/dev/re", "opencode"),
      title: "Audit mobile pairing",
      updatedAt: 3000,
      messages: [
        { id: "m3", role: "user" as const, text: "Check Ed25519 host proof verification" },
      ],
    };

    const byTitle = rankThreadsForPalette([t1, t2], "sidebar");
    expect(byTitle).toHaveLength(1);
    expect(byTitle[0]!.thread.id).toBe(t1.id);
    expect(byTitle[0]!.titleRanges).toEqual([{ start: 4, end: 11 }]);

    const byBody = rankThreadsForPalette([t1, t2], "Ed25519");
    expect(byBody).toHaveLength(1);
    expect(byBody[0]!.thread.id).toBe(t2.id);
    expect(byBody[0]!.contentMatch?.snippet).toContain("Ed25519");
    expect(extractThreadMessageSnippet(t1, "webkit-app-region")?.role).toBe("assistant");
  });

  it("ranks projects, merges highlight ranges, and scores multi-word action terms", () => {
    const projects = [createProject("/Users/dev/app"), createProject("/Users/dev/re")];
    const matched = rankProjectsForPalette(projects, "app");
    expect(matched.map((m) => m.project.name)).toEqual(["app"]);

    expect(findHighlightRanges("New thread in workspace", "new work")).toEqual([
      { start: 0, end: 3 },
      { start: 14, end: 18 },
    ]);
    expect(scoreSearchTerms(["Host Bridge & Pair Mobile", "ed25519 host proof"], "pair mobile")).toBeGreaterThan(0);
    expect(formatRelativeTime(10_000, 10_000 + 3 * 60_000)).toBe("3m");
  });

  it("includes all Autopilot quick actions in the command registry alongside core actions", () => {
    const commands = buildPaletteCommands(DEFAULT_CMD_CONTEXT);
    const autopilotCommands = commands.filter((c) => c.group === "Autopilot");

    expect(autopilotCommands.map((c) => c.title)).toEqual([
      "Autopilot: Run Morning Brief now",
      "Autopilot: Open Settings & Routines",
      "Autopilot: Open Memory & Personas",
      "Autopilot: Check Presence & Quiet Hours",
    ]);
    expect(autopilotCommands.map((c) => c.id)).toEqual([
      "act:autopilot-run-brief",
      "act:autopilot-settings-routines",
      "act:autopilot-memory-personas",
      "act:autopilot-presence-quiet-hours",
    ]);
  });

  it("omits conditional core actions when context does not apply while preserving Autopilot actions", () => {
    const minimal = buildPaletteCommands({
      activeProjectCwd: "",
      projectCount: 1,
      sidebarCollapsed: true,
      agentCount: 0,
      isGitRepo: false,
      branchCount: 0,
    });
    const ids = minimal.map((c) => c.id);

    expect(ids).not.toContain("act:new-thread-in");
    expect(ids).not.toContain("act:switch-agent");
    expect(ids).not.toContain("act:switch-branch");
    expect(ids).not.toContain("act:copy-cwd");
    expect(minimal.find((c) => c.id === "act:toggle-sidebar")?.title).toBe("Expand sidebar");
    expect(minimal.filter((c) => c.group === "Autopilot")).toHaveLength(4);
  });

  it("preserves exact registry ordering and neutral scores on empty or whitespace queries", () => {
    const commands = buildPaletteCommands(DEFAULT_CMD_CONTEXT);
    const empty = rankPaletteCommands(commands, "");
    const whitespace = rankPaletteCommands(commands, "   ");

    expect(empty.map((m) => m.command.id)).toEqual(commands.map((c) => c.id));
    expect(whitespace.map((m) => m.command.id)).toEqual(commands.map((c) => c.id));
    expect(empty.every((m) => m.score === 1 && m.titleRanges.length === 0)).toBe(true);
    expect(empty[0]!.command.id).toBe("act:new-thread");
    expect(empty[empty.length - 1]!.command.id).toBe("act:autopilot-presence-quiet-hours");
  });

  it("ranks exact prefix > word boundary match > mid-word substring match", () => {
    expect(scoreFieldMatch("Brief summary", "brief")).toBeGreaterThan(
      scoreFieldMatch("Autopilot: Run Morning Brief now", "brief"),
    );
    expect(scoreFieldMatch("Autopilot: Run Morning Brief now", "brief")).toBeGreaterThan(
      scoreFieldMatch("Debrief notes", "brief"),
    );

    const synthetic: readonly PaletteCommandDescriptor[] = [
      {
        id: "act:copy-cwd",
        group: "Actions",
        title: "Debrief notes",
        icon: "copy",
        terms: [],
      },
      {
        id: "act:autopilot-run-brief",
        group: "Autopilot",
        title: "Autopilot: Run Morning Brief now",
        icon: "autopilot-brief",
        terms: [],
      },
      {
        id: "act:new-thread",
        group: "Actions",
        title: "Brief summary",
        icon: "plus",
        terms: [],
      },
    ];

    const ranked = rankPaletteCommands(synthetic, "brief");
    expect(ranked.map((r) => r.command.title)).toEqual([
      "Brief summary",
      "Autopilot: Run Morning Brief now",
      "Debrief notes",
    ]);
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
    expect(ranked[1]!.score).toBeGreaterThan(ranked[2]!.score);
  });

  it("matches commands case-insensitively across titles and search terms with highlight ranges", () => {
    const commands = buildPaletteCommands(DEFAULT_CMD_CONTEXT);

    const briefMatches = rankPaletteCommands(commands, "MORNING BRIEF");
    expect(briefMatches[0]?.command.id).toBe("act:autopilot-run-brief");
    expect(briefMatches[0]?.titleRanges).toEqual([
      { start: 15, end: 22 },
      { start: 23, end: 28 },
    ]);

    const quietMatches = rankPaletteCommands(commands, "QuIeT hOuRs");
    expect(quietMatches).toHaveLength(1);
    expect(quietMatches[0]?.command.id).toBe("act:autopilot-presence-quiet-hours");

    const personaMatches = rankPaletteCommands(commands, "PERSONAS");
    expect(personaMatches).toHaveLength(1);
    expect(personaMatches[0]?.command.id).toBe("act:autopilot-memory-personas");

    const cronMatches = rankPaletteCommands(commands, "CRON");
    expect(cronMatches).toHaveLength(1);
    expect(cronMatches[0]?.command.id).toBe("act:autopilot-settings-routines");

    const autopilotAll = rankPaletteCommands(commands, "AUTOPILOT");
    expect(autopilotAll.slice(0, 4).map((m) => m.command.id)).toEqual([
      "act:autopilot-run-brief",
      "act:autopilot-settings-routines",
      "act:autopilot-memory-personas",
      "act:autopilot-presence-quiet-hours",
    ]);
  });
});
