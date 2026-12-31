import * as stylex from "@stylexjs/stylex";
import type {
  ProjectEntry,
  SidebarCustomizePrefs,
  SidebarGroupBy,
  SidebarSortBy,
  SidebarThreadSummary,
} from "@openagentsinc/client-runtime";
import type {
  CloudAgentSummary,
  DesktopAuthSession,
  DesktopDevMainStatus,
  DesktopRuntimeInfo,
} from "@openagentsinc/app-contracts";
import { THEME } from "@openagentsinc/design-tokens";
import { Switch, useCrampedRow } from "@openagentsinc/ui-kit/dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { noirSurfaces } from "./noirThemes.ts";

export type SidebarThreadItem = SidebarThreadSummary;

const DEFAULT_VISIBLE_PER_PROJECT = 5;

const devUpdateStyles = stylex.create({
  card: {
    flexShrink: 0,
    marginTop: 6,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 8,
    paddingRight: 8,
    borderRadius: 9,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--oa-card-edge)",
    backgroundColor: "rgba(255, 255, 255, 0.03)",
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  cardError: {
    borderColor: "rgba(232, 114, 114, 0.35)",
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
  },
  meta: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    minWidth: 0,
    flex: 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    flexShrink: 0,
    backgroundColor: "var(--oa-sb-warn)",
    boxShadow: "0 0 6px rgba(232, 192, 114, 0.4)",
  },
  dotBusy: {
    backgroundColor: "var(--oa-sb-accent)",
    boxShadow: "0 0 6px rgba(237, 237, 237, 0.45)",
  },
  dotError: {
    backgroundColor: "var(--oa-sb-err)",
    boxShadow: "none",
  },
  label: {
    fontSize: 12,
    fontWeight: 500,
    color: "var(--oa-sb-ink)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  reloadBtn: {
    flexShrink: 0,
    height: 24,
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: 9,
    paddingRight: 9,
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: "var(--oa-card-edge-strong)",
      ":hover": "rgba(237, 237, 237, 0.35)",
    },
    backgroundColor: {
      default: "var(--oa-onyx-raised)",
      ":hover": "rgba(255, 255, 255, 0.14)",
    },
    color: "var(--oa-sb-ink)",
    fontSize: 12,
    fontWeight: 500,
    cursor: "var(--oa-cursor-control, default)",
  },
  reloadBtnDisabled: {
    opacity: 0.45,
    cursor: "default",
  },
  errorText: {
    fontSize: 11,
    lineHeight: "15px",
    color: "var(--oa-sb-err)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
});

function formatRelativeTime(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return "now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo`;
  return `${Math.floor(months / 12)}y`;
}

function formatHoverTimestamp(timestampMs: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(timestampMs));
  } catch {
    return formatRelativeTime(timestampMs);
  }
}

function basenameOfPath(fullPath: string): string {
  const cleaned = fullPath.replace(/\/+$/, "");
  if (!cleaned) return "Workspace";
  const parts = cleaned.split("/");
  return parts[parts.length - 1] || cleaned;
}

function SidebarToggleIcon() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5.75 2.5v11" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function ArrowLeftIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
      <path
        d="M9.75 3.75L5.5 8l4.25 4.25M5.75 8h6.75"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ArrowRightIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
      <path
        d="M6.25 3.75L10.5 8l-4.25 4.25M10.25 8H3.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
      <circle cx="7" cy="7" r="4.3" stroke="currentColor" strokeWidth="1.35" />
      <path d="M10.4 10.4L13.5 13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
      <path
        d="M8 3.25v9.5M3.25 8h9.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SlidersIcon() {
  return (
    <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none">
      <path
        d="M2.5 4.5h7m3 0h1M2.5 8h3m3 0h5M2.5 11.5h6m3 0h2"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <circle cx="11" cy="4.5" r="1.4" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="7" cy="8" r="1.4" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="10" cy="11.5" r="1.4" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

function FolderPlusIcon() {
  return (
    <svg aria-hidden="true" width="13.5" height="13.5" viewBox="0 0 16 16" fill="none">
      <path
        d="M2 4.25C2 3.56 2.56 3 3.25 3h2.8c.36 0 .7.16.93.44l.57.71c.23.28.57.45.93.45h4.27c.69 0 1.25.56 1.25 1.25v5.9c0 .69-.56 1.25-1.25 1.25h-9.5C2.56 13 2 12.44 2 11.75V4.25Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M8 6.75v3.5M6.25 8.5h3.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function FolderSmallIcon() {
  return (
    <svg aria-hidden="true" width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0, opacity: 0.72 }}>
      <path
        d="M2 4.25C2 3.56 2.56 3 3.25 3h2.8c.36 0 .7.16.93.44l.57.71c.23.28.57.45.93.45h4.27c.69 0 1.25.56 1.25 1.25v5.9c0 .69-.56 1.25-1.25 1.25h-9.5C2.56 13 2 12.44 2 11.75V4.25Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ClockSmallIcon() {
  return (
    <svg aria-hidden="true" width="12.5" height="12.5" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0, opacity: 0.72 }}>
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 5v3.25l2.2 1.3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ArchiveSmallIcon() {
  return (
    <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none">
      <rect x="2.25" y="3" width="11.5" height="2.6" rx="0.9" stroke="currentColor" strokeWidth="1.25" />
      <path
        d="M3.25 5.6v6.15c0 .69.56 1.25 1.25 1.25h7c.69 0 1.25-.56 1.25-1.25V5.6M6.5 8.5h3"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

function AppsIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function AutopilotIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 2.5V4.2M13.5 8H11.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function SettingsGearIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ToggleSwitch({
  checked,
  label,
  onToggle,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly onToggle: () => void;
}) {
  return (
    <Switch
      size="small"
      checked={checked}
      ariaLabel={label}
      onCheckedChange={() => onToggle()}
    />
  );
}

interface HoverCardState {
  readonly thread: SidebarThreadItem;
  readonly top: number;
  readonly left: number;
}

function SidebarThreadRow({
  thread,
  index,
  indented,
  selected,
  focused,
  isRenaming,
  renameDraft,
  metaText,
  jumpNum,
  modifierHeld,
  customizeOpen,
  onSetRenameDraft,
  onCommitRenameThread,
  onCancelRenameThread,
  onScheduleHoverCard,
  onClearHoverCard,
  onFocusRow,
  onBlurRow,
  onSelectThread,
  onArchiveThread,
  onUnarchiveThread,
  onThreadContextMenu,
}: {
  readonly thread: SidebarThreadItem;
  readonly index: number;
  readonly indented: boolean;
  readonly selected: boolean;
  readonly focused: boolean;
  readonly isRenaming: boolean;
  readonly renameDraft: string;
  readonly metaText: string | undefined;
  readonly jumpNum: number | undefined;
  readonly modifierHeld: boolean;
  readonly customizeOpen: boolean;
  readonly onSetRenameDraft: (next: string) => void;
  readonly onCommitRenameThread?: ((threadId: string, nextTitle: string) => void) | undefined;
  readonly onCancelRenameThread?: (() => void) | undefined;
  readonly onScheduleHoverCard: (thread: SidebarThreadItem, el: HTMLElement) => void;
  readonly onClearHoverCard: () => void;
  readonly onFocusRow: (threadId: string) => void;
  readonly onBlurRow: (threadId: string) => void;
  readonly onSelectThread: (threadId: string) => void;
  readonly onArchiveThread: (threadId: string) => void;
  readonly onUnarchiveThread: (threadId: string) => void;
  readonly onThreadContextMenu: (
    thread: SidebarThreadItem,
    position: { readonly x: number; readonly y: number },
  ) => void;
}) {
  const { containerRef, titleRef, trailingRef, isCramped } = useCrampedRow<
    HTMLLIElement,
    HTMLSpanElement,
    HTMLSpanElement
  >({ disabled: isRenaming });

  return (
    <li
      ref={containerRef}
      className="oa-sb-row"
      data-list-row="true"
      data-cramped={isCramped ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-focused={focused ? "true" : undefined}
      data-indented={indented ? "true" : undefined}
      onMouseEnter={(e) => {
        if (!modifierHeld && !customizeOpen && !isRenaming) {
          onScheduleHoverCard(thread, e.currentTarget);
        }
      }}
      onMouseLeave={onClearHoverCard}
      onContextMenu={(e) => {
        e.preventDefault();
        onClearHoverCard();
        onThreadContextMenu(thread, { x: e.clientX, y: e.clientY });
      }}
    >
      <button
        type="button"
        className="oa-sb-row-btn"
        onFocus={() => onFocusRow(thread.id)}
        onBlur={() => onBlurRow(thread.id)}
        onClick={() => {
          onClearHoverCard();
          onSelectThread(thread.id);
        }}
      >
        <span className="oa-sb-row-title-wrap">
          {isRenaming ? (
            <input
              type="text"
              autoFocus
              className="oa-inline-rename-input"
              value={renameDraft}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => onSetRenameDraft(e.target.value)}
              onBlur={() => {
                const trimmed = renameDraft.trim();
                if (trimmed && onCommitRenameThread) onCommitRenameThread(thread.id, trimmed);
                else onCancelRenameThread?.();
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  const trimmed = renameDraft.trim();
                  if (trimmed && onCommitRenameThread) onCommitRenameThread(thread.id, trimmed);
                  else onCancelRenameThread?.();
                } else if (e.key === "Escape") {
                  onCancelRenameThread?.();
                }
              }}
            />
          ) : (
            <span ref={titleRef} data-cramped-title="true" className="oa-sb-row-title">
              {thread.title}
            </span>
          )}
          {metaText && <span className="oa-sb-row-sub mono">{metaText}</span>}
        </span>

        <span ref={trailingRef} data-cramped-trailing="true" className="oa-sb-row-trailing">
          {thread.isRunning ? (
            <span
              className="oa-agent-dot"
              data-state="running"
              data-quadrant={String(index % 4)}
              title="Running"
            />
          ) : thread.hasError ? (
            <span className="oa-agent-dot" data-state="error" title="Error" />
          ) : thread.isUnread ? (
            <span className="oa-agent-dot" data-state="unread" title="New reply" />
          ) : (
            <span className="oa-sb-rel-time">{formatRelativeTime(thread.updatedAt)}</span>
          )}
        </span>
      </button>

      {/* 3-Layer Gradient Hover Action Fade */}
      <div className="oa-row-actions">
        <button
          type="button"
          className="oa-sb-mini-btn"
          title={thread.archived ? "Unarchive conversation" : "Archive conversation"}
          aria-label={thread.archived ? `Unarchive ${thread.title}` : `Archive ${thread.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onClearHoverCard();
            if (thread.archived) onUnarchiveThread(thread.id);
            else onArchiveThread(thread.id);
          }}
        >
          <ArchiveSmallIcon />
        </button>
        <button
          type="button"
          className="oa-sb-mini-btn"
          title="More options"
          aria-label={`Options for ${thread.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onClearHoverCard();
            onThreadContextMenu(thread, { x: e.clientX, y: e.clientY });
          }}
        >
          ⋮
        </button>
      </div>

      {/* 150ms Hold-Cmd/Ctrl Quick-Jump Keycap */}
      {jumpNum !== undefined && <kbd className="oa-shortcut-keycap">{jumpNum}</kbd>}
    </li>
  );
}

export function WindowTopControls({
  collapsed,
  canGoBack,
  canGoForward,
  onToggleCollapse,
  onGoBack,
  onGoForward,
  onOpenSearch,
}: {
  readonly collapsed: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly onToggleCollapse: () => void;
  readonly onGoBack: () => void;
  readonly onGoForward: () => void;
  readonly onOpenSearch: () => void;
}) {
  return (
    <div className="oa-window-nav-controls">
      <button
        type="button"
        className="oa-tb-icon-btn"
        title={collapsed ? "Expand sidebar (⌘\\)" : "Collapse sidebar (⌘\\)"}
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        onClick={onToggleCollapse}
      >
        <SidebarToggleIcon />
      </button>
      <button
        type="button"
        className="oa-tb-icon-btn"
        title="Back (⌘[)"
        aria-label="Previous conversation"
        disabled={!canGoBack}
        onClick={onGoBack}
      >
        <ArrowLeftIcon />
      </button>
      <button
        type="button"
        className="oa-tb-icon-btn"
        title="Forward (⌘])"
        aria-label="Next conversation"
        disabled={!canGoForward}
        onClick={onGoForward}
      >
        <ArrowRightIcon />
      </button>
      <button
        type="button"
        className="oa-tb-icon-btn"
        title="Search (⌘K)"
        aria-label="Search conversations"
        onClick={onOpenSearch}
      >
        <SearchIcon />
      </button>
    </div>
  );
}

export function DesktopSidebar({
  projects,
  threads,
  activeThreadId,
  activeProjectCwd,
  collapsed,
  customize,
  canGoBack,
  canGoForward,
  runtimeInfo,
  authSession,
  devMainStatus,
  onReloadFromMain,
  onToggleCollapse,
  onUpdateCustomize,
  onGoBack,
  onGoForward,
  onSelectThread,
  onNewThread,
  onArchiveThread,
  onUnarchiveThread,
  onAddProject,
  onOpenConnectApps,
  onOpenSettings,
  onOpenSearch,
  autopilotOpen,
  onOpenAutopilot,
  cloudAgents,
  activeCloudAgentId,
  onSelectCloudAgent,
  onNewCloudAgent,
  renamingThreadId,
  onCommitRenameThread,
  onCancelRenameThread,
  onProjectContextMenu,
  onThreadContextMenu,
}: {
  readonly projects: readonly ProjectEntry[];
  readonly threads: readonly SidebarThreadItem[];
  readonly activeThreadId: string;
  readonly activeProjectCwd: string;
  readonly collapsed: boolean;
  readonly customize: SidebarCustomizePrefs;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly runtimeInfo: DesktopRuntimeInfo | null;
  readonly authSession?: DesktopAuthSession | null;
  readonly devMainStatus?: DesktopDevMainStatus | null;
  readonly onReloadFromMain?: () => void;
  readonly onToggleCollapse: () => void;
  readonly onUpdateCustomize: (patch: Partial<SidebarCustomizePrefs>) => void;
  readonly onGoBack: () => void;
  readonly onGoForward: () => void;
  readonly onSelectThread: (threadId: string) => void;
  readonly onNewThread: (projectCwd: string) => void;
  readonly onArchiveThread: (threadId: string) => void;
  readonly onUnarchiveThread: (threadId: string) => void;
  readonly onAddProject: () => void;
  readonly onOpenConnectApps: () => void;
  readonly onOpenSettings?: () => void;
  readonly onOpenSearch: () => void;
  readonly autopilotOpen?: boolean;
  readonly onOpenAutopilot?: () => void;
  readonly cloudAgents?: readonly CloudAgentSummary[];
  readonly activeCloudAgentId?: string | null;
  readonly onSelectCloudAgent?: (agentId: string) => void;
  readonly onNewCloudAgent?: () => void;
  readonly renamingThreadId?: string | null;
  readonly onCommitRenameThread?: (threadId: string, nextTitle: string) => void;
  readonly onCancelRenameThread?: () => void;
  readonly onProjectContextMenu: (
    project: ProjectEntry,
    position: { readonly x: number; readonly y: number },
  ) => void;
  readonly onThreadContextMenu: (
    thread: SidebarThreadItem,
    position: { readonly x: number; readonly y: number },
  ) => void;
}) {
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [expandedLimits, setExpandedLimits] = useState<Record<string, boolean>>({});
  const [scrolledTop, setScrolledTop] = useState(false);
  const [scrolledBottom, setScrolledBottom] = useState(false);
  const [modifierHeld, setModifierHeld] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null);
  const [customizePos, setCustomizePos] = useState<{ top: number; left: number }>({ top: 120, left: 220 });
  const [hoverCard, setHoverCard] = useState<HoverCardState | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const customizePopoverRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modifierTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearHoverCard = useCallback(() => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverCard(null);
  }, []);

  const scheduleHoverCard = useCallback(
    (thread: SidebarThreadItem, el: HTMLElement) => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      const rect = el.getBoundingClientRect();
      hoverTimerRef.current = setTimeout(() => {
        const cardTop = Math.max(48, Math.min(window.innerHeight - 104, rect.top - 4));
        const cardLeft = rect.right + 10;
        setHoverCard({ thread, top: cardTop, left: cardLeft });
      }, 320);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      if (modifierTimerRef.current) clearTimeout(modifierTimerRef.current);
    };
  }, []);

  // Dismiss Customize popover on outside click or Escape
  useEffect(() => {
    if (!customizeOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (customizePopoverRef.current && !customizePopoverRef.current.contains(e.target as Node)) {
        setCustomizeOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCustomizeOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [customizeOpen]);

  useEffect(() => {
    if (!renamingThreadId) return;
    const match = threads.find((t) => t.id === renamingThreadId);
    if (match) setRenameDraft(match.title);
  }, [renamingThreadId, threads]);

  // Sync top & bottom scroll hairlines (`150ms` fade) + `24px` vertical edge mask
  const syncScrollEdges = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setScrolledTop(el.scrollTop > 2);
    setScrolledBottom(el.scrollTop + el.clientHeight < el.scrollHeight - 2);
  }, []);

  useEffect(() => {
    syncScrollEdges();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncScrollEdges);
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncScrollEdges, threads.length, collapsed, customize]);

  // Filter & sort conversations according to Customize Sidebar preferences
  const sortThreads = useCallback(
    (list: readonly SidebarThreadItem[]): SidebarThreadItem[] => {
      const copy = [...list];
      if (customize.groupBy === "status") {
        const rank = (t: SidebarThreadItem) =>
          t.isRunning ? 0 : t.hasError ? 1 : t.isUnread ? 2 : 3;
        return copy.sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
      }
      if (customize.sortBy === "title") {
        return copy.sort((a, b) => a.title.localeCompare(b.title));
      }
      return copy.sort((a, b) => b.updatedAt - a.updatedAt);
    },
    [customize.groupBy, customize.sortBy],
  );

  // Never show unsent blank drafts in the sidebar; toggle active vs archived via `archivedOnly`
  const realThreads = useMemo(() => {
    const filtered = threads.filter((t) => {
      const isReal = t.hasMessages || Boolean(t.conversationId);
      if (!isReal) return false;
      return customize.archivedOnly ? Boolean(t.archived) : !t.archived;
    });
    return sortThreads(filtered);
  }, [threads, customize.archivedOnly, sortThreads]);

  const workingThreads = useMemo(
    () =>
      customize.workingSection && !customize.archivedOnly
        ? realThreads.filter((t) => t.isRunning)
        : [],
    [realThreads, customize.workingSection, customize.archivedOnly],
  );

  const workingIdSet = useMemo(() => new Set(workingThreads.map((t) => t.id)), [workingThreads]);

  const inboxThreads = useMemo(
    () =>
      customize.inboxMode && !customize.archivedOnly
        ? realThreads.filter((t) => !workingIdSet.has(t.id) && (t.isUnread || t.hasError))
        : [],
    [realThreads, customize.inboxMode, customize.archivedOnly, workingIdSet],
  );

  const inboxIdSet = useMemo(() => new Set(inboxThreads.map((t) => t.id)), [inboxThreads]);

  const pinnedThreads = useMemo(
    () =>
      customize.archivedOnly
        ? []
        : realThreads.filter(
            (t) => Boolean(t.pinned) && !workingIdSet.has(t.id) && !inboxIdSet.has(t.id),
          ),
    [realThreads, customize.archivedOnly, workingIdSet, inboxIdSet],
  );

  const pinnedIdSet = useMemo(() => new Set(pinnedThreads.map((t) => t.id)), [pinnedThreads]);

  const bodyThreads = useMemo(
    () =>
      realThreads.filter(
        (t) => !workingIdSet.has(t.id) && !inboxIdSet.has(t.id) && !pinnedIdSet.has(t.id),
      ),
    [realThreads, workingIdSet, inboxIdSet, pinnedIdSet],
  );

  const visibleProjects = useMemo(() => {
    const latestByCwd = new Map<string, number>();
    const countByCwd = new Map<string, number>();
    for (const t of realThreads) {
      countByCwd.set(t.projectCwd, (countByCwd.get(t.projectCwd) ?? 0) + 1);
      const prev = latestByCwd.get(t.projectCwd) ?? 0;
      if (t.updatedAt > prev) latestByCwd.set(t.projectCwd, t.updatedAt);
    }
    return projects
      .filter((p) => (countByCwd.get(p.cwd) ?? 0) > 0 || Boolean(p.pinned))
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        return (latestByCwd.get(b.cwd) ?? 0) - (latestByCwd.get(a.cwd) ?? 0);
      });
  }, [projects, realThreads]);

  // Flat visible order for Cmd+1..9 shortcut badges
  const visibleThreads = useMemo(() => {
    const out: SidebarThreadItem[] = [...workingThreads, ...inboxThreads, ...pinnedThreads];
    if (customize.groupBy === "none") {
      out.push(...bodyThreads);
      return out;
    }
    if (customize.groupBy === "status") {
      out.push(...bodyThreads);
      return out;
    }
    for (const p of visibleProjects) {
      if (collapsedProjects[p.cwd]) continue;
      const pList = bodyThreads.filter((t) => t.projectCwd === p.cwd);
      const shown = expandedLimits[p.cwd] ? pList : pList.slice(0, DEFAULT_VISIBLE_PER_PROJECT);
      out.push(...shown);
    }
    return out;
  }, [
    workingThreads,
    inboxThreads,
    pinnedThreads,
    bodyThreads,
    customize.groupBy,
    visibleProjects,
    collapsedProjects,
    expandedLimits,
  ]);

  const jumpIndexById = useMemo(() => {
    const map = new Map<string, number>();
    visibleThreads.slice(0, 9).forEach((t, idx) => map.set(t.id, idx + 1));
    return map;
  }, [visibleThreads]);

  // `150ms` hold-Cmd/Ctrl shortcut keycap overlay (`data-sidebar-modifier-held="true"`) + Cmd+1..9 jump
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.key === "Meta" || e.key === "Control") && !e.shiftKey && !e.altKey) {
        if (!modifierTimerRef.current) {
          modifierTimerRef.current = setTimeout(() => {
            setModifierHeld(true);
            clearHoverCard();
          }, 150);
        }
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key >= "1" && e.key <= "9") {
        const idx = Number(e.key) - 1;
        const target = visibleThreads[idx];
        if (target) {
          e.preventDefault();
          onSelectThread(target.id);
          setModifierHeld(false);
        }
      }
    };
    const clearMod = () => {
      if (modifierTimerRef.current) {
        clearTimeout(modifierTimerRef.current);
        modifierTimerRef.current = null;
      }
      setModifierHeld(false);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Meta" || e.key === "Control") clearMod();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", clearMod);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", clearMod);
    };
  }, [visibleThreads, onSelectThread, clearHoverCard]);

  const openCustomizeAt = (btn: HTMLButtonElement) => {
    const rect = btn.getBoundingClientRect();
    setCustomizePos({
      top: Math.min(window.innerHeight - 360, rect.bottom + 6),
      left: Math.min(window.innerWidth - 264, Math.max(12, rect.left - 190)),
    });
    setCustomizeOpen((v) => !v);
    clearHoverCard();
  };

  const renderCustomizeButton = () => (
    <button
      type="button"
      className="oa-sb-mini-btn"
      data-active={customizeOpen ? "true" : undefined}
      data-menu-open={customizeOpen ? "true" : undefined}
      data-popover-open={customizeOpen ? "true" : undefined}
      title="Customize sidebar"
      aria-label="Customize sidebar"
      onClick={(e) => {
        e.stopPropagation();
        openCustomizeAt(e.currentTarget);
      }}
    >
      <SlidersIcon />
    </button>
  );

  // Determine which top section hosts the Customize sliders icon (matches Antigravity's exact placement)
  const customizeHost: "working" | "inbox" | "pinned" | "main" =
    workingThreads.length > 0
      ? "working"
      : inboxThreads.length > 0
        ? "inbox"
        : pinnedThreads.length > 0
          ? "pinned"
          : "main";

  const renderThreadRow = (thread: SidebarThreadItem, index: number, indented: boolean) => {
    const selected = thread.id === activeThreadId;
    const jumpNum = jumpIndexById.get(thread.id);
    const metaText = thread.worktreePath
      ? `worktree · ${thread.baseBranch ?? "branch"}`
      : customize.groupBy !== "project"
        ? basenameOfPath(thread.projectCwd)
        : undefined;

    return (
      <SidebarThreadRow
        key={thread.id}
        thread={thread}
        index={index}
        indented={indented}
        selected={selected}
        focused={focusedRowId === thread.id}
        isRenaming={renamingThreadId === thread.id}
        renameDraft={renameDraft}
        metaText={metaText}
        jumpNum={jumpNum}
        modifierHeld={modifierHeld}
        customizeOpen={customizeOpen}
        onSetRenameDraft={setRenameDraft}
        onCommitRenameThread={onCommitRenameThread}
        onCancelRenameThread={onCancelRenameThread}
        onScheduleHoverCard={scheduleHoverCard}
        onClearHoverCard={clearHoverCard}
        onFocusRow={(id) => setFocusedRowId(id)}
        onBlurRow={(id) => setFocusedRowId((prev) => (prev === id ? null : prev))}
        onSelectThread={onSelectThread}
        onArchiveThread={onArchiveThread}
        onUnarchiveThread={onUnarchiveThread}
        onThreadContextMenu={onThreadContextMenu}
      />
    );
  };

  // Status-grouped buckets when `customize.groupBy === "status"`
  const statusBuckets = useMemo(() => {
    if (customize.groupBy !== "status") return [];
    const active = bodyThreads.filter((t) => t.isRunning || t.hasError);
    const unread = bodyThreads.filter((t) => !t.isRunning && !t.hasError && t.isUnread);
    const idle = bodyThreads.filter((t) => !t.isRunning && !t.hasError && !t.isUnread);
    return [
      { key: "active", label: "Active", items: active },
      { key: "unread", label: "Unread", items: unread },
      { key: "idle", label: "Recent", items: idle },
    ].filter((b) => b.items.length > 0);
  }, [bodyThreads, customize.groupBy]);

  const accountLabel =
    authSession?.displayName ||
    authSession?.email ||
    runtimeInfo?.hostname?.replace(/\.local$/i, "") ||
    "Settings";

  const railSx = stylex.props(noirSurfaces.sidebarRail);
  const newBtnSx = stylex.props(noirSurfaces.sidebarNewBtn);
  const navRowSx = stylex.props(noirSurfaces.navRow);
  const popoverSx = stylex.props(noirSurfaces.raisedPopover);

  return (
    <>
      <aside
        className={`oa-sb-rail ${railSx.className ?? ""}`}
        style={railSx.style}
        aria-label="Sidebar navigation"
        aria-hidden={collapsed || undefined}
        inert={collapsed || undefined}
        data-print-hide="true"
        data-sidebar-modifier-held={modifierHeld ? "true" : undefined}
        onMouseLeave={clearHoverCard}
      >
        {/* Top 40px Strip: Traffic Lights | Flush-Left Nav Controls | Empty Drag Spacer */}
        <div className="oa-sb-top-strip">
          <div className="oa-traffic-light-spacer" aria-hidden="true" />
          <WindowTopControls
            collapsed={false}
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            onToggleCollapse={onToggleCollapse}
            onGoBack={onGoBack}
            onGoForward={onGoForward}
            onOpenSearch={onOpenSearch}
          />
          <div className="oa-drag-spacer" aria-hidden="true" />
        </div>

        <div className="oa-sb-body">
            {/* Fixed Top Nav: Bordered + New Conversation + Autopilot */}
            <div className="oa-sb-fixed-nav">
              <button
                type="button"
                className={`oa-sb-new-btn ${newBtnSx.className ?? ""}`}
                style={newBtnSx.style}
                onClick={() => {
                  onNewThread(activeProjectCwd);
                }}
              >
                <PlusIcon />
                <span>New Conversation</span>
                <kbd className="oa-shortcut-keycap">⌘N</kbd>
              </button>

              {onOpenAutopilot && (
                <button
                  type="button"
                  className={`oa-sb-nav-item ${navRowSx.className ?? ""}`}
                  style={navRowSx.style}
                  data-active={autopilotOpen ? "true" : undefined}
                  onClick={() => {
                    onOpenAutopilot();
                  }}
                >
                  <AutopilotIcon />
                  <span>Autopilot</span>
                </button>
              )}
            </div>

            {/* Scrollable Conversation Area with 150ms Hairlines + 24px Vertical Edge Mask */}
            <div
              className="oa-sb-scroll-wrap"
              data-scrolled-top={scrolledTop ? "true" : undefined}
              data-scrolled-bottom={scrolledBottom ? "true" : undefined}
            >
              <div className="oa-sb-scroll-hairline-top" aria-hidden="true" />
              <div
                ref={scrollRef}
                className="oa-sb-scroll"
                onScroll={() => {
                  syncScrollEdges();
                  clearHoverCard();
                }}
              >
                {/* Cloud Agents Section (Synced Vercel Sandbox Antigravity Agents) */}
                {cloudAgents && cloudAgents.length > 0 && (
                  <div>
                    <div className="oa-sb-section-head">
                      <span className="oa-sb-section-title">Cloud Agents</span>
                      <div className="oa-sb-section-actions">
                        <button
                          type="button"
                          className="oa-sb-mini-btn"
                          title="New Cloud Agent"
                          aria-label="New Cloud Agent"
                          onClick={() => onNewCloudAgent?.()}
                        >
                          <PlusIcon />
                        </button>
                      </div>
                    </div>
                    <ul className="oa-sb-list">
                      {cloudAgents.map((agent) => {
                        const selected = activeCloudAgentId === agent.id;
                        const dotColor =
                          agent.status === "running" || agent.status === "creating"
                            ? THEME.accent
                            : agent.status === "error"
                              ? THEME.danger
                              : THEME.ok;
                        return (
                          <li
                            key={agent.id}
                            className="oa-sb-row"
                            data-list-row="true"
                            data-selected={selected ? "true" : undefined}
                            data-focused={focusedRowId === `cloud:${agent.id}` ? "true" : undefined}
                          >
                            <button
                              type="button"
                              className="oa-sb-row-btn"
                              onFocus={() => setFocusedRowId(`cloud:${agent.id}`)}
                              onBlur={() =>
                                setFocusedRowId((prev) =>
                                  prev === `cloud:${agent.id}` ? null : prev,
                                )
                              }
                              onClick={() => {
                                clearHoverCard();
                                onSelectCloudAgent?.(agent.id);
                              }}
                            >
                              <span
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: 999,
                                  background: dotColor,
                                  flexShrink: 0,
                                  marginRight: 6,
                                }}
                              />
                              <span className="oa-sb-row-title-wrap">
                                <span className="oa-sb-row-title">{agent.name}</span>
                              </span>
                              <span className="oa-sb-row-time">
                                {formatRelativeTime(Date.parse(agent.updatedAt) || Date.now())}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {/* Working Section (Active Running Agents) */}
                {workingThreads.length > 0 && (
                  <div>
                    <div className="oa-sb-section-head">
                      <span className="oa-sb-section-title">Working</span>
                      <div className="oa-sb-section-actions">
                        {customizeHost === "working" && renderCustomizeButton()}
                      </div>
                    </div>
                    <ul className="oa-sb-list">
                      {workingThreads.map((t, idx) => renderThreadRow(t, idx, false))}
                    </ul>
                  </div>
                )}

                {/* Inbox Section (Unread / Needs Attention when Inbox Mode enabled) */}
                {inboxThreads.length > 0 && (
                  <div>
                    <div className="oa-sb-section-head">
                      <span className="oa-sb-section-title">Inbox</span>
                      <div className="oa-sb-section-actions">
                        {customizeHost === "inbox" && renderCustomizeButton()}
                      </div>
                    </div>
                    <ul className="oa-sb-list">
                      {inboxThreads.map((t, idx) => renderThreadRow(t, idx, false))}
                    </ul>
                  </div>
                )}

                {/* Pinned Section */}
                {pinnedThreads.length > 0 && (
                  <div>
                    <div className="oa-sb-section-head">
                      <span className="oa-sb-section-title">Pinned</span>
                      <div className="oa-sb-section-actions">
                        {customizeHost === "pinned" && renderCustomizeButton()}
                      </div>
                    </div>
                    <ul className="oa-sb-list">
                      {pinnedThreads.map((t, idx) => renderThreadRow(t, idx, false))}
                    </ul>
                  </div>
                )}

                {/* Main Conversations Section (Projects | Status | Recents | Archived) */}
                <div className="oa-sb-section-head">
                  <span className="oa-sb-section-title">
                    {customize.archivedOnly
                      ? "Archived"
                      : customize.groupBy === "project"
                        ? "Projects"
                        : customize.groupBy === "status"
                          ? "By Status"
                          : "Conversations"}
                  </span>
                  <div className="oa-sb-section-actions">
                    {customizeHost === "main" && renderCustomizeButton()}
                    <button
                      type="button"
                      className="oa-sb-mini-btn"
                      title="Add project folder"
                      aria-label="Add project folder"
                      onClick={onAddProject}
                    >
                      <FolderPlusIcon />
                    </button>
                  </div>
                </div>

                {realThreads.length === 0 ? (
                  <div className="oa-sb-empty-hint">
                    {customize.archivedOnly
                      ? "No archived conversations."
                      : "Start a conversation to see it here."}
                  </div>
                ) : customize.groupBy === "none" ? (
                  <ul className="oa-sb-list">
                    {bodyThreads.map((t, idx) => renderThreadRow(t, idx, false))}
                  </ul>
                ) : customize.groupBy === "status" ? (
                  <div>
                    {statusBuckets.map((bucket) => (
                      <div key={bucket.key} className="oa-sb-project-group">
                        <div className="oa-sb-section-head" style={{ paddingTop: 6 }}>
                          <span className="oa-sb-section-title">{bucket.label}</span>
                        </div>
                        <ul className="oa-sb-list">
                          {bucket.items.map((t, idx) => renderThreadRow(t, idx, false))}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div>
                    {visibleProjects.map((project) => {
                      const isClosed = Boolean(collapsedProjects[project.cwd]);
                      const pThreads = bodyThreads.filter((t) => t.projectCwd === project.cwd);
                      const pinnedInProject = pinnedThreads.filter(
                        (t) => t.projectCwd === project.cwd,
                      ).length;
                      const isExpandedAll = Boolean(expandedLimits[project.cwd]);
                      const shownThreads = isExpandedAll
                        ? pThreads
                        : pThreads.slice(0, DEFAULT_VISIBLE_PER_PROJECT);
                      const hiddenCount = pThreads.length - shownThreads.length;

                      return (
                        <div key={project.id} className="oa-sb-project-group">
                          <div
                            className="oa-sb-project-head"
                            onContextMenu={(e) => {
                              e.preventDefault();
                              clearHoverCard();
                              onProjectContextMenu(project, { x: e.clientX, y: e.clientY });
                            }}
                          >
                            <button
                              type="button"
                              className="oa-sb-project-btn"
                              title={project.cwd}
                              onClick={() =>
                                setCollapsedProjects((prev) => ({
                                  ...prev,
                                  [project.cwd]: !prev[project.cwd],
                                }))
                              }
                            >
                              <FolderSmallIcon />
                              <span className="oa-sb-row-title">{project.name}</span>
                            </button>
                            <div className="oa-sb-project-actions">
                              <button
                                type="button"
                                className="oa-sb-mini-btn"
                                title={`Options for ${project.name}`}
                                aria-label={`Options for ${project.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onProjectContextMenu(project, { x: e.clientX, y: e.clientY });
                                }}
                              >
                                ⋮
                              </button>
                              <button
                                type="button"
                                className="oa-sb-mini-btn"
                                title={`New conversation in ${project.name}`}
                                aria-label={`New conversation in ${project.name}`}
                                onClick={() => {
                                  onNewThread(project.cwd);
                                }}
                              >
                                +
                              </button>
                            </div>
                          </div>

                          {!isClosed && shownThreads.length > 0 && (
                            <ul className="oa-sb-list">
                              {shownThreads.map((t, idx) => renderThreadRow(t, idx, true))}
                            </ul>
                          )}

                          {!isClosed && hiddenCount > 0 && (
                            <button
                              type="button"
                              className="oa-sb-show-more-btn"
                              onClick={() =>
                                setExpandedLimits((prev) => ({ ...prev, [project.cwd]: true }))
                              }
                            >
                              Show {hiddenCount} More
                            </button>
                          )}

                          {!isClosed &&
                            isExpandedAll &&
                            pThreads.length > DEFAULT_VISIBLE_PER_PROJECT && (
                              <button
                                type="button"
                                className="oa-sb-show-more-btn"
                                onClick={() =>
                                  setExpandedLimits((prev) => ({ ...prev, [project.cwd]: false }))
                                }
                              >
                                Show Less
                              </button>
                            )}

                          {!isClosed && pThreads.length === 0 && pinnedInProject > 0 && (
                            <div className="oa-sb-pinned-note">
                              {pinnedInProject} pinned{" "}
                              {pinnedInProject === 1 ? "conversation" : "conversations"}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="oa-sb-scroll-hairline-bottom" aria-hidden="true" />
            </div>

            {/* Development-only main-branch update indicator (strictly hidden in production) */}
            {devMainStatus?.enabled && (devMainStatus.stale || devMainStatus.phase !== "idle") && (() => {
              const isBusy =
                devMainStatus.phase === "pulling" ||
                devMainStatus.phase === "installing" ||
                devMainStatus.phase === "building" ||
                devMainStatus.phase === "relaunching";
              const isError = devMainStatus.phase === "error";
              return (
                <div
                  {...stylex.props(devUpdateStyles.card, isError && devUpdateStyles.cardError)}
                  data-dev-main-update="true"
                  data-phase={devMainStatus.phase}
                  role="status"
                  aria-live="polite"
                >
                  <div {...stylex.props(devUpdateStyles.row)}>
                    <div
                      {...stylex.props(devUpdateStyles.meta)}
                      title={
                        isError
                          ? devMainStatus.error || "Reload failed"
                          : [
                              `${devMainStatus.aheadCount} ${devMainStatus.aheadCount === 1 ? "commit" : "commits"} ahead on main`,
                              devMainStatus.latestCommit
                                ? `(${devMainStatus.latestCommit.slice(0, 7)})`
                                : "",
                              devMainStatus.latestSubject
                                ? `— ${devMainStatus.latestSubject}`
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" ")
                      }
                    >
                      <span
                        {...stylex.props(
                          devUpdateStyles.dot,
                          isBusy && devUpdateStyles.dotBusy,
                          isError && devUpdateStyles.dotError,
                        )}
                        data-phase={devMainStatus.phase}
                      />
                      <span {...stylex.props(devUpdateStyles.label)}>
                        {devMainStatus.phase === "pulling"
                          ? "Pulling main…"
                          : devMainStatus.phase === "installing"
                            ? "Installing…"
                            : devMainStatus.phase === "building"
                              ? "Building…"
                              : devMainStatus.phase === "relaunching"
                                ? "Reopening…"
                                : isError
                                  ? "Reload failed"
                                  : "Update on main"}
                      </span>
                    </div>
                    <button
                      type="button"
                      {...stylex.props(
                        devUpdateStyles.reloadBtn,
                        isBusy && devUpdateStyles.reloadBtnDisabled,
                      )}
                      disabled={isBusy}
                      onClick={() => {
                        onReloadFromMain?.();
                      }}
                    >
                      Reload
                    </button>
                  </div>
                  {isError && devMainStatus.error && (
                    <div {...stylex.props(devUpdateStyles.errorText)} title={devMainStatus.error}>
                      {devMainStatus.error}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Quiet Settings Footer (`⚙ Settings` left + Connect Apps icon bottom-right) */}
            <div className="oa-sb-footer">
              <button
                type="button"
                className={`oa-sb-settings-btn ${navRowSx.className ?? ""}`}
                style={navRowSx.style}
                onClick={() => {
                  (onOpenSettings ?? onOpenConnectApps)();
                }}
                title={`Settings (${accountLabel})`}
              >
                <SettingsGearIcon />
                <span>Settings</span>
              </button>
              <button
                type="button"
                className={`oa-sb-footer-icon-btn ${navRowSx.className ?? ""}`}
                style={navRowSx.style}
                onClick={() => {
                  onOpenConnectApps();
                }}
                title="Connect apps & MCP"
                aria-label="Connect apps"
              >
                <AppsIcon />
              </button>
            </div>
          </div>
      </aside>

      {/* Customize Sidebar Popover (`w-60` / `248px`) */}
      {customizeOpen && (
        <div
          ref={customizePopoverRef}
          className={`oa-customize-popover ${popoverSx.className ?? ""}`}
          style={{ ...popoverSx.style, top: customizePos.top, left: customizePos.left }}
          role="dialog"
          aria-label="Customize sidebar"
        >
          <div className="oa-customize-title">Customize Sidebar</div>

          <div className="oa-customize-row">
            <span>Inbox Mode</span>
            <ToggleSwitch
              checked={customize.inboxMode}
              label="Inbox Mode"
              onToggle={() => onUpdateCustomize({ inboxMode: !customize.inboxMode })}
            />
          </div>

          <div className="oa-customize-seg-group">
            <span className="oa-customize-seg-label">Group By</span>
            <div className="oa-customize-seg" role="group" aria-label="Group conversations by">
              {(
                [
                  ["project", "Project"],
                  ["status", "Status"],
                  ["none", "None"],
                ] as readonly (readonly [SidebarGroupBy, string])[]
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className="oa-customize-seg-btn"
                  data-active={customize.groupBy === val ? "true" : undefined}
                  onClick={() => onUpdateCustomize({ groupBy: val })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="oa-customize-seg-group">
            <span className="oa-customize-seg-label">Sort By</span>
            <div className="oa-customize-seg" role="group" aria-label="Sort conversations by">
              {(
                [
                  ["recent", "Recent"],
                  ["title", "Title"],
                ] as readonly (readonly [SidebarSortBy, string])[]
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className="oa-customize-seg-btn"
                  disabled={customize.groupBy === "status"}
                  data-active={customize.sortBy === val ? "true" : undefined}
                  onClick={() => onUpdateCustomize({ sortBy: val })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="oa-customize-divider" />

          <div className="oa-customize-row">
            <span>Working Section</span>
            <ToggleSwitch
              checked={customize.workingSection}
              label="Working Section"
              onToggle={() => onUpdateCustomize({ workingSection: !customize.workingSection })}
            />
          </div>

          <div className="oa-customize-row">
            <span>Auto Pin</span>
            <ToggleSwitch
              checked={customize.autoPin}
              label="Auto Pin"
              onToggle={() => onUpdateCustomize({ autoPin: !customize.autoPin })}
            />
          </div>

          <div className="oa-customize-row">
            <span>Archived Only</span>
            <ToggleSwitch
              checked={customize.archivedOnly}
              label="Archived Only"
              onToggle={() => onUpdateCustomize({ archivedOnly: !customize.archivedOnly })}
            />
          </div>
        </div>
      )}

      {/* Delayed Rich Hover Preview Card (Full Title, Project Folder, Updated Time) */}
      {hoverCard && !customizeOpen && !modifierHeld && (
        <div
          className="oa-sb-hover-card"
          style={{ top: hoverCard.top, left: hoverCard.left }}
          role="tooltip"
        >
          <div className="oa-sb-hover-card-title">{hoverCard.thread.title}</div>
          <div className="oa-sb-hover-card-meta">
            <FolderSmallIcon />
            <span>{basenameOfPath(hoverCard.thread.projectCwd)}</span>
          </div>
          <div className="oa-sb-hover-card-meta">
            <ClockSmallIcon />
            <span>Updated {formatHoverTimestamp(hoverCard.thread.updatedAt)}</span>
          </div>
        </div>
      )}
    </>
  );
}
