import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OABridge } from "app-oabridge";
import {
  Keyboard,
  ScrollView,
  ScrollViewContent,
  Text,
  useKeyboardInset,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import {
  LiveChoiceCard,
  LiveConnectorAuthCard,
  LiveScheduleProposalCard,
  PlanChecklistCard,
} from "../components/AgentCards.tsx";
import {
  T3AssistantProseRow,
  T3UserPromptRow,
  ThoughtDisclosureRow,
  TurnErrorCard,
} from "../components/ChatMessageRows.tsx";
import { ComposerInput } from "../components/ComposerInput.tsx";
import type { DiffFileModel } from "../components/DiffView.tsx";
import { HostRecoveryCard } from "../components/HostRecoveryCard.tsx";
import { OutboxBanner } from "../components/OutboxBanner.tsx";
import { ThreadLifecycleRow } from "../components/ThreadExtras.tsx";
import {
  LiveToolActivityRow,
  ToolApprovalCard,
  ToolWorkGroupCard,
} from "../components/ToolCallCard.tsx";
import { extractAgentCardsFromEvents } from "../host/agentCards.ts";
import {
  buildAgentMentionPrompt,
  loadAllAgentPersonas,
} from "../host/agentPersonas.ts";
import { clearSessionDraft, loadSessionDraft, saveSessionDraft } from "../host/drafts.ts";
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
} from "../host/hostClient.ts";
import { detectHostRecoveryIssue } from "../host/hostRecovery.ts";
import { endLiveTurnProgress, syncLiveTurnProgress } from "../host/osExtensions.ts";
import {
  createHostOutboxSender,
  DurableOutbox,
  type OutboxItem,
} from "../host/outbox.ts";
import {
  DEFAULT_PSIONIC_PREFS,
  formatDayToDayProfileLabel,
  formatModelDisplayName,
  formatPermissionModeLabel,
  formatReasoningEffortLabel,
  PERMISSION_MODE_OPTIONS,
  REASONING_EFFORT_OPTIONS,
  type PsionicMobilePrefs,
} from "../host/psionicPrefs.ts";
import {
  formatShortModel as shortModelName,
} from "../host/shared.ts";
import { SessionSseController } from "../host/sseStream.ts";
import {
  detectNaturalTBenchIntent,
  isTBenchPluginEnabled,
} from "../host/tbenchIntent.ts";
import {
  buildTranscriptFromEvents,
  formatDurationMs,
  type RawSseSessionEvent,
  type TranscriptEntry,
} from "../host/transcriptParser.ts";
import { BackButton } from "../ui/BackButton.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { triggerHaptic } from "../ui/haptics.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { HIT_TARGET, RADIUS, SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

const INITIAL_WINDOW_SIZE = 40;
const WINDOW_STEP = 40;

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function isGenericTitle(title: string): boolean {
  const t = title.trim().toLowerCase();
  return (
    t.length === 0 ||
    t === "new chat" ||
    t === "new session" ||
    t === "psionic code session"
  );
}

interface OptimisticPrompt {
  readonly id: string;
  readonly text: string;
  readonly expectedTurnNumber?: number;
}

export function ChatThreadScreen(props: {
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
}) {
  const safeArea = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const prefs = props.prefs ?? DEFAULT_PSIONIC_PREFS;
  const [activePopover, setActivePopover] = useState<
    null | "more" | "model" | "permission" | "effort" | "commands" | "tbench" | "attach" | "agents"
  >(null);
  const agentPersonas = useMemo(() => loadAllAgentPersonas(), []);
  const [tbenchCatalog, setTbenchCatalog] = useState<TBenchWorkbenchCatalogSnapshot | null>(null);
  const [tbenchLoading, setTbenchLoading] = useState(false);
  const [configBusy, setConfigBusy] = useState(false);
  const [configNotice, setConfigNotice] = useState<string | null>(null);
  const tbenchEnabled = useMemo(
    () => isTBenchPluginEnabled(props.capabilities),
    [props.capabilities],
  );

  const openTBenchPicker = useCallback(() => {
    setActivePopover("tbench");
    setTbenchLoading(true);
    void fetchTBenchWorkbenchTasks(props.host).then((snap) => {
      if (!mountedRef.current) return;
      setTbenchCatalog(snap);
      setTbenchLoading(false);
    });
  }, [props.host]);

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

  // Native SSE session streaming (replaces 320ms HTTP polling; degrades gracefully only on 3x failure).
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

  // Elapsed timer tick + iOS Live Activity / Android Promoted Live Update sync while streaming.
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
    [attachments, openTBenchPicker, outbox, parsed.isTurnRunning, pollDeltaTranscript, props.host, props.session.id, tbenchEnabled],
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

  const totalEntries = parsed.entries.length;
  const hiddenCount = Math.max(0, totalEntries - windowSize);
  const visibleEntries: ReadonlyArray<TranscriptEntry> = useMemo(
    () => (hiddenCount > 0 ? parsed.entries.slice(hiddenCount) : parsed.entries),
    [hiddenCount, parsed.entries],
  );

  // Map turnNumber -> user prompt text so TurnErrorCard & HostRecoveryCard can offer 1-tap Retry!
  const promptByTurn = useMemo(() => {
    const map = new Map<number, string>();
    for (const e of parsed.entries) {
      if (e.kind === "user") map.set(e.turnNumber, e.text);
    }
    return map;
  }, [parsed.entries]);

  const recoveryDiagnosis = useMemo(() => {
    const lastAssistant = [...parsed.entries]
      .reverse()
      .find((e) => e.kind === "assistant");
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
    () =>
      visibleEntries.filter((entry) => !(entry.kind === "thought" && !prefs.showThinking)),
    [prefs.showThinking, visibleEntries],
  );

  const hasFeedContent =
    hiddenCount > 0 ||
    renderedEntries.length > 0 ||
    optimisticPrompts.length > 0 ||
    isStreaming ||
    sendError !== null;

  const topPadding = Math.max(54, safeArea.top + 8);
  const bottomPadding =
    keyboardInset > 0
      ? safeArea.bottom + keyboardInset + 12
      : Math.max(22, safeArea.bottom + 8);

  const availableModels = useMemo(() => {
    const set = new Set<string>();
    for (const m of props.session.availableModels ?? []) set.add(m);
    for (const m of props.capabilities?.availableModels ?? []) set.add(m);
    if (props.session.model) set.add(props.session.model);
    if (set.size === 0) set.add("psionic/zeratul");
    return Array.from(set);
  }, [props.capabilities?.availableModels, props.session.availableModels, props.session.model]);

  const applyQuickConfig = useCallback(
    async (
      patch: {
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

  const currentPermMode = props.session.permissionMode ?? prefs.defaultPermissionMode;
  const currentEffort = props.session.reasoningEffort ?? prefs.defaultReasoningEffort;
  const daytoday = props.capabilities?.daytoday;
  const commands = props.capabilities?.commands ?? [];

  const hasDiffs =
    parsed.diffs.length > 0 || parsed.totalAdditions > 0 || parsed.totalDeletions > 0;
  const showBareHeader = !loading && !hasFeedContent && !isStreaming;
  const headerTitle = isStreaming
    ? (parsed.activeStatus ?? "Thinking…")
    : showBareHeader
      ? ""
      : displayTitle;

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      {/* 3-Slot Thread Header: [<]  1-Line Dynamic Title  [...] */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACING.xs,
          paddingTop: topPadding,
          paddingBottom: SPACING.xs,
          paddingHorizontal: SPACING.xs,
        }}
        style={{ background: THEME.bg }}
      >
        <BackButton onPress={props.onBack} />

        <View layout={{ flex: 1, alignItems: "center", paddingHorizontal: SPACING.xs }}>
          {headerTitle ? (
            <Text
              color={isStreaming ? THEME.accent : THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={16}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {headerTitle}
            </Text>
          ) : null}
        </View>

        <Pressable
          onPress={() => {
            triggerHaptic("light");
            setActivePopover((p) => (p === "more" ? null : "more"));
          }}
          accessibilityTitle="Thread actions"
          layout={{
            width: HIT_TARGET,
            height: HIT_TARGET,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon
            name="ellipsis"
            size={18}
            color={activePopover === "more" ? THEME.accent : THEME.inkPrimary}
          />
        </Pressable>
      </View>

      {!showBareHeader ? (
        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      ) : null}

      {/* Focused Overflow Menu Sheet (...) */}
      {activePopover === "more" ? (
        <View
          layout={{
            paddingHorizontal: SCREEN_MARGIN.feed,
            paddingVertical: SPACING.sm,
          }}
          style={{ background: THEME.surface0 }}
        >
          {props.onOpenSettings ? (
            <Pressable
              onPress={() => {
                setActivePopover(null);
                props.onOpenSettings?.("Session");
              }}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                minHeight: HIT_TARGET,
                paddingVertical: SPACING.sm,
              }}
            >
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                Session Settings
              </Text>
              <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                {`${shortModelName(props.session.model)} · ${formatPermissionModeLabel(currentPermMode)}`}
              </Text>
            </Pressable>
          ) : null}

          {hasDiffs && props.onOpenDiffs ? (
            <>
              <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
              <Pressable
                onPress={() => {
                  setActivePopover(null);
                  props.onOpenDiffs?.(displayTitle, parsed.diffs);
                }}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  minHeight: HIT_TARGET,
                  paddingVertical: SPACING.sm,
                }}
              >
                <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                  View Changes
                </Text>
                <Text color={THEME.ok} font={PSIONIC_FONTS.mono.regular} fontSize={13}>
                  {`+${parsed.totalAdditions} -${parsed.totalDeletions}`}
                </Text>
              </Pressable>
            </>
          ) : null}

          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          <Pressable
            onPress={() => {
              setActivePopover(null);
              void loadFullTranscript();
            }}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              minHeight: HIT_TARGET,
              paddingVertical: SPACING.sm,
            }}
          >
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
              {refreshing ? "Refreshing…" : "Refresh Transcript"}
            </Text>
            <Icon name="arrow.clockwise" size={15} color={THEME.inkMuted} />
          </Pressable>

          {props.onDelete ? (
            <>
              <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
              <Pressable
                onPress={() => {
                  setActivePopover(null);
                  triggerHaptic("warning");
                  props.onDelete?.(props.session.id);
                }}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  minHeight: HIT_TARGET,
                  paddingVertical: SPACING.sm,
                }}
              >
                <Text color={THEME.danger} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                  Delete Chat
                </Text>
                <Icon name="trash" size={15} color={THEME.danger} />
              </Pressable>
            </>
          ) : null}
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
        </View>
      ) : null}

      {/* Main Content Area: Loading / Error / Empty / ScrollView Feed */}
      <View layout={{ flex: 1, position: "relative" }}>
        {loading ? (
          <View layout={{ flex: 1, paddingHorizontal: SCREEN_MARGIN.feed, paddingTop: SPACING.xl }}>
            <LiveToolActivityRow status="Loading transcript..." />
          </View>
        ) : loadError ? (
          <View
            layout={{
              flex: 1,
              paddingHorizontal: SCREEN_MARGIN.entry,
              paddingTop: SPACING.xxl,
              gap: SPACING.md,
            }}
          >
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={16}>
              Could not load session
            </Text>
            <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={14}>
              {loadError}
            </Text>
            <Button
              label="Retry"
              variant="secondary"
              size="md"
              onPress={() => void loadFullTranscript()}
            />
          </View>
        ) : !hasFeedContent ? (
          <Pressable
            onPress={() => void Keyboard.dismiss({ animated: true })}
            layout={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: SCREEN_MARGIN.entry,
              gap: SPACING.md,
            }}
          >
            <Icon name="sparkles" size={32} color={THEME.accent} />
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={24}
              textAlign="center"
            >
              {getTimeGreeting()}
            </Text>
          </Pressable>
        ) : (
          <ScrollView layout={{ flex: 1 }}>
            <ScrollViewContent layout={{ paddingTop: 10, paddingBottom: 24, gap: 4 }}>
              {hiddenCount > 0 ? (
                <View layout={{ alignItems: "center", paddingVertical: 10 }}>
                  <Button
                    label={`Show earlier · ${hiddenCount} ${hiddenCount === 1 ? "item" : "items"}`}
                    variant="secondary"
                    size="sm"
                    onPress={() => setWindowSize((w) => w + WINDOW_STEP)}
                  />
                </View>
              ) : null}

              {renderedEntries.map((entry) => {
                switch (entry.kind) {
                  case "user":
                    return (
                      <T3UserPromptRow
                        key={entry.id}
                        text={entry.text}
                        timestamp={entry.timestamp}
                        reaction={agentCards.userReactions[entry.turnNumber]}
                        onReuse={handleReuse}
                      />
                    );
                  case "thought":
                    return (
                      <ThoughtDisclosureRow
                        key={entry.id}
                        headline={entry.headline}
                        text={entry.text}
                        defaultOpen={prefs.verboseTranscript}
                      />
                    );
                  case "work_group":
                    return (
                      <View key={entry.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                        <ToolWorkGroupCard
                          summary={entry.summary}
                          totalDuration={entry.totalDuration}
                          steps={entry.steps}
                          defaultExpanded={prefs.verboseTranscript}
                          onOpenFullDiff={
                            parsed.diffs.length > 0
                              ? () => props.onOpenDiffs?.(displayTitle, parsed.diffs)
                              : undefined
                          }
                        />
                      </View>
                    );
                  case "assistant":
                    return (
                      <T3AssistantProseRow
                        key={entry.id}
                        blocks={entry.blocks}
                        fallbackText={entry.text}
                        codeWrap={prefs.codeWrap}
                        timestamp={entry.timestamp}
                        metricsLabel={prefs.showTokenSpeed ? entry.metricsLabel : undefined}
                        streaming={entry.streaming}
                      />
                    );
                  case "approval":
                    return (
                      <View key={entry.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                        <ToolApprovalCard
                          hostLabel={props.host.hostName}
                          title={`Run ${entry.toolName}`}
                          command={entry.command}
                          initialDecision="pending"
                          allowReset={false}
                          onDecision={(decision) => {
                            void settleSessionApproval(
                              props.host,
                              props.session.id,
                              entry.approvalId,
                              decision,
                            ).then((ok) => {
                              if (!ok) {
                                outbox.enqueue({
                                  kind: "approval",
                                  sessionId: props.session.id,
                                  approvalId: entry.approvalId,
                                  decision,
                                });
                              }
                            });
                          }}
                        />
                      </View>
                    );
                  case "error": {
                    const retryPrompt = !entry.aborted ? promptByTurn.get(entry.turnNumber) : undefined;
                    return (
                      <TurnErrorCard
                        key={entry.id}
                        message={entry.message}
                        aborted={entry.aborted}
                        timestamp={entry.timestamp}
                        onRetry={retryPrompt ? () => void handleSend(retryPrompt) : undefined}
                      />
                    );
                  }
                  case "lifecycle":
                    return (
                      <View key={entry.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                        <ThreadLifecycleRow label={entry.label} detail={entry.detail} />
                      </View>
                    );
                }
              })}

              {/* Structured Inline Agent Cards (Plan Checklist, A/B/C Choices, Connector Auth, Schedule Proposals) */}
              {agentCards.planChecklists.map((plan) => (
                <View key={plan.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                  <PlanChecklistCard card={plan} />
                </View>
              ))}

              {agentCards.choiceCards.map((choice) => (
                <View key={choice.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                  <LiveChoiceCard
                    card={choice}
                    onSelect={(letter, option) => {
                      void handleSend(`${letter}: ${option.label}`);
                    }}
                  />
                </View>
              ))}

              {agentCards.connectorAuthCards.map((card) => (
                <View key={card.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                  <LiveConnectorAuthCard
                    card={card}
                    onAuthorize={() => {
                      props.onOpenConnectApps?.();
                    }}
                    onManage={() => {
                      props.onOpenConnectApps?.();
                    }}
                  />
                </View>
              ))}

              {agentCards.scheduleProposalCards.map((proposal) => (
                <View key={proposal.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                  <LiveScheduleProposalCard
                    card={proposal}
                    target={{
                      kind: "daemon",
                      activeUrl: props.host.activeUrl,
                      sessionToken: props.host.sessionToken,
                      sessionId: props.session.id,
                    }}
                  />
                </View>
              ))}

              {recoveryDiagnosis ? (
                <View layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                  <HostRecoveryCard
                    host={props.host}
                    diagnosis={recoveryDiagnosis}
                    hostLabel={props.host.hostName}
                    onRetryPrompt={(prompt) => {
                      if (prompt) void handleSend(prompt);
                    }}
                    onReconnect={props.onReconnectHost}
                    onContinueInCloud={props.onContinueInCloud}
                    onOpenHostSettings={() => props.onOpenSettings?.("Plugins")}
                    onCapabilitiesRefreshed={() => {
                      void props.onCapabilitiesRefreshed?.();
                    }}
                  />
                </View>
              ) : null}

              <OutboxBanner
                items={sessionOutboxItems}
                onRetry={(id) => {
                  outbox.retryItem(id);
                }}
                onDiscard={(id) => {
                  outbox.discardItem(id);
                }}
              />

              {optimisticPrompts.map((opt) => (
                <T3UserPromptRow
                  key={opt.id}
                  text={opt.text}
                  timestamp="Sending..."
                  onReuse={handleReuse}
                />
              ))}

              {isStreaming ? (
                <View layout={{ paddingHorizontal: 12, paddingVertical: 6 }}>
                  <LiveToolActivityRow
                    status={
                      stopping
                        ? "Stopping turn..."
                        : (parsed.activeStatus ?? "Thinking on your Mac...")
                    }
                    elapsed={activeElapsed}
                    onStop={() => void handleStop()}
                  />
                </View>
              ) : null}

              {sendError ? (
                <TurnErrorCard
                  message={sendError.message}
                  onRetry={() => void handleSend(sendError.prompt)}
                />
              ) : null}
            </ScrollViewContent>
          </ScrollView>
        )}
      </View>

      {/* Bottom Composer — Single Clean Input Bar (Zero Permanent Chip Strip) */}
      <View
        layout={{
          paddingHorizontal: SCREEN_MARGIN.feed,
          paddingTop: SPACING.xs,
          paddingBottom: bottomPadding,
          gap: SPACING.xs,
        }}
        style={{ background: THEME.bg }}
      >
        {/* Focused Popover Sheet triggered ONLY via `+` (dismisses on selection) */}
        {activePopover && activePopover !== "more" ? (
          <View
            layout={{ padding: SPACING.md, gap: SPACING.sm, borderWidth: 1 }}
            style={{
              background: THEME.surface0,
              borderColor: THEME.separator,
              cornerRadius: RADIUS.sheet,
            }}
          >
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text
                color={THEME.inkMuted}
                font={PSIONIC_FONTS.sans.semibold}
                fontSize={12}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {activePopover === "model"
                  ? "Model"
                  : activePopover === "permission"
                    ? "Permission Mode"
                    : activePopover === "effort"
                      ? "Reasoning Effort"
                      : activePopover === "tbench"
                        ? "Terminal-Bench"
                        : activePopover === "attach"
                          ? "Actions"
                          : activePopover === "agents"
                            ? "Mention Agent"
                            : "Slash Commands"}
              </Text>
              <Pressable
                onPress={() => setActivePopover(null)}
                accessibilityTitle="Close menu"
                layout={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}
              >
                <Icon name="xmark" size={14} color={THEME.inkMuted} />
              </Pressable>
            </View>

            {activePopover === "attach" ? (
              <View>
                {[
                  {
                    id: "photo",
                    icon: "photo",
                    label: "Add Photo",
                    detail: undefined as string | undefined,
                    onPress: () => {
                      setActivePopover(null);
                      void handleAttachImage();
                    },
                  },
                  {
                    id: "model",
                    icon: "sparkles",
                    label: "Model",
                    detail: shortModelName(props.session.model),
                    onPress: () => setActivePopover("model"),
                  },
                  {
                    id: "permission",
                    icon: "checkmark.shield",
                    label: "Permissions",
                    detail: formatPermissionModeLabel(currentPermMode),
                    onPress: () => setActivePopover("permission"),
                  },
                  {
                    id: "effort",
                    icon: "brain",
                    label: "Reasoning Effort",
                    detail: formatReasoningEffortLabel(currentEffort),
                    onPress: () => setActivePopover("effort"),
                  },
                  {
                    id: "commands",
                    icon: "terminal",
                    label: "Slash Commands",
                    detail: "/",
                    onPress: () => setActivePopover("commands"),
                  },
                  {
                    id: "agents",
                    icon: "person.2",
                    label: "Mention Agent",
                    detail: "@",
                    onPress: () => setActivePopover("agents"),
                  },
                  ...(tbenchEnabled
                    ? [
                        {
                          id: "tbench",
                          icon: "terminal",
                          label: "Terminal-Bench",
                          detail: "Tasks",
                          onPress: () => openTBenchPicker(),
                        },
                      ]
                    : []),
                  ...(daytoday?.enabled && props.onOpenSettings
                    ? [
                        {
                          id: "daytoday",
                          icon: "slider.horizontal.3",
                          label: "Day-to-Day Profile",
                          detail: `${formatDayToDayProfileLabel(daytoday.profile)} · $${daytoday.budgetUsd}`,
                          onPress: () => {
                            setActivePopover(null);
                            props.onOpenSettings?.("Profile");
                          },
                        },
                      ]
                    : []),
                  ...(props.onOpenConnectApps
                    ? [
                        {
                          id: "connectors",
                          icon: "square.grid.2x2",
                          label: "Connect an App",
                          detail: undefined,
                          onPress: () => {
                            setActivePopover(null);
                            props.onOpenConnectApps?.();
                          },
                        },
                      ]
                    : []),
                ].map((row, idx) => (
                  <View key={row.id}>
                    {idx > 0 ? (
                      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                    ) : null}
                    <Pressable
                      onPress={row.onPress}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: SPACING.sm,
                        paddingVertical: SPACING.sm,
                        minHeight: HIT_TARGET,
                      }}
                    >
                      <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.sm }}>
                        <Icon name={row.icon} size={15} color={THEME.inkSecondary} />
                        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                          {row.label}
                        </Text>
                      </View>
                      {row.detail ? (
                        <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                          {row.detail}
                        </Text>
                      ) : null}
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}

            {activePopover === "model" ? (
              <View>
                {availableModels.map((m, idx) => {
                  const sel = props.session.model === m;
                  return (
                    <View key={m}>
                      {idx > 0 ? (
                        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                      ) : null}
                      <Pressable
                        onPress={() =>
                          void applyQuickConfig(
                            { model: m },
                            `Model → ${formatModelDisplayName(m)}`,
                          )
                        }
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingVertical: SPACING.sm,
                          minHeight: HIT_TARGET,
                        }}
                      >
                        <Text
                          color={sel ? THEME.accent : THEME.inkPrimary}
                          font={sel ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                          fontSize={15}
                        >
                          {formatModelDisplayName(m)}
                        </Text>
                        {sel ? <Icon name="checkmark" size={15} color={THEME.accent} /> : null}
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {activePopover === "permission" ? (
              <View>
                {PERMISSION_MODE_OPTIONS.map((opt, idx) => {
                  const sel = currentPermMode === opt.id;
                  return (
                    <View key={opt.id}>
                      {idx > 0 ? (
                        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                      ) : null}
                      <Pressable
                        onPress={() =>
                          void applyQuickConfig(
                            { permissionMode: opt.id },
                            `Permissions → ${opt.label}`,
                          )
                        }
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingVertical: SPACING.sm,
                          minHeight: HIT_TARGET,
                        }}
                      >
                        <Text
                          color={sel ? THEME.accent : THEME.inkPrimary}
                          font={sel ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                          fontSize={15}
                        >
                          {opt.label}
                        </Text>
                        {sel ? <Icon name="checkmark" size={15} color={THEME.accent} /> : null}
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {activePopover === "effort" ? (
              <View>
                {REASONING_EFFORT_OPTIONS.map((opt, idx) => {
                  const sel = currentEffort === opt.id;
                  return (
                    <View key={opt.id}>
                      {idx > 0 ? (
                        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                      ) : null}
                      <Pressable
                        onPress={() =>
                          void applyQuickConfig(
                            { reasoningEffort: opt.id },
                            `Effort → ${opt.label}`,
                          )
                        }
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingVertical: SPACING.sm,
                          minHeight: HIT_TARGET,
                        }}
                      >
                        <Text
                          color={sel ? THEME.accent : THEME.inkPrimary}
                          font={sel ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                          fontSize={15}
                        >
                          {opt.label}
                        </Text>
                        {sel ? <Icon name="checkmark" size={15} color={THEME.accent} /> : null}
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {activePopover === "commands" ? (
              <ScrollView layout={{ maxHeight: 220 }}>
                <ScrollViewContent>
                  {[
                    ...(tbenchEnabled
                      ? [
                          {
                            id: "tbench_shortcut",
                            label: "/tbench",
                            description: "Open Terminal-Bench workbench",
                            action: "open_tbench",
                            insertsWithSpace: false,
                          },
                        ]
                      : []),
                    {
                      id: "compact",
                      label: "/compact",
                      description: "Compact conversation history",
                      action: "compact",
                      insertsWithSpace: false,
                    },
                    ...commands.filter(
                      (c) => c.id !== "exit" && c.id !== "compact" && c.id !== "tbench",
                    ),
                  ].map((cmd, idx) => (
                    <View key={cmd.id}>
                      {idx > 0 ? (
                        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                      ) : null}
                      <Pressable
                        onPress={() =>
                          void handleSlashCommand(cmd.label, cmd.action, cmd.insertsWithSpace)
                        }
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: SPACING.sm,
                          paddingVertical: SPACING.sm,
                        }}
                      >
                        <Text
                          color={THEME.accent}
                          font={PSIONIC_FONTS.mono.medium}
                          fontSize={13}
                          numberOfLines={1}
                          iosRenderer="core-text"
                        >
                          {cmd.label}
                        </Text>
                        <Text
                          color={THEME.inkMuted}
                          font={PSIONIC_FONTS.sans.regular}
                          fontSize={13}
                          numberOfLines={1}
                          iosRenderer="core-text"
                          layout={{ flex: 1 }}
                        >
                          {cmd.description}
                        </Text>
                      </Pressable>
                    </View>
                  ))}
                </ScrollViewContent>
              </ScrollView>
            ) : null}

            {activePopover === "agents" ? (
              <ScrollView layout={{ maxHeight: 210 }}>
                <ScrollViewContent>
                  {agentPersonas.map((persona, idx) => (
                    <View key={persona.id}>
                      {idx > 0 ? (
                        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                      ) : null}
                      <Pressable
                        onPress={() => {
                          setActivePopover(null);
                          triggerHaptic("light");
                          setPrefill({
                            id: Date.now(),
                            text: `${buildAgentMentionPrompt(persona)} `,
                          });
                        }}
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: SPACING.sm,
                          paddingVertical: SPACING.sm,
                        }}
                      >
                        <Icon name={persona.icon} size={15} color={persona.accentColor} />
                        <View layout={{ flex: 1 }}>
                          <Text
                            color={THEME.inkPrimary}
                            font={PSIONIC_FONTS.sans.medium}
                            fontSize={14}
                            numberOfLines={1}
                            iosRenderer="core-text"
                          >
                            {`@${persona.name}`}
                          </Text>
                          <Text
                            color={THEME.inkMuted}
                            font={PSIONIC_FONTS.sans.regular}
                            fontSize={12}
                            numberOfLines={1}
                            iosRenderer="core-text"
                          >
                            {persona.role}
                          </Text>
                        </View>
                      </Pressable>
                    </View>
                  ))}
                </ScrollViewContent>
              </ScrollView>
            ) : null}

            {activePopover === "tbench" ? (
              <View layout={{ gap: SPACING.sm }}>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: SPACING.xs }}>
                  <Button
                    label="List in Chat"
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      setActivePopover(null);
                      void handleSend("/tbench");
                    }}
                  />
                  <Button
                    label="Prewarm 6"
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      setActivePopover(null);
                      void startTBenchPrewarm(props.host, "starter6").then((ok) => {
                        setConfigNotice(
                          ok
                            ? "Pre-warming 6 Terminal-Bench containers..."
                            : "Could not start prewarm",
                        );
                      });
                    }}
                  />
                  <Button
                    label="Verify"
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      setActivePopover(null);
                      void handleSend("/tbench verify");
                    }}
                  />
                </View>

                {tbenchLoading ? (
                  <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                    Loading tasks…
                  </Text>
                ) : tbenchCatalog && tbenchCatalog.tasks.length > 0 ? (
                  <ScrollView layout={{ maxHeight: 220 }}>
                    <ScrollViewContent>
                      {tbenchCatalog.tasks.map((task, idx) => (
                        <View key={task.slug}>
                          {idx > 0 ? (
                            <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                          ) : null}
                          <Pressable
                            onPress={() => {
                              setActivePopover(null);
                              triggerHaptic("light");
                              void handleSend(`/tbench ${task.slug}`);
                            }}
                            layout={{ paddingVertical: SPACING.sm, gap: 2 }}
                          >
                            <View
                              layout={{
                                flexDirection: "row",
                                justifyContent: "space-between",
                                gap: SPACING.xs,
                              }}
                            >
                              <Text
                                color={THEME.inkPrimary}
                                font={PSIONIC_FONTS.mono.medium}
                                fontSize={13}
                                numberOfLines={1}
                                iosRenderer="core-text"
                                layout={{ flex: 1 }}
                              >
                                {task.slug}
                              </Text>
                              <Text
                                color={task.warmStatus === "warm" ? THEME.ok : THEME.inkMuted}
                                font={PSIONIC_FONTS.mono.regular}
                                fontSize={11}
                              >
                                {task.estimatedMinutes}
                              </Text>
                            </View>
                            <Text
                              color={THEME.inkSecondary}
                              font={PSIONIC_FONTS.sans.regular}
                              fontSize={12}
                              numberOfLines={1}
                              iosRenderer="core-text"
                            >
                              {task.headline}
                            </Text>
                          </Pressable>
                        </View>
                      ))}
                    </ScrollViewContent>
                  </ScrollView>
                ) : (
                  <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                    Tap "List in Chat" to load tasks via /tbench.
                  </Text>
                )}
              </View>
            ) : null}
          </View>
        ) : null}

        {configNotice ? (
          <Text
            color={THEME.accent}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ paddingHorizontal: SPACING.xxs }}
          >
            {configNotice}
          </Text>
        ) : null}

        <ComposerInput
          placeholder={isStreaming ? "Send follow-up or tap Stop…" : "Message OpenAgents"}
          initialDraft={initialDraft}
          onDraftChange={(t) => saveSessionDraft(props.session.id, t)}
          attachments={attachments}
          onRemoveAttachment={(idx) =>
            setAttachments((prev) => prev.filter((_, i) => i !== idx))
          }
          onAttach={() => setActivePopover((p) => (p === "attach" ? null : "attach"))}
          dictationFallback={{
            pairedHost: () => ({
              activeUrl: props.host.activeUrl,
              sessionToken: props.host.sessionToken,
            }),
          }}
          hideMic={false}
          streaming={isStreaming}
          prefill={prefill}
          onSend={(text) => void handleSend(text)}
          onStop={() => void handleStop()}
        />
      </View>
    </View>
  );
}
