import * as stylex from "@stylexjs/stylex";
import type { TimelineMessage } from "@openagentsinc/client-runtime";
import { noirSurfaces } from "./noirThemes.ts";
import {
  type AgyPlanStep,
  type AgyPlanStepStatus,
  type AgyQuestionAnswer,
  type AgyQuestionRequest,
  type AgyToolCallInfo,
  type AgyToolCallKind,
  getPlatformBridge,
} from "@openagentsinc/app-contracts";
import { type MouseEvent as ReactMouseEvent, useEffect, useState } from "react";
import { type ChatFileLinkTarget, ChatMarkdown } from "./ChatMarkdown.tsx";
import { useSmoothStreamText } from "./smoothStream.ts";

export type { TimelineMessage };

function ToolKindIcon({ kind }: { readonly kind: AgyToolCallKind }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: "0 0 16 16",
    fill: "none",
    style: { flexShrink: 0, opacity: 0.78 },
  };
  if (kind === "execute") {
    return (
      <svg aria-hidden="true" {...common}>
        <path
          d="M2.5 4.5L6 8L2.5 11.5M7.5 11.5H13.5"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === "read") {
    return (
      <svg aria-hidden="true" {...common}>
        <path
          d="M4 2.5h5.5L12.5 5.5V13.5H4V2.5Z"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinejoin="round"
        />
        <path d="M6 8h4M6 10.5h3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "edit") {
    return (
      <svg aria-hidden="true" {...common}>
        <path
          d="M11.2 2.8l2 2-7.4 7.4-2.6.6.6-2.6 7.4-7.4Z"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === "search") {
    return (
      <svg aria-hidden="true" {...common}>
        <circle cx="7" cy="7" r="4.2" stroke="currentColor" strokeWidth="1.35" />
        <path d="M10.3 10.3L13.5 13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "fetch") {
    return (
      <svg aria-hidden="true" {...common}>
        <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.3" />
        <path d="M2.5 8h11M8 2.5c1.8 1.8 1.8 9.2 0 11M8 2.5c-1.8 1.8-1.8 9.2 0 11" stroke="currentColor" strokeWidth="1.15" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" {...common}>
      <path
        d="M9.8 3.2a2.8 2.8 0 0 0-3.4 3.4L3 10l2.8 2.8 3.4-3.4a2.8 2.8 0 0 0 3.4-3.4l-1.6 1.6-1.8-.4-.4-1.8 1.6-1.6Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ThoughtIcon() {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      style={{ flexShrink: 0, opacity: 0.72 }}
    >
      <path
        d="M8 2.2l1.3 3.7 3.7 1.3-3.7 1.3L8 12.2l-1.3-3.7L3 7.2l3.7-1.3L8 2.2Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function formatToolVerb(kind: AgyToolCallKind, status: AgyToolCallInfo["status"]): string {
  const running = status === "pending" || status === "in_progress";
  const failed = status === "failed";
  if (failed) {
    if (kind === "execute") return "Command failed";
    if (kind === "read") return "Failed reading";
    if (kind === "edit") return "Failed editing";
    return "Failed";
  }
  if (kind === "execute") return running ? "Running" : "Ran";
  if (kind === "read") return running ? "Reading" : "Read";
  if (kind === "edit") return running ? "Editing" : "Edited";
  if (kind === "search") return running ? "Searching" : "Searched";
  if (kind === "fetch") return running ? "Fetching" : "Fetched";
  if (kind === "delete") return running ? "Deleting" : "Deleted";
  return running ? "Running" : "Used";
}

/**
 * `ShellCommandBlock` for shell tool calls and generic detail viewer for file/MCP tools.
 */
function ShellCommandBlock({
  command,
  output,
  exitCode,
}: {
  readonly command?: string;
  readonly output?: string;
  readonly exitCode?: number;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="oa-shell-block">
      {command && (
        <div className="oa-shell-block-cmd mono">
          <span className="oa-shell-dollar">$</span>
          <span className="oa-shell-cmd-text">{command}</span>
          {exitCode !== undefined && exitCode !== 0 && (
            <span className="oa-shell-exit-err">exit {exitCode}</span>
          )}
          <button
            type="button"
            className="oa-code-copy-btn"
            onClick={() => {
              getPlatformBridge()?.copyToClipboard(command);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      )}
      {output && (
        <pre className="oa-shell-block-out mono">{output}</pre>
      )}
    </div>
  );
}

/**
 * Single `WorkLogRow` for one ACP tool call.
 */
function WorkToolCallRow({ tool }: { readonly tool: AgyToolCallInfo }) {
  const [expanded, setExpanded] = useState(false);
  const hasDetail = Boolean(tool.command || tool.inputPreview || tool.outputPreview);
  const verb = formatToolVerb(tool.kind, tool.status);
  const subject = tool.command || tool.target || tool.title;
  const isRunning = tool.status === "pending" || tool.status === "in_progress";
  const isFailed = tool.status === "failed";

  return (
    <div className="oa-work-row">
      <button
        type="button"
        className={`oa-work-row-line ${hasDetail ? "clickable" : ""}`}
        onClick={() => {
          if (hasDetail) setExpanded((v) => !v);
        }}
        aria-expanded={hasDetail ? expanded : undefined}
      >
        <span className={`oa-work-row-icon ${isFailed ? "failed" : ""}`}>
          {isRunning ? <span className="oa-spinner" /> : <ToolKindIcon kind={tool.kind} />}
        </span>
        <span className="oa-work-row-label">
          <span className={`oa-work-verb ${isFailed ? "failed" : ""}`}>{verb}</span>{" "}
          <span className="oa-work-subject mono">{subject}</span>
        </span>
        <span className="oa-work-row-trailing">
          {tool.status === "completed" && <span className="oa-work-status-ok">✓</span>}
          {isFailed && <span className="oa-work-status-err">✕</span>}
          {hasDetail && <span className="oa-work-chevron">{expanded ? "▾" : "▸"}</span>}
        </span>
      </button>

      {expanded && hasDetail && (
        <div className="oa-work-row-details">
          {tool.command ? (
            <ShellCommandBlock
              command={tool.command}
              output={tool.outputPreview}
              exitCode={tool.exitCode}
            />
          ) : (
            <div className="oa-shell-block">
              {tool.inputPreview && (
                <pre className="oa-shell-block-in mono">{tool.inputPreview}</pre>
              )}
              {tool.outputPreview && (
                <pre className="oa-shell-block-out mono">{tool.outputPreview}</pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function formatElapsedSeconds(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${rem}s`;
}

function PlanStepGlyph({
  status,
  streaming,
}: {
  readonly status: AgyPlanStepStatus;
  readonly streaming: boolean;
}) {
  if (status === "in_progress") {
    return (
      <span
        className={`oa-plan-dots ${streaming ? "active" : ""}`}
        aria-label="In progress"
      >
        <span className="oa-plan-dot oa-plan-dot-1" />
        <span className="oa-plan-dot oa-plan-dot-2" />
        <span className="oa-plan-dot oa-plan-dot-3" />
        <span className="oa-plan-dot oa-plan-dot-4" />
      </span>
    );
  }
  if (status === "completed") {
    return (
      <svg
        aria-label="Completed"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        className="oa-plan-icon oa-plan-icon-done"
      >
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.35" opacity="0.55" />
        <path
          d="M5.2 8.2L7.1 10.1L10.9 6.2"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === "failed") {
    return (
      <svg
        aria-label="Failed"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        className="oa-plan-icon oa-plan-icon-failed"
      >
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.35" opacity="0.7" />
        <path
          d="M5.8 5.8L10.2 10.2M10.2 5.8L5.8 10.2"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (status === "skipped") {
    return (
      <svg
        aria-label="Skipped"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        className="oa-plan-icon oa-plan-icon-skipped"
      >
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.35" opacity="0.45" />
        <path d="M5.5 8H10.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg
      aria-label="Pending"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      className="oa-plan-icon oa-plan-icon-pending"
    >
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/**
 * Live Antigravity / ACP step checklist card (`update_steps` / `sessionUpdate: "plan"`)
 * with animated 2x2 dot progress indicators for active steps.
 */
function PlanStepsCard({
  steps,
  streaming,
}: {
  readonly steps: readonly AgyPlanStep[];
  readonly streaming: boolean;
}) {
  if (steps.length === 0) return null;
  return (
    <div className="oa-plan-card" role="list" aria-label="Task progress">
      {steps.map((step, idx) => (
        <div
          key={`${idx}-${step.title}`}
          role="listitem"
          className={`oa-plan-row oa-plan-row-${step.status}`}
        >
          <span className="oa-plan-glyph-wrap">
            <PlanStepGlyph status={step.status} streaming={streaming} />
          </span>
          <span className="oa-plan-title">{step.title}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Collapsible `WorkGroupSection` displaying reasoning + tool calls
 * cleanly above the assistant's markdown response.
 */
function WorkLogGroup({
  streaming,
  startedAt,
  focus,
  activity,
  thought,
  toolCalls,
  durationSeconds,
  hasPlanSteps,
  onOpenFileLink,
}: {
  readonly streaming: boolean;
  readonly startedAt?: number;
  readonly focus?: string;
  readonly activity?: string;
  readonly thought?: string;
  readonly toolCalls: readonly AgyToolCallInfo[];
  readonly durationSeconds?: number;
  readonly hasPlanSteps: boolean;
  readonly onOpenFileLink?: (target: ChatFileLinkTarget) => void;
}) {
  const [groupOpen, setGroupOpen] = useState(false);
  const [thoughtOpen, setThoughtOpen] = useState(false);
  const [elapsedSec, setElapsedSec] = useState<number>(() =>
    startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0,
  );

  const smoothThought = useSmoothStreamText(thought ?? "", streaming && thoughtOpen);

  const hasTools = toolCalls.length > 0;
  const hasThought = Boolean(thought && thought.trim().length > 0);

  // Tick live elapsed timer while streaming so the status row shows e.g. `1m 12s`.
  useEffect(() => {
    if (!streaming) return;
    const anchor = startedAt ?? Date.now();
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - anchor) / 1000)));
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [streaming, startedAt]);

  // Auto-expand the work list only when tool calls are actively streaming and no checklist card is already showing progress.
  useEffect(() => {
    if (streaming && hasTools && !hasPlanSteps) setGroupOpen(true);
  }, [streaming, hasTools, hasPlanSteps]);

  if (!streaming && !hasTools && !hasThought) return null;

  const runningTool = toolCalls.find(
    (t) => t.status === "in_progress" || t.status === "pending",
  );

  // Thought-only turn (no tool calls): render a single clean expandable row, never "Thinking... Thought" + "✦ Thought".
  if (!hasTools) {
    const label = streaming
      ? focus || activity || "Thinking…"
      : durationSeconds !== undefined
        ? `Thought for ${durationSeconds.toFixed(1)}s`
        : "Thought";

    return (
      <div className="oa-work-group">
        <button
          type="button"
          className="oa-work-group-toggle"
          onClick={() => hasThought && setThoughtOpen((v) => !v)}
          aria-expanded={hasThought ? thoughtOpen : undefined}
          style={{ cursor: hasThought ? "pointer" : "default" }}
        >
          <span className="oa-work-row-icon">
            {streaming ? (
              <span className="oa-spinner" />
            ) : (
              <span className="oa-work-chevron">{thoughtOpen ? "▾" : "▸"}</span>
            )}
          </span>
          <span className={`oa-work-group-title ${streaming ? "shimmer" : ""}`}>
            {label}
          </span>
          {streaming && elapsedSec > 0 && (
            <span className="oa-work-group-elapsed mono">
              {formatElapsedSeconds(elapsedSec)}
            </span>
          )}
        </button>

        {thoughtOpen && smoothThought.text.trim().length > 0 && (
          <div className="oa-work-row-details" style={{ marginLeft: 18 }}>
            <div className="oa-thought-trace">
              <ChatMarkdown
                text={smoothThought.text}
                streaming={smoothThought.isRevealing}
                onOpenFileLink={onOpenFileLink}
              />
            </div>
          </div>
        )}
      </div>
    );
  }

  const toolCountLabel = `${toolCalls.length} ${toolCalls.length === 1 ? "tool call" : "tool calls"}`;

  const headerLabel = streaming
    ? focus ||
      (runningTool
        ? `${formatToolVerb(runningTool.kind, runningTool.status)} ${runningTool.target || runningTool.command || runningTool.title}`
        : activity || "Working…")
    : durationSeconds !== undefined
      ? `Worked for ${durationSeconds.toFixed(1)}s`
      : "Work log";

  return (
    <div className="oa-work-group">
      <button
        type="button"
        className="oa-work-group-toggle"
        onClick={() => setGroupOpen((v) => !v)}
        aria-expanded={groupOpen}
      >
        <span className="oa-work-row-icon">
          {streaming ? (
            <span className="oa-spinner" />
          ) : (
            <span className="oa-work-chevron">{groupOpen ? "▾" : "▸"}</span>
          )}
        </span>
        <span className={`oa-work-group-title ${streaming ? "shimmer" : ""}`}>
          {headerLabel}
        </span>
        {streaming && elapsedSec > 0 ? (
          <span className="oa-work-group-elapsed mono">
            {formatElapsedSeconds(elapsedSec)}
          </span>
        ) : (
          <span className="oa-work-group-summary">{toolCountLabel}</span>
        )}
        {streaming && (
          <span className="oa-work-chevron" style={{ marginLeft: 2 }}>
            {groupOpen ? "▾" : "▸"}
          </span>
        )}
      </button>

      {groupOpen && (
        <div className="oa-work-list">
          {hasThought && (
            <div className="oa-work-row">
              <button
                type="button"
                className="oa-work-row-line clickable"
                onClick={() => setThoughtOpen((v) => !v)}
                aria-expanded={thoughtOpen}
              >
                <span className="oa-work-row-icon">
                  <ThoughtIcon />
                </span>
                <span className="oa-work-row-label">
                  <span className="oa-work-verb">Thought</span>
                </span>
                <span className="oa-work-row-trailing">
                  <span className="oa-work-chevron">{thoughtOpen ? "▾" : "▸"}</span>
                </span>
              </button>
              {thoughtOpen && smoothThought.text.trim().length > 0 && (
                <div className="oa-work-row-details">
                  <div className="oa-thought-trace">
                    <ChatMarkdown
                      text={smoothThought.text}
                      streaming={smoothThought.isRevealing}
                      onOpenFileLink={onOpenFileLink}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {toolCalls.map((tool) => (
            <WorkToolCallRow key={tool.id} tool={tool} />
          ))}
        </div>
      )}
    </div>
  );
}

function AskQuestionCard({
  question,
  onSubmit,
}: {
  readonly question: AgyQuestionRequest;
  readonly onSubmit: (answer: AgyQuestionAnswer) => void;
}) {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [otherText, setOtherText] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const toggleOption = (qId: string, optId: string, multi: boolean) => {
    setSelected((prev) => {
      const cur = prev[qId] ?? [];
      if (!multi) return { ...prev, [qId]: [optId] };
      return {
        ...prev,
        [qId]: cur.includes(optId) ? cur.filter((x) => x !== optId) : [...cur, optId],
      };
    });
  };

  return (
    <div className="oa-question-card" role="region" aria-label="Agent question">
      {question.title && <div className="oa-question-title">{question.title}</div>}
      {question.questions.map((q) => {
        const chosen = selected[q.id] ?? [];
        return (
          <div key={q.id} className="oa-question-item">
            <div className="oa-question-prompt">{q.prompt}</div>
            {q.options.length > 0 && (
              <div className="oa-question-options">
                {q.options.map((opt) => {
                  const isPicked = chosen.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`oa-question-opt ${isPicked ? "selected" : ""}`}
                      onClick={() => toggleOption(q.id, opt.id, Boolean(q.multiSelect))}
                    >
                      <span className="oa-question-opt-label">{opt.label}</span>
                      {opt.description && (
                        <span className="oa-question-opt-desc">{opt.description}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {q.allowOther && (
              <input
                type="text"
                className="oa-changes-commit-input"
                placeholder={q.options.length > 0 ? "Other (optional)…" : "Type your answer…"}
                value={otherText[q.id] ?? ""}
                onChange={(e) =>
                  setOtherText((prev) => ({ ...prev, [q.id]: e.target.value }))
                }
              />
            )}
          </div>
        );
      })}
      <div className="oa-question-actions">
        <button
          type="button"
          className="oa-cta-secondary"
          disabled={submitting}
          onClick={() => {
            setSubmitting(true);
            onSubmit({ requestId: question.requestId, answers: {}, cancelled: true });
          }}
        >
          Skip
        </button>
        <button
          type="button"
          className="oa-cta-primary"
          disabled={submitting}
          onClick={() => {
            setSubmitting(true);
            onSubmit({
              requestId: question.requestId,
              answers: selected,
              otherText,
            });
          }}
        >
          Continue
        </button>
      </div>
    </div>
  );
}

/**
 * Right-aligned user message bubble with hover copy action and attachment chips.
 */
export function UserTimelineRow({
  message,
  highlighted,
  onDelete,
  onContextMenu,
}: {
  readonly message: TimelineMessage;
  readonly highlighted?: boolean;
  readonly onDelete?: () => void;
  readonly onContextMenu?: (e: ReactMouseEvent<HTMLDivElement>) => void;
}) {
  const [copied, setCopied] = useState(false);
  const bubbleSx = stylex.props(noirSurfaces.userBubble);
  return (
    <div
      id={`msg-${message.id}`}
      className={`oa-timeline-user-wrap ${highlighted ? "oa-msg-find-active" : ""}`}
      onContextMenu={onContextMenu}
    >
      <div className={`oa-timeline-user-bubble ${bubbleSx.className ?? ""}`} style={bubbleSx.style}>
        {message.attachments && message.attachments.length > 0 && (
          <div className="oa-msg-attachments">
            {message.attachments.map((att) =>
              att.kind === "image" && att.dataUrl ? (
                <img
                  key={att.id}
                  src={att.dataUrl}
                  alt={att.name}
                  className="oa-msg-attach-thumb"
                />
              ) : (
                <span key={att.id} className="oa-msg-attach-chip mono">
                  {att.name}
                </span>
              ),
            )}
          </div>
        )}
        {message.text}
      </div>
      <div className="oa-timeline-user-actions">
        <button
          type="button"
          className="oa-msg-action-btn"
          onClick={() => {
            getPlatformBridge()?.copyToClipboard(message.text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
        {onDelete && (
          <button
            type="button"
            className="oa-msg-action-btn"
            onClick={onDelete}
            title="Delete message from history"
          >
            Delete
          </button>
        )}
      </div>
    </div>
  );
}

function InterleavedProseBlock({
  text,
  streaming,
  onStreamReveal,
  onOpenFileLink,
}: {
  readonly text: string;
  readonly streaming: boolean;
  readonly onStreamReveal?: () => void;
  readonly onOpenFileLink?: (target: ChatFileLinkTarget) => void;
}) {
  const smooth = useSmoothStreamText(text, streaming, onStreamReveal);
  if (smooth.text.trim().length === 0) return null;
  return (
    <div className="oa-assistant-prose">
      <ChatMarkdown
        text={smooth.text}
        streaming={smooth.isRevealing}
        onOpenFileLink={onOpenFileLink}
      />
    </div>
  );
}

/**
 * Borderless editorial assistant timeline row with inline PlanStepsCard,
 * chronologically interleaved WorkLogGroups & rich Markdown prose, AskQuestionCard,
 * and subtle completion metadata footer.
 */
export function AssistantTimelineRow({
  message,
  conversationId,
  highlighted,
  onAnswerQuestion,
  onRetry,
  onResumeInterrupted,
  onStreamReveal,
  onOpenFileLink,
  onDelete,
  onContextMenu,
}: {
  readonly message: TimelineMessage;
  readonly conversationId?: string;
  readonly highlighted?: boolean;
  readonly onAnswerQuestion?: (answer: AgyQuestionAnswer) => void;
  readonly onRetry?: () => void;
  readonly onResumeInterrupted?: () => void;
  readonly onStreamReveal?: () => void;
  readonly onOpenFileLink?: (target: ChatFileLinkTarget) => void;
  readonly onDelete?: () => void;
  readonly onContextMenu?: (e: ReactMouseEvent<HTMLDivElement>) => void;
}) {
  const [copied, setCopied] = useState(false);
  const toolCalls = message.toolCalls ?? [];
  const planSteps = message.planSteps ?? [];
  const parts = message.parts ?? [];
  const hasInterleavedParts = parts.length > 0;
  const legacyErrorMatch =
    message.error && !message.errorMessage
      ? /\n\n\[error\]\s*(.+)$/s.exec(message.text)
      : null;
  const legacyBodyText = legacyErrorMatch
    ? message.text.slice(0, legacyErrorMatch.index)
    : message.error && !message.errorMessage
      ? ""
      : message.text;
  const errorBannerText = message.error
    ? message.errorMessage ||
      legacyErrorMatch?.[1]?.trim() ||
      (!hasInterleavedParts ? message.text : "Turn failed")
    : undefined;
  const smoothProse = useSmoothStreamText(
    hasInterleavedParts ? "" : legacyBodyText,
    !hasInterleavedParts && Boolean(message.streaming) && !message.error,
    onStreamReveal,
  );
  const hasProse = hasInterleavedParts
    ? parts.some((p) => p.kind === "text" && p.text.trim().length > 0) ||
      legacyBodyText.trim().length > 0
    : smoothProse.text.trim().length > 0;

  return (
    <div
      id={`msg-${message.id}`}
      className={`oa-timeline-assistant ${highlighted ? "oa-msg-find-active" : ""}`}
      onContextMenu={onContextMenu}
    >
      {planSteps.length > 0 && (
        <PlanStepsCard steps={planSteps} streaming={Boolean(message.streaming)} />
      )}

      {hasInterleavedParts ? (
        parts.map((part, idx) => {
          const isLastPart = idx === parts.length - 1;
          if (part.kind === "work") {
            const isPartActive = Boolean(message.streaming) && isLastPart;
            const partDuration =
              part.startedAt && part.completedAt && part.completedAt >= part.startedAt
                ? (part.completedAt - part.startedAt) / 1000
                : undefined;
            return (
              <WorkLogGroup
                key={part.id}
                streaming={isPartActive}
                startedAt={part.startedAt ?? message.startedAt}
                focus={isPartActive ? message.focus : undefined}
                activity={isPartActive ? message.activity : undefined}
                thought={part.thought}
                toolCalls={part.toolCalls}
                durationSeconds={isPartActive ? undefined : partDuration}
                hasPlanSteps={planSteps.length > 0}
                onOpenFileLink={onOpenFileLink}
              />
            );
          }
          return (
            <InterleavedProseBlock
              key={part.id}
              text={part.text}
              streaming={Boolean(message.streaming) && isLastPart}
              onStreamReveal={onStreamReveal}
              onOpenFileLink={onOpenFileLink}
            />
          );
        })
      ) : (
        <>
          <WorkLogGroup
            streaming={Boolean(message.streaming)}
            startedAt={message.startedAt}
            focus={message.focus}
            activity={message.activity}
            thought={message.thought}
            toolCalls={toolCalls}
            durationSeconds={message.durationSeconds}
            hasPlanSteps={planSteps.length > 0}
            onOpenFileLink={onOpenFileLink}
          />

          {hasProse && (
            <div className="oa-assistant-prose">
              <ChatMarkdown
                text={smoothProse.text}
                streaming={smoothProse.isRevealing}
                onOpenFileLink={onOpenFileLink}
              />
            </div>
          )}
        </>
      )}

      {errorBannerText && (
        <div className="oa-assistant-error-box" role="alert">
          {errorBannerText}
        </div>
      )}

      {message.pendingQuestion && onAnswerQuestion && (
        <AskQuestionCard question={message.pendingQuestion} onSubmit={onAnswerQuestion} />
      )}

      {!message.streaming && message.interrupted && (
        <div className="oa-interrupted-banner" role="status">
          <div className="oa-interrupted-text">
            <span className="oa-interrupted-dot" aria-hidden="true" />
            <div style={{ minWidth: 0 }}>
              <div className="oa-interrupted-title">
                {message.interruptedReason || "Turn interrupted when OpenAgents restarted"}
              </div>
              {message.interruptedLastStep && (
                <div className="oa-interrupted-step mono">
                  Stopped during: {message.interruptedLastStep}
                </div>
              )}
            </div>
          </div>
          {onResumeInterrupted && (
            <button
              type="button"
              className="oa-interrupted-resume-btn"
              onClick={onResumeInterrupted}
            >
              Resume
            </button>
          )}
        </div>
      )}

      {!message.streaming && (hasProse || Boolean(errorBannerText)) && (
        <div className="oa-assistant-meta">
          {message.error && onRetry && (
            <button
              type="button"
              className="oa-msg-action-btn"
              onClick={onRetry}
            >
              Retry
            </button>
          )}
          <button
            type="button"
            className="oa-msg-action-btn"
            onClick={() => {
              getPlatformBridge()?.copyToClipboard(message.text);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
          {onDelete && (
            <button
              type="button"
              className="oa-msg-action-btn"
              onClick={onDelete}
              title="Delete message from history"
            >
              Delete
            </button>
          )}
          {message.durationSeconds !== undefined && (
            <span className="mono">{message.durationSeconds.toFixed(1)}s</span>
          )}
          {message.modelLabel && <span>{message.modelLabel}</span>}
          {conversationId && (
            <span className="mono" style={{ opacity: 0.55 }}>
              {conversationId.slice(0, 8)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
