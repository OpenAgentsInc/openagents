import { useAtom, useAtomValue } from "@effect/atom-react";
import * as stylex from "@stylexjs/stylex";
import {
  acpAgentsAtom,
  type AcpThread,
  type AcpTransport,
  activeAgentAtom,
  activeEffectiveCwdAtom,
  activeRunByThreadAtom,
  activeRunIdAtom,
  activeThreadAtom,
  activeThreadIdAtom,
  agyStatusAtom,
  appendOptimisticTurn,
  applyAgyStreamEvent,
  basenameOfPath,
  buildEffectiveTurnPayload,
  buildResumeInterruptedPrompt,
  createCloudAgent,
  createDesktopIpcTransport,
  createHttpBridgeTransport,
  createProject,
  createThread,
  draftByThreadAtom,
  envLockedAtom,
  gitInfoAtom,
  highContrastAtom,
  type InterruptedThreadInfo,
  listCloudAgents,
  localBridgeInfoAtom,
  modelFamiliesAtom,
  persistProjects,
  persistSidebarPrefs,
  persistThreads,
  prepareSilentResumeTurn,
  type ProjectEntry,
  projectsAtom,
  queuedPromptsByThreadAtom,
  reconcileInterruptedThreads,
  removeThreadFromList,
  replayActiveRunEvents,
  resolveCloudAgentModel,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  sidebarCollapsedAtom,
  sidebarCustomizeAtom,
  type SidebarCustomizePrefs,
  type SidebarThreadSummary,
  sidebarThreadSummariesAtom,
  sidebarWidthAtom,
  threadsAtom,
  unreadThreadIdsAtom,
} from "@openagentsinc/client-runtime";
import {
  type ActiveAcpRunSnapshot,
  type AgyEffortLevel,
  type AgyPromptAttachment,
  type AgyQuestionAnswer,
  type AgyStreamEvent,
  type CloudAgentConfig,
  type CloudAgentSummary,
  type ContextMenuItemDescriptor,
  DEFAULT_CLOUD_AGENT_URL,
  type DesktopAuthSession,
  type DesktopBridgeApi,
  type DesktopDevMainStatus,
  type DesktopRuntimeInfo,
  getPlatformBridge,
  type ImportedAntigravityConversation,
  type WorkspaceEnvMode,
} from "@openagentsinc/app-contracts";
import { NOIR_Z_INDEX, THEME } from "@openagentsinc/design-tokens";
import {
  DEFAULT_AGY_EFFORT,
  DEFAULT_AGY_MODEL_ID,
  EFFORT_LABELS,
  isAntigravityAgentId,
  resolveAgyCliSelection,
} from "@openagentsinc/shared/app";
import { ChatComposer } from "@openagentsinc/ui-kit/dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DesktopWindowChromeApi } from "../main/windowChromeMath.ts";
import { ChangesDrawer } from "./ChangesDrawer.tsx";
import {
  type ActivePaneRegion,
  detectFocusedPaneRegion,
  resolveCloseActiveAction,
} from "./closeActiveTarget.ts";
import { CloudAgentView } from "./CloudAgentView.tsx";
import { CommandPalette } from "./CommandPalette.tsx";
import { HeaderProjectPicker, HeaderWorkspaceControls } from "./ComposerContextStrip.tsx";
import { DesktopSidebar, WindowTopControls } from "./DesktopSidebar.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import {
  type EditorTabState,
  FileEditorPanel,
  type OpenEditorFileRequest,
} from "./FileEditorPanel.tsx";
import { FindBar } from "./FindBar.tsx";
import { ImportAntigravityModal } from "./ImportAntigravityModal.tsx";
import { findReusableBlankThread, resolveNewThreadProjectCwd } from "./newThreadSelection.ts";
import { noirHighContrastTheme, noirSurfaces } from "./noirThemes.ts";
import { SettingsPageView, SettingsSidebar, type SettingsTab } from "./SettingsPages.tsx";
import { SignInSplash } from "./SignInSplash.tsx";
import {
  AssistantTimelineRow,
  type TimelineMessage,
  UserTimelineRow,
} from "./TimelineMessages.tsx";
import {
  installWindowChromeWiring,
  setWindowDragDisabled,
} from "./windowChromeWiring.ts";
import "./desktop-sidebar.css";

const SLASH_COMMANDS = [
  { command: "/new", description: "Start a new chat in current project" },
  { command: "/diff", description: "Toggle Changes drawer (⌘⇧D)" },
  { command: "/import", description: "Import Antigravity conversations" },
  { command: "/settings", description: "Open Settings & Mobile Pairing (⌘,)" },
  { command: "/clear", description: "Clear current input & attachments" },
] as const;

function ChangesPanelIcon() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none">
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M10.25 2.5v11" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

const AUTOPILOT_THREAD_ID = "autopilot-main";

export function DesktopApp({
  desktopApi,
}: {
  readonly desktopApi: (DesktopBridgeApi & Partial<DesktopWindowChromeApi>) | undefined;
}) {
  // Shared headless Effect `Atom` state from `@openagentsinc/client-runtime`
  const [threads, setThreads] = useAtom(threadsAtom);
  const [projects, setProjects] = useAtom(projectsAtom);
  const [activeThreadId, setActiveThreadId] = useAtom(activeThreadIdAtom);
  const [activeRunByThread, setActiveRunByThread] = useAtom(activeRunByThreadAtom);
  const [acpAgents, setAcpAgents] = useAtom(acpAgentsAtom);
  const [agyStatus, setAgyStatus] = useAtom(agyStatusAtom);
  const [gitInfo, setGitInfo] = useAtom(gitInfoAtom);
  const [sidebarWidth, setSidebarWidth] = useAtom(sidebarWidthAtom);
  const [sidebarCollapsed, setSidebarCollapsed] = useAtom(sidebarCollapsedAtom);
  const [sidebarCustomize, setSidebarCustomize] = useAtom(sidebarCustomizeAtom);
  const [highContrast, setHighContrast] = useAtom(highContrastAtom);
  const [, setUnreadThreadIds] = useAtom(unreadThreadIdsAtom);
  const [localBridgeInfo, setLocalBridgeInfo] = useAtom(localBridgeInfoAtom);
  const [draftByThread, setDraftByThread] = useAtom(draftByThreadAtom);
  const [queuedByThread, setQueuedByThread] = useAtom(queuedPromptsByThreadAtom);

  // Derived headless Effect selectors
  const activeThread = useAtomValue(activeThreadAtom);
  const activeRunId = useAtomValue(activeRunIdAtom);
  const activeEffectiveCwd = useAtomValue(activeEffectiveCwdAtom);
  const envLocked = useAtomValue(envLockedAtom);
  const activeAgent = useAtomValue(activeAgentAtom);
  const modelFamilies = useAtomValue(modelFamiliesAtom);
  const sidebarThreadItems = useAtomValue(sidebarThreadSummariesAtom);

  // Forced sign-in session gate
  const [authLoaded, setAuthLoaded] = useState(!desktopApi);
  const [authSession, setAuthSession] = useState<DesktopAuthSession | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);

  // View-local ephemeral UI state
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [sidePanelWidth, setSidePanelWidth] = useState(400);
  const [isResizingSidePanel, setIsResizingSidePanel] = useState(false);
  const [navHistory, setNavHistory] = useState<{
    readonly stack: readonly string[];
    readonly index: number;
  }>({ stack: [], index: -1 });
  const [runtimeInfo, setRuntimeInfo] = useState<DesktopRuntimeInfo | null>(null);
  const [devMainStatus, setDevMainStatus] = useState<DesktopDevMainStatus | null>(null);
  const [branchBusy, setBranchBusy] = useState(false);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<readonly AgyPromptAttachment[]>([]);
  const [dragOverComposer, setDragOverComposer] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionFiles, setMentionFiles] = useState<readonly string[]>([]);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [slashIdx, setSlashIdx] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [focusedHarnessId, setFocusedHarnessId] = useState<string | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [changesOpen, setChangesOpen] = useState(false);
  const [editorTabs, setEditorTabs] = useState<readonly EditorTabState[]>([]);
  const [activeEditorPath, setActiveEditorPath] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [sidePanelMaximized, setSidePanelMaximized] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [undoDeleted, setUndoDeleted] = useState<{
    readonly thread: AcpThread;
    readonly index: number;
  } | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [pendingInterrupted, setPendingInterrupted] = useState<readonly InterruptedThreadInfo[]>(
    [],
  );
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [copiedPairing, setCopiedPairing] = useState(false);
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [cloudConfig, setCloudConfig] = useState<CloudAgentConfig>({
    url: DEFAULT_CLOUD_AGENT_URL,
    token: "",
  });
  const [cloudAgents, setCloudAgents] = useState<readonly CloudAgentSummary[]>([]);
  const [activeCloudAgentId, setActiveCloudAgentId] = useState<string | null>(null);

  // Hydrate Cloud Agent config from Desktop main process & poll synced Cloud Agents.
  useEffect(() => {
    if (!desktopApi) return;
    let cancelled = false;
    void desktopApi
      .getCloudAgentConfig()
      .then((cfg) => {
        if (!cancelled) setCloudConfig(cfg);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [desktopApi, authSession?.accountId]);

  const refreshCloudAgents = useCallback(async () => {
    if (!cloudConfig.token) return;
    try {
      const list = await listCloudAgents(cloudConfig);
      setCloudAgents(list);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (desktopApi && /401|unauthorized/i.test(msg)) {
        try {
          const refreshed = await desktopApi.getCloudAgentConfig();
          if (refreshed.token && refreshed.token !== cloudConfig.token) {
            setCloudConfig(refreshed);
          }
        } catch {
          // Ignore refresh failure.
        }
      }
    }
  }, [cloudConfig, desktopApi]);

  const hasRunningCloudAgent = useMemo(
    () => cloudAgents.some((a) => a.status === "running" || a.status === "creating"),
    [cloudAgents],
  );

  useEffect(() => {
    if (!cloudConfig.token) return;
    if (!document.hidden) void refreshCloudAgents();
    const intervalMs = hasRunningCloudAgent ? 5000 : 15000;
    const timer = setInterval(() => {
      if (!document.hidden) void refreshCloudAgents();
    }, intervalMs);
    const onVisibility = () => {
      if (!document.hidden) void refreshCloudAgents();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [cloudConfig.token, hasRunningCloudAgent, refreshCloudAgents]);

  const messagesContainerRef = useRef<HTMLElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const lastActivePaneRef = useRef<ActivePaneRegion>("thread");
  const handleCloseActiveRef = useRef<() => void>(() => {});
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const threadsRef = useRef(threads);
  const activeThreadIdRef = useRef(activeThreadId);
  const activeRunsRef = useRef(activeRunByThread);
  const queuedRef = useRef(queuedByThread);
  const notificationsRef = useRef(notificationsEnabled);
  const sqliteHydratedRef = useRef(false);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  threadsRef.current = threads;
  activeThreadIdRef.current = activeThreadId;
  activeRunsRef.current = activeRunByThread;
  queuedRef.current = queuedByThread;
  notificationsRef.current = notificationsEnabled;

  // Select a thread, clearing its unread dot and recording Back/Forward navigation history.
  const handleSelectThread = useCallback(
    (threadId: string, recordHistory = true) => {
      setActiveThreadId(threadId);
      setUnreadThreadIds((prev) => {
        if (!prev[threadId]) return prev;
        const copy = { ...prev };
        delete copy[threadId];
        return copy;
      });
      if (!recordHistory) return;
      setNavHistory((prev) => {
        const current = prev.stack[prev.index];
        if (current === threadId) return prev;
        const base = prev.index >= 0 ? prev.stack.slice(0, prev.index + 1) : [];
        const nextStack = [...base, threadId].slice(-50);
        return { stack: nextStack, index: nextStack.length - 1 };
      });
    },
    [setActiveThreadId, setUnreadThreadIds],
  );

  // Seed history with initial active thread once hydrated.
  useEffect(() => {
    if (!activeThreadId) return;
    setNavHistory((prev) =>
      prev.stack.length === 0 ? { stack: [activeThreadId], index: 0 } : prev,
    );
  }, [activeThreadId]);

  const canGoBack = navHistory.index > 0;
  const canGoForward = navHistory.index >= 0 && navHistory.index < navHistory.stack.length - 1;

  const handleGoBack = useCallback(() => {
    setNavHistory((prev) => {
      let idx = prev.index - 1;
      while (idx >= 0) {
        const candidate = prev.stack[idx];
        if (candidate && threadsRef.current.some((t) => t.id === candidate)) {
          handleSelectThread(candidate, false);
          return { ...prev, index: idx };
        }
        idx--;
      }
      return prev;
    });
  }, [handleSelectThread]);

  const handleGoForward = useCallback(() => {
    setNavHistory((prev) => {
      let idx = prev.index + 1;
      while (idx < prev.stack.length) {
        const candidate = prev.stack[idx];
        if (candidate && threadsRef.current.some((t) => t.id === candidate)) {
          handleSelectThread(candidate, false);
          return { ...prev, index: idx };
        }
        idx++;
      }
      return prev;
    });
  }, [handleSelectThread]);

  const activeThreadKey = activeThread?.id ?? "__default__";
  const draft = draftByThread[activeThreadKey] ?? "";
  const setDraft = useCallback(
    (next: string) => {
      setDraftByThread((prev) => ({ ...prev, [activeThreadKey]: next }));
    },
    [activeThreadKey, setDraftByThread],
  );
  const activeQueued = queuedByThread[activeThreadKey] ?? [];

  // Inside Electron Desktop, always use direct zero-hop IPC transport so `onAgyEvent`
  // never tears down or drops events when `localBridgeInfo` updates (e.g. startup,
  // pairing code rotation, or remote tunnel toggles). The loopback HTTP/SSE bridge
  // remains active for paired Mobile clients and standalone browser previews.
  const transport: AcpTransport | null = useMemo(() => {
    if (desktopApi) {
      return createDesktopIpcTransport(desktopApi);
    }
    if (localBridgeInfo?.running && localBridgeInfo.loopbackUrl && localBridgeInfo.loopbackToken) {
      return createHttpBridgeTransport({
        baseUrl: localBridgeInfo.loopbackUrl,
        bearerToken: localBridgeInfo.loopbackToken,
      });
    }
    return null;
  }, [desktopApi, localBridgeInfo]);

  const activeAgentId = activeThread?.agentId || "antigravity";

  // Hydrate unified SQLite state on startup, re-attaching to still-running main-process turns
  // and reconciling genuinely interrupted turns for silent in-place recovery.
  useEffect(() => {
    if (!desktopApi) return;
    void Promise.all([
      desktopApi.loadSqliteWorkspaceState(),
      desktopApi.listActiveAcpRuns().catch(() => [] as readonly ActiveAcpRunSnapshot[]),
    ])
      .then(([res, liveRuns]) => {
        sqliteHydratedRef.current = true;
        if (res.threadsJson) {
          try {
            const parsed = JSON.parse(res.threadsJson) as AcpThread[];
            if (Array.isArray(parsed) && parsed.length > 0) {
              const liveRunByThread = new Map(liveRuns.map((r) => [r.threadId, r]));
              const reconciled = reconcileInterruptedThreads(
                parsed,
                Date.now(),
                liveRunByThread,
              );
              const reattached = replayActiveRunEvents(
                {
                  threads: reconciled.threads,
                  activeRunByThread: activeRunsRef.current,
                },
                liveRuns,
              );
              threadsRef.current = reattached.threads;
              activeRunsRef.current = reattached.activeRunByThread;
              setThreads(reattached.threads);
              setActiveRunByThread(reattached.activeRunByThread);
              setActiveThreadId(reattached.threads[0]!.id);
              if (reconciled.interruptedThreads.length > 0) {
                setPendingInterrupted(reconciled.interruptedThreads);
              }
            }
          } catch {
            // Keep hydrated fallback.
          }
        }
        if (res.projectsJson) {
          try {
            const parsed = JSON.parse(res.projectsJson) as ProjectEntry[];
            if (Array.isArray(parsed) && parsed.length > 0) {
              setProjects(parsed);
            }
          } catch {
            // Keep hydrated fallback.
          }
        }
      })
      .catch(() => {
        sqliteHydratedRef.current = true;
      });
  }, [desktopApi, setThreads, setActiveRunByThread, setActiveThreadId, setProjects]);

  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  // Debounced SQLite persistence + immediate beforeunload flush so rapid restarts never lose in-flight state.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (desktopApi && sqliteHydratedRef.current) {
        void desktopApi.saveSqliteWorkspaceState(JSON.stringify(threads), JSON.stringify(projects));
      } else {
        persistThreads(threads);
        persistProjects(projects);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [threads, projects, desktopApi]);

  useEffect(() => {
    const onBeforeUnload = () => {
      if (desktopApi && sqliteHydratedRef.current) {
        void desktopApi.saveSqliteWorkspaceState(
          JSON.stringify(threadsRef.current),
          JSON.stringify(projectsRef.current),
        );
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [desktopApi]);

  useEffect(() => {
    persistSidebarPrefs({
      width: sidebarWidth,
      collapsed: sidebarCollapsed,
      customize: sidebarCustomize,
      highContrast,
    });
  }, [sidebarWidth, sidebarCollapsed, sidebarCustomize, highContrast]);

  const handleUpdateCustomize = useCallback(
    (patch: Partial<SidebarCustomizePrefs>) => {
      setSidebarCustomize((prev) => ({ ...prev, ...patch }));
    },
    [setSidebarCustomize],
  );

  // Wire zoom-aware traffic-light geometry, titlebar double-click, and global DnD drag-disable guard.
  useEffect(() => {
    const chromeApi = desktopApi ?? window.openAgentsDesktop;
    return installWindowChromeWiring({ chromeApi });
  }, [desktopApi]);

  // Suppress native Electron window drag regions whenever resizing panes or dragging files over the composer.
  useEffect(() => {
    setWindowDragDisabled(
      document.documentElement,
      isResizingSidebar || isResizingSidePanel,
      "sash-resize",
    );
    return () => {
      setWindowDragDisabled(document.documentElement, false, "sash-resize");
    };
  }, [isResizingSidebar, isResizingSidePanel]);

  useEffect(() => {
    setWindowDragDisabled(document.documentElement, dragOverComposer, "composer-dnd");
    return () => {
      setWindowDragDisabled(document.documentElement, false, "composer-dnd");
    };
  }, [dragOverComposer]);

  const handleStartSidebarResize = useCallback(
    (startX: number) => {
      const initialW = sidebarWidth;
      setWindowDragDisabled(document.documentElement, true, "sash-resize");
      setIsResizingSidebar(true);
      const onMove = (e: MouseEvent) => {
        const maxViewportAllowed = Math.max(SIDEBAR_MIN_WIDTH, window.innerWidth - 360);
        const clampedMax = Math.min(SIDEBAR_MAX_WIDTH, maxViewportAllowed);
        const next = Math.max(
          SIDEBAR_MIN_WIDTH,
          Math.min(clampedMax, Math.round(initialW + (e.clientX - startX))),
        );
        setSidebarWidth(next);
      };
      const onUp = () => {
        setWindowDragDisabled(document.documentElement, false, "sash-resize");
        setIsResizingSidebar(false);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [sidebarWidth, setSidebarWidth],
  );

  const handleStartSidePanelResize = useCallback(
    (startX: number) => {
      const initialW = sidePanelWidth;
      setWindowDragDisabled(document.documentElement, true, "sash-resize");
      setIsResizingSidePanel(true);
      const onMove = (e: MouseEvent) => {
        const maxAllowed = Math.min(1100, Math.round(window.innerWidth * 0.72));
        const next = Math.max(300, Math.min(maxAllowed, Math.round(initialW - (e.clientX - startX))));
        setSidePanelWidth(next);
      };
      const onUp = () => {
        setWindowDragDisabled(document.documentElement, false, "sash-resize");
        setIsResizingSidePanel(false);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [sidePanelWidth],
  );

  const ensureProjectListed = useCallback(
    (cwd: string) => {
      const trimmed = cwd.trim();
      if (!trimmed) return;
      setProjects((prev) => {
        if (prev.some((p) => p.cwd === trimmed)) return prev;
        return [...prev, createProject(trimmed)];
      });
    },
    [setProjects],
  );

  const refreshGitInfo = useCallback(
    async (cwd: string) => {
      if (!transport || !cwd) {
        setGitInfo(null);
        return;
      }
      try {
        const info = await transport.inspectWorkspace(cwd);
        setGitInfo(info);
      } catch {
        setGitInfo(null);
      }
    },
    [transport, setGitInfo],
  );

  // Bootstrap auth session, runtime info & local HTTP/SSE bridge credentials from Electron main.
  useEffect(() => {
    if (!desktopApi) return;
    void Promise.all([
      desktopApi.getAuthSession().catch(() => null),
      desktopApi.getRuntimeInfo().catch(() => null),
      desktopApi.getLocalBridgeInfo().catch(() => null),
    ]).then(([session, info, bridge]) => {
      setAuthSession(session);
      setAuthLoaded(true);
      if (info) setRuntimeInfo(info);
      if (bridge) setLocalBridgeInfo(bridge);
    });
  }, [desktopApi, setLocalBridgeInfo]);

  // Development-only main-branch staleness indicator & safe rebuild/relaunch subscription.
  useEffect(() => {
    if (!desktopApi?.getDevMainStatus) return;
    let cancelled = false;
    void desktopApi
      .getDevMainStatus()
      .then((status) => {
        if (!cancelled) setDevMainStatus(status);
      })
      .catch(() => {
        // Ignore outside Electron dev checkout.
      });
    const unsubscribe = desktopApi.onDevMainStatus?.((status) => {
      if (!cancelled) setDevMainStatus(status);
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [desktopApi]);

  const handleReloadFromMain = useCallback(() => {
    if (!desktopApi?.reloadFromMain) return;
    void desktopApi.reloadFromMain().catch(() => {
      // Failure state is pushed via `onDevMainStatus`; keep app open.
    });
  }, [desktopApi]);

  const handleSignIn = useCallback(async () => {
    if (!desktopApi || signingIn) return;
    setSigningIn(true);
    setSignInError(null);
    try {
      const res = await desktopApi.startBrowserSignIn();
      if (res.ok && res.session) {
        setAuthSession(res.session);
      } else if (!res.cancelled) {
        setSignInError(res.error ?? "Sign-in failed. Please try again.");
      }
    } catch (err) {
      setSignInError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setSigningIn(false);
    }
  }, [desktopApi, signingIn]);

  const handleCancelSignIn = useCallback(() => {
    if (!desktopApi) return;
    void desktopApi.cancelBrowserSignIn();
    setSigningIn(false);
  }, [desktopApi]);

  const handleSignOut = useCallback(async () => {
    if (!desktopApi) return;
    await desktopApi.signOut();
    setAuthSession(null);
    setSignInError(null);
  }, [desktopApi]);

  // Discover ACP agents & default workspace via the active shared `AcpTransport`.
  useEffect(() => {
    if (!transport) return;
    let cancelled = false;
    void Promise.all([transport.getAgyStatus(), transport.listAcpAgents()])
      .then(([agy, agents]) => {
        if (cancelled) return;
        setAgyStatus(agy);
        setAcpAgents(agents);
        if (agy.defaultCwd) {
          setThreads((prev) =>
            prev.map((t) => (t.projectCwd ? t : { ...t, projectCwd: agy.defaultCwd })),
          );
          setProjects((prev) => (prev.length > 0 ? prev : [createProject(agy.defaultCwd)]));
        }
      })
      .catch(() => {
        // Ignore transient startup race while bridge initializes.
      });
    return () => {
      cancelled = true;
    };
  }, [transport, setAgyStatus, setAcpAgents, setThreads, setProjects]);

  useEffect(() => {
    setBranchError(null);
    void refreshGitInfo(activeEffectiveCwd);
  }, [activeEffectiveCwd, refreshGitInfo]);

  const [pendingDrainThreadId, setPendingDrainThreadId] = useState<string | null>(null);

  // Subscribe to live ACP stream events (IPC in Electron Desktop, SSE over HTTP bridge otherwise) via shared pure reducer.
  useEffect(() => {
    if (!transport) return;
    return transport.onAgyEvent((ev: AgyStreamEvent) => {
      const prevActiveRuns = activeRunsRef.current;
      const next = applyAgyStreamEvent(
        { threads: threadsRef.current, activeRunByThread: prevActiveRuns },
        ev,
      );
      threadsRef.current = next.threads;
      activeRunsRef.current = next.activeRunByThread;
      setThreads(next.threads);
      if (next.activeRunByThread !== prevActiveRuns || ev.type === "done") {
        setActiveRunByThread(next.activeRunByThread);
      }
      if (ev.type === "done") {
        const finishedThread = next.threads.find((t) => t.id === ev.threadId);
        if (!ev.cancelled && ev.threadId !== activeThreadIdRef.current) {
          setUnreadThreadIds((prev) => ({ ...prev, [ev.threadId]: true }));
        }
        if (notificationsRef.current && desktopApi && !ev.cancelled && finishedThread) {
          const lastMsg = finishedThread.messages[finishedThread.messages.length - 1];
          const preview = (lastMsg?.text ?? "Turn completed").replace(/\s+/g, " ").slice(0, 120);
          desktopApi.notifyTurnCompleted({
            title: finishedThread.title || "OpenAgents",
            body: preview,
            threadId: finishedThread.id,
          });
        }
        // Trigger queued prompt drain when the thread's current active run finishes
        // (whether completed naturally or stopped via Stop/cancel).
        const wasCurrentActiveRun = !next.activeRunByThread[ev.threadId];
        if (wasCurrentActiveRun && (queuedRef.current[ev.threadId]?.length ?? 0) > 0) {
          setPendingDrainThreadId(ev.threadId);
        }
      }
    });
  }, [transport, desktopApi, setThreads, setActiveRunByThread, setUnreadThreadIds]);

  // Snap immediately to the bottom BEFORE paint whenever opening/switching threads so threads start at the bottom.
  useLayoutEffect(() => {
    stickToBottomRef.current = true;
    const el = messagesContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeThread?.id, activeCloudAgentId]);

  const lastMessage = activeThread?.messages[activeThread.messages.length - 1];

  const scrollToBottomIfPinned = useCallback(() => {
    if (!stickToBottomRef.current) return;
    const el = messagesContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  // Keep pinned to the bottom instantly during live streaming / new messages unless the user scrolled up.
  useLayoutEffect(() => {
    scrollToBottomIfPinned();
  }, [
    scrollToBottomIfPinned,
    activeThread?.messages.length,
    lastMessage?.text,
    lastMessage?.thought,
    lastMessage?.toolCalls?.length,
    lastMessage?.planSteps?.length,
  ]);

  const handleNewThreadInProject = useCallback(
    (projectCwd?: string, initialEnvMode?: WorkspaceEnvMode) => {
      const cwd = resolveNewThreadProjectCwd({
        requestedCwd: projectCwd,
        activeThread,
        autopilotThreadId: AUTOPILOT_THREAD_ID,
        fallbackProjectCwd: projectsRef.current[0]?.cwd,
        defaultCwd: agyStatus?.defaultCwd,
      });
      setSettingsOpen(false);
      setActiveCloudAgentId(null);
      // Reuse an existing empty project draft (never Autopilot) so Cmd+N / + New Conversation
      // stays in the active project without creating duplicate blank entries.
      const existingBlank = findReusableBlankThread(threadsRef.current, cwd, AUTOPILOT_THREAD_ID);
      if (existingBlank) {
        if (initialEnvMode && existingBlank.envMode !== initialEnvMode) {
          setThreads((prev) =>
            prev.map((t) => (t.id === existingBlank.id ? { ...t, envMode: initialEnvMode } : t)),
          );
        }
        setActiveThreadId(existingBlank.id);
        setTimeout(() => composerRef.current?.focus(), 20);
        return;
      }
      const nextAgentId = activeThread?.agentId || "antigravity";
      const baseThread = createThread(
        cwd,
        nextAgentId,
        activeThread?.model ?? (isAntigravityAgentId(nextAgentId) ? DEFAULT_AGY_MODEL_ID : ""),
        activeThread?.effort ?? DEFAULT_AGY_EFFORT,
      );
      const next = initialEnvMode ? { ...baseThread, envMode: initialEnvMode } : baseThread;
      ensureProjectListed(cwd);
      setThreads((prev) => [next, ...prev]);
      setActiveThreadId(next.id);
      setTimeout(() => composerRef.current?.focus(), 20);
    },
    [
      activeThread,
      agyStatus?.defaultCwd,
      ensureProjectListed,
      setThreads,
      setActiveThreadId,
      setActiveCloudAgentId,
    ],
  );

  const handleDeleteThread = useCallback(
    (threadId: string) => {
      const idx = threadsRef.current.findIndex((t) => t.id === threadId);
      const target = idx >= 0 ? threadsRef.current[idx] : undefined;
      if (target) {
        setUndoDeleted({ thread: target, index: idx });
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        undoTimerRef.current = setTimeout(() => setUndoDeleted(null), 5500);
      }
      const next = removeThreadFromList(
        threadsRef.current,
        activeThreadId,
        threadId,
        activeThread?.projectCwd || agyStatus?.defaultCwd || "",
      );
      setThreads(next.threads);
      setActiveThreadId(next.activeThreadId);
    },
    [activeThreadId, activeThread?.projectCwd, agyStatus?.defaultCwd, setThreads, setActiveThreadId],
  );

  const handleUndoDelete = useCallback(() => {
    if (!undoDeleted) return;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    const { thread, index } = undoDeleted;
    setThreads((prev) => {
      if (prev.some((t) => t.id === thread.id)) return prev;
      const copy = [...prev];
      copy.splice(Math.min(index, copy.length), 0, thread);
      return copy;
    });
    setActiveThreadId(thread.id);
    setUndoDeleted(null);
  }, [undoDeleted, setThreads, setActiveThreadId]);

  const handleCommitRenameThread = useCallback(
    (threadId: string, nextTitle: string) => {
      const trimmed = nextTitle.trim();
      if (trimmed) {
        setThreads((prev) =>
          prev.map((t) => (t.id === threadId ? { ...t, title: trimmed } : t)),
        );
      }
      setRenamingThreadId(null);
    },
    [setThreads],
  );

  const handleTogglePinThread = useCallback(
    (threadId: string) => {
      setThreads((prev) =>
        prev.map((t) => (t.id === threadId ? { ...t, pinned: !t.pinned } : t)),
      );
    },
    [setThreads],
  );

  const handleArchiveThread = useCallback(
    (threadId: string) => {
      const remaining = threadsRef.current.filter(
        (t) => t.id !== threadId && t.id !== AUTOPILOT_THREAD_ID && !t.archived,
      );
      if (activeThreadId === threadId && remaining.length === 0) {
        const target = threadsRef.current.find((t) => t.id === threadId);
        const fallbackCwd = target?.projectCwd || agyStatus?.defaultCwd || "";
        const fresh = createThread(fallbackCwd);
        setThreads((prev) => [
          fresh,
          ...prev.map((t) => (t.id === threadId ? { ...t, archived: true } : t)),
        ]);
        setActiveThreadId(fresh.id);
        return;
      }
      setThreads((prev) =>
        prev.map((t) => (t.id === threadId ? { ...t, archived: true } : t)),
      );
      if (activeThreadId === threadId && remaining[0]) {
        handleSelectThread(remaining[0].id);
      }
    },
    [activeThreadId, agyStatus?.defaultCwd, setThreads, setActiveThreadId, handleSelectThread],
  );

  const handleCloseThread = useCallback(
    (threadId: string) => {
      const currentThreads = threadsRef.current;
      const target = currentThreads.find((t) => t.id === threadId);
      if (!target) return;

      const fallbackCwd = target.projectCwd || agyStatus?.defaultCwd || "";
      const nextRemaining = currentThreads.filter(
        (t) => t.id !== threadId && t.id !== AUTOPILOT_THREAD_ID && !t.archived,
      );

      if (threadId === AUTOPILOT_THREAD_ID) {
        if (nextRemaining[0]) {
          handleSelectThread(nextRemaining[0].id);
        } else {
          const fresh = createThread(fallbackCwd);
          setThreads((prev) => [fresh, ...prev]);
          setActiveThreadId(fresh.id);
        }
        return;
      }

      const isEmptyDraft = target.messages.length === 0 && !target.conversationId;
      if (isEmptyDraft) {
        if (nextRemaining.length === 0) return;
        setThreads((prev) => prev.filter((t) => t.id !== threadId));
        if (activeThreadIdRef.current === threadId) {
          handleSelectThread(nextRemaining[0]!.id);
        }
        return;
      }

      if (activeThreadIdRef.current === threadId && nextRemaining.length === 0) {
        const fresh = createThread(fallbackCwd);
        setThreads((prev) => [
          fresh,
          ...prev.map((t) => (t.id === threadId ? { ...t, archived: true } : t)),
        ]);
        setActiveThreadId(fresh.id);
        return;
      }

      if (!target.archived) {
        setThreads((prev) =>
          prev.map((t) => (t.id === threadId ? { ...t, archived: true } : t)),
        );
      }
      if (activeThreadIdRef.current === threadId && nextRemaining[0]) {
        handleSelectThread(nextRemaining[0].id);
      }
    },
    [agyStatus?.defaultCwd, handleSelectThread, setThreads, setActiveThreadId],
  );

  const handleUnarchiveThread = useCallback(
    (threadId: string) => {
      setThreads((prev) =>
        prev.map((t) => (t.id === threadId ? { ...t, archived: false } : t)),
      );
    },
    [setThreads],
  );

  const handleAddProject = useCallback(async () => {
    if (!desktopApi) return;
    const picked = await desktopApi.pickDirectory(
      activeThread?.projectCwd || agyStatus?.defaultCwd,
    );
    if (!picked) return;
    setProjects((prev) => {
      const existing = prev.find((p) => p.cwd === picked);
      if (existing) {
        return prev.map((p) => (p.cwd === picked ? { ...p, pinned: true } : p));
      }
      return [...prev, createProject(picked, true)];
    });
    if (activeThread && !envLocked) {
      setThreads((prev) =>
        prev.map((t) =>
          t.id === activeThread.id
            ? { ...t, projectCwd: picked, worktreePath: null, baseBranch: null }
            : t,
        ),
      );
      setTimeout(() => composerRef.current?.focus(), 20);
    } else {
      handleNewThreadInProject(picked);
    }
  }, [
    desktopApi,
    activeThread,
    agyStatus?.defaultCwd,
    envLocked,
    handleNewThreadInProject,
    setProjects,
    setThreads,
  ]);

  // Keyboard shortcuts: ⌘K, ⌘N, ⌘W, ⌘\, ⌘[ / ⌘] (History), ⌘⇧D (Changes), ⌘F (Find), ⌘, (Settings).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
      } else if (key === "n" && !e.shiftKey) {
        e.preventDefault();
        handleNewThreadInProject();
      } else if (key === "w" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (!e.repeat) {
          handleCloseActiveRef.current();
        }
      } else if (e.key === "\\") {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      } else if (e.key === "[") {
        e.preventDefault();
        handleGoBack();
      } else if (e.key === "]") {
        e.preventDefault();
        handleGoForward();
      } else if (key === "d" && e.shiftKey) {
        e.preventDefault();
        setEditorOpen(false);
        setSidePanelMaximized(false);
        setChangesOpen((v) => {
          const next = !v;
          lastActivePaneRef.current = next ? "side-panel" : "thread";
          return next;
        });
      } else if (key === "f") {
        // Let CodeMirror's built-in in-file find/replace handle ⌘F when the editor has focus.
        if (e.target instanceof HTMLElement && e.target.closest(".cm-editor")) {
          return;
        }
        e.preventDefault();
        setFindOpen(true);
      } else if (e.key === ",") {
        e.preventDefault();
        setSettingsTab("general");
        setSettingsOpen((v) => {
          const next = !v;
          if (next) setSidebarCollapsed(false);
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleNewThreadInProject,
    handleGoBack,
    handleGoForward,
    activeThread?.projectCwd,
    agyStatus?.defaultCwd,
    setSidebarCollapsed,
  ]);

  // Native macOS Application Menu bridge.
  useEffect(() => {
    if (!desktopApi) return;
    return desktopApi.onMenuCommand((cmd) => {
      switch (cmd) {
        case "new-chat":
          handleNewThreadInProject();
          return;
        case "close-active":
          handleCloseActiveRef.current();
          return;
        case "open-settings":
          setSettingsTab("general");
          setSidebarCollapsed(false);
          setSettingsOpen(true);
          return;
        case "check-updates":
          setSettingsTab("updates");
          setSidebarCollapsed(false);
          setSettingsOpen(true);
          return;
        case "toggle-sidebar":
          setSidebarCollapsed((v) => !v);
          return;
        case "toggle-changes":
          setEditorOpen(false);
          setSidePanelMaximized(false);
          setChangesOpen((v) => {
            const next = !v;
            lastActivePaneRef.current = next ? "side-panel" : "thread";
            return next;
          });
          return;
        case "find-in-thread":
          setFindOpen(true);
          return;
        case "open-search":
          setCommandPaletteOpen(true);
          return;
        case "add-project":
          void handleAddProject();
          return;
        case "import-antigravity":
          setShowImportModal(true);
          return;
      }
    });
  }, [
    desktopApi,
    handleNewThreadInProject,
    handleAddProject,
    activeThread?.projectCwd,
    agyStatus?.defaultCwd,
    setSidebarCollapsed,
  ]);

  const handleSelectProjectCwd = useCallback(
    (cwd: string) => {
      if (!activeThread || envLocked) return;
      ensureProjectListed(cwd);
      setThreads((prev) =>
        prev.map((t) =>
          t.id === activeThread.id
            ? { ...t, projectCwd: cwd, worktreePath: null, baseBranch: null }
            : t,
        ),
      );
    },
    [activeThread, envLocked, ensureProjectListed, setThreads],
  );

  const handleChangeEnvMode = useCallback(
    (mode: WorkspaceEnvMode) => {
      if (!activeThread || envLocked) return;
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== activeThread.id) return t;
          if (mode === "cloud" && !isAntigravityAgentId(t.agentId)) {
            return {
              ...t,
              envMode: mode,
              agentId: "antigravity",
              model: DEFAULT_AGY_MODEL_ID,
              effort: DEFAULT_AGY_EFFORT,
            };
          }
          return { ...t, envMode: mode };
        }),
      );
    },
    [activeThread, envLocked, setThreads],
  );

  const handleSelectBranch = useCallback(
    async (branch: string) => {
      if (!activeThread || !transport) return;
      setBranchError(null);
      if (activeThread.envMode === "worktree" && !activeThread.worktreePath) {
        setThreads((prev) =>
          prev.map((t) => (t.id === activeThread.id ? { ...t, baseBranch: branch } : t)),
        );
        return;
      }
      setBranchBusy(true);
      const res = await transport.switchGitBranch(activeEffectiveCwd, branch);
      setBranchBusy(false);
      if (!res.ok) {
        setBranchError(res.error ?? "Could not switch git branch");
      }
      await refreshGitInfo(activeEffectiveCwd);
    },
    [activeThread, transport, activeEffectiveCwd, refreshGitInfo, setThreads],
  );

  const handleCreateBranch = useCallback(
    async (branch: string) => {
      if (!activeThread || !transport) return;
      setBranchError(null);
      setBranchBusy(true);
      const res = await transport.switchGitBranch(activeEffectiveCwd, branch, true);
      setBranchBusy(false);
      if (!res.ok) {
        setBranchError(res.error ?? "Could not create git branch");
      }
      await refreshGitInfo(activeEffectiveCwd);
    },
    [activeThread, transport, activeEffectiveCwd, refreshGitInfo],
  );

  const handleSelectAgent = useCallback(
    (agentId: string) => {
      if (!activeThread || envLocked) return;
      const defaultModel = isAntigravityAgentId(agentId) ? DEFAULT_AGY_MODEL_ID : "";
      setThreads((prev) =>
        prev.map((t) =>
          t.id === activeThread.id
            ? {
                ...t,
                agentId,
                model: defaultModel,
                effort: DEFAULT_AGY_EFFORT,
                ...(t.envMode === "cloud" && !isAntigravityAgentId(agentId)
                  ? { envMode: "local" as const }
                  : {}),
              }
            : t,
        ),
      );
    },
    [activeThread, envLocked, setThreads],
  );

  const handleSelectModel = useCallback(
    (model: string, effort: AgyEffortLevel) => {
      if (!activeThread) return;
      setThreads((prev) =>
        prev.map((t) => (t.id === activeThread.id ? { ...t, model, effort } : t)),
      );
    },
    [activeThread, setThreads],
  );

  const handleSelectEffort = useCallback(
    (effort: AgyEffortLevel) => {
      if (!activeThread) return;
      setThreads((prev) =>
        prev.map((t) => (t.id === activeThread.id ? { ...t, effort } : t)),
      );
    },
    [activeThread, setThreads],
  );

  // `@file` autocomplete query watcher.
  useEffect(() => {
    const match = /(?:^|\s)@([^\s@]*)$/.exec(draft);
    if (!match) {
      setMentionQuery(null);
      setMentionFiles([]);
      return;
    }
    const q = match[1] ?? "";
    setMentionQuery(q);
    setMentionIdx(0);
    if (!desktopApi || !activeEffectiveCwd) return;
    let cancelled = false;
    void desktopApi.listWorkspaceFiles(activeEffectiveCwd, q, 18).then((files) => {
      if (!cancelled) setMentionFiles(files);
    });
    return () => {
      cancelled = true;
    };
  }, [draft, desktopApi, activeEffectiveCwd]);

  const matchingSlashCommands = useMemo(() => {
    const trimmed = draft.trimStart();
    if (!trimmed.startsWith("/") || trimmed.includes("\n") || trimmed.includes(" ")) return [];
    const lower = trimmed.toLowerCase();
    return SLASH_COMMANDS.filter((c) => c.command.startsWith(lower));
  }, [draft]);

  const executeSlashCommand = useCallback(
    (cmd: string): boolean => {
      switch (cmd) {
        case "/new":
          setDraft("");
          handleNewThreadInProject(activeThread?.projectCwd || agyStatus?.defaultCwd || "");
          return true;
        case "/diff":
          setDraft("");
          setChangesOpen((v) => !v);
          return true;
        case "/import":
          setDraft("");
          setShowImportModal(true);
          return true;
        case "/settings":
          setDraft("");
          setSettingsTab("general");
          setSidebarCollapsed(false);
          setSettingsOpen(true);
          return true;
        case "/clear":
          setDraft("");
          setAttachments([]);
          return true;
        default:
          return false;
      }
    },
    [setDraft, handleNewThreadInProject, activeThread?.projectCwd, agyStatus?.defaultCwd],
  );

  const handleSend = useCallback(
    async (
      overridePrompt?: string,
      overrideAttachments?: readonly AgyPromptAttachment[],
      overrideThreadId?: string,
      options?: { readonly interruptActiveRun?: boolean },
    ) => {
      const targetThread = overrideThreadId
        ? threadsRef.current.find((t) => t.id === overrideThreadId)
        : activeThread;
      const prompt = (overridePrompt ?? draft).trim();
      const sendAttachments = overrideAttachments ?? attachments;
      if ((!prompt && sendAttachments.length === 0) || !targetThread) return;

      // Intercept local slash commands when typing interactively.
      if (!overridePrompt && prompt.startsWith("/") && !prompt.includes(" ")) {
        if (executeSlashCommand(prompt.toLowerCase())) return;
      }

      // Mid-turn Prompt Queue: pressing Enter while streaming queues the next turn,
      // unless explicitly steering/interrupting the active run.
      const interruptedRunId = activeRunsRef.current[targetThread.id];
      if (interruptedRunId && !options?.interruptActiveRun) {
        if (!overridePrompt) {
          setDraft("");
          setAttachments([]);
        }
        setQueuedByThread((prev) => ({
          ...prev,
          [targetThread.id]: [
            ...(prev[targetThread.id] ?? []),
            {
              id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              text: prompt || "Analyze attached files",
              ...(sendAttachments.length > 0 ? { attachments: sendAttachments } : {}),
            },
          ],
        }));
        return;
      }

      if (interruptedRunId && options?.interruptActiveRun) {
        const settled = applyAgyStreamEvent(
          { threads: threadsRef.current, activeRunByThread: activeRunsRef.current },
          {
            type: "done",
            runId: interruptedRunId,
            threadId: targetThread.id,
            exitCode: 0,
            cancelled: true,
          },
        );
        threadsRef.current = settled.threads;
        activeRunsRef.current = settled.activeRunByThread;
      }

      if (!overridePrompt) {
        setDraft("");
        setAttachments([]);
      }
      setBranchError(null);

      const finalPrompt = prompt || "Analyze the attached files.";
      const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const selectedFamily =
        modelFamilies.find((f) => f.familyId === targetThread.model) ?? modelFamilies[0];
      const modelLabel =
        targetThread.id === AUTOPILOT_THREAD_ID
          ? "Autopilot"
          : selectedFamily
            ? activeAgent?.supportsEffort !== false
              ? `${selectedFamily.label} ${EFFORT_LABELS[targetThread.effort]}`
              : selectedFamily.label
            : (activeAgent?.name ?? "Antigravity");

      const targetThreadId = targetThread.id;
      const targetConversationId = targetThread.conversationId;
      // Preserve prior unsent/failed turn context (text + image attachments) if earlier messages never reached the backend.
      const effectiveWireTurn = buildEffectiveTurnPayload(
        targetThread,
        finalPrompt,
        sendAttachments,
      );
      let targetCwd =
        targetThread.worktreePath || targetThread.projectCwd || agyStatus?.defaultCwd || "";
      const resolvedSelection = resolveAgyCliSelection(
        modelFamilies,
        targetThread.model,
        targetThread.effort,
      );

      const nextOptimisticThreads = appendOptimisticTurn(threadsRef.current, {
        threadId: targetThreadId,
        runId,
        prompt: finalPrompt,
        modelLabel,
        attachments: sendAttachments,
      }).map((t) => {
        if (t.id !== targetThreadId) return t;
        const patched =
          targetThreadId === AUTOPILOT_THREAD_ID ? { ...t, title: "Autopilot" } : t;
        return sidebarCustomize.autoPin ? { ...patched, pinned: true } : patched;
      });
      const nextActiveRuns = { ...activeRunsRef.current, [targetThreadId]: runId };
      threadsRef.current = nextOptimisticThreads;
      activeRunsRef.current = nextActiveRuns;
      setThreads(nextOptimisticThreads);
      stickToBottomRef.current = true;
      setActiveRunByThread(nextActiveRuns);

      if (!transport) {
        const cleared = { ...activeRunsRef.current };
        delete cleared[targetThreadId];
        activeRunsRef.current = cleared;
        setActiveRunByThread(cleared);
        return;
      }

      // Unified Cloud launch: starting a chat in Cloud mode spins up a Vercel Sandbox
      // automatically cloned from whatever git repo the chat was started in — zero popup.
      if (targetThread.envMode === "cloud") {
        setThreads((prev) =>
          prev.map((t) =>
            t.id === targetThreadId
              ? {
                  ...t,
                  messages: t.messages.map((m) =>
                    m.runId === runId ? { ...m, activity: "Starting sandbox…" } : m,
                  ),
                }
              : t,
          ),
        );
        try {
          let activeCfg = cloudConfig;
          if (!activeCfg.token && desktopApi) {
            activeCfg = await desktopApi.getCloudAgentConfig();
            setCloudConfig(activeCfg);
          }
          if (!activeCfg.token) {
            throw new Error("Log in to OpenAgents to launch Cloud Agents.");
          }
          let repoUrl: string | undefined =
            gitInfo && gitInfo.cwd === targetCwd && gitInfo.remoteUrl
              ? gitInfo.remoteUrl
              : undefined;
          if (!repoUrl && targetCwd) {
            const inspected = await transport.inspectWorkspace(targetCwd).catch(() => null);
            if (inspected?.remoteUrl) repoUrl = inspected.remoteUrl;
          }

          const payload = {
            prompt: finalPrompt,
            repoUrl,
            model: resolveCloudAgentModel(resolvedSelection.model),
          };

          let created;
          try {
            created = await createCloudAgent(activeCfg, payload);
          } catch (firstErr) {
            const errMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
            if (desktopApi && /401|unauthorized/i.test(errMsg)) {
              const refreshed = await desktopApi.getCloudAgentConfig();
              setCloudConfig(refreshed);
              created = await createCloudAgent(refreshed, payload);
            } else if (desktopApi && /412|credentials|lift/i.test(errMsg)) {
              const lifted = await desktopApi.liftAgyAuthToCloud();
              if (!lifted.ok) throw new Error(lifted.error ?? errMsg);
              created = await createCloudAgent(activeCfg, payload);
            } else {
              throw firstErr;
            }
          }

          setActiveRunByThread((prev) => {
            const next = { ...prev };
            delete next[targetThreadId];
            return next;
          });
          // Clean up the temporary local draft so it does not leave a duplicate local thread.
          const cleaned = removeThreadFromList(
            threadsRef.current,
            activeThreadIdRef.current,
            targetThreadId,
            targetCwd || agyStatus?.defaultCwd || "",
          );
          setThreads(cleaned.threads);
          setActiveThreadId(cleaned.activeThreadId);
          setCloudAgents((prev) => {
            const summary: CloudAgentSummary = {
              id: created.id,
              name: created.name,
              status: created.status,
              sandboxName: created.sandboxName,
              repoUrl: created.repoUrl,
              model: created.model,
              agyConversationId: created.agyConversationId,
              activeActivity: created.activeActivity,
              lastError: created.lastError,
              createdAt: created.createdAt,
              updatedAt: created.updatedAt,
              messageCount: created.messages.length,
              lastMessagePreview: finalPrompt.slice(0, 140),
              lastEventSeq: created.lastEventSeq,
              changedFiles: created.gitSummary?.changedFiles ?? 0,
            };
            return [summary, ...prev.filter((a) => a.id !== created.id)];
          });
          setActiveCloudAgentId(created.id);
        } catch (cloudErr) {
          setActiveRunByThread((prev) => {
            const next = { ...prev };
            delete next[targetThreadId];
            return next;
          });
          setThreads((prev) =>
            prev.map((t) =>
              t.id === targetThreadId
                ? {
                    ...t,
                    messages: t.messages.map((m) =>
                      m.runId === runId
                        ? {
                            ...m,
                            text: (() => {
                              const raw =
                                cloudErr instanceof Error
                                  ? cloudErr.message
                                  : "Could not start Cloud Agent.";
                              if (/failed to fetch|load failed|networkerror|econnrefused/i.test(raw)) {
                                return "Could not reach OpenAgents Cloud. Check your connection and try again.";
                              }
                              return raw;
                            })(),
                            streaming: false,
                            error: true,
                            activity: undefined,
                          }
                        : m,
                    ),
                  }
                : t,
            ),
          );
        }
        return;
      }

      if (targetThread.envMode === "worktree" && !targetThread.worktreePath && targetCwd) {
        const wt = await transport.createGitWorktree(
          targetCwd,
          targetThread.baseBranch ?? gitInfo?.branch ?? undefined,
        );
        if (!wt.ok || !wt.worktreePath) {
          setActiveRunByThread((prev) => {
            const next = { ...prev };
            delete next[targetThreadId];
            return next;
          });
          setThreads((prev) =>
            prev.map((t) =>
              t.id === targetThreadId
                ? {
                    ...t,
                    messages: t.messages.map((m) =>
                      m.runId === runId
                        ? {
                            ...m,
                            text: wt.error ?? "Failed to create git worktree",
                            streaming: false,
                            error: true,
                            activity: undefined,
                          }
                        : m,
                    ),
                  }
                : t,
            ),
          );
          return;
        }
        targetCwd = wt.worktreePath;
        setThreads((prev) =>
          prev.map((t) =>
            t.id === targetThreadId
              ? {
                  ...t,
                  worktreePath: wt.worktreePath ?? null,
                  baseBranch: wt.branch ?? t.baseBranch,
                  messages: t.messages.map((m) =>
                    m.runId === runId ? { ...m, activity: "Starting turn…" } : m,
                  ),
                }
              : t,
          ),
        );
        void refreshGitInfo(targetCwd);
      }

      const res = await transport.startAgyTurn({
        runId,
        threadId: targetThreadId,
        agentId: targetThread.agentId || "antigravity",
        prompt: effectiveWireTurn.prompt,
        conversationId: targetConversationId,
        cwd: targetCwd || undefined,
        model: resolvedSelection.model,
        effort: activeAgent?.supportsEffort !== false ? resolvedSelection.effort : undefined,
        ...(effectiveWireTurn.attachments.length > 0
          ? { attachments: effectiveWireTurn.attachments }
          : {}),
      });

      if (!res.ok) {
        const clearedRuns = { ...activeRunsRef.current };
        if (clearedRuns[targetThreadId] === runId) {
          delete clearedRuns[targetThreadId];
        }
        activeRunsRef.current = clearedRuns;
        setActiveRunByThread(clearedRuns);
        const erroredThreads = threadsRef.current.map((t) =>
          t.id === targetThreadId
            ? {
                ...t,
                messages: t.messages.map((m) =>
                  m.runId === runId
                    ? {
                        ...m,
                        text: res.error ?? "Failed to launch ACP agent",
                        streaming: false,
                        error: true,
                        activity: undefined,
                      }
                    : m,
                ),
              }
            : t,
        );
        threadsRef.current = erroredThreads;
        setThreads(erroredThreads);
      }
    },
    [
      draft,
      attachments,
      activeThread,
      agyStatus?.defaultCwd,
      transport,
      modelFamilies,
      gitInfo,
      cloudConfig,
      desktopApi,
      refreshGitInfo,
      activeAgent,
      executeSlashCommand,
      sidebarCustomize.autoPin,
      setDraft,
      setQueuedByThread,
      setThreads,
      setActiveThreadId,
      setActiveRunByThread,
    ],
  );

  // Silently resume an interrupted turn in place: reopens the existing assistant message
  // without injecting any synthetic user bubble into the visible chat transcript.
  const handleResumeInterruptedTurn = useCallback(
    async (
      threadId: string,
      lastStep?: string,
      targetMessageId?: string,
    ): Promise<void> => {
      const targetThread = threadsRef.current.find((t) => t.id === threadId);
      if (!targetThread || !transport) return;
      if (activeRunsRef.current[threadId]) return;

      const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const selectedFamily =
        modelFamilies.find((f) => f.familyId === targetThread.model) ?? modelFamilies[0];
      const modelLabel =
        targetThread.id === AUTOPILOT_THREAD_ID
          ? "Autopilot"
          : selectedFamily
            ? activeAgent?.supportsEffort !== false
              ? `${selectedFamily.label} ${EFFORT_LABELS[targetThread.effort]}`
              : selectedFamily.label
            : (activeAgent?.name ?? "Antigravity");

      const targetCwd =
        targetThread.worktreePath || targetThread.projectCwd || agyStatus?.defaultCwd || "";
      const resolvedSelection = resolveAgyCliSelection(
        modelFamilies,
        targetThread.model,
        targetThread.effort,
      );

      // Update refs synchronously before calling `transport.startAgyTurn` so no incoming
      // IPC events can race ahead of React state.
      const nextThreads = prepareSilentResumeTurn(threadsRef.current, {
        threadId,
        runId,
        targetMessageId,
        modelLabel,
      });
      const nextActiveRuns = { ...activeRunsRef.current, [threadId]: runId };
      threadsRef.current = nextThreads;
      activeRunsRef.current = nextActiveRuns;
      setThreads(nextThreads);
      setActiveRunByThread(nextActiveRuns);

      const res = await transport.startAgyTurn({
        runId,
        threadId,
        agentId: targetThread.agentId || "antigravity",
        prompt: buildResumeInterruptedPrompt(lastStep),
        conversationId: targetThread.conversationId,
        cwd: targetCwd || undefined,
        model: resolvedSelection.model,
        effort: activeAgent?.supportsEffort !== false ? resolvedSelection.effort : undefined,
      });

      if (!res.ok) {
        const clearedRuns = { ...activeRunsRef.current };
        if (clearedRuns[threadId] === runId) {
          delete clearedRuns[threadId];
        }
        activeRunsRef.current = clearedRuns;
        setActiveRunByThread(clearedRuns);
        const erroredThreads = threadsRef.current.map((t) =>
          t.id === threadId
            ? {
                ...t,
                messages: t.messages.map((m) =>
                  m.runId === runId
                    ? {
                        ...m,
                        streaming: false,
                        error: true,
                        errorMessage: res.error ?? "Failed to resume ACP turn",
                        text: m.text || (res.error ?? "Failed to resume ACP turn"),
                        activity: undefined,
                      }
                    : m,
                ),
              }
            : t,
        );
        threadsRef.current = erroredThreads;
        setThreads(erroredThreads);
      }
    },
    [
      transport,
      modelFamilies,
      activeAgent,
      agyStatus?.defaultCwd,
      setThreads,
      setActiveRunByThread,
    ],
  );

  // Auto-dispatch queued follow-up prompts when a turn finishes.
  useEffect(() => {
    if (!pendingDrainThreadId) return;
    const list = queuedRef.current[pendingDrainThreadId];
    setPendingDrainThreadId(null);
    if (!list || list.length === 0) return;
    const [head, ...rest] = list;
    setQueuedByThread((prev) => ({ ...prev, [pendingDrainThreadId]: rest }));
    if (head) {
      void handleSend(head.text, head.attachments ?? [], pendingDrainThreadId);
    }
  }, [pendingDrainThreadId, handleSend, setQueuedByThread]);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Reconcile interrupted turns on startup: check on-disk Antigravity transcript first
  // (for standard non-scheduled threads), and seamlessly auto-resume any interrupted turn
  // within AUTO_RESUME_WINDOW_MS (24h) silently in place with staggered launches.
  useEffect(() => {
    if (pendingInterrupted.length === 0 || !transport) return;
    if (desktopApi && !authSession) return;
    const batch = pendingInterrupted;
    setPendingInterrupted([]);

    void (async () => {
      let launchedCount = 0;
      for (const info of batch) {
        if (!isMountedRef.current) return;
        const localThread = threadsRef.current.find((t) => t.id === info.threadId);
        if (!localThread) continue;
        if (activeRunsRef.current[info.threadId]) continue;

        // 1. Check if the backend finished writing the final answer to disk before shutdown.
        // Skip disk short-circuit for Autopilot or scheduled loops so multi-window runs always resume.
        let reconciledFromDisk = false;
        const isScheduledOrAutopilot =
          info.threadId === AUTOPILOT_THREAD_ID ||
          (info.lastStep ?? "").toLowerCase().includes("schedule");
        if (desktopApi && info.conversationId && !isScheduledOrAutopilot) {
          try {
            const imported = await desktopApi.importAntigravityConversation(info.conversationId);
            if (!isMountedRef.current) return;
            const lastDiskMsg = imported.ok
              ? [...imported.messages].reverse().find((m) => m.role === "assistant")
              : undefined;
            if (lastDiskMsg && lastDiskMsg.text.trim().length > 0) {
              const latestThread = threadsRef.current.find((t) => t.id === info.threadId);
              const lastLocalIdx = latestThread
                ? [...latestThread.messages]
                    .map((m, idx) => ({ m, idx }))
                    .reverse()
                    .find(({ m }) => m.role === "assistant" && m.interrupted)?.idx
                : undefined;
              if (latestThread && lastLocalIdx !== undefined) {
                const localText = latestThread.messages[lastLocalIdx]?.text.trim() ?? "";
                if (!localText || lastDiskMsg.text.trim().length > localText.length) {
                  reconciledFromDisk = true;
                  const updatedThreads = threadsRef.current.map((t) =>
                    t.id === info.threadId
                      ? {
                          ...t,
                          messages: t.messages.map((m, idx) =>
                            idx === lastLocalIdx
                              ? {
                                  ...m,
                                  text: lastDiskMsg.text,
                                  thought: lastDiskMsg.thought ?? m.thought,
                                  toolCalls: lastDiskMsg.toolCalls ?? m.toolCalls,
                                  planSteps: lastDiskMsg.planSteps ?? m.planSteps,
                                  // Clear stale pre-interrupt `parts` so the full recovered
                                  // disk transcript (work + final response) renders cleanly.
                                  parts: undefined,
                                  interrupted: false,
                                  interruptedReason: undefined,
                                  interruptedLastStep: undefined,
                                  interruptedAutoResumed: true,
                                }
                              : m,
                          ),
                        }
                      : t,
                  );
                  threadsRef.current = updatedThreads;
                  setThreads(updatedThreads);
                }
              }
            }
          } catch {
            // Fall through to silent auto-resume.
          }
        }

        // 2. Seamlessly auto-resume interrupted runs silently in place (staggered so multiple
        // threads never stampede cold `agy acp` spawns).
        if (
          isMountedRef.current &&
          !reconciledFromDisk &&
          info.shouldAutoResume &&
          !activeRunsRef.current[info.threadId]
        ) {
          if (launchedCount > 0) {
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          if (!isMountedRef.current || activeRunsRef.current[info.threadId]) continue;
          launchedCount += 1;
          await handleResumeInterruptedTurn(info.threadId, info.lastStep);
        }
      }
    })();
  }, [pendingInterrupted, transport, desktopApi, authSession, handleResumeInterruptedTurn, setThreads]);

  const handleAnswerQuestion = useCallback(
    (answer: AgyQuestionAnswer) => {
      if (!desktopApi) return;
      void desktopApi.respondToAcpQuestion(answer);
    },
    [desktopApi],
  );

  const handleComposerPaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageItems = items.filter((item) => item.type.startsWith("image/"));
    if (imageItems.length === 0) return;
    e.preventDefault();
    for (const item of imageItems) {
      const file = item.getAsFile();
      if (!file) continue;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== "string") return;
        setAttachments((prev) => [
          ...prev,
          {
            id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: "image",
            name: file.name || "pasted-image.png",
            mimeType: file.type || "image/png",
            dataUrl: reader.result as string,
          },
        ]);
      };
      reader.readAsDataURL(file);
    }
  }, []);

  const handleAttachFiles = useCallback(async () => {
    if (desktopApi?.pickAttachments) {
      const picked = await desktopApi.pickAttachments(activeEffectiveCwd || undefined);
      if (picked.length > 0) {
        setAttachments((prev) => [...prev, ...picked]);
      }
      composerRef.current?.focus();
      return;
    }
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = () => {
      const files = Array.from(input.files ?? []);
      for (const file of files) {
        if (file.type.startsWith("image/")) {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result !== "string") return;
            setAttachments((prev) => [
              ...prev,
              {
                id: `pick-img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                kind: "image",
                name: file.name,
                mimeType: file.type,
                dataUrl: reader.result as string,
              },
            ]);
          };
          reader.readAsDataURL(file);
        } else {
          const filePath = (file as File & { path?: string }).path;
          setAttachments((prev) => [
            ...prev,
            {
              id: `pick-file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              kind: "file",
              name: file.name,
              ...(filePath ? { path: filePath } : {}),
              mimeType: file.type || undefined,
            },
          ]);
        }
      }
      composerRef.current?.focus();
    };
    input.click();
  }, [desktopApi, activeEffectiveCwd]);

  const handleComposerDrop = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOverComposer(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    for (const file of files) {
      if (file.type.startsWith("image/")) {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result !== "string") return;
          setAttachments((prev) => [
            ...prev,
            {
              id: `drop-img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              kind: "image",
              name: file.name,
              mimeType: file.type,
              dataUrl: reader.result as string,
            },
          ]);
        };
        reader.readAsDataURL(file);
      } else {
        const filePath = (file as File & { path?: string }).path;
        if (filePath) {
          setAttachments((prev) => [
            ...prev,
            {
              id: `drop-file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              kind: "file",
              name: file.name,
              path: filePath,
              mimeType: file.type || undefined,
            },
          ]);
        }
      }
    }
  }, []);

  // In-thread `⌘F` match indices.
  const findMatches = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!findOpen || !q || !activeThread) return [] as string[];
    return activeThread.messages
      .filter((m) => m.text.toLowerCase().includes(q))
      .map((m) => m.id);
  }, [findOpen, findQuery, activeThread]);

  const activeFindMessageId = findMatches[findIndex] ?? null;

  useEffect(() => {
    setFindIndex(0);
  }, [findQuery, activeThread?.id]);

  useEffect(() => {
    if (!activeFindMessageId) return;
    document.getElementById(`msg-${activeFindMessageId}`)?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }, [activeFindMessageId]);

  const handleSteerQueued = useCallback(
    (entry: { readonly id: string; readonly text: string }) => {
      const threadId = activeThreadKey;
      const currentList = queuedRef.current[threadId] ?? [];
      const fullEntry = currentList.find((item) => item.id === entry.id) ?? entry;
      const nextList = currentList.filter((item) => item.id !== entry.id);
      queuedRef.current = { ...queuedRef.current, [threadId]: nextList };
      setQueuedByThread((prev) => ({
        ...prev,
        [threadId]: (prev[threadId] ?? []).filter((item) => item.id !== entry.id),
      }));
      const entryAttachments =
        "attachments" in fullEntry && Array.isArray(fullEntry.attachments)
          ? fullEntry.attachments
          : [];
      void handleSend(fullEntry.text, entryAttachments, threadId, {
        interruptActiveRun: true,
      });
    },
    [activeThreadKey, handleSend, setQueuedByThread],
  );

  const handleStop = useCallback(async () => {
    if (!transport || !activeRunId) return;
    const queued = queuedRef.current[activeThreadKey] ?? [];
    if (queued.length > 0 && queued[0]) {
      handleSteerQueued(queued[0]);
      return;
    }
    await transport.cancelAgyTurn(activeRunId);
  }, [transport, activeRunId, activeThreadKey, handleSteerQueued]);

  const importedConversationIds = useMemo(() => {
    const ids = new Set<string>();
    for (const t of threads) {
      if (t.conversationId) ids.add(t.conversationId);
    }
    return ids;
  }, [threads]);

  const handleAntigravityImported = useCallback(
    (imported: ImportedAntigravityConversation) => {
      const targetCwd = imported.cwd || agyStatus?.defaultCwd || "";
      if (targetCwd) {
        ensureProjectListed(targetCwd);
      }
      const nextThread = {
        ...createThread(
          targetCwd,
          "antigravity",
          imported.model || DEFAULT_AGY_MODEL_ID,
          imported.effort || DEFAULT_AGY_EFFORT,
        ),
        title: imported.title || "Imported conversation",
        conversationId: imported.conversationId,
        updatedAt: imported.updatedAt || Date.now(),
        messages: imported.messages.map((m) => ({
          id: m.id,
          role: m.role,
          text: m.text,
          thought: m.thought,
          toolCalls: m.toolCalls,
          planSteps: m.planSteps,
          modelLabel: m.modelLabel,
          streaming: false,
        })),
      };
      setThreads((prev) => [nextThread, ...prev]);
      setActiveThreadId(nextThread.id);
      setTimeout(() => composerRef.current?.focus(), 20);
    },
    [agyStatus?.defaultCwd, ensureProjectListed, setThreads, setActiveThreadId],
  );

  const handleOpenExistingConversation = useCallback(
    (conversationId: string) => {
      const match = threadsRef.current.find((t) => t.conversationId === conversationId);
      if (match) {
        setActiveThreadId(match.id);
      }
    },
    [setActiveThreadId],
  );

  const handleRotatePairing = useCallback(async () => {
    if (!desktopApi) return;
    const next = await desktopApi.rotateBridgePairingCode();
    setLocalBridgeInfo(next);
  }, [desktopApi, setLocalBridgeInfo]);

  const handleToggleRemoteTunnel = useCallback(
    async (nextEnabled: boolean) => {
      if (!desktopApi || tunnelBusy) return;
      setTunnelBusy(true);
      try {
        const next = await desktopApi.setRemoteTunnelEnabled(nextEnabled);
        setLocalBridgeInfo(next);
      } finally {
        setTunnelBusy(false);
      }
    },
    [desktopApi, setLocalBridgeInfo, tunnelBusy],
  );

  const handleTogglePinProject = useCallback(
    (projectCwd: string) => {
      setProjects((prev) =>
        prev.map((p) => (p.cwd === projectCwd ? { ...p, pinned: !p.pinned } : p)),
      );
    },
    [setProjects],
  );

  const handleRemoveProject = useCallback(
    (projectCwd: string) => {
      const remainingProjects = projects.filter((p) => p.cwd !== projectCwd);
      setProjects(remainingProjects);

      const remainingThreads = threadsRef.current.filter((t) => t.projectCwd !== projectCwd);
      if (remainingThreads.length === 0) {
        const fallbackCwd = remainingProjects[0]?.cwd ?? agyStatus?.defaultCwd ?? "";
        const fresh = createThread(fallbackCwd);
        setThreads([fresh]);
        setActiveThreadId(fresh.id);
      } else {
        setThreads(remainingThreads);
        if (!remainingThreads.some((t) => t.id === activeThreadId)) {
          setActiveThreadId(remainingThreads[0]!.id);
        }
      }
    },
    [projects, agyStatus?.defaultCwd, activeThreadId, setProjects, setThreads, setActiveThreadId],
  );

  const handleProjectContextMenu = useCallback(
    (project: ProjectEntry, position: { readonly x: number; readonly y: number }) => {
      if (!desktopApi) return;
      void (async () => {
        const action = await desktopApi.showContextMenu(
          [
            { id: "new-chat", label: "New chat" },
            { id: "copy-path", label: "Copy path" },
            { id: "reveal-finder", label: "Reveal in Finder" },
            { id: "open-terminal", label: "Open in Terminal" },
            { type: "separator" },
            { id: "toggle-pin", label: project.pinned ? "Unpin project" : "Pin project" },
            { type: "separator" },
            { id: "remove-project", label: "Remove project", destructive: true },
          ],
          position,
        );
        if (!action) return;
        switch (action) {
          case "new-chat":
            handleNewThreadInProject(project.cwd);
            return;
          case "copy-path":
            getPlatformBridge()?.copyToClipboard(project.cwd);
            return;
          case "reveal-finder":
            await desktopApi.revealPathInFileManager(project.cwd);
            return;
          case "open-terminal":
            await desktopApi.openPathInTerminal(project.cwd);
            return;
          case "toggle-pin":
            handleTogglePinProject(project.cwd);
            return;
          case "remove-project":
            handleRemoveProject(project.cwd);
            return;
        }
      })();
    },
    [desktopApi, handleNewThreadInProject, handleTogglePinProject, handleRemoveProject],
  );

  const handleThreadContextMenu = useCallback(
    (thread: SidebarThreadSummary, position: { readonly x: number; readonly y: number }) => {
      if (!desktopApi) return;
      void (async () => {
        const folderPath = thread.worktreePath || thread.projectCwd;
        const action = await desktopApi.showContextMenu(
          [
            { id: "rename-chat", label: "Rename" },
            { id: "toggle-pin", label: thread.pinned ? "Unpin chat" : "Pin chat" },
            {
              id: thread.archived ? "unarchive-chat" : "archive-chat",
              label: thread.archived ? "Unarchive chat" : "Archive chat",
            },
            { type: "separator" },
            { id: "copy-title", label: "Copy title" },
            { id: "copy-conversation-path", label: "Copy path" },
            ...(thread.conversationId
              ? [{ id: "copy-conversation-id", label: "Copy conversation ID" }]
              : []),
            { id: "reveal-conversation", label: "Reveal conversation in Finder" },
            ...(folderPath
              ? [{ id: "reveal-finder", label: "Reveal project folder in Finder" }]
              : []),
            ...(thread.worktreePath
              ? [
                  { type: "separator" as const },
                  { id: "remove-worktree", label: "Delete chat & remove worktree", destructive: true },
                ]
              : []),
            { type: "separator" },
            { id: "delete-chat", label: "Delete chat", destructive: true },
          ],
          position,
        );
        if (!action) return;
        switch (action) {
          case "rename-chat":
            setRenamingThreadId(thread.id);
            return;
          case "toggle-pin":
            handleTogglePinThread(thread.id);
            return;
          case "archive-chat":
            handleArchiveThread(thread.id);
            return;
          case "unarchive-chat":
            handleUnarchiveThread(thread.id);
            return;
          case "copy-title":
            getPlatformBridge()?.copyToClipboard(thread.title);
            return;
          case "copy-conversation-path": {
            const convPath = await desktopApi.resolveConversationPath(
              thread.id,
              thread.conversationId,
            );
            if (convPath) getPlatformBridge()?.copyToClipboard(convPath);
            return;
          }
          case "copy-conversation-id":
            if (thread.conversationId) getPlatformBridge()?.copyToClipboard(thread.conversationId);
            return;
          case "reveal-conversation": {
            const convPath = await desktopApi.resolveConversationPath(
              thread.id,
              thread.conversationId,
            );
            if (convPath) await desktopApi.revealPathInFileManager(convPath);
            return;
          }
          case "reveal-finder":
            if (folderPath) await desktopApi.revealPathInFileManager(folderPath);
            return;
          case "remove-worktree":
            if (thread.worktreePath && thread.projectCwd) {
              await desktopApi.removeGitWorktree(thread.projectCwd, thread.worktreePath, true);
            }
            handleDeleteThread(thread.id);
            return;
          case "delete-chat":
            handleDeleteThread(thread.id);
            return;
        }
      })();
    },
    [desktopApi, handleDeleteThread, handleTogglePinThread, handleArchiveThread, handleUnarchiveThread],
  );

  const editorTabsRef = useRef<readonly EditorTabState[]>(editorTabs);
  editorTabsRef.current = editorTabs;

  const handleOpenEditorFile = useCallback(
    async (req: OpenEditorFileRequest) => {
      if (!desktopApi) return;
      const baseCwd =
        req.baseCwd ?? activeThread?.worktreePath ?? activeThread?.projectCwd ?? agyStatus?.defaultCwd ?? "";

      // Ensure the right panel has comfortable editor width on first open.
      if (sidePanelWidth < 480) {
        setSidePanelWidth(Math.min(640, Math.max(500, Math.round(window.innerWidth * 0.46))));
      }

      const existing = editorTabsRef.current.find((t) => t.path === req.path);
      if (existing && existing.content !== existing.savedContent) {
        // Keep unsaved user edits intact; just focus tab and jump to target line.
        setEditorTabs((prev) =>
          prev.map((t) =>
            t.path === existing.path
              ? {
                  ...t,
                  targetLine: req.line,
                  targetEndLine: req.endLine,
                  jumpNonce: t.jumpNonce + 1,
                }
              : t,
          ),
        );
        setActiveEditorPath(existing.path);
        setChangesOpen(false);
        setEditorOpen(true);
        lastActivePaneRef.current = "side-panel";
        return;
      }

      const res = await desktopApi.readWorkspaceFile(req.path, baseCwd);
      if (res.isDirectory) {
        void desktopApi.revealPathInFileManager(res.resolvedPath);
        return;
      }

      const resolvedPath = res.resolvedPath || req.path;
      const existingResolved = editorTabsRef.current.find((t) => t.path === resolvedPath);
      if (existingResolved && existingResolved.content !== existingResolved.savedContent) {
        setEditorTabs((prev) =>
          prev.map((t) =>
            t.path === resolvedPath
              ? {
                  ...t,
                  targetLine: req.line,
                  targetEndLine: req.endLine,
                  jumpNonce: t.jumpNonce + 1,
                }
              : t,
          ),
        );
        setActiveEditorPath(resolvedPath);
        setChangesOpen(false);
        setEditorOpen(true);
        lastActivePaneRef.current = "side-panel";
        return;
      }

      const nextTab: EditorTabState = {
        path: resolvedPath,
        content: res.ok ? (res.content ?? "") : "",
        savedContent: res.ok ? (res.content ?? "") : "",
        mtimeMs: res.mtimeMs,
        sizeBytes: res.sizeBytes,
        loading: false,
        error: res.ok ? undefined : (res.error ?? "Unable to read file."),
        isBinary: res.isBinary,
        tooLarge: res.tooLarge,
        conflict: false,
        targetLine: req.line,
        targetEndLine: req.endLine,
        jumpNonce: (existingResolved?.jumpNonce ?? 0) + 1,
      };

      setEditorTabs((prev) => {
        const idx = prev.findIndex((t) => t.path === resolvedPath);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = nextTab;
          return copy;
        }
        return [...prev, nextTab];
      });
      setActiveEditorPath(resolvedPath);
      setChangesOpen(false);
      setEditorOpen(true);
      lastActivePaneRef.current = "side-panel";
    },
    [
      desktopApi,
      activeThread?.worktreePath,
      activeThread?.projectCwd,
      agyStatus?.defaultCwd,
      sidePanelWidth,
      setSidePanelWidth,
    ],
  );

  const handleReloadEditorFile = useCallback(
    async (filePath: string) => {
      if (!desktopApi) return;
      const res = await desktopApi.readWorkspaceFile(filePath);
      setEditorTabs((prev) =>
        prev.map((t) =>
          t.path === filePath
            ? {
                ...t,
                content: res.ok ? (res.content ?? "") : t.content,
                savedContent: res.ok ? (res.content ?? "") : t.savedContent,
                mtimeMs: res.mtimeMs ?? t.mtimeMs,
                sizeBytes: res.sizeBytes ?? t.sizeBytes,
                loading: false,
                error: res.ok ? undefined : (res.error ?? "Unable to reload file."),
                conflict: false,
              }
            : t,
        ),
      );
    },
    [desktopApi],
  );

  const handleSaveEditorFile = useCallback(
    async (filePath: string, force = false): Promise<boolean> => {
      if (!desktopApi) return false;
      const tab = editorTabsRef.current.find((t) => t.path === filePath);
      if (!tab) return false;
      const res = await desktopApi.writeWorkspaceFile(filePath, tab.content, {
        expectedMtimeMs: tab.mtimeMs,
        force,
      });
      if (!res.ok) {
        setEditorTabs((prev) =>
          prev.map((t) =>
            t.path === filePath
              ? {
                  ...t,
                  conflict: Boolean(res.conflict),
                  error: res.conflict ? undefined : (res.error ?? "Save failed."),
                }
              : t,
          ),
        );
        return false;
      }
      setEditorTabs((prev) =>
        prev.map((t) =>
          t.path === filePath
            ? {
                ...t,
                savedContent: tab.content,
                mtimeMs: res.mtimeMs ?? t.mtimeMs,
                sizeBytes: res.sizeBytes ?? t.sizeBytes,
                conflict: false,
                error: undefined,
              }
            : t,
        ),
      );
      void refreshGitInfo(
        activeThread?.worktreePath || activeThread?.projectCwd || agyStatus?.defaultCwd || "",
      );
      return true;
    },
    [
      desktopApi,
      refreshGitInfo,
      activeThread?.worktreePath,
      activeThread?.projectCwd,
      agyStatus?.defaultCwd,
    ],
  );

  const handleCloseEditorTab = useCallback((filePath: string) => {
    setEditorTabs((prev) => {
      const next = prev.filter((t) => t.path !== filePath);
      if (next.length === 0) {
        setActiveEditorPath(null);
        setEditorOpen(false);
        setSidePanelMaximized(false);
        lastActivePaneRef.current = "thread";
      } else {
        setActiveEditorPath((cur) => (cur === filePath ? (next[next.length - 1]?.path ?? null) : cur));
      }
      return next;
    });
  }, []);

  handleCloseActiveRef.current = () => {
    const editorVisible =
      !settingsOpen && !activeCloudAgentId && editorOpen && editorTabs.length > 0;
    const action = resolveCloseActiveAction({
      commandPaletteOpen,
      showImportModal,
      settingsOpen,
      activeCloudAgentId,
      editorPanelVisible: editorVisible,
      activeEditorPath,
      firstEditorTabPath: editorTabs[0]?.path ?? null,
      changesOpen,
      sidePanelMaximized,
      focusedRegion: detectFocusedPaneRegion(document.activeElement),
      lastActiveRegion: lastActivePaneRef.current,
      activeThreadId: activeThread?.id ?? null,
    });
    switch (action.kind) {
      case "close-command-palette":
        setCommandPaletteOpen(false);
        return;
      case "close-import-modal":
        setShowImportModal(false);
        return;
      case "close-settings":
        setSettingsOpen(false);
        return;
      case "close-cloud-agent":
        setActiveCloudAgentId(null);
        return;
      case "close-editor-tab":
        handleCloseEditorTab(action.path);
        return;
      case "close-editor-panel":
        setEditorOpen(false);
        setSidePanelMaximized(false);
        lastActivePaneRef.current = "thread";
        return;
      case "close-changes-panel":
        setChangesOpen(false);
        setSidePanelMaximized(false);
        lastActivePaneRef.current = "thread";
        return;
      case "close-thread":
        handleCloseThread(action.threadId);
        return;
      case "noop":
        return;
    }
  };

  const handleOpenAutopilot = useCallback(() => {
    setSettingsOpen(false);
    setActiveCloudAgentId(null);
    const existing = threadsRef.current.find((t) => t.id === AUTOPILOT_THREAD_ID);
    if (existing) {
      handleSelectThread(AUTOPILOT_THREAD_ID);
      setTimeout(() => composerRef.current?.focus(), 20);
      return;
    }
    const baseCwd = activeThread?.projectCwd || agyStatus?.defaultCwd || "";
    const autopilotThread: AcpThread = {
      ...createThread(
        baseCwd,
        "antigravity",
        DEFAULT_AGY_MODEL_ID,
        DEFAULT_AGY_EFFORT,
      ),
      id: AUTOPILOT_THREAD_ID,
      title: "Autopilot",
    };
    setThreads((prev) => [autopilotThread, ...prev]);
    handleSelectThread(AUTOPILOT_THREAD_ID);
    setTimeout(() => composerRef.current?.focus(), 20);
  }, [activeThread?.projectCwd, agyStatus?.defaultCwd, handleSelectThread, setThreads]);

  // Listen for scheduled or manual Morning Brief triggers from the main-process Autopilot scheduler.
  useEffect(() => {
    if (!desktopApi) return;
    return desktopApi.onAutopilotBriefTrigger(({ prompt }) => {
      setSettingsOpen(false);
      setActiveCloudAgentId(null);
      const existing = threadsRef.current.find((t) => t.id === AUTOPILOT_THREAD_ID);
      if (!existing) {
        const baseCwd = activeThread?.projectCwd || agyStatus?.defaultCwd || "";
        const autopilotThread: AcpThread = {
          ...createThread(
            baseCwd,
            "antigravity",
            DEFAULT_AGY_MODEL_ID,
            DEFAULT_AGY_EFFORT,
          ),
          id: AUTOPILOT_THREAD_ID,
          title: "Autopilot",
        };
        threadsRef.current = [autopilotThread, ...threadsRef.current];
        setThreads((prev) => [autopilotThread, ...prev]);
      }
      handleSelectThread(AUTOPILOT_THREAD_ID);
      void handleSend(prompt, [], AUTOPILOT_THREAD_ID);
    });
  }, [desktopApi, activeThread?.projectCwd, agyStatus?.defaultCwd, handleSelectThread, handleSend, setThreads]);

  const handleDeleteMessage = useCallback(
    (threadId: string, messageId: string) => {
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== threadId) return t;
          const remaining = t.messages.filter((m) => m.id !== messageId);
          return {
            ...t,
            messages: remaining,
            conversationId: remaining.length === 0 ? undefined : t.conversationId,
            updatedAt: Date.now(),
          };
        }),
      );
    },
    [setThreads],
  );

  const handleDeleteTurn = useCallback(
    (threadId: string, messageId: string) => {
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== threadId) return t;
          const idx = t.messages.findIndex((m) => m.id === messageId);
          if (idx === -1) return t;
          const target = t.messages[idx]!;
          const removeIds = new Set<string>([target.id]);
          if (target.role === "user") {
            const nextMsg = t.messages[idx + 1];
            if (nextMsg && nextMsg.role === "assistant") removeIds.add(nextMsg.id);
          } else {
            const prevMsg = t.messages[idx - 1];
            if (prevMsg && prevMsg.role === "user") removeIds.add(prevMsg.id);
          }
          const remaining = t.messages.filter((m) => !removeIds.has(m.id));
          return {
            ...t,
            messages: remaining,
            conversationId: remaining.length === 0 ? undefined : t.conversationId,
            updatedAt: Date.now(),
          };
        }),
      );
    },
    [setThreads],
  );

  const handleClearThreadHistory = useCallback(
    (threadId: string) => {
      setThreads((prev) =>
        prev.map((t) =>
          t.id === threadId
            ? {
                ...t,
                messages: [],
                conversationId: undefined,
                updatedAt: Date.now(),
              }
            : t,
        ),
      );
    },
    [setThreads],
  );

  const handleMessageContextMenu = useCallback(
    (e: React.MouseEvent, thread: AcpThread, msg: TimelineMessage) => {
      if (!desktopApi || msg.streaming) return;
      e.preventDefault();
      e.stopPropagation();

      const selectedText = window.getSelection?.()?.toString().trim() ?? "";
      const idx = thread.messages.findIndex((m) => m.id === msg.id);
      const hasPairedTurn =
        (msg.role === "user" && thread.messages[idx + 1]?.role === "assistant") ||
        (msg.role === "assistant" && thread.messages[idx - 1]?.role === "user");

      const items: ContextMenuItemDescriptor[] = [
        ...(selectedText
          ? [{ id: "copy-selection", label: "Copy selection" }]
          : []),
        { id: "copy-message", label: "Copy message" },
        { type: "separator" },
        { id: "delete-message", label: "Delete message" },
        ...(hasPairedTurn ? [{ id: "delete-turn", label: "Delete turn" }] : []),
        { type: "separator" },
        { id: "clear-history", label: "Clear chat history", destructive: true },
      ];

      void (async () => {
        const action = await desktopApi.showContextMenu(items, {
          x: e.clientX,
          y: e.clientY,
        });
        if (!action) return;
        switch (action) {
          case "copy-selection":
            if (selectedText) getPlatformBridge()?.copyToClipboard(selectedText);
            return;
          case "copy-message":
            getPlatformBridge()?.copyToClipboard(msg.text);
            return;
          case "delete-message":
            handleDeleteMessage(thread.id, msg.id);
            return;
          case "delete-turn":
            handleDeleteTurn(thread.id, msg.id);
            return;
          case "clear-history":
            handleClearThreadHistory(thread.id);
            return;
        }
      })();
    },
    [desktopApi, handleDeleteMessage, handleDeleteTurn, handleClearThreadHistory],
  );

  const activeProjectName = basenameOfPath(activeThread?.projectCwd || agyStatus?.defaultCwd || "");

  // Forced sign-in gate: block workspace access until signed in to OpenAgents.
  if (desktopApi && !authLoaded) {
    return <div className="oa-splash-root" />;
  }

  if (desktopApi && !authSession) {
    return (
      <SignInSplash
        signingIn={signingIn}
        error={signInError}
        desktopApi={desktopApi}
        onSignIn={() => void handleSignIn()}
        onCancelSignIn={handleCancelSignIn}
      />
    );
  }

  const isEmptyThread = !activeThread || activeThread.messages.length === 0;

  const openSettingsPage = (
    tab: SettingsTab,
    options?: { readonly harnessId?: string | null | undefined },
  ) => {
    setSettingsTab(tab);
    setFocusedHarnessId(tab === "harnesses" ? (options?.harnessId ?? null) : null);
    setSettingsOpen(true);
    setSidebarCollapsed(false);
  };

  const isAutopilotThread =
    !settingsOpen && !activeCloudAgentId && activeThread?.id === AUTOPILOT_THREAD_ID;
  const visibleSidebarThreads = sidebarThreadItems.filter((t) => t.id !== AUTOPILOT_THREAD_ID);
  const editorPanelVisible =
    !settingsOpen && !activeCloudAgentId && editorOpen && editorTabs.length > 0;
  const sidePanelDocked =
    !settingsOpen && !activeCloudAgentId && (changesOpen || editorPanelVisible);

  const shellSx = stylex.props(
    noirSurfaces.shellRoot,
    highContrast ? noirHighContrastTheme : null,
  );
  const mainColSx = stylex.props(noirSurfaces.mainColumn);
  const mainCardSx = stylex.props(noirSurfaces.mainCard);
  const sidePanelSx = stylex.props(noirSurfaces.sidePanelCard);

  return (
    <div
      className={`oa-shell-root ${shellSx.className ?? ""}`}
      data-sidebar-closed={sidebarCollapsed ? "true" : undefined}
      data-side-panel-docked={sidePanelDocked ? "true" : undefined}
      data-side-panel-maximized={sidePanelDocked && sidePanelMaximized ? "true" : undefined}
      data-resizing={isResizingSidebar || isResizingSidePanel ? "true" : undefined}
      data-contrast={highContrast ? "high" : undefined}
      style={{
        ...shellSx.style,
        ["--oa-sidebar-width" as string]: `${sidebarWidth}px`,
        ["--oa-side-panel-width" as string]: `${sidePanelWidth}px`,
      }}
    >
      <ErrorBoundary
        scope="Sidebar"
        variant="sidebar"
        resetKeys={[settingsOpen, settingsTab, activeThread?.id, sidebarCollapsed]}
      >
        {settingsOpen ? (
          <SettingsSidebar
            activeTab={settingsTab}
            collapsed={sidebarCollapsed}
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            onSelectTab={setSettingsTab}
            onBackToChat={() => setSettingsOpen(false)}
            onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
            onGoBack={() => {
              setSettingsOpen(false);
              handleGoBack();
            }}
            onGoForward={() => {
              setSettingsOpen(false);
              handleGoForward();
            }}
            onOpenSearch={() => setCommandPaletteOpen(true)}
          />
        ) : (
          <DesktopSidebar
            projects={projects}
            threads={visibleSidebarThreads}
            activeThreadId={isAutopilotThread ? "" : (activeThread?.id ?? "")}
            activeProjectCwd={activeThread?.projectCwd || agyStatus?.defaultCwd || ""}
            collapsed={sidebarCollapsed}
            customize={sidebarCustomize}
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            runtimeInfo={runtimeInfo}
            authSession={authSession}
            devMainStatus={devMainStatus}
            onReloadFromMain={handleReloadFromMain}
            onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
            onUpdateCustomize={handleUpdateCustomize}
            onGoBack={handleGoBack}
            onGoForward={handleGoForward}
            onSelectThread={(id) => {
              setActiveCloudAgentId(null);
              handleSelectThread(id);
            }}
            onNewThread={(cwd) => {
              setActiveCloudAgentId(null);
              handleNewThreadInProject(cwd);
            }}
            autopilotOpen={isAutopilotThread}
            onOpenAutopilot={handleOpenAutopilot}
            cloudAgents={cloudAgents}
            activeCloudAgentId={activeCloudAgentId}
            onSelectCloudAgent={(id) => setActiveCloudAgentId(id)}
            onNewCloudAgent={() => {
              setActiveCloudAgentId(null);
              handleNewThreadInProject(activeThread?.projectCwd || agyStatus?.defaultCwd || "", "cloud");
            }}
            onArchiveThread={handleArchiveThread}
            onUnarchiveThread={handleUnarchiveThread}
            onAddProject={() => void handleAddProject()}
            onOpenConnectApps={() => openSettingsPage("connectors")}
            onOpenSettings={() => openSettingsPage("general")}
            onOpenSearch={() => setCommandPaletteOpen(true)}
            renamingThreadId={renamingThreadId}
            onCommitRenameThread={handleCommitRenameThread}
            onCancelRenameThread={() => setRenamingThreadId(null)}
            onProjectContextMenu={handleProjectContextMenu}
            onThreadContextMenu={handleThreadContextMenu}
          />
        )}
      </ErrorBoundary>

      {/* Hover-blooming Sidebar Resize Sash (`256px..456px`) */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        className="oa-sidebar-sash"
        data-print-hide="true"
        data-dragging={isResizingSidebar ? "true" : undefined}
        onMouseDown={(e) => {
          e.preventDefault();
          handleStartSidebarResize(e.clientX);
        }}
      />

      <main className={`oa-main-column ${mainColSx.className ?? ""}`} style={mainColSx.style}>
        {settingsOpen ? (
          <ErrorBoundary scope="Settings" variant="panel" resetKeys={[settingsTab, settingsOpen]}>
            <SettingsPageView
              activeTab={settingsTab}
              collapsedNavControls={
                <WindowTopControls
                  collapsed
                  canGoBack={canGoBack}
                  canGoForward={canGoForward}
                  onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
                  onGoBack={() => {
                    setSettingsOpen(false);
                    handleGoBack();
                  }}
                  onGoForward={() => {
                    setSettingsOpen(false);
                    handleGoForward();
                  }}
                  onOpenSearch={() => setCommandPaletteOpen(true)}
                />
              }
              desktopApi={desktopApi}
              acpAgents={acpAgents}
              focusedHarnessId={focusedHarnessId}
              defaultCwd={activeEffectiveCwd || agyStatus?.defaultCwd || ""}
              authSession={authSession}
              runtimeInfo={runtimeInfo}
              localBridgeInfo={localBridgeInfo}
              copiedPairing={copiedPairing}
              tunnelBusy={tunnelBusy}
              notificationsEnabled={notificationsEnabled}
              highContrast={highContrast}
              onAcpAgentsUpdated={setAcpAgents}
              onSelectHarnessInChat={(agentId) => {
                handleSelectAgent(agentId);
                setSettingsOpen(false);
              }}
              onToggleNotifications={setNotificationsEnabled}
              onToggleHighContrast={setHighContrast}
              onSignOut={() => void handleSignOut()}
              onCopyPairingLink={() => {
                if (!localBridgeInfo) return;
                getPlatformBridge()?.copyToClipboard(localBridgeInfo.pairingUri);
                setCopiedPairing(true);
                setTimeout(() => setCopiedPairing(false), 1400);
              }}
              onRotatePairingCode={() => void handleRotatePairing()}
              onToggleRemoteTunnel={(nextEnabled) => void handleToggleRemoteTunnel(nextEnabled)}
              onOpenImport={() => {
                setSettingsOpen(false);
                setShowImportModal(true);
              }}
              onBackToChat={() => setSettingsOpen(false)}
            />
          </ErrorBoundary>
        ) : activeCloudAgentId ? (
          <ErrorBoundary scope="Cloud Agent" variant="panel" resetKeys={[activeCloudAgentId]}>
            <CloudAgentView
              agentId={activeCloudAgentId}
              config={cloudConfig}
              collapsedNavControls={
                <WindowTopControls
                  collapsed
                  canGoBack={canGoBack}
                  canGoForward={canGoForward}
                  onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
                  onGoBack={handleGoBack}
                  onGoForward={handleGoForward}
                  onOpenSearch={() => setCommandPaletteOpen(true)}
                />
              }
              onDeleted={(deletedId) => {
                setCloudAgents((prev) => prev.filter((a) => a.id !== deletedId));
                setActiveCloudAgentId(null);
              }}
              onAgentUpdated={(updated) => {
                setCloudAgents((prev) => {
                  const summary: CloudAgentSummary = {
                    id: updated.id,
                    name: updated.name,
                    status: updated.status,
                    sandboxName: updated.sandboxName,
                    repoUrl: updated.repoUrl,
                    model: updated.model,
                    agyConversationId: updated.agyConversationId,
                    activeActivity: updated.activeActivity,
                    lastError: updated.lastError,
                    createdAt: updated.createdAt,
                    updatedAt: updated.updatedAt,
                    messageCount: updated.messages.length,
                    lastMessagePreview:
                      updated.messages[updated.messages.length - 1]?.content.slice(0, 140) ?? "",
                    lastEventSeq: updated.lastEventSeq,
                    changedFiles: updated.gitSummary?.changedFiles ?? 0,
                  };
                  const idx = prev.findIndex((a) => a.id === updated.id);
                  if (idx === -1) return [summary, ...prev];
                  const copy = [...prev];
                  copy[idx] = summary;
                  return copy;
                });
              }}
            />
          </ErrorBoundary>
        ) : (
        <>
        {/* 40px Transparent Titlebar Directly Over Unified `--oa-shell-canvas` */}
        <header className="oa-top-header" data-print-hide="true">
          <div className="oa-collapsed-controls-slot" aria-hidden={!sidebarCollapsed}>
            <div className="oa-traffic-light-spacer" aria-hidden="true" />
            <WindowTopControls
              collapsed
              canGoBack={canGoBack}
              canGoForward={canGoForward}
              onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
              onGoBack={handleGoBack}
              onGoForward={handleGoForward}
              onOpenSearch={() => setCommandPaletteOpen(true)}
            />
          </div>
          <div className="oa-header-breadcrumb">
            {activeRunId && (
              <span className="oa-dot oa-pulse" style={{ background: THEME.accent }} />
            )}
            {isAutopilotThread ? (
              <span className="oa-header-thread-title">Autopilot</span>
            ) : (
              <>
                <HeaderProjectPicker
                  projects={projects}
                  projectName={activeProjectName}
                  activeCwd={activeThread?.projectCwd || agyStatus?.defaultCwd || ""}
                  worktreePath={activeThread?.worktreePath ?? null}
                  isWorktree={gitInfo?.isWorktree}
                  envLocked={envLocked}
                  onSelectProjectCwd={handleSelectProjectCwd}
                  onBrowseFolder={() => void handleAddProject()}
                  onCopyPath={(p) => getPlatformBridge()?.copyToClipboard(p)}
                />
                <span className="oa-header-slash">/</span>
                <span className="oa-header-thread-title">
                  {activeThread?.title ?? "New thread"}
                </span>
              </>
            )}
          </div>

          <div className="oa-drag-spacer" aria-hidden="true" />

          <div className="oa-header-tools">
            {isAutopilotThread ? (
              <button
                type="button"
                className="oa-tb-icon-btn oa-header-icon-btn"
                title="Autopilot settings"
                aria-label="Autopilot settings"
                onClick={() => openSettingsPage("autopilot")}
              >
                <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
                  <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.3" />
                  <path
                    d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.95.95M11.15 11.15l.95.95M12.1 3.9l-.95.95M4.85 11.15l-.95.95"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            ) : (
              <>
                <HeaderWorkspaceControls
                  worktreePath={activeThread?.worktreePath ?? null}
                  envMode={activeThread?.envMode ?? "local"}
                  envLocked={envLocked}
                  gitInfo={gitInfo}
                  selectedBaseBranch={activeThread?.baseBranch ?? null}
                  branchBusy={branchBusy}
                  onChangeEnvMode={handleChangeEnvMode}
                  onSelectBranch={(branch) => void handleSelectBranch(branch)}
                  onCreateBranch={(branch) => void handleCreateBranch(branch)}
                />
                <button
                  type="button"
                  className={`oa-tb-icon-btn oa-header-icon-btn ${changesOpen ? "active" : ""}`}
                  title={
                    gitInfo && gitInfo.dirtyCount > 0
                      ? `Changes (${gitInfo.dirtyCount} modified · ⌘⇧D)`
                      : "Changes (⌘⇧D)"
                  }
                  aria-label="Toggle Changes panel"
                  onClick={() => {
                    setEditorOpen(false);
                    setSidePanelMaximized(false);
                    setChangesOpen((v) => {
                      const next = !v;
                      lastActivePaneRef.current = next ? "side-panel" : "thread";
                      return next;
                    });
                  }}
                >
                  <ChangesPanelIcon />
                  {gitInfo && gitInfo.dirtyCount > 0 ? (
                    <span className="oa-header-icon-dot" />
                  ) : null}
                </button>
              </>
            )}
          </div>
        </header>

        {/* Inset Rounded Cards Stage (`--oa-card-gap-left: 0px → 8px` on collapse; welds right panel seamlessly) */}
        <div className="oa-cards-stage">
          <div
            className={`oa-main-card ${mainCardSx.className ?? ""}`}
            style={mainCardSx.style}
            data-main-content-body="true"
            data-empty={isEmptyThread ? "true" : undefined}
            data-slide-over-behind={commandPaletteOpen || showImportModal ? "true" : "false"}
            data-occluded-ancestor={sidePanelDocked && sidePanelMaximized ? "true" : undefined}
            onMouseDownCapture={() => {
              lastActivePaneRef.current = "thread";
            }}
            onFocusCapture={() => {
              lastActivePaneRef.current = "thread";
            }}
          >
            <FindBar
              open={findOpen}
              query={findQuery}
              matchCount={findMatches.length}
              activeIndex={findIndex}
              onChangeQuery={setFindQuery}
              onPrev={() =>
                setFindIndex((i) =>
                  findMatches.length > 0 ? (i - 1 + findMatches.length) % findMatches.length : 0,
                )
              }
              onNext={() =>
                setFindIndex((i) => (findMatches.length > 0 ? (i + 1) % findMatches.length : 0))
              }
              onClose={() => {
                setFindOpen(false);
                setFindQuery("");
              }}
            />

            <section
              ref={messagesContainerRef}
              className="oa-messages"
              data-scroll-fade="vertical"
              style={{ position: "relative", zIndex: NOIR_Z_INDEX.elevated }}
              onScroll={(e) => {
                const el = e.currentTarget;
                stickToBottomRef.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 64;
              }}
            >
              {isEmptyThread && (
                <div className="oa-empty-state">
                  <svg
                    aria-hidden="true"
                    width="32"
                    height="32"
                    viewBox="0 0 64 64"
                    fill="none"
                    style={{ color: THEME.inkPrimary, opacity: 0.9, marginBottom: 4 }}
                  >
                    <path
                      d="M22 19.5a18 18 0 1 0 20 0"
                      stroke="currentColor"
                      strokeWidth="5"
                      strokeLinecap="round"
                    />
                    <path
                      d="M32 11.5v22"
                      stroke="currentColor"
                      strokeWidth="5"
                      strokeLinecap="round"
                    />
                  </svg>
                  <div style={{ fontSize: 20, fontWeight: 600, letterSpacing: "-0.02em" }}>
                    {isAutopilotThread ? "Autopilot" : activeProjectName}
                  </div>
                  {!isAutopilotThread && activeThread?.envMode === "cloud" && gitInfo?.remoteUrl ? (
                    <div
                      className="mono"
                      style={{ fontSize: 12, color: THEME.inkMuted, marginTop: 2 }}
                    >
                      Cloud · {gitInfo.remoteUrl.replace(/^https?:\/\//i, "")}
                    </div>
                  ) : null}
                </div>
              )}

              <ErrorBoundary
                scope="Conversation"
                variant="panel"
                resetKeys={[activeThread?.id]}
              >
                {activeThread?.messages.map((msg, msgIndex) =>
                  msg.role === "user" ? (
                    <UserTimelineRow
                      key={msg.id}
                      message={msg}
                      highlighted={msg.id === activeFindMessageId}
                      onDelete={
                        !activeRunId ? () => handleDeleteMessage(activeThread.id, msg.id) : undefined
                      }
                      onContextMenu={(e) => handleMessageContextMenu(e, activeThread, msg)}
                    />
                  ) : (
                    <AssistantTimelineRow
                      key={msg.id}
                      message={msg}
                      conversationId={activeThread.conversationId}
                      workspaceCwd={activeThread.projectCwd || activeThread.worktreePath || undefined}
                      highlighted={msg.id === activeFindMessageId}
                      onAnswerQuestion={handleAnswerQuestion}
                      onStreamReveal={scrollToBottomIfPinned}
                      onOpenFileLink={(target) => void handleOpenEditorFile(target)}
                      onDelete={
                        !msg.streaming
                          ? () => handleDeleteMessage(activeThread.id, msg.id)
                          : undefined
                      }
                      onContextMenu={(e) => handleMessageContextMenu(e, activeThread, msg)}
                      onRetry={
                        msg.error && !activeRunId
                          ? () => {
                              const prevUser = activeThread.messages
                                .slice(0, msgIndex)
                                .reverse()
                                .find((m) => m.role === "user");
                              if (prevUser) {
                                void handleSend(prevUser.text, prevUser.attachments ?? []);
                              }
                            }
                          : undefined
                      }
                      onResumeInterrupted={
                        msg.interrupted && !activeRunId
                          ? () => {
                              void handleResumeInterruptedTurn(
                                activeThread.id,
                                msg.interruptedLastStep,
                                msg.id,
                              );
                            }
                          : undefined
                      }
                    />
                  ),
                )}
              </ErrorBoundary>
              <div ref={messagesEndRef} />
            </section>

            <div
              className="oa-composer-wrap"
              data-print-hide="true"
              style={{ position: "relative", zIndex: NOIR_Z_INDEX.elevated }}
            >
              <ChatComposer
                textareaRef={composerRef}
                autoFocus
                value={draft}
                onChange={setDraft}
                onPaste={handleComposerPaste}
                onSubmit={() => void handleSend()}
                onQueueSubmit={() => void handleSend()}
                onStop={() => void handleStop()}
                streaming={Boolean(activeRunId)}
                autopilotMode={isAutopilotThread}
                errorBanner={branchError}
                attachments={attachments}
                onAttachFiles={() => void handleAttachFiles()}
                onRemoveAttachment={(id) =>
                  setAttachments((prev) => prev.filter((item) => item.id !== id))
                }
                queuedPrompts={activeQueued}
                onSendQueuedNow={(entry) => handleSteerQueued(entry)}
                onRemoveQueued={(id) =>
                  setQueuedByThread((prev) => ({
                    ...prev,
                    [activeThreadKey]: (prev[activeThreadKey] ?? []).filter(
                      (item) => item.id !== id,
                    ),
                  }))
                }
                fileMentions={mentionQuery !== null ? mentionFiles : []}
                activeMentionIndex={mentionIdx}
                onSelectFileMention={(file) => {
                  const next = draft.replace(/(^|\s)@[^\s@]*$/, `$1@${file} `);
                  setDraft(next);
                  setMentionQuery(null);
                  composerRef.current?.focus();
                }}
                slashCommands={mentionQuery === null ? matchingSlashCommands : []}
                activeSlashIndex={slashIdx}
                onSelectSlashCommand={(command) => executeSlashCommand(command)}
                dragOver={dragOverComposer}
                onDragOverChange={setDragOverComposer}
                onDropFiles={handleComposerDrop}
                modelPickerProps={
                  !isAutopilotThread
                    ? {
                        agents: acpAgents,
                        selectedAgentId: activeAgentId,
                        agentLocked: envLocked,
                        families: modelFamilies,
                        selectedFamilyId: activeThread?.model ?? "",
                        selectedEffort: activeThread?.effort ?? "medium",
                        supportsEffort: activeAgent?.supportsEffort !== false,
                        disabled: Boolean(activeRunId),
                        onSelectAgent: handleSelectAgent,
                        onConfigureAgent: (agentId) =>
                          openSettingsPage("harnesses", { harnessId: agentId }),
                        onSelectModel: handleSelectModel,
                        onSelectEffort: handleSelectEffort,
                      }
                    : undefined
                }
                showEnvToggle={!isAutopilotThread && !envLocked}
                envMode={activeThread?.envMode ?? "local"}
                onChangeEnvMode={(mode) => handleChangeEnvMode(mode)}
                placeholder={
                  activeRunId
                    ? activeQueued.length > 0
                      ? "Queue another message, or press Enter to steer…"
                      : "Queue a follow-up message (Enter to queue)…"
                    : isAutopilotThread
                      ? "Message Autopilot…"
                      : activeThread?.envMode === "cloud"
                        ? `Launch Cloud Agent in ${activeProjectName}…`
                        : `Ask anything in ${activeProjectName}, @ to mention, / for actions`
                }
                onKeyDown={(e) => {
                  if (mentionQuery !== null && mentionFiles.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setMentionIdx((i) => (i + 1) % mentionFiles.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setMentionIdx((i) => (i - 1 + mentionFiles.length) % mentionFiles.length);
                      return;
                    }
                    if (e.key === "Tab" || e.key === "Enter") {
                      e.preventDefault();
                      const chosen = mentionFiles[mentionIdx] ?? mentionFiles[0];
                      if (chosen) {
                        setDraft(draft.replace(/(^|\s)@[^\s@]*$/, `$1@${chosen} `));
                      }
                      setMentionQuery(null);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setMentionQuery(null);
                      return;
                    }
                  }

                  if (matchingSlashCommands.length > 0 && mentionQuery === null) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setSlashIdx((i) => (i + 1) % matchingSlashCommands.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setSlashIdx(
                        (i) =>
                          (i - 1 + matchingSlashCommands.length) % matchingSlashCommands.length,
                      );
                      return;
                    }
                    if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                      e.preventDefault();
                      const picked = matchingSlashCommands[slashIdx] ?? matchingSlashCommands[0];
                      if (picked) executeSlashCommand(picked.command);
                      return;
                    }
                  }
                }}
              />
            </div>
          </div>

          {(changesOpen || editorPanelVisible) && (
            <>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={editorPanelVisible ? "Resize file editor panel" : "Resize changes panel"}
                className="oa-side-panel-sash"
                data-print-hide="true"
                data-dragging={isResizingSidePanel ? "true" : undefined}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleStartSidePanelResize(e.clientX);
                }}
              />
              <div
                className={`oa-side-panel-card ${sidePanelSx.className ?? ""}`}
                style={sidePanelSx.style}
                data-side-panel-body="true"
                data-print-hide="true"
                onMouseDownCapture={() => {
                  lastActivePaneRef.current = "side-panel";
                }}
                onFocusCapture={() => {
                  lastActivePaneRef.current = "side-panel";
                }}
              >
                <ErrorBoundary
                  scope="Workspace"
                  variant="panel"
                  resetKeys={[editorPanelVisible, activeEditorPath, activeEffectiveCwd, changesOpen]}
                >
                  {editorPanelVisible ? (
                    <FileEditorPanel
                      tabs={editorTabs}
                      activePath={activeEditorPath}
                      activeCwd={activeEffectiveCwd}
                      maximized={sidePanelMaximized}
                      desktopApi={desktopApi}
                      onSelectTab={setActiveEditorPath}
                      onCloseTab={handleCloseEditorTab}
                      onClosePanel={() => {
                        setEditorOpen(false);
                        setSidePanelMaximized(false);
                        lastActivePaneRef.current = "thread";
                      }}
                      onToggleMaximize={() => setSidePanelMaximized((v) => !v)}
                      onChangeContent={(filePath, nextContent) => {
                        setEditorTabs((prev) =>
                          prev.map((t) =>
                            t.path === filePath ? { ...t, content: nextContent } : t,
                          ),
                        );
                      }}
                      onReloadFile={handleReloadEditorFile}
                      onSaveFile={handleSaveEditorFile}
                      onOpenFileLink={(target) => void handleOpenEditorFile(target)}
                    />
                  ) : (
                    <ChangesDrawer
                      open={changesOpen}
                      cwd={activeEffectiveCwd}
                      desktopApi={desktopApi}
                      onClose={() => {
                        setChangesOpen(false);
                        setSidePanelMaximized(false);
                        lastActivePaneRef.current = "thread";
                      }}
                      onGitMutated={() => void refreshGitInfo(activeEffectiveCwd)}
                      onOpenFile={(filePath) => void handleOpenEditorFile({ path: filePath })}
                    />
                  )}
                </ErrorBoundary>
              </div>
            </>
          )}
        </div>

        {undoDeleted && (
          <div className="oa-undo-toast" role="status">
            <span>Deleted “{undoDeleted.thread.title}”</span>
            <button type="button" className="oa-undo-btn" onClick={handleUndoDelete}>
              Undo
            </button>
          </div>
        )}
        </>
        )}
      </main>

      <ErrorBoundary
        scope="Command Palette"
        variant="modal"
        resetLabel="Close"
        resetKeys={[commandPaletteOpen]}
        onReset={() => setCommandPaletteOpen(false)}
      >
        <CommandPalette
          open={commandPaletteOpen}
          threads={threads}
          projects={projects}
          activeThreadId={activeThread?.id ?? ""}
          activeProjectCwd={activeThread?.projectCwd || agyStatus?.defaultCwd || ""}
          activeAgentId={activeAgentId}
          acpAgents={acpAgents}
          gitInfo={gitInfo}
          sidebarCollapsed={sidebarCollapsed}
          envLocked={envLocked}
          onClose={() => {
            setCommandPaletteOpen(false);
            setTimeout(() => composerRef.current?.focus(), 20);
          }}
          onSelectThread={(id) => {
            setSettingsOpen(false);
            setActiveCloudAgentId(null);
            handleSelectThread(id);
          }}
          onNewThread={(cwd) => {
            setSettingsOpen(false);
            setActiveCloudAgentId(null);
            handleNewThreadInProject(cwd);
          }}
          onAddProject={() => void handleAddProject()}
          onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
          onOpenConnectApps={() => openSettingsPage("connectors")}
          onOpenImport={() => setShowImportModal(true)}
          onSelectAgent={handleSelectAgent}
          onSelectBranch={(branch) => void handleSelectBranch(branch)}
          onCreateBranch={(branch) => void handleCreateBranch(branch)}
          onCopyPath={(p) => getPlatformBridge()?.copyToClipboard(p)}
          onRunMorningBrief={() => {
            setSettingsOpen(false);
            setActiveCloudAgentId(null);
            if (desktopApi) {
              void desktopApi.triggerAutopilotBrief();
            } else {
              handleOpenAutopilot();
            }
          }}
          onOpenAutopilotSettings={() => openSettingsPage("routines")}
          onOpenAutopilotMemory={() => openSettingsPage("memory")}
          onCheckAutopilotPresence={() => {
            openSettingsPage("autopilot");
            void desktopApi?.getAutopilotPresence?.();
          }}
        />
      </ErrorBoundary>

      <ErrorBoundary
        scope="Import"
        variant="modal"
        resetLabel="Close"
        resetKeys={[showImportModal]}
        onReset={() => setShowImportModal(false)}
      >
        <ImportAntigravityModal
          open={showImportModal}
          desktopApi={desktopApi}
          importedConversationIds={importedConversationIds}
          onClose={() => setShowImportModal(false)}
          onImported={handleAntigravityImported}
          onOpenExisting={handleOpenExistingConversation}
        />
      </ErrorBoundary>
    </div>
  );
}
