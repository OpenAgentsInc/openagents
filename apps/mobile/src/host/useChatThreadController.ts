import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OABridge } from "app-oabridge";
import type { DiffFileModel } from "../components/DiffView.tsx";
import { extractAgentCardsFromEvents } from "./agentCards.ts";
import { loadAllAgentPersonas } from "./agentPersonas.ts";
import { clearSessionDraft, loadSessionDraft } from "./drafts.ts";
import {
  abortSessionTurn,
  configureHostSession,
  executeHostSessionCommand,
  fetchSessionLogEvents,
  fetchTBenchWorkbenchTasks,
  sendSessionPrompt,
  settleSessionApproval,
  startTBenchPrewarm,
  type PairedHostRecord,
  type PromptImageAttachment,
  type PsionicHostCapabilities,
  type RemoteSessionSummary,
  type TBenchWorkbenchCatalogSnapshot,
} from "./hostClient.ts";
import { detectHostRecoveryIssue } from "./hostRecovery.ts";
import { resolveDefaultHarnessId, resolveSelectableHarnesses } from "./newChatModel.ts";
import { endLiveTurnProgress, syncLiveTurnProgress } from "./osExtensions.ts";
import {
  createHostOutboxSender,
  DurableOutbox,
  type OutboxApprovalDecision,
  type OutboxItem,
} from "./outbox.ts";
import { DEFAULT_PSIONIC_PREFS, type PsionicMobilePrefs } from "./psionicPrefs.ts";
import { SessionSseController } from "./sseStream.ts";
import { detectNaturalTBenchIntent, isTBenchPluginEnabled } from "./tbenchIntent.ts";
import {
  buildTranscriptFromEvents,
  formatDurationMs,
  type RawSseSessionEvent,
  type TranscriptEntry,
} from "./transcriptParser.ts";
import { triggerHaptic } from "../ui/haptics.ts";

const INITIAL_WINDOW_SIZE = 40;
const WINDOW_STEP = 40;

function isGenericTitle(title: string): boolean {
  const t = title.trim().toLowerCase();
  return (
    t.length === 0 ||
    t === "new chat" ||
    t === "new session" ||
    t === "psionic code session"
  );
}

export interface OptimisticPrompt {
  readonly id: string;
  readonly text: string;
  readonly expectedTurnNumber?: number;
}

export type ChatThreadPopoverKind =
  | null
  | "more"
  | "harness"
  | "model"
  | "permission"
  | "effort"
  | "commands"
  | "tbench"
  | "attach"
  | "agents";

export interface ChatThreadScreenProps {
  readonly host: PairedHostRecord;
  readonly session: RemoteSessionSummary;
  readonly capabilities?: PsionicHostCapabilities | null;
  readonly prefs?: PsionicMobilePrefs;
  readonly onBack: () => void;
  readonly onDelete?: (sessionId: string) => void;
  readonly onOpenDiffs?: (title: string, diffs: ReadonlyArray<DiffFileModel>) => void;
  readonly onOpenSettings?: (initialTab?: "Session" | "Profile" | "Plugins" | "Skills") => void;
  readonly onOpenConnectApps?: () => void;
  readonly onOpenRoutines?: () => void;
  readonly onContinueInCloud?: () => void;
  readonly onReconnectHost?: () => Promise<boolean>;
  readonly onCapabilitiesRefreshed?: () => Promise<void>;
  readonly onSessionUpdated?: (session: RemoteSessionSummary) => void;
}

export function useChatThreadController(props: ChatThreadScreenProps) {
  const prefs = props.prefs ?? DEFAULT_PSIONIC_PREFS;
  const [activePopover, setActivePopover] = useState<ChatThreadPopoverKind>(null);
  const agentPersonas = useMemo(() => loadAllAgentPersonas(), []);
  const [tbenchCatalog, setTbenchCatalog] = useState<TBenchWorkbenchCatalogSnapshot | null>(null);
  const [tbenchLoading, setTbenchLoading] = useState(false);
  const [configBusy, setConfigBusy] = useState(false);
  const [configNotice, setConfigNotice] = useState<string | null>(null);
  const tbenchEnabled = useMemo(
    () => isTBenchPluginEnabled(props.capabilities),
    [props.capabilities],
  );

  const [rawEvents, setRawEvents] = useState<ReadonlyArray<RawSseSessionEvent>>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [awaitingTurnNumber, setAwaitingTurnNumber] = useState<number | null>(null);
  const [sendError, setSendError] = useState<{ message: string; prompt: string } | null>(null);
  const [optimisticPrompts, setOptimisticPrompts] = useState<ReadonlyArray<OptimisticPrompt>>([]);
  const [attachments, setAttachments] = useState<ReadonlyArray<PromptImageAttachment>>([]);
  const [windowSize, setWindowSize] = useState(INITIAL_WINDOW_SIZE);
  const [prefill, setPrefill] = useState<{ readonly id: number; readonly text: string } | null>(
    null,
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [initialDraft] = useState(() => loadSessionDraft(props.session.id));

  const latestSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const hostRef = useRef(props.host);
  hostRef.current = props.host;
  const [outboxItems, setOutboxItems] = useState<ReadonlyArray<OutboxItem>>([]);

  const openTBenchPicker = useCallback(() => {
    setActivePopover("tbench");
    setTbenchLoading(true);
    void fetchTBenchWorkbenchTasks(props.host).then((snap) => {
      if (!mountedRef.current) return;
      setTbenchCatalog(snap);
      setTbenchLoading(false);
    });
  }, [props.host]);

  const outbox = useMemo(
    () =>
      new DurableOutbox({
        send: createHostOutboxSender({ getHost: () => hostRef.current }),
      }),
    [],
  );

  useEffect(() => {
    const unsub = outbox.subscribe((items) => {
      setOutboxItems(items);
    });
    void outbox.flushNow();
    return () => {
      unsub();
      outbox.dispose();
    };
  }, [outbox]);

  const parsed = useMemo(() => buildTranscriptFromEvents(rawEvents), [rawEvents]);
  const agentCards = useMemo(() => extractAgentCardsFromEvents(rawEvents), [rawEvents]);

  const sessionOutboxItems = useMemo(
    () =>
      outboxItems.filter(
        (item) =>
          item.status !== "sent" &&
          ("sessionId" in item ? item.sessionId === props.session.id : false),
      ),
    [outboxItems, props.session.id],
  );

  useEffect(() => {
    latestSeqRef.current = parsed.latestSeq;
  }, [parsed.latestSeq]);

  useEffect(() => {
    const serverTurnNumbers = new Set<number>();
    for (const entry of parsed.entries) {
      if (entry.kind === "user") {
        serverTurnNumbers.add(entry.turnNumber);
      }
    }
    if (awaitingTurnNumber !== null && serverTurnNumbers.has(awaitingTurnNumber)) {
      setAwaitingTurnNumber(null);
    }
    setOptimisticPrompts((prev) => {
      if (prev.length === 0) return prev;
      const remaining = prev.filter((opt) => {
        if (opt.expectedTurnNumber !== undefined && serverTurnNumbers.has(opt.expectedTurnNumber)) {
          return false;
        }
        return true;
      });
      return remaining.length === prev.length ? prev : remaining;
    });
  }, [awaitingTurnNumber, parsed.entries]);

  const loadFullTranscript = useCallback(async () => {
    setRefreshing(true);
    setLoadError(null);
    const res = await fetchSessionLogEvents(props.host, props.session.id, 0);
    if (!mountedRef.current) return;
    if (res.ok) {
      setRawEvents(res.events);
    } else {
      setLoadError(res.error ?? "Could not load session transcript.");
    }
    setLoading(false);
    setRefreshing(false);
  }, [props.host, props.session.id]);

  const pollDeltaTranscript = useCallback(async () => {
    const after = latestSeqRef.current;
    const res = await fetchSessionLogEvents(props.host, props.session.id, after);
    if (!mountedRef.current || !res.ok || res.events.length === 0) return;
    setRawEvents((prev) => {
      const seenSeqs = new Set<number>();
      for (const e of prev) {
        if (typeof e.seq === "number") seenSeqs.add(e.seq);
      }
      const fresh = res.events.filter((e) => typeof e.seq !== "number" || !seenSeqs.has(e.seq));
      if (fresh.length === 0) return prev;
      return [...prev, ...fresh];
    });
  }, [props.host, props.session.id]);

  useEffect(() => {
    mountedRef.current = true;
    setRawEvents([]);
    setOptimisticPrompts([]);
    setAttachments([]);
    setAwaitingTurnNumber(null);
    setSendError(null);
    setLoading(true);
    setWindowSize(INITIAL_WINDOW_SIZE);
    void loadFullTranscript();
    return () => {
      mountedRef.current = false;
    };
  }, [loadFullTranscript]);

  const isStreaming =
    sending ||
    awaitingTurnNumber !== null ||
    (loading ? props.session.status === "running" : parsed.isTurnRunning);

  useEffect(() => {
    if (loading) return;
    const sse = new SessionSseController({
      host: props.host,
      sessionId: props.session.id,
      initialSeq: latestSeqRef.current,
      onEvents: (freshEvents) => {
        if (!mountedRef.current || freshEvents.length === 0) return;
        setRawEvents((prev) => {
          const seenSeqs = new Set<number>();
          for (const e of prev) {
            if (typeof e.seq === "number") seenSeqs.add(e.seq);
          }
          const fresh = freshEvents.filter(
            (e) => typeof e.seq !== "number" || !seenSeqs.has(e.seq),
          );
          if (fresh.length === 0) return prev;
          return [...prev, ...fresh];
        });
      },
    });
    sse.start();
    return () => {
      sse.close();
    };
  }, [loading, props.host, props.session.id]);

  useEffect(() => {
    if (!isStreaming) {
      endLiveTurnProgress(props.session.id);
      return;
    }
    const tickId = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      clearInterval(tickId);
    };
  }, [isStreaming, props.session.id]);

  useEffect(() => {
    if (!isStreaming) return;
    const pendingApproval = parsed.entries.some((e) => e.kind === "approval");
    syncLiveTurnProgress({
      sessionId: props.session.id,
      agentName: "OpenAgents",
      hostName: props.host.hostName,
      title: props.session.title || "OpenAgents",
      phase: pendingApproval ? "approval_needed" : "running",
      toolStep: parsed.activeStatus ?? "Working...",
      startedAtMs: parsed.activeStartedAtMs ?? Date.now(),
    });
  }, [
    isStreaming,
    parsed.activeStartedAtMs,
    parsed.activeStatus,
    parsed.entries,
    props.host.hostName,
    props.session.id,
    props.session.title,
  ]);

  useEffect(() => {
    if (awaitingTurnNumber === null) return;
    const timer = setTimeout(() => {
      setAwaitingTurnNumber(null);
    }, 15000);
    return () => clearTimeout(timer);
  }, [awaitingTurnNumber]);

  const handleAttachImage = useCallback(async () => {
    try {
      const raw = await OABridge.pickImage();
      if (!raw || !mountedRef.current) return;
      const parsedImg = JSON.parse(raw) as PromptImageAttachment;
      if (parsedImg && parsedImg.dataBase64) {
        setAttachments((prev) => [...prev, parsedImg]);
      }
    } catch {
      // Ignore cancelled or malformed image selection.
    }
  }, []);

  const handleSend = useCallback(
    async (text: string) => {
      setSendError(null);
      const tbenchIntent = detectNaturalTBenchIntent(text, tbenchEnabled);
      const effectivePrompt = tbenchIntent ? tbenchIntent.slashCommand : text;
      if (tbenchIntent?.openPicker) {
        openTBenchPicker();
      }
      setSending(true);
      clearSessionDraft(props.session.id);
      const delivery = parsed.isTurnRunning ? "steer" : "prompt";
      const attachedNow = attachments;
      setAttachments([]);
      const tempId = `opt_${Date.now()}`;
      setOptimisticPrompts((prev) => [...prev, { id: tempId, text: effectivePrompt }]);

      const res = await sendSessionPrompt(
        props.host,
        props.session.id,
        effectivePrompt,
        delivery,
        attachedNow,
        props.session.agentId ? { agentId: props.session.agentId } : undefined,
      );
      if (!mountedRef.current) return;
      if (!res.ok) {
        const errMsg = res.error ?? "Failed to send message.";
        const looksOffline = /network|fetch|offline|timeout|unreachable|refused|abort/i.test(
          errMsg,
        );
        if (looksOffline) {
          outbox.enqueue({
            kind: delivery === "steer" ? "steer" : "followup",
            sessionId: props.session.id,
            prompt: text,
            ...(attachedNow.length > 0 ? { images: attachedNow } : {}),
          });
        } else {
          setSendError({ message: errMsg, prompt: text });
        }
        setOptimisticPrompts((prev) => prev.filter((p) => p.id !== tempId));
        setSending(false);
        return;
      }

      if (typeof res.turnNumber === "number") {
        setAwaitingTurnNumber(res.turnNumber);
        setOptimisticPrompts((prev) =>
          prev.map((p) => (p.id === tempId ? { ...p, expectedTurnNumber: res.turnNumber } : p)),
        );
      }
      setSending(false);
      await pollDeltaTranscript();
    },
    [
      attachments,
      openTBenchPicker,
      outbox,
      parsed.isTurnRunning,
      pollDeltaTranscript,
      props.host,
      props.session.agentId,
      props.session.id,
      tbenchEnabled,
    ],
  );

  const handleStop = useCallback(async () => {
    if (stopping) return;
    setStopping(true);
    await abortSessionTurn(props.host, props.session.id, false);
    if (!mountedRef.current) return;
    setSending(false);
    setAwaitingTurnNumber(null);
    await pollDeltaTranscript();
    setTimeout(() => {
      if (mountedRef.current) {
        void pollDeltaTranscript();
        setStopping(false);
      }
    }, 350);
  }, [pollDeltaTranscript, props.host, props.session.id, stopping]);

  const handleReuse = useCallback((text: string) => {
    setPrefill({ id: Date.now(), text });
  }, []);

  const handleApprovalDecision = useCallback(
    (approvalId: string, decision: OutboxApprovalDecision) => {
      void settleSessionApproval(props.host, props.session.id, approvalId, decision).then((ok) => {
        if (!ok) {
          outbox.enqueue({
            kind: "approval",
            sessionId: props.session.id,
            approvalId,
            decision,
          });
        }
      });
    },
    [outbox, props.host, props.session.id],
  );

  const handleStartTBenchPrewarm = useCallback(() => {
    setActivePopover(null);
    void startTBenchPrewarm(props.host, "starter6").then((ok) => {
      setConfigNotice(
        ok ? "Pre-warming 6 Terminal-Bench containers..." : "Could not start prewarm",
      );
    });
  }, [props.host]);

  const totalEntries = parsed.entries.length;
  const hiddenCount = Math.max(0, totalEntries - windowSize);
  const visibleEntries: ReadonlyArray<TranscriptEntry> = useMemo(
    () => (hiddenCount > 0 ? parsed.entries.slice(hiddenCount) : parsed.entries),
    [hiddenCount, parsed.entries],
  );

  const promptByTurn = useMemo(() => {
    const map = new Map<number, string>();
    for (const e of parsed.entries) {
      if (e.kind === "user") map.set(e.turnNumber, e.text);
    }
    return map;
  }, [parsed.entries]);

  const recoveryDiagnosis = useMemo(() => {
    const lastAssistant = [...parsed.entries].reverse().find((e) => e.kind === "assistant");
    const lastError = [...parsed.entries]
      .reverse()
      .find((e) => e.kind === "error" && !e.aborted);
    const lastUser = [...parsed.entries].reverse().find((e) => e.kind === "user");
    return detectHostRecoveryIssue({
      assistantText: lastAssistant?.kind === "assistant" ? lastAssistant.text : undefined,
      errorMessage:
        sendError?.message ??
        loadError ??
        (lastError?.kind === "error" ? lastError.message : undefined),
      bareModelMode: props.capabilities?.plugins?.bareModelMode,
      lastUserPrompt: lastUser?.kind === "user" ? lastUser.text : undefined,
    });
  }, [
    loadError,
    parsed.entries,
    props.capabilities?.plugins?.bareModelMode,
    sendError?.message,
  ]);

  const activeElapsed = useMemo(() => {
    if (parsed.activeStartedAtMs === null) return undefined;
    const diffMs = Math.max(0, nowMs - parsed.activeStartedAtMs);
    if (diffMs < 1000) return undefined;
    return formatDurationMs(Math.floor(diffMs / 1000) * 1000);
  }, [nowMs, parsed.activeStartedAtMs]);

  const displayTitle = useMemo(() => {
    if (!isGenericTitle(props.session.title)) return props.session.title;
    const firstUser = parsed.entries.find((e) => e.kind === "user");
    const candidate = firstUser?.kind === "user" ? firstUser.text : optimisticPrompts[0]?.text;
    if (!candidate) return props.session.title || "New Chat";
    const single = candidate.replace(/\s+/g, " ").trim();
    return single.length > 44 ? `${single.slice(0, 42).trimEnd()}…` : single;
  }, [optimisticPrompts, parsed.entries, props.session.title]);

  const renderedEntries = useMemo(
    () => visibleEntries.filter((entry) => !(entry.kind === "thought" && !prefs.showThinking)),
    [prefs.showThinking, visibleEntries],
  );

  const hasFeedContent =
    hiddenCount > 0 ||
    renderedEntries.length > 0 ||
    optimisticPrompts.length > 0 ||
    isStreaming ||
    sendError !== null;

  const harnesses = useMemo(
    () => resolveSelectableHarnesses(props.capabilities?.agents),
    [props.capabilities?.agents],
  );

  const activeHarness = useMemo(() => {
    if (harnesses.length === 0) return undefined;
    if (props.session.agentId) {
      const exact = harnesses.find((h) => h.id === props.session.agentId);
      if (exact) return exact;
    }
    const defaultId = resolveDefaultHarnessId(props.capabilities?.agents);
    return defaultId ? harnesses.find((h) => h.id === defaultId) : harnesses[0];
  }, [harnesses, props.capabilities?.agents, props.session.agentId]);

  const availableModels = useMemo(() => {
    if (activeHarness && activeHarness.models.length > 0) {
      const set = new Set<string>();
      for (const m of activeHarness.models) {
        if (m.id) set.add(m.id);
      }
      if (activeHarness.defaultModel) set.add(activeHarness.defaultModel);
      return Array.from(set);
    }
    const set = new Set<string>();
    for (const m of props.session.availableModels ?? []) set.add(m);
    for (const m of props.capabilities?.availableModels ?? []) set.add(m);
    if (props.session.model) set.add(props.session.model);
    if (set.size === 0) set.add("psionic/zeratul");
    return Array.from(set);
  }, [
    activeHarness,
    props.capabilities?.availableModels,
    props.session.availableModels,
    props.session.model,
  ]);

  const applyQuickConfig = useCallback(
    async (
      patch: {
        readonly agentId?: string;
        readonly model?: string;
        readonly permissionMode?: string;
        readonly reasoningEffort?: string;
      },
      label: string,
    ) => {
      if (configBusy) return;
      setConfigBusy(true);
      setActivePopover(null);
      triggerHaptic("light");
      const res = await configureHostSession(props.host, props.session.id, patch);
      setConfigBusy(false);
      if (res.ok) {
        props.onSessionUpdated?.(res.session);
        setConfigNotice(label);
        setTimeout(() => {
          if (mountedRef.current) setConfigNotice(null);
        }, 2000);
      } else {
        setConfigNotice(res.error);
      }
    },
    [configBusy, props],
  );

  const handleSlashCommand = useCallback(
    async (cmdLabel: string, action: string, insertsWithSpace: boolean) => {
      setActivePopover(null);
      if (action === "open_tbench" || cmdLabel === "/tbench") {
        openTBenchPicker();
        return;
      }
      if (action === "open_plugins") {
        props.onOpenSettings?.("Plugins");
        return;
      }
      if (action === "daytoday_command") {
        props.onOpenSettings?.("Profile");
        return;
      }
      if (cmdLabel === "/compact" || cmdLabel === "/clear" || cmdLabel === "/prewarm") {
        setConfigBusy(true);
        const res = await executeHostSessionCommand(props.host, props.session.id, cmdLabel);
        setConfigBusy(false);
        if (res.session) props.onSessionUpdated?.(res.session);
        setConfigNotice(res.output || `Ran ${cmdLabel}`);
        setTimeout(() => {
          if (mountedRef.current) setConfigNotice(null);
        }, 2800);
        void loadFullTranscript();
        return;
      }
      setPrefill({ id: Date.now(), text: insertsWithSpace ? `${cmdLabel} ` : cmdLabel });
    },
    [loadFullTranscript, openTBenchPicker, props],
  );

  const showMoreEarlier = useCallback(() => {
    setWindowSize((w) => w + WINDOW_STEP);
  }, []);

  const currentPermMode = props.session.permissionMode ?? prefs.defaultPermissionMode;
  const currentEffort = props.session.reasoningEffort ?? prefs.defaultReasoningEffort;
  const hasDiffs =
    parsed.diffs.length > 0 || parsed.totalAdditions > 0 || parsed.totalDeletions > 0;
  const showBareHeader = !loading && !hasFeedContent && !isStreaming;
  const headerTitle = isStreaming
    ? (parsed.activeStatus ?? "Thinking…")
    : showBareHeader
      ? ""
      : displayTitle;

  return {
    prefs,
    activePopover,
    setActivePopover,
    agentPersonas,
    tbenchCatalog,
    tbenchLoading,
    configNotice,
    tbenchEnabled,
    openTBenchPicker,
    loading,
    refreshing,
    loadError,
    stopping,
    sendError,
    optimisticPrompts,
    attachments,
    setAttachments,
    prefill,
    setPrefill,
    initialDraft,
    outbox,
    parsed,
    agentCards,
    sessionOutboxItems,
    isStreaming,
    hiddenCount,
    renderedEntries,
    promptByTurn,
    recoveryDiagnosis,
    activeElapsed,
    displayTitle,
    hasFeedContent,
    harnesses,
    activeHarness,
    availableModels,
    currentPermMode,
    currentEffort,
    hasDiffs,
    showBareHeader,
    headerTitle,
    loadFullTranscript,
    handleAttachImage,
    handleSend,
    handleStop,
    handleReuse,
    handleApprovalDecision,
    handleStartTBenchPrewarm,
    applyQuickConfig,
    handleSlashCommand,
    showMoreEarlier,
  };
}
