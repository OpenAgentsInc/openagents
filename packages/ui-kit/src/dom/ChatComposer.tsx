import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirElevation,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
  noirZIndex,
} from "@openagentsinc/design-tokens/tokens.stylex";
import {
  type ClipboardEventHandler,
  type DragEventHandler,
  type KeyboardEventHandler,
  type ReactNode,
  type Ref,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  ChatComposerContractProps,
  ComposerSlashCommand,
} from "../contracts/index.ts";
import { canSubmitComposer } from "../models/composerLogic.ts";
import { ComposerContextStrip } from "./ComposerContextStrip.tsx";
import { ComposerModelEffortPicker } from "./ComposerModelEffortPicker.tsx";

export type { ChatComposerContractProps, ComposerSlashCommand };

export interface ChatComposerProps extends ChatComposerContractProps {
  readonly textareaRef?: Ref<HTMLTextAreaElement> | undefined;
  readonly onPaste?: ClipboardEventHandler<HTMLTextAreaElement> | undefined;
  readonly onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement> | undefined;
  readonly onDropFiles?: DragEventHandler<HTMLDivElement> | undefined;
  readonly onDragOverChange?: ((dragOver: boolean) => void) | undefined;
  readonly footerLeftExtra?: ReactNode | undefined;
}

const sx = stylex.create({
  wrap: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    position: "relative",
    zIndex: noirZIndex.elevated,
    minWidth: 0,
  },
  errorBanner: {
    paddingBlock: "6px",
    paddingInline: "10px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.dangerBg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.dangerBorder,
    color: noirColors.danger,
    fontSize: noirType.sm,
  },
  popover: {
    display: "flex",
    flexDirection: "column",
    maxHeight: "220px",
    overflowY: "auto",
    padding: noirSpace.xs,
    borderRadius: noirRadii.md,
    backgroundColor: noirColors.popover,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderStrong,
    boxShadow: noirElevation.shadowMedium,
  },
  popoverItem: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.md,
    width: "100%",
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": noirColors.hover,
    },
    color: noirColors.ink,
    paddingBlock: "6px",
    paddingInline: "9px",
    borderRadius: "7px",
    fontSize: "12.5px",
    textAlign: "left",
    cursor: "pointer",
  },
  popoverItemActive: {
    backgroundColor: noirColors.hover,
  },
  popoverMono: {
    fontFamily: noirType.mono,
    fontWeight: 600,
  },
  popoverDesc: {
    color: noirColors.inkSecondary,
    fontSize: noirType.sm,
  },
  frame: {
    padding: "4px",
    backgroundColor: noirColors.composerFrame,
    borderRadius: noirRadii.composerFrame,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
  },
  inner: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
    paddingTop: noirSpace.md,
    paddingRight: "14px",
    paddingBottom: "10px",
    paddingLeft: "14px",
    backgroundColor: {
      default: noirColors.composerBg,
      ":focus-within": noirColors.composerBgFocus,
    },
    borderRadius: noirRadii.composerInner,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.borderSubtle,
      ":focus-within": noirColors.borderStrong,
    },
    transitionProperty: "border-color, background-color",
    transitionDuration: noirMotion.fast,
  },
  innerDragOver: {
    borderColor: noirColors.accent,
    backgroundColor: noirColors.composerBgFocus,
  },
  textarea: {
    width: "100%",
    backgroundColor: "transparent",
    borderWidth: 0,
    outline: "none",
    resize: "none",
    fontSize: noirType.prose,
    fontFamily: noirType.sans,
    lineHeight: 1.45,
    color: noirColors.ink,
    maxHeight: "180px",
    minHeight: "44px",
    overflowY: "auto",
  },
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    paddingTop: "2px",
  },
  footerGroup: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
    flexWrap: "wrap",
  },
  attachBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "28px",
    height: "28px",
    borderRadius: noirRadii.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      ":hover": noirColors.hover,
    },
    color: {
      default: noirColors.inkSecondary,
      ":hover": noirColors.ink,
    },
    cursor: "pointer",
    transitionProperty: "background-color, color",
    transitionDuration: noirMotion.fast,
  },
  envToggle: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    padding: "2px",
    borderRadius: noirRadii.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: noirColors.card,
  },
  envBtn: {
    paddingBlock: "2px",
    paddingInline: noirSpace.sm,
    borderRadius: noirRadii.xs,
    borderWidth: 0,
    fontSize: noirType.sm,
    fontWeight: 500,
    cursor: "pointer",
    backgroundColor: "transparent",
    color: {
      default: noirColors.inkSecondary,
      ":hover": noirColors.ink,
    },
    transitionProperty: "background-color, color",
    transitionDuration: noirMotion.fast,
  },
  envBtnActive: {
    backgroundColor: noirColors.surfaceActive,
    color: noirColors.ink,
  },
  autopilotLabel: {
    fontSize: noirType.sm,
    fontWeight: 500,
    color: noirColors.inkSecondary,
    paddingInline: noirSpace.xs,
  },
  sendBtn: {
    width: "30px",
    height: "30px",
    borderRadius: noirRadii.pill,
    borderWidth: 0,
    backgroundColor: {
      default: noirColors.accent,
      ":hover": noirColors.accentHover,
      ":active": noirColors.accentActive,
    },
    color: noirColors.onAccent,
    fontSize: noirType.prose,
    fontWeight: 700,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    flexShrink: 0,
    transitionProperty: "opacity, transform, background-color",
    transitionDuration: noirMotion.fast,
  },
  sendBtnDisabled: {
    opacity: 0.3,
    cursor: "not-allowed",
  },
  stopBtn: {
    backgroundColor: {
      default: noirColors.dangerBg,
      ":hover": noirColors.dangerBgHover,
    },
    color: noirColors.danger,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.dangerBorder,
    fontSize: noirType.xs,
  },
});

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") {
    ref(value);
  } else {
    (ref as { current: T | null }).current = value;
  }
}

/**
 * Reusable pure StyleX Coder Noir chat input card (`21px` outer frame + `17px`
 * recessed inner card) supporting auto-growing multiline input, Send/Stop/Queue
 * circular actions, attachments, workspace context chips, `@file` / `/slash`
 * autocomplete popovers, embedded `ComposerModelEffortPicker`, and drag-and-drop.
 */
export function ChatComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  onQueueSubmit,
  placeholder,
  ariaLabel = "Message composer",
  disabled = false,
  autoFocus = false,
  streaming = false,
  autopilotMode = false,
  attachments = [],
  onRemoveAttachment,
  onAttachFiles,
  contextChips = [],
  onRemoveContextChip,
  queuedPrompts = [],
  onEditQueued,
  onRemoveQueued,
  onSendQueuedNow,
  errorBanner,
  slashCommands = [],
  activeSlashIndex = 0,
  onSelectSlashCommand,
  fileMentions = [],
  activeMentionIndex = 0,
  onSelectFileMention,
  modelPickerProps,
  envMode = "local",
  showEnvToggle = false,
  onChangeEnvMode,
  dragOver,
  textareaRef,
  onPaste,
  onKeyDown,
  onDropFiles,
  onDragOverChange,
  footerLeftExtra,
}: ChatComposerProps) {
  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [internalDragOver, setInternalDragOver] = useState(false);

  const isDragOver = dragOver ?? internalDragOver;
  const canSend = canSubmitComposer(value, attachments.length, disabled);
  const effectivePlaceholder =
    placeholder ??
    (streaming
      ? "Queue a follow-up message (Enter to queue)…"
      : autopilotMode
        ? "Message Autopilot…"
        : "Ask anything, @ to mention, / for actions");

  // Auto-grow textarea height smoothly up to 180px.
  useEffect(() => {
    const el = internalTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`;
  }, [value]);

  const handleKeyDown: KeyboardEventHandler<HTMLTextAreaElement> = (e) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (streaming) {
        if (value.trim()) {
          (onQueueSubmit ?? onSubmit)?.();
        }
      } else if (canSend) {
        onSubmit?.();
      }
    }
  };

  return (
    <div {...stylex.props(sx.wrap)}>
      {errorBanner && (
        <div {...stylex.props(sx.errorBanner)} role="alert">
          {errorBanner}
        </div>
      )}

      {queuedPrompts.length > 0 && (
        <ComposerContextStrip
          queuedPrompts={queuedPrompts}
          onEditQueued={onEditQueued}
          onRemoveQueued={onRemoveQueued}
          onSendQueuedNow={onSendQueuedNow}
        />
      )}

      {fileMentions.length > 0 && (
        <div {...stylex.props(sx.popover)} role="listbox" aria-label="Workspace files">
          {fileMentions.map((file, idx) => (
            <button
              key={file}
              type="button"
              role="option"
              aria-selected={idx === activeMentionIndex}
              {...stylex.props(
                sx.popoverItem,
                sx.popoverMono,
                idx === activeMentionIndex && sx.popoverItemActive,
              )}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelectFileMention?.(file);
              }}
            >
              {file}
            </button>
          ))}
        </div>
      )}

      {slashCommands.length > 0 && fileMentions.length === 0 && (
        <div {...stylex.props(sx.popover)} role="listbox" aria-label="Slash commands">
          {slashCommands.map((item, idx) => (
            <button
              key={item.command}
              type="button"
              role="option"
              aria-selected={idx === activeSlashIndex}
              {...stylex.props(
                sx.popoverItem,
                idx === activeSlashIndex && sx.popoverItemActive,
              )}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelectSlashCommand?.(item.command);
              }}
            >
              <span {...stylex.props(sx.popoverMono)}>{item.command}</span>
              <span {...stylex.props(sx.popoverDesc)}>{item.description}</span>
            </button>
          ))}
        </div>
      )}

      <div {...stylex.props(sx.frame)}>
        <div
          {...stylex.props(sx.inner, isDragOver && sx.innerDragOver)}
          data-drag-over={isDragOver ? "true" : undefined}
          onDragOver={(e) => {
            e.preventDefault();
            setInternalDragOver(true);
            onDragOverChange?.(true);
          }}
          onDragLeave={() => {
            setInternalDragOver(false);
            onDragOverChange?.(false);
          }}
          onDrop={(e) => {
            setInternalDragOver(false);
            onDragOverChange?.(false);
            onDropFiles?.(e);
          }}
        >
          {(attachments.length > 0 || contextChips.length > 0) && (
            <ComposerContextStrip
              attachments={attachments}
              contextChips={contextChips}
              onRemoveAttachment={onRemoveAttachment}
              onRemoveContextChip={onRemoveContextChip}
            />
          )}

          <textarea
            ref={(el) => {
              internalTextareaRef.current = el;
              assignRef(textareaRef, el);
            }}
            autoFocus={autoFocus}
            disabled={disabled}
            rows={2}
            value={value}
            aria-label={ariaLabel}
            placeholder={effectivePlaceholder}
            onPaste={onPaste}
            onChange={(e) => onChange?.(e.target.value)}
            onKeyDown={handleKeyDown}
            {...stylex.props(sx.textarea)}
          />

          <div {...stylex.props(sx.footer)}>
            <div {...stylex.props(sx.footerGroup)}>
              {onAttachFiles && (
                <button
                  type="button"
                  disabled={disabled}
                  aria-label="Attach files"
                  title="Attach files or images"
                  {...stylex.props(sx.attachBtn)}
                  onClick={onAttachFiles}
                >
                  <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
                    <path
                      d="M8 3.25v9.5M3.25 8h9.5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              )}

              {autopilotMode ? (
                <span {...stylex.props(sx.autopilotLabel)}>Autopilot</span>
              ) : (
                <>
                  {modelPickerProps && (
                    <ComposerModelEffortPicker {...modelPickerProps} />
                  )}
                  {showEnvToggle && onChangeEnvMode && (
                    <div
                      role="group"
                      aria-label="Run environment"
                      {...stylex.props(sx.envToggle)}
                    >
                      <button
                        type="button"
                        aria-pressed={envMode !== "cloud"}
                        {...stylex.props(sx.envBtn, envMode !== "cloud" && sx.envBtnActive)}
                        onClick={() => onChangeEnvMode("local")}
                      >
                        Local
                      </button>
                      <button
                        type="button"
                        aria-pressed={envMode === "cloud"}
                        {...stylex.props(sx.envBtn, envMode === "cloud" && sx.envBtnActive)}
                        onClick={() => onChangeEnvMode("cloud")}
                      >
                        Cloud
                      </button>
                    </div>
                  )}
                </>
              )}
              {footerLeftExtra}
            </div>

            <div {...stylex.props(sx.footerGroup)}>
              {streaming && value.trim() ? (
                <button
                  type="button"
                  {...stylex.props(sx.sendBtn)}
                  onClick={() => (onQueueSubmit ?? onSubmit)?.()}
                  aria-label="Queue message"
                  title="Queue follow-up message"
                >
                  +
                </button>
              ) : null}
              {streaming ? (
                <button
                  type="button"
                  {...stylex.props(sx.sendBtn, sx.stopBtn)}
                  onClick={() => onStop?.()}
                  aria-label="Stop"
                  title="Stop turn"
                >
                  ■
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  {...stylex.props(sx.sendBtn, !canSend && sx.sendBtnDisabled)}
                  onClick={() => onSubmit?.()}
                  aria-label="Send"
                  title="Send message"
                >
                  ↑
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
