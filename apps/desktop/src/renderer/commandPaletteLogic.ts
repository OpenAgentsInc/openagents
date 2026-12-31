import type { AcpThread, ProjectEntry } from "@openagentsinc/client-runtime";
import { basenameOfPath } from "@openagentsinc/client-runtime";

export interface HighlightRange {
  readonly start: number;
  readonly end: number;
}

export interface ThreadMessageSnippet {
  readonly role: "user" | "assistant";
  readonly snippet: string;
  readonly ranges: readonly HighlightRange[];
}

export interface RankedThreadMatch {
  readonly thread: AcpThread;
  readonly score: number;
  readonly titleRanges: readonly HighlightRange[];
  readonly contentMatch: ThreadMessageSnippet | null;
}

export interface RankedProjectMatch {
  readonly project: ProjectEntry;
  readonly score: number;
  readonly nameRanges: readonly HighlightRange[];
}

export type PaletteCommandId =
  | "act:new-thread"
  | "act:new-thread-in"
  | "act:add-project"
  | "act:toggle-sidebar"
  | "act:switch-agent"
  | "act:switch-branch"
  | "act:import-antigravity"
  | "act:connect-apps"
  | "act:copy-cwd"
  | "act:autopilot-run-brief"
  | "act:autopilot-settings-routines"
  | "act:autopilot-memory-personas"
  | "act:autopilot-presence-quiet-hours";

export type PaletteCommandGroup = "Actions" | "Autopilot";

export type PaletteCommandIcon =
  | "plus"
  | "folder"
  | "sidebar"
  | "bot"
  | "branch"
  | "thread"
  | "plug"
  | "copy"
  | "autopilot-brief"
  | "autopilot-settings"
  | "autopilot-memory"
  | "autopilot-presence";

export interface PaletteCommandContext {
  readonly activeProjectCwd: string;
  readonly projectCount: number;
  readonly sidebarCollapsed: boolean;
  readonly agentCount: number;
  readonly activeAgentName?: string;
  readonly isGitRepo: boolean;
  readonly branchCount: number;
  readonly currentBranch?: string;
}

export interface PaletteCommandDescriptor {
  readonly id: PaletteCommandId;
  readonly group: PaletteCommandGroup;
  readonly title: string;
  readonly subtitle?: string;
  readonly shortcut?: readonly string[];
  readonly isSubmenu?: boolean;
  readonly icon: PaletteCommandIcon;
  readonly terms: readonly string[];
}

export interface RankedCommandMatch {
  readonly command: PaletteCommandDescriptor;
  readonly score: number;
  readonly titleRanges: readonly HighlightRange[];
}

export function foldText(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function findHighlightRanges(text: string, query: string): readonly HighlightRange[] {
  const tokens = foldText(query)
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0 || !text) return [];

  const lower = text.toLowerCase();
  const raw: HighlightRange[] = [];
  for (const tok of tokens) {
    let idx = lower.indexOf(tok);
    while (idx >= 0) {
      raw.push({ start: idx, end: idx + tok.length });
      idx = lower.indexOf(tok, idx + tok.length);
    }
  }
  if (raw.length === 0) return [];

  raw.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: HighlightRange[] = [raw[0]!];
  for (let i = 1; i < raw.length; i++) {
    const cur = raw[i]!;
    const prev = merged[merged.length - 1]!;
    if (cur.start <= prev.end) {
      merged[merged.length - 1] = { start: prev.start, end: Math.max(prev.end, cur.end) };
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

/**
 * Scores a candidate field against a tokenized query (higher is better, 0 = no match).
 */
export function scoreFieldMatch(field: string, query: string): number {
  const q = foldText(query).trim();
  if (!q) return 1;
  const f = foldText(field);
  if (!f) return 0;

  if (f === q) return 120;
  if (f.startsWith(q)) return 95;

  const fullIdx = f.indexOf(q);
  if (fullIdx >= 0) {
    const wordBoundary = fullIdx === 0 || /[\s/._:-]/.test(f[fullIdx - 1]!);
    return wordBoundary ? 82 : 65;
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return 0;

  let total = 0;
  for (const tok of tokens) {
    const idx = f.indexOf(tok);
    if (idx < 0) return 0;
    const wordBoundary = idx === 0 || /[\s/._:-]/.test(f[idx - 1]!);
    total += wordBoundary ? 24 : 16;
  }
  return Math.min(78, total);
}

export function scoreSearchTerms(terms: readonly string[], query: string): number {
  const q = foldText(query).trim();
  if (!q) return 1;
  let best = 0;
  for (const term of terms) {
    const s = scoreFieldMatch(term, q);
    if (s > best) best = s;
  }
  if (best > 0) return best;

  // Multi-word queries can span across multiple terms (e.g. "new worktree").
  const combined = terms.join(" ");
  return scoreFieldMatch(combined, q);
}

export function extractThreadMessageSnippet(
  thread: AcpThread,
  query: string,
): ThreadMessageSnippet | null {
  const q = foldText(query).trim();
  if (!q) return null;
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const msg = thread.messages[i]!;
    if (!msg.text) continue;
    const clean = msg.text.replace(/\s+/g, " ").trim();
    const lower = foldText(clean);
    const allPresent = tokens.every((tok) => lower.includes(tok));
    if (!allPresent) continue;

    const firstIdx = Math.max(0, lower.indexOf(tokens[0]!));
    const windowStart = Math.max(0, firstIdx - 28);
    const windowEnd = Math.min(clean.length, firstIdx + 92);
    const prefix = windowStart > 0 ? "…" : "";
    const suffix = windowEnd < clean.length ? "…" : "";
    const snippet = `${prefix}${clean.slice(windowStart, windowEnd)}${suffix}`;
    return {
      role: msg.role,
      snippet,
      ranges: findHighlightRanges(snippet, query),
    };
  }
  return null;
}

export function rankThreadsForPalette(
  threads: readonly AcpThread[],
  query: string,
  limit = 12,
): readonly RankedThreadMatch[] {
  const sortedByRecency = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
  const trimmed = query.trim();

  if (!trimmed) {
    return sortedByRecency.slice(0, limit).map((thread) => ({
      thread,
      score: 1,
      titleRanges: [],
      contentMatch: null,
    }));
  }

  const matches: RankedThreadMatch[] = [];
  for (const thread of sortedByRecency) {
    const projectName = basenameOfPath(thread.projectCwd);
    const titleScore = scoreFieldMatch(thread.title, trimmed) * 1.4;
    const metaScore = scoreSearchTerms(
      [projectName, thread.projectCwd, thread.baseBranch ?? "", thread.agentId],
      trimmed,
    );
    const contentMatch = extractThreadMessageSnippet(thread, trimmed);
    const contentScore = contentMatch ? 42 : 0;

    const best = Math.max(titleScore, metaScore, contentScore);
    if (best > 0) {
      matches.push({
        thread,
        score: best,
        titleRanges: findHighlightRanges(thread.title, trimmed),
        contentMatch,
      });
    }
  }

  matches.sort((a, b) => b.score - a.score || b.thread.updatedAt - a.thread.updatedAt);
  return matches.slice(0, limit);
}

export function rankProjectsForPalette(
  projects: readonly ProjectEntry[],
  query: string,
  limit = 8,
): readonly RankedProjectMatch[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return projects.slice(0, limit).map((project) => ({
      project,
      score: 1,
      nameRanges: [],
    }));
  }

  const matches: RankedProjectMatch[] = [];
  for (const project of projects) {
    const score = Math.max(
      scoreFieldMatch(project.name, trimmed) * 1.25,
      scoreFieldMatch(project.cwd, trimmed),
    );
    if (score > 0) {
      matches.push({
        project,
        score,
        nameRanges: findHighlightRanges(project.name, trimmed),
      });
    }
  }
  matches.sort((a, b) => b.score - a.score);
  return matches.slice(0, limit);
}

export function buildPaletteCommands(
  ctx: PaletteCommandContext,
): readonly PaletteCommandDescriptor[] {
  const commands: PaletteCommandDescriptor[] = [
    {
      id: "act:new-thread",
      group: "Actions",
      title: "New chat",
      subtitle: ctx.activeProjectCwd ? `in ${basenameOfPath(ctx.activeProjectCwd)}` : undefined,
      shortcut: ["⌘", "N"],
      icon: "plus",
      terms: ["new chat", "new thread", "start conversation", "create"],
    },
    ...(ctx.projectCount > 1
      ? [
          {
            id: "act:new-thread-in" as const,
            group: "Actions" as const,
            title: "New chat in project…",
            isSubmenu: true,
            icon: "folder" as const,
            terms: ["new chat in", "new thread in", "project", "folder", "workspace"],
          },
        ]
      : []),
    {
      id: "act:add-project",
      group: "Actions",
      title: "Add project folder…",
      icon: "folder",
      terms: ["add project", "open folder", "browse directory", "workspace"],
    },
    {
      id: "act:toggle-sidebar",
      group: "Actions",
      title: ctx.sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar",
      shortcut: ["⌘", "\\"],
      icon: "sidebar",
      terms: ["toggle sidebar", "collapse sidebar", "expand sidebar", "hide", "show"],
    },
    ...(ctx.agentCount > 0
      ? [
          {
            id: "act:switch-agent" as const,
            group: "Actions" as const,
            title: "Switch agent…",
            subtitle: ctx.activeAgentName,
            isSubmenu: true,
            icon: "bot" as const,
            terms: [
              "switch agent",
              "antigravity",
              "psionic",
              "opencode",
              "droid",
              "claude",
              "codex",
              "maple",
              "acp",
              "provider",
            ],
          },
        ]
      : []),
    ...(ctx.isGitRepo && ctx.branchCount > 0
      ? [
          {
            id: "act:switch-branch" as const,
            group: "Actions" as const,
            title: "Switch git branch…",
            subtitle: ctx.currentBranch,
            isSubmenu: true,
            icon: "branch" as const,
            terms: ["switch branch", "git checkout", "branch", "worktree"],
          },
        ]
      : []),
    {
      id: "act:import-antigravity",
      group: "Actions",
      title: "Import from Antigravity…",
      icon: "thread",
      terms: ["import", "antigravity", "agy", "conversations", "history", "chats", "transcript"],
    },
    {
      id: "act:connect-apps",
      group: "Actions",
      title: "Connect apps & pair mobile…",
      icon: "plug",
      terms: ["pair mobile", "qr", "ed25519", "bridge", "connect apps", "plugins", "connectors"],
    },
    ...(ctx.activeProjectCwd
      ? [
          {
            id: "act:copy-cwd" as const,
            group: "Actions" as const,
            title: "Copy working directory",
            subtitle: ctx.activeProjectCwd,
            icon: "copy" as const,
            terms: ["copy path", "copy cwd", "working directory", "folder"],
          },
        ]
      : []),
    {
      id: "act:autopilot-run-brief",
      group: "Autopilot",
      title: "Autopilot: Run Morning Brief now",
      subtitle: "Dispatch daily summary now",
      icon: "autopilot-brief",
      terms: ["autopilot", "morning brief", "run brief", "daily summary", "briefing", "dispatch"],
    },
    {
      id: "act:autopilot-settings-routines",
      group: "Autopilot",
      title: "Autopilot: Open Settings & Routines",
      subtitle: "Schedules, channels & instructions",
      icon: "autopilot-settings",
      terms: ["autopilot", "settings", "routines", "schedule", "cron", "channels"],
    },
    {
      id: "act:autopilot-memory-personas",
      group: "Autopilot",
      title: "Autopilot: Open Memory & Personas",
      subtitle: "Assistant profiles & saved memory",
      icon: "autopilot-memory",
      terms: ["autopilot", "memory", "personas", "assistant", "profile", "facts", "long-lived"],
    },
    {
      id: "act:autopilot-presence-quiet-hours",
      group: "Autopilot",
      title: "Autopilot: Check Presence & Quiet Hours",
      subtitle: "Refresh presence & notification rules",
      icon: "autopilot-presence",
      terms: [
        "autopilot",
        "presence",
        "quiet hours",
        "dnd",
        "do not disturb",
        "screen share",
        "status",
      ],
    },
  ];
  return commands;
}

export function rankPaletteCommands(
  commands: readonly PaletteCommandDescriptor[],
  query: string,
): readonly RankedCommandMatch[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return commands.map((command) => ({
      command,
      score: 1,
      titleRanges: [],
    }));
  }

  const scored: Array<RankedCommandMatch & { readonly order: number }> = [];
  commands.forEach((command, order) => {
    const titleScore = scoreFieldMatch(command.title, trimmed) * 1.3;
    const termScore = scoreSearchTerms(
      [command.title, command.subtitle ?? "", command.group, ...command.terms],
      trimmed,
    );
    const score = Math.max(titleScore, termScore);
    if (score > 0) {
      scored.push({
        command,
        score,
        titleRanges: findHighlightRanges(command.title, trimmed),
        order,
      });
    }
  });

  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map(({ command, score, titleRanges }) => ({
    command,
    score,
    titleRanges,
  }));
}

export function formatRelativeTime(timestampMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 45) return "now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  const diffMo = Math.floor(diffDay / 30);
  return `${diffMo}mo`;
}
