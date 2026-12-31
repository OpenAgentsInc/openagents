import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  AntigravityApprovalCard,
  AntigravityPlanCard,
  AntigravityQuestionCard,
  AntigravitySoftQuotaBanner,
  AntigravitySubagentShelf,
} from "../components/AntigravityCards.tsx";
import {
  CopyPill,
  T3UserPromptRow,
  ThoughtDisclosureRow,
} from "../components/ChatMessageRows.tsx";
import { ComposerInput } from "../components/ComposerInput.tsx";
import {
  LiveToolActivityRow,
  ToolWorkGroupCard,
} from "../components/ToolCallCard.tsx";
import {
  ALL_ANTIGRAVITY_MODES,
  ANTIGRAVITY_EFFORT_LABELS,
  ANTIGRAVITY_MODE_META,
  answerAntigravityQuestion,
  cancelAntigravityTurn,
  classifyAntigravityRouteKind,
  compactAntigravitySession,
  createAntigravitySession,
  createInitialAntigravityThreadState,
  discoverAntigravityEndpoint,
  fetchAntigravitySessionEvents,
  reduceAntigravityEvents,
  rollbackAntigravitySession,
  sendAntigravityPrompt,
  settleAntigravityApproval,
  toToolWorkSteps,
  updateAntigravitySessionConfig,
  type AntigravityApprovalOption,
  type AntigravityEffortLevel,
  type AntigravityEndpoint,
  type AntigravityExecutionMode,
  type AntigravityThreadState,
  type AntigravityTransportKind,
} from "../host/antigravityClient.ts";
import type { PairedHostRecord } from "../host/hostClient.ts";
import { formatShortModel, normalizeHostBaseUrl } from "../host/shared.ts";
import { BackButton } from "../ui/BackButton.tsx";
import { PillBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { triggerHaptic } from "../ui/haptics.ts";
import { Icon } from "../ui/Icon.tsx";
import { RichMarkdownDocument } from "../ui/MarkdownBlocks.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { HIT_TARGET, RADIUS, SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

const ACTIVE_POLL_INTERVAL_MS = 650;
const IDLE_POLL_INTERVAL_MS = 3_000;

export interface AntigravityThreadScreenProps {
  readonly host: PairedHostRecord | null;
  readonly sessionId: string;
  readonly initialTitle?: string;
  readonly initialCwd?: string;
  readonly initialModel?: string;
  readonly initialMode?: AntigravityExecutionMode;
  readonly directBridgeUrl?: string;
  readonly initialTransport?: AntigravityTransportKind;
  readonly initialPrompt?: string;
  readonly onBack: () => void;
}

export function AntigravityThreadScreen(props: AntigravityThreadScreenProps) {
  const safeArea = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();

  const [endpoint, setEndpoint] = useState<AntigravityEndpoint | null>(() => {
    if (props.directBridgeUrl && props.initialTransport) {
      const url = normalizeHostBaseUrl(props.directBridgeUrl);
      if (url) {
        return {
          baseUrl: url,
          routeKind: classifyAntigravityRouteKind(url),
          transport: props.initialTransport,
          authToken:
            props.initialTransport === "direct-bridge"
              ? undefined
              : props.host?.sessionToken,
          hostName: props.host?.hostName ?? new URL(url).hostname,
          rttMs: 1,
        };
      }
    }
    return null;
  });

  const [activeSessionId, setActiveSessionId] = useState(props.sessionId);
  const [thread, setThread] = useState<AntigravityThreadState>(() =>
    createInitialAntigravityThreadState({
      sessionId: props.sessionId,
      title: props.initialTitle,
      cwd: props.initialCwd,
      model: props.initialModel,
      mode: props.initialMode,
    }),
  );

  const [activePopover, setActivePopover] = useState<
    null | "menu" | "model" | "effort" | "mode" | "commands"
  >(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [prefill, setPrefill] = useState<{ readonly id: number; readonly text: string } | null>(
    null,
  );
  const [rollbackTarget, setRollbackTarget] = useState<{
    readonly turnIndex: number;
    readonly text: string;
  } | null>(null);

  const cursorRef = useRef(0);
  const initialPromptSentRef = useRef(false);

  const flashNotice = useCallback((msg: string) => {
    setActionNotice(msg);
    setTimeout(() => {
      setActionNotice((cur) => (cur === msg ? null : cur));
    }, 2600);
  }, []);

  // Resolve endpoint if not pre-supplied.
  useEffect(() => {
    if (endpoint) return;
    let cancelled = false;
    void discoverAntigravityEndpoint({
      host: props.host,
      directBridgeUrl: props.directBridgeUrl ?? null,
    }).then((res) => {
      if (cancelled) return;
      if (res.ok && res.endpoint) {
        setEndpoint(res.endpoint);
        if (res.status) {
          setThread((prev) => ({
            ...prev,
            availableModels: res.status!.availableModels,
            availableModes: res.status!.availableModes,
          }));
        }
      } else {
        flashNotice(res.error ?? "Disconnected from Antigravity host");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [endpoint, props.host, props.directBridgeUrl, flashNotice]);

  // Poll live incremental ACP/bridge events (skip while draft `__new__` has no session yet).
  useEffect(() => {
    if (!endpoint || !activeSessionId || activeSessionId === "__new__") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const pollOnce = async () => {
      if (cancelled) return;
      const res = await fetchAntigravitySessionEvents(
        endpoint,
        activeSessionId,
        cursorRef.current,
      );
      if (cancelled) return;
      if (res.ok) {
        cursorRef.current = res.nextCursor;
        setThread((prev) => {
          const reduced = reduceAntigravityEvents(prev, res.events);
          if (!res.session) return reduced;
          return {
            ...reduced,
            title: res.session.title ?? reduced.title,
            cwd: res.session.cwd ?? reduced.cwd,
            model: res.session.model ?? reduced.model,
            mode: res.session.mode ?? reduced.mode,
          };
        });
      }
      const nextDelay =
        thread.status === "running" ||
        thread.status === "waiting_approval" ||
        thread.status === "waiting_input"
          ? ACTIVE_POLL_INTERVAL_MS
          : IDLE_POLL_INTERVAL_MS;
      timer = setTimeout(() => void pollOnce(), nextDelay);
    };

    void pollOnce();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [endpoint, activeSessionId, thread.status]);

  // Handle sending a prompt (or mid-turn steer, or slash commands, or Edit-from-here rollback).
  const handleSend = useCallback(
    async (rawText: string) => {
      if (!endpoint) {
        flashNotice("Not connected to Antigravity host");
        return;
      }
      const text = rawText.trim();
      if (!text) return;

      // Handle local slash shortcuts for Antigravity ACP sessions.
      if (text === "/compact") {
        setBusyAction(true);
        const res = await compactAntigravitySession(endpoint, activeSessionId);
        setBusyAction(false);
        flashNotice(res.ok ? "Compacting context…" : (res.error ?? "Compact failed"));
        return;
      }
      if (text === "/plan") {
        const res = await updateAntigravitySessionConfig(endpoint, activeSessionId, {
          mode: "plan",
        });
        if (res.ok) {
          setThread((prev) => ({ ...prev, mode: "plan" }));
          flashNotice("Switched to Plan mode");
        }
        return;
      }

      // Edit-from-here rollback (`#38227`).
      if (rollbackTarget) {
        const target = rollbackTarget;
        setRollbackTarget(null);
        setBusyAction(true);
        const rb = await rollbackAntigravitySession(
          endpoint,
          activeSessionId,
          target.turnIndex,
          text,
        );
        setBusyAction(false);
        if (!rb.ok) {
          flashNotice(rb.error ?? "Rollback failed");
          return;
        }
        if (rb.sessionId && rb.sessionId !== activeSessionId) {
          cursorRef.current = 0;
          setActiveSessionId(rb.sessionId);
        }
        setThread((prev) => ({
          ...prev,
          status: "running",
          currentAction: "Replaying from edited turn…",
        }));
        flashNotice("Rolled back & replaying turn");
        return;
      }

      const isSteering = thread.status === "running";
      setThread((prev) =>
        reduceAntigravityEvents(prev, [
          {
            type: "user",
            timestamp: new Date().toISOString(),
            payload: { text },
          },
        ]),
      );
      setThread((prev) => ({
        ...prev,
        status: "running",
        currentAction: isSteering ? "Steering active turn…" : "Sending to Antigravity…",
      }));

      // Lazy session creation for bare new chat (`__new__`).
      if (activeSessionId === "__new__") {
        const createdRes = await createAntigravitySession(endpoint, {
          cwd: thread.cwd || undefined,
          model: thread.model,
          effort: thread.effort,
          mode: thread.mode,
          prompt: text,
        });
        if (!createdRes.ok || !createdRes.session) {
          setThread((prev) =>
            reduceAntigravityEvents(prev, [
              {
                type: "error",
                timestamp: new Date().toISOString(),
                payload: {
                  message: createdRes.error ?? "Failed to start chat",
                  retryable: true,
                },
              },
            ]),
          );
          return;
        }
        cursorRef.current = 0;
        setActiveSessionId(createdRes.session.sessionId);
        setThread((prev) => ({
          ...prev,
          title: createdRes.session!.title || text.slice(0, 42),
          cwd: createdRes.session!.cwd || prev.cwd,
        }));
        return;
      }

      const res = await sendAntigravityPrompt(endpoint, activeSessionId, {
        text,
        steer: isSteering,
        clientMessageId: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        model: thread.model,
        effort: thread.effort,
        mode: thread.mode,
      });

      if (!res.ok) {
        setThread((prev) =>
          reduceAntigravityEvents(prev, [
            {
              type: "error",
              timestamp: new Date().toISOString(),
              payload: { message: res.error ?? "Failed to send prompt", retryable: true },
            },
          ]),
        );
        return;
      }

      if (res.sessionId && res.sessionId !== activeSessionId) {
        cursorRef.current = 0;
        setActiveSessionId(res.sessionId);
      }
      if (res.steered) {
        flashNotice("Steered active Antigravity turn");
      }
    },
    [endpoint, activeSessionId, thread.status, thread.model, thread.effort, thread.mode, rollbackTarget, flashNotice],
  );

  // Auto-dispatch initialPrompt once if navigated with one.
  useEffect(() => {
    if (
      props.initialPrompt &&
      props.initialPrompt.trim().length > 0 &&
      endpoint &&
      !initialPromptSentRef.current
    ) {
      initialPromptSentRef.current = true;
      void handleSend(props.initialPrompt);
    }
  }, [props.initialPrompt, endpoint, handleSend]);

  const handleStop = useCallback(async () => {
    if (!endpoint) return;
    triggerHaptic("medium");
    const res = await cancelAntigravityTurn(endpoint, activeSessionId);
    if (res.ok) {
      setThread((prev) =>
        reduceAntigravityEvents(prev, [{ type: "cancelled" }]),
      );
      flashNotice("Stopped turn & background tasks");
    } else {
      flashNotice(res.error ?? "Could not cancel turn");
    }
  }, [endpoint, activeSessionId, flashNotice]);

  const handleSwitchModel = useCallback(
    async (modelId: string) => {
      setActivePopover(null);
      triggerHaptic("light");
      const meta = thread.availableModels.find((m) => m.id === modelId);
      const nextEffort =
        meta && meta.supportedEfforts.length > 0
          ? (meta.defaultEffort ?? meta.supportedEfforts[0])
          : undefined;
      if (!endpoint || activeSessionId === "__new__") {
        setThread((prev) => ({
          ...prev,
          model: modelId,
          effort: nextEffort,
          softQuotaNotice: null,
        }));
        flashNotice(`Model · ${meta?.name ?? formatShortModel(modelId)}`);
        return;
      }
      const res = await updateAntigravitySessionConfig(endpoint, activeSessionId, {
        model: modelId,
        ...(nextEffort ? { effort: nextEffort } : {}),
      });
      if (res.ok) {
        setThread((prev) => ({
          ...prev,
          model: modelId,
          effort: nextEffort,
          softQuotaNotice: null,
        }));
        flashNotice(`Model · ${meta?.name ?? formatShortModel(modelId)}`);
      } else {
        flashNotice(res.error ?? "Model switch failed");
      }
    },
    [endpoint, activeSessionId, thread.availableModels, flashNotice],
  );

  const handleSwitchEffort = useCallback(
    async (effort: AntigravityEffortLevel) => {
      setActivePopover(null);
      triggerHaptic("light");
      if (!endpoint || activeSessionId === "__new__") {
        setThread((prev) => ({ ...prev, effort }));
        flashNotice(`Thinking · ${ANTIGRAVITY_EFFORT_LABELS[effort]}`);
        return;
      }
      const res = await updateAntigravitySessionConfig(endpoint, activeSessionId, {
        effort,
      });
      if (res.ok) {
        setThread((prev) => ({ ...prev, effort }));
        flashNotice(`Thinking · ${ANTIGRAVITY_EFFORT_LABELS[effort]}`);
      } else {
        flashNotice(res.error ?? "Effort update failed");
      }
    },
    [endpoint, activeSessionId, flashNotice],
  );

  const handleSwitchMode = useCallback(
    async (mode: AntigravityExecutionMode) => {
      setActivePopover(null);
      triggerHaptic("light");
      if (!endpoint || activeSessionId === "__new__") {
        setThread((prev) => ({ ...prev, mode }));
        flashNotice(`Mode · ${ANTIGRAVITY_MODE_META[mode].shortLabel}`);
        return;
      }
      const res = await updateAntigravitySessionConfig(endpoint, activeSessionId, {
        mode,
      });
      if (res.ok) {
        setThread((prev) => ({ ...prev, mode }));
        flashNotice(`Mode · ${ANTIGRAVITY_MODE_META[mode].shortLabel}`);
      } else {
        flashNotice(res.error ?? "Mode switch failed");
      }
    },
    [endpoint, activeSessionId, flashNotice],
  );

  const handleResolveApproval = useCallback(
    async (requestId: string, option: AntigravityApprovalOption) => {
      if (!endpoint) return;
      setBusyAction(true);
      const res = await settleAntigravityApproval(endpoint, activeSessionId, requestId, {
        optionId: option.optionId,
        kind: option.kind,
      });
      setBusyAction(false);
      if (res.ok) {
        setThread((prev) =>
          reduceAntigravityEvents(prev, [
            {
              type: "approval_resolved",
              payload: { requestId, kind: option.kind },
            },
          ]),
        );
      } else {
        flashNotice(res.error ?? "Approval response failed");
      }
    },
    [endpoint, activeSessionId, flashNotice],
  );

  const handleAnswerQuestion = useCallback(
    async (
      requestId: string,
      answer: { readonly optionId?: string; readonly text?: string },
    ) => {
      if (!endpoint) return;
      setBusyAction(true);
      const res = await answerAntigravityQuestion(
        endpoint,
        activeSessionId,
        requestId,
        answer,
      );
      setBusyAction(false);
      if (res.ok) {
        setThread((prev) =>
          reduceAntigravityEvents(prev, [
            {
              type: "question_resolved",
              payload: { requestId, optionId: answer.optionId, text: answer.text },
            },
          ]),
        );
      } else {
        flashNotice(res.error ?? "Could not submit answer");
      }
    },
    [endpoint, activeSessionId, flashNotice],
  );

  const activeModelMeta = useMemo(
    () => thread.availableModels.find((m) => m.id === thread.model),
    [thread.availableModels, thread.model],
  );
  const supportedEfforts = activeModelMeta?.supportedEfforts ?? [];
  const isStreaming = thread.status === "running";

  const isNewBlankChat = thread.items.length === 0 && !isStreaming;

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      {/* Minimal 3-Slot Header: [<]  1-Line Title  [...] */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: Math.max(54, safeArea.top + SPACING.xs),
          paddingBottom: SPACING.xs,
          paddingHorizontal: SPACING.xs,
        }}
      >
        <BackButton onPress={props.onBack} />
        <View layout={{ flex: 1, alignItems: "center", paddingHorizontal: SPACING.xs }}>
          {!isNewBlankChat ? (
            <Text
              color={isStreaming ? THEME.accent : THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={16}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {isStreaming ? (thread.currentAction ?? "Working…") : thread.title || "Antigravity"}
            </Text>
          ) : null}
        </View>
        <Pressable
          onPress={() => {
            triggerHaptic("light");
            setActivePopover((p) => (p === "menu" ? null : "menu"));
          }}
          accessibilityTitle="Chat options"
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
            color={activePopover ? THEME.accent : THEME.inkPrimary}
          />
        </Pressable>
      </View>

      {!isNewBlankChat ? (
        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      ) : null}

      {/* Notice / Compaction / Background Hold Strip */}
      {actionNotice || thread.compactionActive || thread.backgroundHoldActive ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: SCREEN_MARGIN.feed,
            paddingVertical: SPACING.xs,
          }}
          style={{ background: THEME.surface0 }}
        >
          <Text
            color={THEME.accent}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {actionNotice ??
              (thread.compactionActive
                ? "Compacting conversation context…"
                : "Holding turn open for background command…")}
          </Text>
        </View>
      ) : null}

      {/* Main Content — Bare Calm Canvas when empty, ScrollView Transcript when active */}
      {isNewBlankChat ? (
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
        <ScrollViewContent
          layout={{
            paddingTop: SPACING.sm,
            paddingBottom: SPACING.lg,
            gap: SPACING.sm,
          }}
        >
          {/* Read-only Subagent Work Shelf */}
          {thread.subagents.length > 0 ? (
            <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed }}>
              <AntigravitySubagentShelf subagents={thread.subagents} />
            </View>
          ) : null}

          {/* Soft Quota Exhaustion Banner */}
          {thread.softQuotaNotice ? (
            <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed }}>
              <AntigravitySoftQuotaBanner
                notice={thread.softQuotaNotice}
                onSwitchModel={() => setActivePopover("model")}
              />
            </View>
          ) : null}

          {/* Transcript Items */}
          {thread.items.map((item) => {
            switch (item.kind) {
              case "user":
                return (
                  <View key={item.id} layout={{ gap: 2 }}>
                    <T3UserPromptRow
                      text={item.text}
                      timestamp={item.timestamp}
                      onReuse={(txt) => {
                        setPrefill({ id: Date.now(), text: txt });
                        if (item.turnIndex !== undefined) {
                          setRollbackTarget({ turnIndex: item.turnIndex, text: txt });
                          flashNotice("Edit-from-here armed · send to rollback");
                        }
                      }}
                    />
                  </View>
                );

              case "thought":
                return (
                  <ThoughtDisclosureRow
                    key={item.id}
                    headline={item.headline}
                    text={item.text}
                  />
                );

              case "assistant":
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => void Keyboard.dismiss({ animated: true })}
                    layout={{ paddingHorizontal: 18, paddingVertical: 6, gap: 8 }}
                  >
                    <RichMarkdownDocument
                      markdown={item.text}
                      fontSize={15}
                      lineHeight={22}
                      selectable={true}
                    />
                    <View
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        {item.streaming ? (
                          <PillBadge label="STREAMING" tone="accent" mono={true} />
                        ) : null}
                      </View>
                      {!item.streaming ? <CopyPill text={item.text} /> : null}
                    </View>
                  </Pressable>
                );

              case "tool_group":
                return (
                  <View key={item.id} layout={{ paddingHorizontal: 14, paddingVertical: 2 }}>
                    <ToolWorkGroupCard
                      summary={item.summary}
                      totalDuration={item.totalDuration}
                      steps={toToolWorkSteps(item.tools)}
                    />
                  </View>
                );

              case "plan":
                return (
                  <View key={item.id} layout={{ paddingHorizontal: 14, paddingVertical: 2 }}>
                    <AntigravityPlanCard steps={item.steps} />
                  </View>
                );

              case "approval":
                return (
                  <View key={item.id} layout={{ paddingHorizontal: 14, paddingVertical: 3 }}>
                    <AntigravityApprovalCard
                      approval={item.approval}
                      busy={busyAction}
                      onResolve={(reqId, opt) => void handleResolveApproval(reqId, opt)}
                    />
                  </View>
                );

              case "question":
                return (
                  <View key={item.id} layout={{ paddingHorizontal: 14, paddingVertical: 3 }}>
                    <AntigravityQuestionCard
                      question={item.question}
                      busy={busyAction}
                      onAnswer={(reqId, ans) => void handleAnswerQuestion(reqId, ans)}
                    />
                  </View>
                );

              case "error":
                return (
                  <View
                    key={item.id}
                    layout={{
                      marginHorizontal: 14,
                      padding: 13,
                      gap: 8,
                      borderWidth: 1,
                    }}
                    style={{
                      background: THEME.dangerBg,
                      borderColor: THEME.dangerBorder,
                      cornerRadius: 16,
                    }}
                  >
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Icon name="exclamationmark.triangle" size={14} color={THEME.danger} />
                      <Text
                        color={THEME.danger}
                        font={PSIONIC_FONTS.sans.semibold}
                        fontSize={13}
                        layout={{ flex: 1 }}
                      >
                        Antigravity Turn Error
                      </Text>
                    </View>
                    <Text
                      color={THEME.inkSecondary}
                      font={PSIONIC_FONTS.sans.regular}
                      fontSize={13}
                      lineHeight={18}
                    >
                      {item.message}
                    </Text>
                    {item.retryable ? (
                      <Button
                        label="Retry Turn"
                        variant="secondary"
                        size="sm"
                        onPress={() => {
                          const lastUser = [...thread.items]
                            .reverse()
                            .find((it) => it.kind === "user");
                          if (lastUser && lastUser.kind === "user") {
                            void handleSend(lastUser.text);
                          }
                        }}
                      />
                    ) : null}
                  </View>
                );
            }
          })}

          {/* Live Activity & Stop Row */}
          {isStreaming ? (
            <View layout={{ paddingHorizontal: SPACING.sm }}>
              <LiveToolActivityRow
                status={thread.currentAction ?? "Antigravity is working…"}
                onStop={() => void handleStop()}
              />
            </View>
          ) : null}
        </ScrollViewContent>
      </ScrollView>
      )}

      {/* Focused Picker Popover triggered ONLY via `+` or `...` */}
      {activePopover ? (
        <View
          layout={{
            marginHorizontal: SCREEN_MARGIN.feed,
            marginBottom: SPACING.xs,
            padding: SPACING.md,
            gap: SPACING.sm,
            borderWidth: 1,
          }}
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
            >
              {activePopover === "menu"
                ? "Options"
                : activePopover === "model"
                  ? "Model"
                  : activePopover === "effort"
                    ? "Thinking Effort"
                    : activePopover === "mode"
                      ? "Execution Mode"
                      : "Slash Commands"}
            </Text>
            <Pressable
              onPress={() => setActivePopover(null)}
              accessibilityTitle="Close picker"
              layout={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}
            >
              <Icon name="xmark" size={14} color={THEME.inkMuted} />
            </Pressable>
          </View>

          {activePopover === "menu" ? (
            <View>
              {[
                {
                  id: "model",
                  label: "Model",
                  value: activeModelMeta?.name ?? formatShortModel(thread.model),
                  onPress: () => setActivePopover("model"),
                },
                ...(supportedEfforts.length > 0
                  ? [
                      {
                        id: "effort",
                        label: "Thinking Effort",
                        value: ANTIGRAVITY_EFFORT_LABELS[thread.effort ?? "medium"],
                        onPress: () => setActivePopover("effort"),
                      },
                    ]
                  : []),
                {
                  id: "mode",
                  label: "Execution Mode",
                  value: ANTIGRAVITY_MODE_META[thread.mode].shortLabel,
                  onPress: () => setActivePopover("mode"),
                },
                {
                  id: "commands",
                  label: "Slash Commands",
                  value: "/",
                  onPress: () => setActivePopover("commands"),
                },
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
                      minHeight: HIT_TARGET,
                      paddingVertical: SPACING.sm,
                    }}
                  >
                    <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                      {row.label}
                    </Text>
                    <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                      {row.value}
                    </Text>
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}

          {activePopover === "model" ? (
            <View>
              {thread.availableModels.map((m, idx) => {
                const selected = m.id === thread.model;
                return (
                  <View key={m.id}>
                    {idx > 0 ? (
                      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                    ) : null}
                    <Pressable
                      onPress={() => void handleSwitchModel(m.id)}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        minHeight: HIT_TARGET,
                        paddingVertical: SPACING.sm,
                      }}
                    >
                      <Text
                        color={selected ? THEME.accent : THEME.inkPrimary}
                        font={selected ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                        fontSize={15}
                      >
                        {m.name}
                      </Text>
                      {selected ? <Icon name="checkmark" size={14} color={THEME.accent} /> : null}
                    </Pressable>
                  </View>
                );
              })}
            </View>
          ) : null}

          {activePopover === "effort" ? (
            <View>
              {supportedEfforts.map((eff, idx) => {
                const selected = eff === thread.effort;
                return (
                  <View key={eff}>
                    {idx > 0 ? (
                      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                    ) : null}
                    <Pressable
                      onPress={() => void handleSwitchEffort(eff)}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        minHeight: HIT_TARGET,
                        paddingVertical: SPACING.sm,
                      }}
                    >
                      <Text
                        color={selected ? THEME.accent : THEME.inkPrimary}
                        font={selected ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                        fontSize={15}
                      >
                        {ANTIGRAVITY_EFFORT_LABELS[eff]}
                      </Text>
                      {selected ? <Icon name="checkmark" size={14} color={THEME.accent} /> : null}
                    </Pressable>
                  </View>
                );
              })}
            </View>
          ) : null}

          {activePopover === "mode" ? (
            <View>
              {(thread.availableModes.length > 0
                ? thread.availableModes
                : ALL_ANTIGRAVITY_MODES
              ).map((m, idx) => {
                const selected = m === thread.mode;
                return (
                  <View key={m}>
                    {idx > 0 ? (
                      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                    ) : null}
                    <Pressable
                      onPress={() => void handleSwitchMode(m)}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: SPACING.sm,
                        minHeight: HIT_TARGET,
                        paddingVertical: SPACING.sm,
                      }}
                    >
                      <View layout={{ flex: 1, gap: 2 }}>
                        <Text
                          color={selected ? THEME.accent : THEME.inkPrimary}
                          font={selected ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                          fontSize={15}
                        >
                          {ANTIGRAVITY_MODE_META[m].label}
                        </Text>
                        <Text
                          color={THEME.inkMuted}
                          font={PSIONIC_FONTS.sans.regular}
                          fontSize={12}
                        >
                          {ANTIGRAVITY_MODE_META[m].description}
                        </Text>
                      </View>
                      {selected ? <Icon name="checkmark" size={14} color={THEME.accent} /> : null}
                    </Pressable>
                  </View>
                );
              })}
            </View>
          ) : null}

          {activePopover === "commands" ? (
            <View>
              {thread.availableCommands.map((cmd, idx) => (
                <View key={cmd.name}>
                  {idx > 0 ? (
                    <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                  ) : null}
                  <Pressable
                    onPress={() => {
                      triggerHaptic("light");
                      setActivePopover(null);
                      if (cmd.name === "compact" || cmd.name === "plan") {
                        void handleSend(`/${cmd.name}`);
                      } else {
                        setPrefill({ id: Date.now(), text: `/${cmd.name} ` });
                      }
                    }}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: SPACING.sm,
                      minHeight: HIT_TARGET,
                      paddingVertical: SPACING.sm,
                    }}
                  >
                    <Text
                      color={THEME.accent}
                      font={PSIONIC_FONTS.mono.medium}
                      fontSize={13}
                    >
                      {`/${cmd.name}${cmd.hint ? ` ${cmd.hint}` : ""}`}
                    </Text>
                    {cmd.description ? (
                      <Text
                        color={THEME.inkMuted}
                        font={PSIONIC_FONTS.sans.regular}
                        fontSize={12}
                        numberOfLines={1}
                        iosRenderer="core-text"
                        layout={{ flex: 1 }}
                      >
                        {cmd.description}
                      </Text>
                    ) : null}
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Edit-from-here Rollback Armed Pill */}
      {rollbackTarget ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            marginHorizontal: SCREEN_MARGIN.feed,
            marginBottom: SPACING.xs,
            paddingHorizontal: SPACING.sm,
            paddingVertical: SPACING.xs,
          }}
          style={{
            background: THEME.surface0,
            cornerRadius: RADIUS.container,
          }}
        >
          <Text
            color={THEME.accent}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {`Edit from turn #${rollbackTarget.turnIndex}`}
          </Text>
          <Pressable
            onPress={() => setRollbackTarget(null)}
            accessibilityTitle="Cancel edit rollback"
          >
            <Icon name="xmark" size={12} color={THEME.accent} />
          </Pressable>
        </View>
      ) : null}

      {/* Single Clean Floating Composer (Zero Permanent Pill Bar) */}
      <View
        layout={{
          paddingHorizontal: SCREEN_MARGIN.feed,
          paddingTop: SPACING.xs,
          paddingBottom: Math.max(SPACING.md, keyboardInset > 0 ? keyboardInset + SPACING.xs : safeArea.bottom + SPACING.xs),
        }}
        style={{ background: THEME.bg }}
      >
        <ComposerInput
          placeholder={
            isStreaming
              ? "Steer Antigravity…"
              : rollbackTarget
                ? "Edit prompt…"
                : "Ask Antigravity"
          }
          streaming={isStreaming}
          onStop={() => void handleStop()}
          onSend={(text) => void handleSend(text)}
          onAttach={() => setActivePopover((p) => (p === "menu" ? null : "menu"))}
          prefill={prefill}
          hideAttach={false}
          hideMic={false}
        />
      </View>
    </View>
  );
}
