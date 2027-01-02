import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirCursor,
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
import {
  canSubmitComposer,
  resolveComposerEnterAction,
} from "../models/composerLogic.ts";
import { Button, IconButton } from "./Button.tsx";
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

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";
const NARROW_CONTAINER = "@container (max-width: 768px)";
const NARROW_VIEWPORT = "@media (max-width: 768px)";

const sx = stylex.create({
  host: {
    width: "100%",
    containerType: "inline-size",
    minWidth: 0,
  },
  wrap: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    position: "relative",
    zIndex: noirZIndex.elevated,
    width: "100%",
    maxWidth: "80ch",
    marginInline: "auto",
    paddingInline: noirSpace.lg,
    boxSizing: "border-box",
    minWidth: 0,
  },
  errorBanner: {
    paddingBlock: "6px",
    paddingInline: "10px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.dangerBg,
    borderWidth: noirBorder.thinPixel,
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
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.popover,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderAlphaThin,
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
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: noirColors.ink,
    paddingBlock: "6px",
    paddingInline: "9px",
    borderRadius: "7px",
    fontSize: "12.5px",
    textAlign: "left",
    cursor: noirCursor.control,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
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
    marginInline: {
      default: "-8px",
      [NARROW_CONTAINER]: "0px",
      [NARROW_VIEWPORT]: "0px",
    },
    backgroundColor: noirColors.composerFrame,
    borderRadius: noirRadii.composerFrame,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderFaintThin,
  },
  inner: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
    paddingTop: noirSpace.md,
    paddingRight: noirSpace.md,
    paddingBottom: "10px",
    paddingLeft: noirSpace.md,
    backgroundColor: {
      default: noirColors.composerBg,
      ":focus-within": noirColors.composerBgFocus,
    },
    borderRadius: noirRadii.composerInner,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: {
      default: noirBorder.borderFaintThin,
      ":focus-within": noirBorder.borderStrongThin,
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
    fontFeatureSettings: '"calt" 0',
    lineHeight: 1.45,
    scrollPaddingBlock: "0.5lh",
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
  envToggle: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    padding: "2px",
    borderRadius: noirRadii.sm,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderThin,
    backgroundColor: noirColors.card,
  },
  autopilotLabel: {
    fontSize: noirType.sm,
    fontWeight: 500,
    color: noirColors.inkSecondary,
    paddingInline: noirSpace.xs,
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
      ? queuedPrompts.length > 0
        ? "Queue another message, or press Enter to steer…"
        : "Queue a follow-up message (Enter to queue)…"
      : autopilotMode
        ? "Message Autopilot…"
        : "Ask anything, @ to mention, / for actions");

  // Enable native CSS `field-sizing: content` auto-grow where supported.
  useEffect(() => {
    const el = internalTextareaRef.current;
    if (!el) return;
    el.style.setProperty("field-sizing", "content");
  }, []);

  // Fallback auto-grow up to 180px on engines without CSS `field-sizing: content`.
  useEffect(() => {
    const el = internalTextareaRef.current;
    if (!el) return;
    if (
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("field-sizing", "content")
    ) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`;
  }, [value]);

  const handleKeyDown: KeyboardEventHandler<HTMLTextAreaElement> = (e) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const action = resolveComposerEnterAction({
        streaming,
        value,
        attachmentCount: attachments.length,
        queuedCount: queuedPrompts.length,
        canSteerQueued: Boolean(onSendQueuedNow),
        disabled,
      });
      if (action === "queue") {
        (onQueueSubmit ?? onSubmit)?.();
      } else if (action === "submit") {
        onSubmit?.();
      } else if (action === "steer-first-queued" && queuedPrompts[0]) {
        onSendQueuedNow?.(queuedPrompts[0]);
      }
    }
  };

  return (
    <div {...stylex.props(sx.host)}>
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
              data-list-row="true"
              data-focused={idx === activeMentionIndex ? "true" : undefined}
              data-active={idx === activeMentionIndex ? "true" : undefined}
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
              data-list-row="true"
              data-focused={idx === activeSlashIndex ? "true" : undefined}
              data-active={idx === activeSlashIndex ? "true" : undefined}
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
            data-field-sizing="content"
            onPaste={onPaste}
            onChange={(e) => onChange?.(e.target.value)}
            onKeyDown={handleKeyDown}
            {...stylex.props(sx.textarea)}
          />

          <div {...stylex.props(sx.footer)}>
            <div {...stylex.props(sx.footerGroup)}>
              {onAttachFiles && (
                <IconButton
                  kind="borderless"
                  size="medium"
                  disabled={disabled}
                  ariaLabel="Attach files"
                  title="Attach files or images"
                  onClick={onAttachFiles}
                  icon={
                    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
                      <path
                        d="M8 3.25v9.5M3.25 8h9.5"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                      />
                    </svg>
                  }
                />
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
                      <Button
                        kind="tab"
                        size="small"
                        active={envMode !== "cloud"}
                        ariaPressed={envMode !== "cloud"}
                        onClick={() => onChangeEnvMode("local")}
                      >
                        Local
                      </Button>
                      <Button
                        kind="tab"
                        size="small"
                        active={envMode === "cloud"}
                        ariaPressed={envMode === "cloud"}
                        onClick={() => onChangeEnvMode("cloud")}
                      >
                        Cloud
                      </Button>
                    </div>
                  )}
                </>
              )}
              {footerLeftExtra}
            </div>

            <div {...stylex.props(sx.footerGroup)}>
              {streaming && value.trim() ? (
                <Button
                  kind="circle"
                  size="normal"
                  active
                  onClick={() => (onQueueSubmit ?? onSubmit)?.()}
                  ariaLabel="Queue message"
                  title="Queue follow-up message"
                >
                  +
                </Button>
              ) : null}
              {streaming ? (
                <Button
                  kind="danger"
                  size="medium"
                  onClick={() => onStop?.()}
                  ariaLabel="Stop"
                  title="Stop turn"
                >
                  ■
                </Button>
              ) : (
                <Button
                  kind="circle"
                  size="normal"
                  active={canSend}
                  disabled={!canSend}
                  onClick={() => onSubmit?.()}
                  ariaLabel="Send"
                  title="Send message"
                >
                  ↑
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}
