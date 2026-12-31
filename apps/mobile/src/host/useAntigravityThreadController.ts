import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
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
  updateAntigravitySessionConfig,
  type AntigravityApprovalOption,
  type AntigravityEffortLevel,
  type AntigravityEndpoint,
  type AntigravityExecutionMode,
  type AntigravityThreadState,
  type AntigravityTransportKind,
} from "./antigravityClient.ts";
import type { PairedHostRecord } from "./hostClient.ts";
import { formatShortModel, normalizeHostBaseUrl } from "./shared.ts";
import { triggerHaptic } from "../ui/haptics.ts";

const ACTIVE_POLL_INTERVAL_MS = 650;
const IDLE_POLL_INTERVAL_MS = 3_000;

export type AntigravityThreadPopoverKind =
  | null
  | "menu"
  | "model"
  | "effort"
  | "mode"
  | "commands";

export interface AntigravityThreadControllerInput {
  readonly host: PairedHostRecord | null;
  readonly sessionId: string;
  readonly initialTitle?: string;
  readonly initialCwd?: string;
  readonly initialModel?: string;
  readonly initialMode?: AntigravityExecutionMode;
  readonly directBridgeUrl?: string;
  readonly initialTransport?: AntigravityTransportKind;
  readonly initialPrompt?: string;
}

export function useAntigravityThreadController(input: AntigravityThreadControllerInput) {
  const [endpoint, setEndpoint] = useState<AntigravityEndpoint | null>(() => {
    if (input.directBridgeUrl && input.initialTransport) {
      const url = normalizeHostBaseUrl(input.directBridgeUrl);
      if (url) {
        return {
          baseUrl: url,
          routeKind: classifyAntigravityRouteKind(url),
          transport: input.initialTransport,
          authToken:
            input.initialTransport === "direct-bridge"
              ? undefined
              : input.host?.sessionToken,
          hostName: input.host?.hostName ?? new URL(url).hostname,
          rttMs: 1,
        };
      }
    }
    return null;
  });

  const [activeSessionId, setActiveSessionId] = useState(input.sessionId);
  const [thread, setThread] = useState<AntigravityThreadState>(() =>
    createInitialAntigravityThreadState({
      sessionId: input.sessionId,
      title: input.initialTitle,
      cwd: input.initialCwd,
      model: input.initialModel,
      mode: input.initialMode,
    }),
  );

  const [activePopover, setActivePopover] = useState<AntigravityThreadPopoverKind>(null);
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

  useEffect(() => {
    if (endpoint) return;
    let cancelled = false;
    void discoverAntigravityEndpoint({
      host: input.host,
      directBridgeUrl: input.directBridgeUrl ?? null,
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
  }, [endpoint, input.host, input.directBridgeUrl, flashNotice]);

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

  const handleSend = useCallback(
    async (rawText: string) => {
      if (!endpoint) {
        flashNotice("Not connected to Antigravity host");
        return;
      }
      const text = rawText.trim();
      if (!text) return;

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
    [
      endpoint,
      activeSessionId,
      thread.status,
      thread.cwd,
      thread.model,
      thread.effort,
      thread.mode,
      rollbackTarget,
      flashNotice,
    ],
  );

  useEffect(() => {
    if (
      input.initialPrompt &&
      input.initialPrompt.trim().length > 0 &&
      endpoint &&
      !initialPromptSentRef.current
    ) {
      initialPromptSentRef.current = true;
      void handleSend(input.initialPrompt);
    }
  }, [input.initialPrompt, endpoint, handleSend]);

  const handleStop = useCallback(async () => {
    if (!endpoint) return;
    triggerHaptic("medium");
    const res = await cancelAntigravityTurn(endpoint, activeSessionId);
    if (res.ok) {
      setThread((prev) => reduceAntigravityEvents(prev, [{ type: "cancelled" }]));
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
      const res = await updateAntigravitySessionConfig(endpoint, activeSessionId, { effort });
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
      const res = await updateAntigravitySessionConfig(endpoint, activeSessionId, { mode });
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
      const res = await answerAntigravityQuestion(endpoint, activeSessionId, requestId, answer);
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

  const handleReusePrompt = useCallback(
    (txt: string, turnIndex?: number) => {
      setPrefill({ id: Date.now(), text: txt });
      if (turnIndex !== undefined) {
        setRollbackTarget({ turnIndex, text: txt });
        flashNotice("Edit-from-here armed · send to rollback");
      }
    },
    [flashNotice],
  );

  const handleSelectSlashCommand = useCallback(
    (cmdName: string) => {
      triggerHaptic("light");
      setActivePopover(null);
      if (cmdName === "compact" || cmdName === "plan") {
        void handleSend(`/${cmdName}`);
      } else {
        setPrefill({ id: Date.now(), text: `/${cmdName} ` });
      }
    },
    [handleSend],
  );

  const activeModelMeta = useMemo(
    () => thread.availableModels.find((m) => m.id === thread.model),
    [thread.availableModels, thread.model],
  );
  const supportedEfforts = activeModelMeta?.supportedEfforts ?? [];
  const isStreaming = thread.status === "running";
  const isNewBlankChat = thread.items.length === 0 && !isStreaming;

  return {
    thread,
    activeModelMeta,
    supportedEfforts,
    isStreaming,
    isNewBlankChat,
    activePopover,
    setActivePopover,
    actionNotice,
    busyAction,
    prefill,
    rollbackTarget,
    setRollbackTarget,
    handleSend,
    handleStop,
    handleSwitchModel,
    handleSwitchEffort,
    handleSwitchMode,
    handleResolveApproval,
    handleAnswerQuestion,
    handleReusePrompt,
    handleSelectSlashCommand,
  };
}
