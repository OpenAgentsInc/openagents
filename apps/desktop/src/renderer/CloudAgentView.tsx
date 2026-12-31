import * as stylex from "@stylexjs/stylex";
import {
  CLOUD_AGENT_MODELS,
  deleteCloudAgent,
  getCloudAgentDiff,
  getCloudAgentEvents,
  steerCloudAgent,
  stopCloudAgent,
  type TimelineMessage,
} from "@openagentsinc/client-runtime";
import type {
  CloudAgentConfig,
  CloudAgentDetail,
  CloudAgentDiffResponse,
  CloudAgentMessage,
} from "@openagentsinc/app-contracts";
import { NOIR_Z_INDEX, THEME } from "@openagentsinc/design-tokens";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { noirSurfaces } from "./noirThemes.ts";
import { AssistantTimelineRow, UserTimelineRow } from "./TimelineMessages.tsx";

export interface CloudAgentViewProps {
  readonly agentId: string;
  readonly config: CloudAgentConfig;
  readonly collapsedNavControls?: ReactNode;
  readonly onDeleted: (agentId: string) => void;
  readonly onAgentUpdated: (agent: CloudAgentDetail) => void;
  readonly onBack?: () => void;
}

function toTimelineMessage(
  msg: CloudAgentMessage,
  agent: CloudAgentDetail,
  isLast: boolean,
): TimelineMessage {
  const isRunning = agent.status === "running" || agent.status === "creating";
  return {
    id: msg.id,
    role: msg.role === "user" ? "user" : "assistant",
    text: msg.content,
    streaming: Boolean(msg.streaming || (isLast && msg.role !== "user" && isRunning)),
    startedAt: msg.startedAt ?? (Date.parse(msg.createdAt) || Date.now()),
    durationSeconds: msg.durationSeconds,
    thought: msg.thought,
    focus: msg.focus,
    activity: msg.activity ?? (isLast && isRunning ? agent.activeActivity ?? undefined : undefined),
    toolCalls: msg.toolCalls,
    planSteps: msg.planSteps,
    error: msg.error,
    modelLabel: msg.model ?? agent.model,
  };
}

export function CloudAgentView({
  agentId,
  config,
  collapsedNavControls,
  onDeleted,
  onAgentUpdated,
}: CloudAgentViewProps) {
  const [agent, setAgent] = useState<CloudAgentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffData, setDiffData] = useState<CloudAgentDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [stopping, setStopping] = useState(false);

  const endRef = useRef<HTMLDivElement | null>(null);
  const lastSeqRef = useRef(0);

  const poll = useCallback(async () => {
    try {
      const res = await getCloudAgentEvents(config, agentId, lastSeqRef.current);
      lastSeqRef.current = res.lastSeq;
      setAgent(res.agent);
      setSelectedModel((cur) => cur || res.agent.model);
      onAgentUpdated(res.agent);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [agentId, config, onAgentUpdated]);

  useEffect(() => {
    lastSeqRef.current = 0;
    setLoading(true);
    void poll();
  }, [agentId, poll]);

  useEffect(() => {
    const intervalMs =
      agent?.status === "running" || agent?.status === "creating" ? 1200 : 8000;
    const timer = setInterval(() => {
      if (!document.hidden) void poll();
    }, intervalMs);
    const onVisibility = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [agent?.status, poll]);

  const timelineMessages = useMemo<readonly TimelineMessage[]>(() => {
    if (!agent) return [];
    const list = agent.messages.map((m, idx) =>
      toTimelineMessage(m, agent, idx === agent.messages.length - 1),
    );
    const isRunning = agent.status === "running" || agent.status === "creating";
    const last = list[list.length - 1];
    // If sandbox is provisioning / booting before runner posts its first assistantMessage, show a live placeholder row.
    if (isRunning && (!last || last.role === "user")) {
      list.push({
        id: "cloud-pending-assistant",
        role: "assistant",
        text: "",
        streaming: true,
        startedAt: Date.parse(agent.updatedAt) || Date.now(),
        activity: agent.activeActivity || "Starting sandbox…",
        modelLabel: agent.model,
      });
    }
    return list;
  }, [agent]);

  const lastToolCount = timelineMessages[timelineMessages.length - 1]?.toolCalls?.length ?? 0;
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [timelineMessages.length, lastToolCount, agent?.activeActivity]);

  const handleLoadDiff = useCallback(async () => {
    const nextOpen = !diffOpen;
    setDiffOpen(nextOpen);
    if (nextOpen) {
      setDiffLoading(true);
      try {
        const res = await getCloudAgentDiff(config, agentId);
        setDiffData(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setDiffLoading(false);
      }
    }
  }, [agentId, config, diffOpen]);

  const handleSteer = useCallback(
    async (interrupt: boolean) => {
      const trimmed = prompt.trim();
      if (!trimmed || sending) return;
      // Instant 0ms optimistic UX: clear input and append user bubble immediately.
      const prevPrompt = prompt;
      const optimisticId = `opt_usr_${Date.now().toString(36)}`;
      const nowIso = new Date().toISOString();
      setPrompt("");
      setSending(true);
      setError(null);
      setAgent((prev) =>
        prev
          ? {
              ...prev,
              status: "running",
              activeActivity: interrupt ? "Interrupting and steering…" : "Thinking…",
              lastError: null,
              updatedAt: nowIso,
              messages: [
                ...prev.messages,
                { id: optimisticId, role: "user", content: trimmed, createdAt: nowIso },
              ],
            }
          : prev,
      );
      try {
        const updated = await steerCloudAgent(config, agentId, {
          prompt: trimmed,
          interrupt,
          model: selectedModel || undefined,
        });
        setAgent(updated);
        onAgentUpdated(updated);
      } catch (err) {
        // Restore prompt and remove optimistic message if the request failed.
        setPrompt((cur) => (cur ? cur : prevPrompt));
        setAgent((prev) =>
          prev
            ? {
                ...prev,
                messages: prev.messages.filter((m) => m.id !== optimisticId),
              }
            : prev,
        );
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSending(false);
      }
    },
    [agentId, config, onAgentUpdated, prompt, selectedModel, sending],
  );

  const handleStop = useCallback(async () => {
    if (stopping) return;
    setStopping(true);
    try {
      const updated = await stopCloudAgent(config, agentId);
      setAgent(updated);
      onAgentUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStopping(false);
    }
  }, [agentId, config, onAgentUpdated, stopping]);

  const handleDelete = useCallback(async () => {
    try {
      await deleteCloudAgent(config, agentId);
      onDeleted(agentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [agentId, config, onDeleted]);

  const isRunning = agent?.status === "running" || agent?.status === "creating";
  const mainCardSx = stylex.props(noirSurfaces.mainCard);
  const composerFrameSx = stylex.props(noirSurfaces.composerFrame);
  const composerInnerSx = stylex.props(noirSurfaces.composerInner);

  return (
    <>
      {/* Exact same 40px Desktop top header styling */}
      <header className="oa-top-header">
        {collapsedNavControls && (
          <div className="oa-collapsed-controls-slot">
            <div className="oa-traffic-light-spacer" aria-hidden="true" />
            {collapsedNavControls}
          </div>
        )}
        <div className="oa-header-breadcrumb">
          {isRunning && (
            <span className="oa-dot oa-pulse" style={{ background: THEME.accent }} />
          )}
          <span className="oa-header-project">Sandbox</span>
          <span className="oa-header-slash">/</span>
          <span className="oa-header-thread-title">{agent?.name ?? "Cloud Agent"}</span>
        </div>

        <div className="oa-drag-spacer" aria-hidden="true" />

        <div className="oa-header-tools">
          <button
            type="button"
            className={`oa-header-tool-btn ${diffOpen ? "active" : ""}`}
            onClick={() => void handleLoadDiff()}
          >
            Changes
            {agent?.gitSummary && agent.gitSummary.changedFiles > 0 ? (
              <span className="oa-header-dirty-dot" />
            ) : null}
          </button>
          {isRunning ? (
            <button
              type="button"
              className="oa-header-tool-btn"
              style={{ color: THEME.danger }}
              disabled={stopping}
              onClick={() => void handleStop()}
            >
              {stopping ? "Stopping…" : "Stop"}
            </button>
          ) : null}
          <button
            type="button"
            className="oa-header-tool-btn"
            onClick={() => void handleDelete()}
          >
            Delete
          </button>
        </div>
      </header>

      {/* Inset Rounded Cards Stage matching normal Desktop threads */}
      <div className="oa-cards-stage">
        <div
          className={`oa-main-card ${mainCardSx.className ?? ""}`}
          style={mainCardSx.style}
          data-main-content-body="true"
        >
          <section
            className="oa-messages"
            style={{ position: "relative", zIndex: NOIR_Z_INDEX.elevated }}
          >
            {loading && !agent ? (
              <div style={{ color: THEME.inkMuted, fontSize: 13 }}>Loading cloud agent…</div>
            ) : null}
            {error ? <div className="oa-assistant-error-box">{error}</div> : null}
            {agent?.lastError ? (
              <div className="oa-assistant-error-box">{agent.lastError}</div>
            ) : null}

            {timelineMessages.map((msg) =>
              msg.role === "user" ? (
                <UserTimelineRow key={msg.id} message={msg} />
              ) : (
                <AssistantTimelineRow
                  key={msg.id}
                  message={msg}
                  conversationId={agent?.agyConversationId ?? undefined}
                />
              ),
            )}
            <div ref={endRef} />
          </section>

          {/* Coder Noir StyleX Double-Framed Composer */}
          <div
            className="oa-composer-wrap"
            style={{ position: "relative", zIndex: NOIR_Z_INDEX.elevated }}
          >
            <div className={`oa-composer-frame ${composerFrameSx.className ?? ""}`} style={composerFrameSx.style}>
              <div className={`oa-composer ${composerInnerSx.className ?? ""}`} style={composerInnerSx.style}>
                <textarea
                  autoFocus
                  rows={2}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleSteer(false);
                    }
                  }}
                  placeholder={
                    isRunning
                      ? "Steer this running Cloud Agent (Enter to queue)…"
                      : "Send a follow-up task to this Cloud Agent…"
                  }
                />
                <div className="oa-composer-footer">
                  <div className="oa-composer-footer-left">
                    <select
                      value={selectedModel || agent?.model || "gemini-4-neon-medium"}
                      onChange={(e) => setSelectedModel(e.target.value)}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: THEME.inkSecondary,
                        fontSize: 12,
                        cursor: "var(--oa-cursor-control, default)",
                        outline: "none",
                        padding: "4px 6px",
                      }}
                    >
                      {CLOUD_AGENT_MODELS.map((m) => (
                        <option key={m.id} value={m.id} style={{ background: "#111", color: "#fff" }}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="oa-composer-footer-right">
                    {isRunning && prompt.trim() ? (
                      <button
                        type="button"
                        className="oa-header-tool-btn"
                        disabled={sending}
                        onClick={() => void handleSteer(true)}
                        title="Interrupt current turn and apply steer immediately"
                      >
                        Interrupt & Steer
                      </button>
                    ) : null}
                    {isRunning && !prompt.trim() ? (
                      <button
                        type="button"
                        className="oa-composer-send oa-composer-stop"
                        disabled={stopping}
                        onClick={() => void handleStop()}
                        aria-label="Stop"
                        title="Stop turn"
                      >
                        ■
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="oa-composer-send"
                        disabled={sending || !prompt.trim()}
                        onClick={() => void handleSteer(false)}
                        aria-label={isRunning ? "Queue steer" : "Send"}
                        title={isRunning ? "Queue follow-up steer" : "Send message"}
                      >
                        {isRunning ? "+" : "↑"}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* On-demand right diff panel matching ChangesDrawer */}
        {diffOpen ? (
          <aside className="oa-changes-drawer" aria-label="Sandbox git changes">
            <div className="oa-drawer-header">
              <div className="oa-drawer-title-row">
                <span className="oa-drawer-title">Changes</span>
                {diffData?.gitSummary?.branch && (
                  <span className="oa-drawer-sub mono">{diffData.gitSummary.branch}</span>
                )}
              </div>
              <div className="oa-drawer-actions">
                <button
                  type="button"
                  className="oa-drawer-icon-btn"
                  onClick={() => void handleLoadDiff()}
                  title="Close Changes"
                >
                  ✕
                </button>
              </div>
            </div>
            <div
              className="mono"
              style={{
                flex: 1,
                overflowY: "auto",
                padding: 16,
                fontSize: 12,
                whiteSpace: "pre-wrap",
                color: THEME.inkSecondary,
              }}
            >
              {diffLoading
                ? "Fetching git diff…"
                : diffData?.gitSummary?.statusShort || diffData?.fullDiff
                  ? `${diffData?.gitSummary?.statusShort ?? ""}\n\n${diffData?.fullDiff ?? ""}`.trim()
                  : "Working tree clean."}
            </div>
          </aside>
        ) : null}
      </div>
    </>
  );
}
