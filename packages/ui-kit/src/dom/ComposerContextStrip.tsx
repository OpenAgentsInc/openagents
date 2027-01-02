import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirCursor,
  noirElevation,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
  noirZIndex,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import type {
  ComposerContextChip,
  ComposerContextStripProps,
  HeaderProjectPickerProps,
  HeaderWorkspaceControlsProps,
  ProjectEntry,
  QueuedPromptEntry,
} from "../contracts/index.ts";
import {
  canCreateBranchCandidate,
  filterBranchNames,
  shortenDisplayPath,
} from "../models/composerLogic.ts";

export type {
  ComposerContextChip,
  ComposerContextStripProps,
  HeaderProjectPickerProps,
  HeaderWorkspaceControlsProps,
  ProjectEntry,
  QueuedPromptEntry,
};

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  stripRoot: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
  },
  queuedList: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.xs,
  },
  queuedRow: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.sm,
    paddingBlock: "6px",
    paddingInline: "10px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.surfaceTint,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.cardEdgeStrong,
    fontSize: "12.5px",
    color: noirColors.ink,
  },
  queuedTag: {
    fontSize: "10.5px",
    fontWeight: 600,
    letterSpacing: "0.03em",
    textTransform: "uppercase",
    color: noirColors.ink,
    flexShrink: 0,
  },
  queuedText: {
    flex: 1,
    minWidth: 0,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    color: noirColors.ink,
  },
  queuedActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: noirSpace.xs,
    flexShrink: 0,
  },
  queuedActionBtn: {
    borderWidth: 0,
    borderRadius: noirRadii.xs,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: "11.5px",
    fontWeight: 500,
    paddingBlock: "2px",
    paddingInline: "6px",
    cursor: noirCursor.control,
    transitionProperty: "background-color, color, border-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  queuedSteerBtn: {
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.cardEdgeStrong,
      },
    },
    backgroundColor: {
      default: "rgba(237, 237, 237, 0.06)",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": "rgba(237, 237, 237, 0.14)",
      },
    },
    color: noirColors.ink,
    fontWeight: 550,
    paddingBlock: "2px",
    paddingInline: "8px",
  },
  chipRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "6px",
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    paddingBlock: "3px",
    paddingInline: "8px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.surfaceTintSoft,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    fontSize: "11.5px",
    color: noirColors.ink,
    maxWidth: "100%",
  },
  contextChip: {
    backgroundColor: noirColors.card,
    borderColor: noirColors.borderSubtle,
  },
  chipLabel: {
    fontFamily: noirType.mono,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    maxWidth: "220px",
  },
  chipDetail: {
    color: noirColors.inkSecondary,
    fontSize: noirType.xs,
    whiteSpace: "nowrap",
  },
  imageChip: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "48px",
    height: "48px",
    padding: 0,
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.surfaceTintSoft,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    overflow: "hidden",
    flexShrink: 0,
  },
  imageThumb: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    display: "block",
  },
  imageRemoveBtn: {
    position: "absolute",
    top: "3px",
    right: "3px",
    width: "18px",
    height: "18px",
    padding: 0,
    borderWidth: 0,
    borderRadius: noirRadii.pill,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: {
      default: noirColors.backdrop,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.backdropStrong,
      },
    },
    color: noirColors.ink,
    cursor: noirCursor.control,
    fontSize: "12px",
    lineHeight: 1,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  removeBtn: {
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    cursor: noirCursor.control,
    fontSize: "13px",
    lineHeight: 1,
    paddingBlock: 0,
    paddingInline: "2px",
    transitionProperty: "color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },

  // Header project & workspace pickers (pure StyleX)
  anchor: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
  },
  headerCtxBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    height: "26px",
    paddingBlock: 0,
    paddingInline: "8px",
    borderRadius: "7px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: noirColors.ink,
    fontSize: noirType.md,
    fontWeight: 600,
    cursor: noirCursor.control,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  headerCtxBtnOpen: {
    backgroundColor: noirColors.hover,
  },
  headerProjectName: {
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    maxWidth: "200px",
  },
  wsControls: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
  },
  wsBadge: {
    fontSize: noirType.xs,
    fontWeight: 500,
    color: noirColors.inkSecondary,
    paddingBlock: "2px",
    paddingInline: "7px",
    borderRadius: noirRadii.xs,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
  },
  headerToolBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    height: "26px",
    paddingBlock: 0,
    paddingInline: "9px",
    borderRadius: "7px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: noirType.sm,
    fontWeight: 500,
    cursor: noirCursor.control,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  headerToolBtnActive: {
    backgroundColor: noirColors.hover,
    color: noirColors.ink,
  },
  headerToolBtnDisabled: {
    opacity: 0.45,
    cursor: noirCursor.control,
  },
  branchLabel: {
    fontFamily: noirType.mono,
    maxWidth: "130px",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  dirtyPill: {
    fontFamily: noirType.mono,
    fontSize: noirType.xs,
    color: noirColors.warning,
  },
  sep: {
    width: "1px",
    height: "14px",
    backgroundColor: noirColors.borderSubtle,
    marginInline: "2px",
  },
  popover: {
    position: "absolute",
    top: "calc(100% + 6px)",
    zIndex: noirZIndex.popover,
    minWidth: "240px",
    maxWidth: "320px",
    maxHeight: "320px",
    display: "flex",
    flexDirection: "column",
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.popover,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderStrong,
    boxShadow: noirElevation.shadowMedium,
    overflow: "hidden",
  },
  popoverLeft: { left: 0 },
  popoverRight: { right: 0 },
  popoverNarrow: { minWidth: "180px" },
  popoverTitle: {
    paddingBlock: "8px",
    paddingInline: "10px",
    fontSize: noirType.xs,
    fontWeight: 600,
    color: noirColors.inkSecondary,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
  },
  popoverHead: {
    paddingBlock: "8px",
    paddingInline: "10px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
  },
  popoverSearch: {
    width: "100%",
    backgroundColor: "transparent",
    borderWidth: 0,
    outline: "none",
    fontSize: noirType.md,
    color: noirColors.ink,
    paddingBlock: "2px",
    paddingInline: "4px",
  },
  popoverList: {
    flex: 1,
    overflowY: "auto",
    padding: "6px",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  popoverFooter: {
    padding: "6px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: noirColors.borderSubtle,
  },
  menuRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    minHeight: "32px",
    paddingBlock: "4px",
    paddingInline: "8px",
    borderRadius: "7px",
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: noirColors.ink,
    fontSize: noirType.md,
    textAlign: "left",
    cursor: noirCursor.control,
    width: "100%",
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  menuRowSelected: {
    backgroundColor: noirColors.surfaceActive,
  },
  menuRowStack: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    lineHeight: 1.25,
  },
  menuRowLabel: {
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  menuRowMono: {
    fontFamily: noirType.mono,
  },
  subpath: {
    fontFamily: noirType.mono,
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  check: {
    fontSize: noirType.sm,
    color: noirColors.accent,
    flexShrink: 0,
  },
  enterHint: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    flexShrink: 0,
  },
  createRowLabel: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
    overflow: "hidden",
  },
  createRowPrefix: {
    color: noirColors.inkSecondary,
    flexShrink: 0,
  },
  emptyMsg: {
    paddingBlock: "10px",
    paddingInline: "8px",
    fontSize: noirType.sm,
    color: noirColors.inkSecondary,
  },
  iconSvg: {
    flexShrink: 0,
    opacity: 0.85,
  },
});

function FolderIcon({ worktree }: { readonly worktree?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      {...stylex.props(sx.iconSvg)}
    >
      <path
        d="M2 4.25C2 3.56 2.56 3 3.25 3H6.1c.36 0 .7.16.93.44l.62.76c.23.28.57.44.93.44h4.17c.69 0 1.25.56 1.25 1.25v5.86c0 .69-.56 1.25-1.25 1.25h-9.5C2.56 13 2 12.44 2 11.75V4.25Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      {worktree && <circle cx="11.5" cy="9.5" r="1.5" fill="currentColor" />}
    </svg>
  );
}

function GitBranchIcon() {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      {...stylex.props(sx.iconSvg)}
    >
      <circle cx="4.5" cy="3.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="4.5" cy="12.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="11.5" cy="5.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
      <path
        d="M4.5 5v6M11.5 7c0 2-1.5 3-4 3H4.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg
      aria-hidden="true"
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      {...stylex.props(sx.iconSvg)}
    >
      <path
        d="M4.5 6.5L8 10L11.5 6.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Pure StyleX Coder Noir strip above/inside the chat composer rendering
 * queued follow-up prompts (with edit/send-now/remove actions), active
 * workspace/context chips, and file/image attachment chips.
 */
export function ComposerContextStrip({
  attachments = [],
  contextChips = [],
  queuedPrompts = [],
  onRemoveAttachment,
  onRemoveContextChip,
  onEditQueued,
  onRemoveQueued,
  onSendQueuedNow,
}: ComposerContextStripProps) {
  if (
    attachments.length === 0 &&
    contextChips.length === 0 &&
    queuedPrompts.length === 0
  ) {
    return null;
  }

  return (
    <div {...stylex.props(sx.stripRoot)} aria-label="Composer context">
      {queuedPrompts.length > 0 && (
        <div {...stylex.props(sx.queuedList)} role="list" aria-label="Queued follow-up prompts">
          {queuedPrompts.map((entry) => (
            <div key={entry.id} role="listitem" {...stylex.props(sx.queuedRow)}>
              <span {...stylex.props(sx.queuedTag)}>Queued</span>
              <span {...stylex.props(sx.queuedText)}>{entry.text}</span>
              <div {...stylex.props(sx.queuedActions)}>
                {onSendQueuedNow && (
                  <button
                    type="button"
                    {...stylex.props(sx.queuedActionBtn, sx.queuedSteerBtn)}
                    aria-label={`Steer now: ${entry.text}`}
                    title="Interrupt current turn and steer with this message now"
                    onClick={() => onSendQueuedNow(entry)}
                  >
                    Steer
                  </button>
                )}
                {onEditQueued && (
                  <button
                    type="button"
                    {...stylex.props(sx.queuedActionBtn)}
                    aria-label={`Edit queued prompt: ${entry.text}`}
                    onClick={() => onEditQueued(entry)}
                  >
                    Edit
                  </button>
                )}
                {onRemoveQueued && (
                  <button
                    type="button"
                    {...stylex.props(sx.queuedActionBtn)}
                    aria-label={`Remove queued prompt: ${entry.text}`}
                    onClick={() => onRemoveQueued(entry.id)}
                  >
                    ×
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {(contextChips.length > 0 || attachments.length > 0) && (
        <div {...stylex.props(sx.chipRow)} role="list" aria-label="Context and attachments">
          {contextChips.map((chip) => (
            <div
              key={chip.id}
              role="listitem"
              {...stylex.props(sx.chip, sx.contextChip)}
            >
              {chip.kind === "branch" ? <GitBranchIcon /> : chip.kind === "workspace" ? <FolderIcon /> : null}
              <span {...stylex.props(sx.chipLabel)}>{chip.label}</span>
              {chip.detail && <span {...stylex.props(sx.chipDetail)}>{chip.detail}</span>}
              {chip.removable && onRemoveContextChip && (
                <button
                  type="button"
                  {...stylex.props(sx.removeBtn)}
                  aria-label={`Remove context ${chip.label}`}
                  onClick={() => onRemoveContextChip(chip.id)}
                >
                  ×
                </button>
              )}
            </div>
          ))}

          {attachments.map((att) =>
            att.kind === "image" && att.dataUrl ? (
              <div
                key={att.id}
                role="listitem"
                title={att.name}
                {...stylex.props(sx.imageChip)}
              >
                <img src={att.dataUrl} alt={att.name} {...stylex.props(sx.imageThumb)} />
                {onRemoveAttachment && (
                  <button
                    type="button"
                    {...stylex.props(sx.imageRemoveBtn)}
                    aria-label={`Remove ${att.name}`}
                    onClick={() => onRemoveAttachment(att.id)}
                  >
                    ×
                  </button>
                )}
              </div>
            ) : (
              <div key={att.id} role="listitem" {...stylex.props(sx.chip)}>
                <span {...stylex.props(sx.chipLabel)}>{att.name}</span>
                {onRemoveAttachment && (
                  <button
                    type="button"
                    {...stylex.props(sx.removeBtn)}
                    aria-label={`Remove ${att.name}`}
                    onClick={() => onRemoveAttachment(att.id)}
                  >
                    ×
                  </button>
                )}
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Header breadcrumb project selector (left of `/ Thread Title`).
 */
export function HeaderProjectPicker({
  projects,
  projectName,
  activeCwd,
  worktreePath,
  isWorktree,
  envLocked,
  onSelectProjectCwd,
  onBrowseFolder,
  onCopyPath,
}: HeaderProjectPickerProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const effectivePath = worktreePath || activeCwd;

  if (envLocked) {
    return (
      <button
        type="button"
        {...stylex.props(sx.headerCtxBtn)}
        title={`${effectivePath} (click to copy path)`}
        onClick={() => {
          onCopyPath(effectivePath);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        {(worktreePath || isWorktree) && <FolderIcon worktree />}
        <span {...stylex.props(sx.headerProjectName)}>
          {copied ? "Copied path" : projectName}
        </span>
      </button>
    );
  }

  return (
    <div ref={anchorRef} {...stylex.props(sx.anchor)}>
      <button
        type="button"
        data-menu-open={open ? "true" : undefined}
        data-popover-open={open ? "true" : undefined}
        {...stylex.props(sx.headerCtxBtn, open && sx.headerCtxBtnOpen)}
        title={effectivePath}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span {...stylex.props(sx.headerProjectName)}>{projectName}</span>
        <ChevronIcon />
      </button>

      {open && (
        <div
          {...stylex.props(sx.popover, sx.popoverLeft)}
          role="menu"
          aria-label="Working directory"
        >
          <div {...stylex.props(sx.popoverTitle)}>Working directory</div>
          <div {...stylex.props(sx.popoverList)}>
            {projects.map((p) => {
              const selected = p.cwd === activeCwd;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  data-list-row="true"
                  data-selected={selected ? "true" : undefined}
                  data-active={selected ? "true" : undefined}
                  {...stylex.props(sx.menuRow, selected && sx.menuRowSelected)}
                  onClick={() => {
                    onSelectProjectCwd(p.cwd);
                    setOpen(false);
                  }}
                >
                  <span {...stylex.props(sx.menuRowStack)}>
                    <span {...stylex.props(sx.menuRowLabel)}>{p.name}</span>
                    <span {...stylex.props(sx.subpath)}>{shortenDisplayPath(p.cwd)}</span>
                  </span>
                  {selected && <span {...stylex.props(sx.check)}>✓</span>}
                </button>
              );
            })}
          </div>
          <div {...stylex.props(sx.popoverFooter)}>
            <button
              type="button"
              role="menuitem"
              {...stylex.props(sx.menuRow)}
              onClick={() => {
                setOpen(false);
                onBrowseFolder();
              }}
            >
              <span>+ Open folder…</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Header right-side workspace controls (Local / New worktree / Cloud mode + Git branch switcher).
 */
export function HeaderWorkspaceControls({
  worktreePath,
  envMode,
  envLocked,
  gitInfo,
  selectedBaseBranch,
  branchBusy,
  onChangeEnvMode,
  onSelectBranch,
  onCreateBranch,
}: HeaderWorkspaceControlsProps) {
  const [openMenu, setOpenMenu] = useState<"mode" | "branch" | null>(null);
  const [branchSearch, setBranchSearch] = useState("");
  const [activeBranchIndex, setActiveBranchIndex] = useState(0);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const branchSearchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    if (openMenu === "branch") {
      setBranchSearch("");
      setActiveBranchIndex(0);
      setTimeout(() => branchSearchRef.current?.focus(), 10);
    }
    const onMouseDown = (e: MouseEvent) => {
      if (stripRef.current && !stripRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const isGitRepo = gitInfo?.isGitRepo ?? false;
  const displayedBranch =
    envMode === "worktree" && !worktreePath
      ? (selectedBaseBranch || gitInfo?.branch || "main")
      : (gitInfo?.branch || null);

  const filteredBranches = useMemo(
    () => filterBranchNames(gitInfo?.branches ?? [], branchSearch),
    [gitInfo?.branches, branchSearch],
  );

  const canCreateBranch = Boolean(onCreateBranch) && !(envMode === "worktree" && !worktreePath);
  const createBranchCandidate = useMemo(
    () =>
      canCreateBranch
        ? canCreateBranchCandidate(gitInfo?.branches ?? [], branchSearch)
        : null,
    [canCreateBranch, gitInfo?.branches, branchSearch],
  );

  const totalBranchRows = filteredBranches.length + (createBranchCandidate ? 1 : 0);
  const clampedActiveBranchIndex =
    totalBranchRows === 0 ? 0 : Math.min(activeBranchIndex, totalBranchRows - 1);

  const handleBranchSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (totalBranchRows > 0) {
        setActiveBranchIndex((i) => (i + 1) % totalBranchRows);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (totalBranchRows > 0) {
        setActiveBranchIndex((i) => (i - 1 + totalBranchRows) % totalBranchRows);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (clampedActiveBranchIndex < filteredBranches.length) {
        const branch = filteredBranches[clampedActiveBranchIndex];
        if (branch) {
          onSelectBranch(branch);
          setOpenMenu(null);
        }
      } else if (createBranchCandidate && onCreateBranch) {
        onCreateBranch(createBranchCandidate);
        setOpenMenu(null);
      }
    }
  };

  const envLabel =
    envMode === "cloud" ? "Cloud" : envMode === "worktree" ? "Worktree" : "Local";

  if (!isGitRepo && envLocked) return null;

  return (
    <div ref={stripRef} {...stylex.props(sx.wsControls)}>
      {envLocked ? (
        worktreePath || gitInfo?.isWorktree ? (
          <span {...stylex.props(sx.wsBadge)}>Worktree</span>
        ) : null
      ) : (
        <div {...stylex.props(sx.anchor)}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={openMenu === "mode"}
            data-menu-open={openMenu === "mode" ? "true" : undefined}
            data-popover-open={openMenu === "mode" ? "true" : undefined}
            {...stylex.props(
              sx.headerToolBtn,
              openMenu === "mode" && sx.headerToolBtnActive,
            )}
            onClick={() => setOpenMenu((m) => (m === "mode" ? null : "mode"))}
          >
            <span>{envLabel}</span>
            <ChevronIcon />
          </button>
          {openMenu === "mode" && (
            <div
              {...stylex.props(sx.popover, sx.popoverRight, sx.popoverNarrow)}
              role="menu"
              aria-label="Run environment"
            >
              <div {...stylex.props(sx.popoverTitle)}>Run in</div>
              <div {...stylex.props(sx.popoverList)}>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={envMode === "local"}
                  {...stylex.props(sx.menuRow, envMode === "local" && sx.menuRowSelected)}
                  onClick={() => {
                    onChangeEnvMode("local");
                    setOpenMenu(null);
                  }}
                >
                  <span>Local</span>
                  {envMode === "local" && <span {...stylex.props(sx.check)}>✓</span>}
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={envMode === "cloud"}
                  {...stylex.props(sx.menuRow, envMode === "cloud" && sx.menuRowSelected)}
                  onClick={() => {
                    onChangeEnvMode("cloud");
                    setOpenMenu(null);
                  }}
                >
                  <span>Cloud</span>
                  {envMode === "cloud" && <span {...stylex.props(sx.check)}>✓</span>}
                </button>
                {isGitRepo && (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={envMode === "worktree"}
                    {...stylex.props(
                      sx.menuRow,
                      envMode === "worktree" && sx.menuRowSelected,
                    )}
                    onClick={() => {
                      onChangeEnvMode("worktree");
                      setOpenMenu(null);
                    }}
                  >
                    <span>New worktree</span>
                    {envMode === "worktree" && <span {...stylex.props(sx.check)}>✓</span>}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {isGitRepo && displayedBranch && envMode !== "cloud" && (
        <div {...stylex.props(sx.anchor)}>
          <button
            type="button"
            disabled={branchBusy}
            aria-haspopup="listbox"
            aria-expanded={openMenu === "branch"}
            data-menu-open={openMenu === "branch" ? "true" : undefined}
            data-popover-open={openMenu === "branch" ? "true" : undefined}
            data-disabled={branchBusy ? "true" : undefined}
            {...stylex.props(
              sx.headerToolBtn,
              openMenu === "branch" && sx.headerToolBtnActive,
              branchBusy && sx.headerToolBtnDisabled,
            )}
            title={
              envMode === "worktree" && !worktreePath
                ? `Base branch for new worktree: ${displayedBranch}`
                : `Git branch: ${displayedBranch}${gitInfo?.dirtyCount ? ` (${gitInfo.dirtyCount} modified)` : ""}`
            }
            onClick={() => setOpenMenu((m) => (m === "branch" ? null : "branch"))}
          >
            <GitBranchIcon />
            <span {...stylex.props(sx.branchLabel)}>{displayedBranch}</span>
            {gitInfo && gitInfo.dirtyCount > 0 && envMode === "local" && (
              <span
                {...stylex.props(sx.dirtyPill)}
                title={`${gitInfo.dirtyCount} uncommitted changes`}
              >
                *{gitInfo.dirtyCount}
              </span>
            )}
            <ChevronIcon />
          </button>

          {openMenu === "branch" && (
            <div {...stylex.props(sx.popover, sx.popoverRight)}>
              <div {...stylex.props(sx.popoverHead)}>
                <input
                  ref={branchSearchRef}
                  type="search"
                  value={branchSearch}
                  aria-label="Filter git branches"
                  onChange={(e) => {
                    setBranchSearch(e.target.value);
                    setActiveBranchIndex(0);
                  }}
                  onKeyDown={handleBranchSearchKeyDown}
                  placeholder={
                    envMode === "worktree" && !worktreePath
                      ? "Base branch…"
                      : "Switch or create branch…"
                  }
                  {...stylex.props(sx.popoverSearch)}
                />
              </div>
              <div {...stylex.props(sx.popoverList)} role="listbox" aria-label="Git branches">
                {filteredBranches.map((branch, idx) => {
                  const selected = branch === displayedBranch;
                  const highlighted = idx === clampedActiveBranchIndex;
                  return (
                    <button
                      key={branch}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-list-row="true"
                      data-selected={selected ? "true" : undefined}
                      data-active={highlighted ? "true" : undefined}
                      {...stylex.props(
                        sx.menuRow,
                        (selected || highlighted) && sx.menuRowSelected,
                      )}
                      onMouseEnter={() => setActiveBranchIndex(idx)}
                      onClick={() => {
                        onSelectBranch(branch);
                        setOpenMenu(null);
                      }}
                    >
                      <span {...stylex.props(sx.menuRowLabel, sx.menuRowMono)}>{branch}</span>
                      {selected && <span {...stylex.props(sx.check)}>✓</span>}
                    </button>
                  );
                })}
                {createBranchCandidate && onCreateBranch && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    data-list-row="true"
                    data-create-branch="true"
                    data-active={
                      clampedActiveBranchIndex === filteredBranches.length ? "true" : undefined
                    }
                    {...stylex.props(
                      sx.menuRow,
                      clampedActiveBranchIndex === filteredBranches.length && sx.menuRowSelected,
                    )}
                    onMouseEnter={() => setActiveBranchIndex(filteredBranches.length)}
                    onClick={() => {
                      onCreateBranch(createBranchCandidate);
                      setOpenMenu(null);
                    }}
                  >
                    <span {...stylex.props(sx.createRowLabel)}>
                      <span {...stylex.props(sx.createRowPrefix)}>+ Create branch</span>
                      <span {...stylex.props(sx.menuRowLabel, sx.menuRowMono)}>
                        {createBranchCandidate}
                      </span>
                    </span>
                    {clampedActiveBranchIndex === filteredBranches.length && (
                      <span {...stylex.props(sx.enterHint)} aria-hidden="true">
                        ↵
                      </span>
                    )}
                  </button>
                )}
                {filteredBranches.length === 0 && !createBranchCandidate && (
                  <div {...stylex.props(sx.emptyMsg)}>No matching branches</div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <span {...stylex.props(sx.sep)} aria-hidden="true" />
    </div>
  );
}
