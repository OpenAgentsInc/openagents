import * as stylex from "@stylexjs/stylex";
import type { AcpThread, ProjectEntry } from "@openagentsinc/client-runtime";
import { basenameOfPath } from "@openagentsinc/client-runtime";
import type { AcpAgentDescriptor, WorkspaceGitInfo } from "@openagentsinc/app-contracts";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  buildPaletteCommands,
  formatRelativeTime,
  type HighlightRange,
  type PaletteCommandIcon,
  type PaletteCommandId,
  rankPaletteCommands,
  rankProjectsForPalette,
  rankThreadsForPalette,
  scoreSearchTerms,
} from "./commandPaletteLogic.ts";
import { noirSurfaces } from "./noirThemes.ts";

type PaletteSubview = "root" | "new-thread-in" | "switch-agent" | "switch-branch";

interface PaletteItem {
  readonly id: string;
  readonly group: string;
  readonly title: string;
  readonly titleRanges?: readonly HighlightRange[];
  readonly subtitle?: string;
  readonly snippet?: {
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly ranges: readonly HighlightRange[];
  };
  readonly shortcut?: readonly string[];
  readonly trailing?: string;
  readonly dotKind?: "running" | "ready" | "error" | "idle";
  readonly isSubmenu?: boolean;
  readonly isActiveBadge?: boolean;
  readonly icon: ReactNode;
  readonly run: () => void;
}

function SearchGlyph() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
      <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.5 10.5L13.75 13.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function BackGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path
        d="M9.75 3.75L5.5 8l4.25 4.25"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlusGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path d="M8 3.25v9.5M3.25 8h9.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function FolderGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path
        d="M2 4.25C2 3.56 2.56 3 3.25 3h2.8c.36 0 .7.16.93.44l.57.71c.23.28.57.45.93.45h4.27c.69 0 1.25.56 1.25 1.25v5.9c0 .69-.56 1.25-1.25 1.25h-9.5C2.56 13 2 12.44 2 11.75V4.25Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SidebarGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5.75 2.5v11" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function PlugGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function BotGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <rect x="2.5" y="4.5" width="11" height="8" rx="2.2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 2v2.5M6 8.5h.01M10 8.5h.01" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function BranchGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <circle cx="4.5" cy="3.75" r="1.5" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="4.5" cy="12.25" r="1.5" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="11.5" cy="6.25" r="1.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M4.5 5.25v5.5M4.5 9.5c0-1.6 1.5-2.5 5.5-3.25" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function ThreadGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path
        d="M3 4.25C3 3.56 3.56 3 4.25 3h7.5C12.44 3 13 3.56 13 4.25v5.5c0 .69-.56 1.25-1.25 1.25H6.5L3.75 13v-2H4.25C3.56 11 3 10.44 3 9.75v-5.5Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CopyGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function SunBriefGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="2.75" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.76 3.76l1.06 1.06M11.18 11.18l1.06 1.06M12.24 3.76l-1.06 1.06M4.82 11.18l-1.06 1.06"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SlidersGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="5.5" cy="4.5" r="1.4" fill="var(--bg-surface, #111)" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="10.5" cy="8" r="1.4" fill="var(--bg-surface, #111)" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="6.5" cy="11.5" r="1.4" fill="var(--bg-surface, #111)" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function MemoryGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path
        d="M8 2.5 13 5.25 8 8 3 5.25 8 2.5Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path
        d="M3 8.25 8 11l5-2.75M3 11l5 2.75L13 11"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PresenceGlyph() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 5v3.25l2.25 1.25" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function renderCommandIcon(icon: PaletteCommandIcon): ReactNode {
  switch (icon) {
    case "plus":
      return <PlusGlyph />;
    case "folder":
      return <FolderGlyph />;
    case "sidebar":
      return <SidebarGlyph />;
    case "bot":
      return <BotGlyph />;
    case "branch":
      return <BranchGlyph />;
    case "thread":
      return <ThreadGlyph />;
    case "plug":
      return <PlugGlyph />;
    case "copy":
      return <CopyGlyph />;
    case "autopilot-brief":
      return <SunBriefGlyph />;
    case "autopilot-settings":
      return <SlidersGlyph />;
    case "autopilot-memory":
      return <MemoryGlyph />;
    case "autopilot-presence":
      return <PresenceGlyph />;
  }
}

function ChevronRightGlyph() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
      <path
        d="M6 4.25L10 8l-4 3.75"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function HighlightedText({
  text,
  ranges,
}: {
  readonly text: string;
  readonly ranges?: readonly HighlightRange[];
}) {
  if (!ranges || ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i]!;
    if (r.start > cursor) {
      parts.push(<Fragment key={`t-${i}`}>{text.slice(cursor, r.start)}</Fragment>);
    }
    parts.push(
      <mark key={`m-${i}`} className="oa-cmd-mark">
        {text.slice(r.start, r.end)}
      </mark>,
    );
    cursor = r.end;
  }
  if (cursor < text.length) {
    parts.push(<Fragment key="t-end">{text.slice(cursor)}</Fragment>);
  }
  return <>{parts}</>;
}

/**
 * `⌘K` Command Palette & Search Overlay for OpenAgents Desktop.
 * Supports ranked search across actions, threads (including message content snippets),
 * projects, and interactive subviews (`New thread in…`, `Switch agent…`, `Switch branch…`).
 */
export function CommandPalette({
  open,
  threads,
  projects,
  activeThreadId,
  activeProjectCwd,
  activeAgentId,
  acpAgents,
  gitInfo,
  sidebarCollapsed,
  envLocked,
  onClose,
  onSelectThread,
  onNewThread,
  onAddProject,
  onToggleSidebar,
  onOpenConnectApps,
  onOpenImport,
  onSelectAgent,
  onSelectBranch,
  onCreateBranch,
  onCopyPath,
  onRunMorningBrief,
  onOpenAutopilotSettings,
  onOpenAutopilotMemory,
  onCheckAutopilotPresence,
}: {
  readonly open: boolean;
  readonly threads: readonly AcpThread[];
  readonly projects: readonly ProjectEntry[];
  readonly activeThreadId: string;
  readonly activeProjectCwd: string;
  readonly activeAgentId: string;
  readonly acpAgents: readonly AcpAgentDescriptor[];
  readonly gitInfo: WorkspaceGitInfo | null;
  readonly sidebarCollapsed: boolean;
  readonly envLocked: boolean;
  readonly onClose: () => void;
  readonly onSelectThread: (threadId: string) => void;
  readonly onNewThread: (projectCwd: string) => void;
  readonly onAddProject: () => void;
  readonly onToggleSidebar: () => void;
  readonly onOpenConnectApps: () => void;
  readonly onOpenImport: () => void;
  readonly onSelectAgent: (agentId: string) => void;
  readonly onSelectBranch: (branch: string) => void;
  readonly onCreateBranch?: ((branch: string) => void) | undefined;
  readonly onCopyPath: (path: string) => void;
  readonly onRunMorningBrief: () => void;
  readonly onOpenAutopilotSettings: () => void;
  readonly onOpenAutopilotMemory: () => void;
  readonly onCheckAutopilotPresence: () => void;
}) {
  const [query, setQuery] = useState("");
  const [subview, setSubview] = useState<PaletteSubview>("root");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSubview("root");
    setActiveIndex(0);
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(id);
  }, [open]);

  const enterSubview = (next: PaletteSubview) => {
    setSubview(next);
    setQuery("");
    setActiveIndex(0);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  const exitSubview = () => {
    setSubview("root");
    setQuery("");
    setActiveIndex(0);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  const items: readonly PaletteItem[] = useMemo(() => {
    if (!open) return [];
    const q = query.trim();

    if (subview === "new-thread-in") {
      return rankProjectsForPalette(projects, q, 20).map(({ project, nameRanges }) => ({
        id: `new-in:${project.cwd}`,
        group: "Select project",
        title: project.name,
        titleRanges: nameRanges,
        subtitle: project.cwd,
        icon: <FolderGlyph />,
        run: () => {
          onNewThread(project.cwd);
          onClose();
        },
      }));
    }

    if (subview === "switch-agent") {
      return acpAgents
        .filter((a) => !q || scoreSearchTerms([a.name, a.id, a.statusDetail], q) > 0)
        .map((agent) => ({
          id: `agent:${agent.id}`,
          group: "Agents",
          title: agent.name,
          subtitle: agent.version ? `v${agent.version}` : undefined,
          dotKind: agent.ready ? "ready" : agent.installed ? "idle" : "error",
          isActiveBadge: agent.id === activeAgentId,
          trailing: agent.id === activeAgentId ? "Active" : undefined,
          icon: <BotGlyph />,
          run: () => {
            if (!envLocked) {
              onSelectAgent(agent.id);
            } else {
              onNewThread(activeProjectCwd);
            }
            onClose();
          },
        }));
    }

    if (subview === "switch-branch") {
      const branches = gitInfo?.branches ?? [];
      const matched: PaletteItem[] = branches
        .filter((b) => !q || scoreSearchTerms([b], q) > 0)
        .map((branch) => ({
          id: `branch:${branch}`,
          group: "Git branches",
          title: branch,
          isActiveBadge: branch === gitInfo?.branch,
          trailing: branch === gitInfo?.branch ? "Current" : undefined,
          icon: <BranchGlyph />,
          run: () => {
            onSelectBranch(branch);
            onClose();
          },
        }));
      const trimmed = query.trim();
      const canCreate =
        Boolean(onCreateBranch) &&
        trimmed.length > 0 &&
        !trimmed.startsWith("-") &&
        !trimmed.startsWith("/") &&
        !trimmed.endsWith("/") &&
        !trimmed.endsWith(".") &&
        !trimmed.endsWith(".lock") &&
        !trimmed.includes("..") &&
        !trimmed.includes("//") &&
        !trimmed.includes("@{") &&
        /^[a-zA-Z0-9._/@-]+$/.test(trimmed) &&
        !branches.includes(trimmed);
      if (canCreate && onCreateBranch) {
        matched.push({
          id: `branch-create:${trimmed}`,
          group: "Git branches",
          title: `Create branch ${trimmed}`,
          trailing: "Enter",
          icon: <BranchGlyph />,
          run: () => {
            onCreateBranch(trimmed);
            onClose();
          },
        });
      }
      return matched;
    }

    // Root palette view: Registry Commands (Actions + Autopilot) + Ranked Threads + Projects
    const commandRunners: Record<PaletteCommandId, () => void> = {
      "act:new-thread": () => {
        onNewThread(activeProjectCwd);
        onClose();
      },
      "act:new-thread-in": () => enterSubview("new-thread-in"),
      "act:add-project": () => {
        onClose();
        onAddProject();
      },
      "act:toggle-sidebar": () => {
        onToggleSidebar();
        onClose();
      },
      "act:switch-agent": () => enterSubview("switch-agent"),
      "act:switch-branch": () => enterSubview("switch-branch"),
      "act:import-antigravity": () => {
        onClose();
        onOpenImport();
      },
      "act:connect-apps": () => {
        onClose();
        onOpenConnectApps();
      },
      "act:copy-cwd": () => {
        onCopyPath(activeProjectCwd);
        onClose();
      },
      "act:autopilot-run-brief": () => {
        onClose();
        onRunMorningBrief();
      },
      "act:autopilot-settings-routines": () => {
        onClose();
        onOpenAutopilotSettings();
      },
      "act:autopilot-memory-personas": () => {
        onClose();
        onOpenAutopilotMemory();
      },
      "act:autopilot-presence-quiet-hours": () => {
        onClose();
        onCheckAutopilotPresence();
      },
    };

    const registryCommands = buildPaletteCommands({
      activeProjectCwd,
      projectCount: projects.length,
      sidebarCollapsed,
      agentCount: acpAgents.length,
      activeAgentName: acpAgents.find((a) => a.id === activeAgentId)?.name,
      isGitRepo: Boolean(gitInfo?.isGitRepo),
      branchCount: gitInfo?.branches.length ?? 0,
      currentBranch: gitInfo?.branch ?? undefined,
    });

    const matchedActions: PaletteItem[] = rankPaletteCommands(registryCommands, q).map(
      ({ command, titleRanges }) => ({
        id: command.id,
        group: command.group,
        title: command.title,
        titleRanges,
        subtitle: command.subtitle,
        shortcut: command.shortcut,
        isSubmenu: command.isSubmenu,
        icon: renderCommandIcon(command.icon),
        run: commandRunners[command.id],
      }),
    );

    const matchedThreads: PaletteItem[] = rankThreadsForPalette(threads, q, 12).map(
      ({ thread, titleRanges, contentMatch }) => {
        const lastError = Boolean(thread.messages[thread.messages.length - 1]?.error);
        const dotKind: PaletteItem["dotKind"] = lastError
          ? "error"
          : thread.conversationId
            ? "ready"
            : "idle";
        return {
          id: `thread:${thread.id}`,
          group: q ? "Threads" : "Recent threads",
          title: thread.title,
          titleRanges,
          subtitle: thread.worktreePath
            ? `${basenameOfPath(thread.projectCwd)} · ${thread.baseBranch ?? "worktree"}`
            : basenameOfPath(thread.projectCwd),
          snippet: contentMatch
            ? {
                role: contentMatch.role,
                text: contentMatch.snippet,
                ranges: contentMatch.ranges,
              }
            : undefined,
          dotKind,
          isActiveBadge: thread.id === activeThreadId,
          trailing: formatRelativeTime(thread.updatedAt),
          icon: <ThreadGlyph />,
          run: () => {
            onSelectThread(thread.id);
            onClose();
          },
        };
      },
    );

    const matchedProjects: PaletteItem[] = rankProjectsForPalette(projects, q, 6).map(
      ({ project, nameRanges }) => ({
        id: `project:${project.cwd}`,
        group: "Projects",
        title: project.name,
        titleRanges: nameRanges,
        subtitle: project.cwd,
        trailing: "New chat",
        icon: <FolderGlyph />,
        run: () => {
          onNewThread(project.cwd);
          onClose();
        },
      }),
    );

    return q
      ? [...matchedThreads, ...matchedActions, ...matchedProjects]
      : [...matchedActions, ...matchedThreads, ...matchedProjects];
  }, [
    open,
    query,
    subview,
    projects,
    threads,
    activeThreadId,
    activeProjectCwd,
    activeAgentId,
    acpAgents,
    gitInfo,
    sidebarCollapsed,
    envLocked,
    onClose,
    onSelectThread,
    onNewThread,
    onAddProject,
    onToggleSidebar,
    onOpenConnectApps,
    onOpenImport,
    onSelectAgent,
    onSelectBranch,
    onCreateBranch,
    onCopyPath,
    onRunMorningBrief,
    onOpenAutopilotSettings,
    onOpenAutopilotMemory,
    onCheckAutopilotPresence,
  ]);

  useEffect(() => {
    setActiveIndex((prev) => (items.length === 0 ? 0 : Math.min(prev, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-cmd-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  if (!open) return null;

  const grouped: Array<{ readonly group: string; readonly entries: Array<{ readonly item: PaletteItem; readonly index: number }> }> = [];
  const groupIndexMap = new Map<string, number>();
  items.forEach((item, index) => {
    const existingIdx = groupIndexMap.get(item.group);
    if (existingIdx !== undefined) {
      grouped[existingIdx]!.entries.push({ item, index });
    } else {
      groupIndexMap.set(item.group, grouped.length);
      grouped.push({ group: item.group, entries: [{ item, index }] });
    }
  });

  const placeholder =
    subview === "new-thread-in"
      ? "Choose project for new chat…"
      : subview === "switch-agent"
        ? "Switch agent…"
        : subview === "switch-branch"
          ? "Switch git branch…"
          : "Search threads, projects, messages, or actions…";

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key.toLowerCase() === "n")) {
      e.preventDefault();
      if (items.length > 0) setActiveIndex((i) => (i + 1) % items.length);
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key.toLowerCase() === "p")) {
      e.preventDefault();
      if (items.length > 0) setActiveIndex((i) => (i - 1 + items.length) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = items[activeIndex];
      if (target) target.run();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (subview !== "root") {
        exitSubview();
      } else {
        onClose();
      }
    } else if (e.key === "Backspace" && query.length === 0 && subview !== "root") {
      e.preventDefault();
      exitSubview();
    }
  };

  const popupSx = stylex.props(noirSurfaces.raisedPopover);

  return (
    <div
      className="oa-cmd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="oa-cmd-viewport" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div
          className={`oa-cmd-popup ${popupSx.className ?? ""}`}
          style={popupSx.style}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {/* Search Input Header */}
          <div className="oa-cmd-input-row">
            {subview !== "root" ? (
              <button
                type="button"
                className="oa-cmd-back-btn"
                title="Back"
                aria-label="Back to root search"
                onClick={exitSubview}
              >
                <BackGlyph />
              </button>
            ) : (
              <span className="oa-cmd-search-icon">
                <SearchGlyph />
              </span>
            )}
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              className="oa-cmd-input"
              spellCheck={false}
              autoComplete="off"
            />
            {query.length > 0 && (
              <button
                type="button"
                className="oa-cmd-clear-btn"
                aria-label="Clear search"
                onClick={() => {
                  setQuery("");
                  setActiveIndex(0);
                  inputRef.current?.focus();
                }}
              >
                ×
              </button>
            )}
          </div>

          {/* Scrollable Grouped Results */}
          <div className="oa-cmd-panel" ref={listRef}>
            {items.length === 0 ? (
              <div className="oa-cmd-empty">No matching commands, projects, or threads.</div>
            ) : (
              <div className="oa-cmd-list" role="listbox">
                {grouped.map(({ group, entries }, gi) => (
                  <div key={group} className={gi === 0 ? "oa-cmd-group" : "oa-cmd-group oa-cmd-group-spaced"}>
                    <div className="oa-cmd-group-label">{group}</div>
                    {entries.map(({ item, index }) => {
                      const active = index === activeIndex;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-list-row="true"
                          data-cmd-index={index}
                          data-focused={active ? "true" : undefined}
                          data-active={active ? "true" : undefined}
                          className="oa-cmd-item"
                          onMouseEnter={() => setActiveIndex(index)}
                          onClick={() => item.run()}
                        >
                          <span className="oa-cmd-item-icon">
                            {item.dotKind ? (
                              <span className="status-dot" data-kind={item.dotKind} />
                            ) : (
                              item.icon
                            )}
                          </span>
                          <span className="oa-cmd-item-body">
                            <span className="oa-cmd-item-line1">
                              <span className="oa-cmd-item-title">
                                <HighlightedText text={item.title} ranges={item.titleRanges} />
                              </span>
                              {item.subtitle && (
                                <span className="oa-cmd-item-subtitle">{item.subtitle}</span>
                              )}
                            </span>
                            {item.snippet && (
                              <span className="oa-cmd-item-snippet">
                                <span className="oa-cmd-snippet-role">
                                  {item.snippet.role === "user" ? "You:" : "Assistant:"}
                                </span>{" "}
                                <HighlightedText
                                  text={item.snippet.text}
                                  ranges={item.snippet.ranges}
                                />
                              </span>
                            )}
                          </span>
                          <span className="oa-cmd-item-trailing">
                            {item.shortcut && (
                              <span className="oa-cmd-kbd-group">
                                {item.shortcut.map((k, ki) => (
                                  <kbd key={ki} className="oa-cmd-kbd">
                                    {k}
                                  </kbd>
                                ))}
                              </span>
                            )}
                            {item.trailing && (
                              <span
                                className={
                                  item.isActiveBadge
                                    ? "oa-cmd-badge oa-cmd-badge-active"
                                    : "oa-cmd-badge"
                                }
                              >
                                {item.trailing}
                              </span>
                            )}
                            {item.isSubmenu && (
                              <span className="oa-cmd-chevron">
                                <ChevronRightGlyph />
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Keyboard Hints Footer */}
          <div className="oa-cmd-footer">
            <div className="oa-cmd-footer-hints">
              <span className="oa-cmd-hint">
                <kbd className="oa-cmd-kbd">↑</kbd>
                <kbd className="oa-cmd-kbd">↓</kbd>
                <span>Navigate</span>
              </span>
              <span className="oa-cmd-hint">
                <kbd className="oa-cmd-kbd">↵</kbd>
                <span>{items[activeIndex]?.isSubmenu ? "Open" : "Select"}</span>
              </span>
              {subview !== "root" && (
                <span className="oa-cmd-hint">
                  <kbd className="oa-cmd-kbd">⌫</kbd>
                  <span>Back</span>
                </span>
              )}
              <span className="oa-cmd-hint">
                <kbd className="oa-cmd-kbd">Esc</kbd>
                <span>{subview !== "root" ? "Back" : "Close"}</span>
              </span>
            </div>
            <span className="oa-cmd-footer-meta mono">
              {items.length} {items.length === 1 ? "result" : "results"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
