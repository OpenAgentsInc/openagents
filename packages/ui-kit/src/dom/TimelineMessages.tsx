import * as stylex from "@stylexjs/stylex";
import {
  type AgyPlanStep,
  type AgyPlanStepStatus,
  type AgyQuestionAnswer,
  type AgyQuestionRequest,
  type AgyToolCallInfo,
  type AgyToolCallKind,
  getPlatformBridge,
  type RoutineRecord,
} from "@openagentsinc/app-contracts";
import {
  noirBorder,
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { type MouseEvent as ReactMouseEvent, useEffect, useState } from "react";
import type {
  ChatFileLinkTarget,
  TimelineMessage,
  TimelineMessagePart,
  TimelineMessagesProps,
} from "../contracts/index.ts";
import {
  formatElapsedSeconds,
  formatTodoProgressSummary,
  formatToolSubject,
  formatToolVerb,
  resolveAssistantErrorState,
} from "../models/timelineLogic.ts";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { useSmoothStreamText } from "./useSmoothStreamText.ts";

export type { TimelineMessage, TimelineMessagePart, TimelineMessagesProps };

const spinAnim = stylex.keyframes({
  to: { transform: "rotate(360deg)" },
});

const dotPulseAnim = stylex.keyframes({
  "0%": { opacity: 0.28, transform: "scale(0.85)" },
  "50%": { opacity: 1, transform: "scale(1.08)" },
  "100%": { opacity: 0.28, transform: "scale(0.85)" },
});

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  timeline: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.lg,
    width: "100%",
    maxWidth: "80ch",
    marginInline: "auto",
    paddingInline: "24px",
    boxSizing: "border-box",
    minWidth: 0,
  },
  highlighted: {
    outlineWidth: "1px",
    outlineStyle: "solid",
    outlineColor: noirColors.focusRing,
    borderRadius: noirRadii.lg,
  },

  // User message row
  userWrap: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: noirSpace.xs,
  },
  userBubble: {
    maxWidth: "80%",
    backgroundColor: noirColors.raised,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    borderRadius: noirRadii.xl,
    paddingBlock: noirSpace.sm,
    paddingInline: "13px",
    fontSize: "13.5px",
    lineHeight: 1.48,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    color: noirColors.ink,
  },
  userAttachments: {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
    marginBottom: "6px",
  },
  userAttachThumb: {
    width: "72px",
    height: "72px",
    objectFit: "cover",
    borderRadius: "6px",
  },
  userAttachChip: {
    display: "inline-flex",
    alignItems: "center",
    paddingBlock: "3px",
    paddingInline: noirSpace.sm,
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.surfaceTint,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    fontFamily: noirType.mono,
    fontSize: "11.5px",
    color: noirColors.ink,
  },
  userActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: noirSpace.xs,
    paddingRight: noirSpace.xs,
  },

  // Assistant row
  assistantRow: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    minWidth: 0,
    paddingBlock: "2px",
    paddingInline: 0,
  },
  assistantProse: {
    minWidth: 0,
  },
  errorBox: {
    paddingBlock: "10px",
    paddingInline: "14px",
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.dangerBg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.dangerBorder,
    color: noirColors.danger,
    fontSize: "13.5px",
    whiteSpace: "pre-wrap",
  },
  metaFooter: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "10px",
    fontSize: "11.5px",
    color: noirColors.inkSecondary,
    marginTop: "2px",
  },
  metaMono: {
    fontFamily: noirType.mono,
  },
  actionBtn: {
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    borderWidth: 0,
    paddingBlock: "2px",
    paddingInline: "6px",
    borderRadius: noirRadii.xs,
    fontSize: "11.5px",
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    cursor: noirCursor.control,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },

  // Todo / Plan Progress Card
  planCard: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
    paddingBlock: "11px",
    paddingInline: "14px",
    marginBottom: noirSpace.xs,
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.card,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
  },
  planHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    paddingBottom: "4px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
  },
  planHeadTitle: {
    fontWeight: 600,
    color: noirColors.ink,
  },
  planList: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
  },
  planRow: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    fontSize: "13.5px",
    lineHeight: 1.4,
    minWidth: 0,
  },
  planGlyphWrap: {
    width: "16px",
    height: "16px",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  planTitle: {
    flex: 1,
    minWidth: 0,
    color: noirColors.ink,
  },
  planTitleMuted: {
    color: noirColors.inkSecondary,
  },
  planTitleSkipped: {
    color: noirColors.inkSecondary,
    textDecoration: "line-through",
  },
  planTitleFailed: {
    color: noirColors.danger,
  },
  planIconPending: { color: noirColors.inkSecondary },
  planIconDone: { color: noirColors.success },
  planIconFailed: { color: noirColors.danger },
  planIconSkipped: { color: noirColors.inkSecondary },
  planDots: {
    display: "grid",
    gridTemplateColumns: "repeat(2, 3.5px)",
    gridTemplateRows: "repeat(2, 3.5px)",
    gap: "2.5px",
    alignItems: "center",
    justifyContent: "center",
  },
  planDot: {
    width: "3.5px",
    height: "3.5px",
    borderRadius: noirRadii.pill,
    backgroundColor: noirColors.accent,
    opacity: 0.85,
  },
  planDotActive: {
    animationName: dotPulseAnim,
    animationDuration: "1.1s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  planDotDelay2: { animationDelay: "0.22s" },
  planDotDelay3: { animationDelay: "0.66s" },
  planDotDelay4: { animationDelay: "0.44s" },

  // WorkLogGroup & rows
  workGroup: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    marginBottom: "2px",
  },
  workGroupToggle: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minHeight: "24px",
    paddingBlock: "2px",
    paddingInline: noirSpace.xs,
    borderWidth: 0,
    borderRadius: noirRadii.xs,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.surfaceTintSubtle,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: noirType.md,
    textAlign: "left",
    cursor: noirCursor.control,
    userSelect: "none",
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  workGroupToggleStatic: {
    cursor: noirCursor.control,
  },
  workGroupTitle: {
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  workGroupTitleActive: {
    color: noirColors.ink,
  },
  workGroupSummary: {
    color: noirColors.inkSecondary,
    fontSize: noirType.sm,
    marginLeft: noirSpace.xs,
    flexShrink: 0,
  },
  workGroupElapsed: {
    color: noirColors.inkSecondary,
    fontFamily: noirType.mono,
    fontSize: noirType.sm,
    marginLeft: noirSpace.xs,
    flexShrink: 0,
  },
  workList: {
    display: "flex",
    flexDirection: "column",
    paddingLeft: noirSpace.lg,
    gap: "2px",
    borderLeftWidth: noirBorder.thinPixel,
    borderLeftStyle: "solid",
    borderLeftColor: noirBorder.borderFaintAlphaThin,
    marginLeft: "11px",
  },
  workRow: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  workRowLine: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minHeight: "24px",
    paddingBlock: "2px",
    paddingInline: noirSpace.xs,
    borderWidth: 0,
    borderRadius: noirRadii.xs,
    backgroundColor: "transparent",
    color: noirColors.inkSecondary,
    fontSize: noirType.md,
    textAlign: "left",
    width: "100%",
    userSelect: "none",
  },
  workRowLineClickable: {
    cursor: noirCursor.control,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.surfaceTintSubtle,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  workRowIcon: {
    width: "18px",
    height: "18px",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  workRowFailed: {
    color: noirColors.danger,
  },
  workRowLabel: {
    flex: 1,
    minWidth: 0,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  workVerb: {
    color: noirColors.inkSecondary,
    fontWeight: 500,
  },
  workSubject: {
    color: noirColors.inkSecondary,
    fontFamily: noirType.mono,
    fontSize: noirType.sm,
  },
  workTrailing: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
  },
  workStatusOk: {
    color: noirColors.success,
    fontSize: noirType.xs,
  },
  workStatusErr: {
    color: noirColors.danger,
    fontSize: noirType.xs,
  },
  workChevron: {
    fontSize: "10px",
    color: noirColors.inkSecondary,
  },
  workDetails: {
    paddingTop: noirSpace.xs,
    paddingRight: 0,
    paddingBottom: noirSpace.sm,
    paddingLeft: noirSpace.xl,
  },
  workDetailsIndented: {
    marginLeft: "18px",
  },
  thoughtTrace: {
    paddingBlock: "10px",
    paddingInline: "14px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.card,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
    maxHeight: "320px",
    overflowY: "auto",
    userSelect: "text",
  },
  spinner: {
    width: "12px",
    height: "12px",
    borderRadius: noirRadii.pill,
    borderWidth: "1.5px",
    borderStyle: "solid",
    borderColor: noirColors.chipBorder,
    borderTopColor: noirColors.ink,
    animationName: spinAnim,
    animationDuration: "0.75s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  iconSvg: {
    flexShrink: 0,
    opacity: 0.85,
  },

  // ShellCommandBlock
  shellBlock: {
    overflow: "hidden",
    borderRadius: noirRadii.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: noirColors.shell,
    fontSize: noirType.sm,
    userSelect: "text",
  },
  shellCmd: {
    display: "flex",
    alignItems: "baseline",
    gap: noirSpace.sm,
    paddingBlock: "6px",
    paddingInline: "10px",
    backgroundColor: noirColors.surfaceTintSubtle,
    color: noirColors.ink,
    fontFamily: noirType.mono,
  },
  shellDollar: {
    color: noirColors.inkSecondary,
    userSelect: "none",
  },
  shellCmdText: {
    flex: 1,
    minWidth: 0,
    whiteSpace: "pre-wrap",
    wordBreak: "break-all",
  },
  shellExitErr: {
    fontSize: noirType.xs,
    color: noirColors.danger,
    flexShrink: 0,
  },
  shellIn: {
    margin: 0,
    paddingBlock: noirSpace.sm,
    paddingInline: "10px",
    color: noirColors.inkSecondary,
    backgroundColor: noirColors.surfaceTintFaint,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
    fontFamily: noirType.mono,
    whiteSpace: "pre-wrap",
    overflowX: "auto",
    maxHeight: "160px",
  },
  shellOut: {
    margin: 0,
    paddingBlock: noirSpace.sm,
    paddingInline: "10px",
    color: noirColors.inkSecondary,
    fontFamily: noirType.mono,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    overflow: "auto",
    maxHeight: "280px",
  },
  shellOutBorderTop: {
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: noirColors.borderSubtle,
  },

  // AskQuestionCard
  questionCard: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
    paddingBlock: "14px",
    paddingInline: noirSpace.lg,
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.raised,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.cardEdgeStrong,
  },
  questionTitle: {
    fontSize: noirType.md,
    color: noirColors.inkSecondary,
  },
  questionItem: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
  },
  questionPrompt: {
    fontSize: noirType.base,
    fontWeight: 600,
    color: noirColors.ink,
  },
  questionOptions: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  questionOpt: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    paddingBlock: noirSpace.sm,
    paddingInline: "10px",
    borderRadius: noirRadii.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.borderStrong,
      },
    },
    backgroundColor: noirColors.surfaceTintFaint,
    color: noirColors.ink,
    textAlign: "left",
    cursor: noirCursor.control,
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  questionOptSelected: {
    borderColor: noirColors.accent,
    backgroundColor: noirColors.surfaceActive,
  },
  questionOptLabel: {
    fontSize: noirType.md,
    fontWeight: 500,
    color: noirColors.ink,
  },
  questionOptDesc: {
    fontSize: noirType.sm,
    color: noirColors.inkSecondary,
  },
  questionOtherInput: {
    width: "100%",
    backgroundColor: noirColors.shell,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      ":focus": noirColors.borderStrong,
    },
    borderRadius: noirRadii.sm,
    paddingBlock: "7px",
    paddingInline: "10px",
    color: noirColors.ink,
    fontSize: "12.5px",
    outline: "none",
  },
  questionActions: {
    display: "flex",
    justifyContent: "flex-end",
    gap: noirSpace.sm,
  },
  ctaPrimary: {
    paddingBlock: "6px",
    paddingInline: "14px",
    borderRadius: noirRadii.sm,
    borderWidth: 0,
    backgroundColor: {
      default: noirColors.accent,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.accentHover,
      },
      ":active": noirColors.accentActive,
    },
    color: noirColors.onAccent,
    fontSize: "12.5px",
    fontWeight: 600,
    cursor: noirCursor.control,
    transitionProperty: "background-color, opacity",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  ctaSecondary: {
    paddingBlock: "6px",
    paddingInline: "14px",
    borderRadius: noirRadii.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.borderStrong,
      },
    },
    backgroundColor: "transparent",
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: "12.5px",
    fontWeight: 500,
    cursor: noirCursor.control,
    transitionProperty: "background-color, border-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  ctaDisabled: {
    opacity: 0.45,
    cursor: noirCursor.control,
  },

  // Interrupted banner (amber hairline)
  interruptedBanner: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.md,
    paddingBlock: "10px",
    paddingInline: "14px",
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.warningBg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.warningBorder,
  },
  interruptedLead: {
    display: "flex",
    alignItems: "flex-start",
    gap: noirSpace.sm,
    minWidth: 0,
  },
  interruptedDot: {
    width: "7px",
    height: "7px",
    borderRadius: noirRadii.pill,
    backgroundColor: noirColors.warning,
    marginTop: "5px",
    flexShrink: 0,
  },
  interruptedBody: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  interruptedTitle: {
    fontSize: noirType.md,
    fontWeight: 500,
    color: noirColors.warning,
  },
  interruptedStep: {
    fontSize: noirType.xs,
    fontFamily: noirType.mono,
    color: noirColors.inkSecondary,
  },
  interruptedResumeBtn: {
    height: "30px",
    paddingInline: noirSpace.md,
    borderRadius: noirRadii.pill,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.warningBorder,
    backgroundColor: {
      default: noirColors.warningTint,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.warningTintHover,
      },
    },
    color: noirColors.warning,
    fontSize: noirType.sm,
    fontWeight: 600,
    cursor: noirCursor.control,
    flexShrink: 0,
    transitionProperty: "background-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
});

function ToolKindIcon({ kind }: { readonly kind: AgyToolCallKind }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: "0 0 16 16",
    fill: "none",
  };
  if (kind === "execute") {
    return (
      <svg aria-hidden="true" {...common} {...stylex.props(sx.iconSvg)}>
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
      <svg aria-hidden="true" {...common} {...stylex.props(sx.iconSvg)}>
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
      <svg aria-hidden="true" {...common} {...stylex.props(sx.iconSvg)}>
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
      <svg aria-hidden="true" {...common} {...stylex.props(sx.iconSvg)}>
        <circle cx="7" cy="7" r="4.2" stroke="currentColor" strokeWidth="1.35" />
        <path d="M10.3 10.3L13.5 13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "fetch") {
    return (
      <svg aria-hidden="true" {...common} {...stylex.props(sx.iconSvg)}>
        <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.3" />
        <path
          d="M2.5 8h11M8 2.5c1.8 1.8 1.8 9.2 0 11M8 2.5c-1.8 1.8-1.8 9.2 0 11"
          stroke="currentColor"
          strokeWidth="1.15"
        />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" {...common} {...stylex.props(sx.iconSvg)}>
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
      {...stylex.props(sx.iconSvg)}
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

function ShellCommandBlock({
  command,
  output,
  exitCode,
}: {
  readonly command?: string | undefined;
  readonly output?: string | undefined;
  readonly exitCode?: number | undefined;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div {...stylex.props(sx.shellBlock)}>
      {command && (
        <div {...stylex.props(sx.shellCmd)}>
          <span {...stylex.props(sx.shellDollar)}>$</span>
          <span {...stylex.props(sx.shellCmdText)}>{command}</span>
          {exitCode !== undefined && exitCode !== 0 && (
            <span {...stylex.props(sx.shellExitErr)}>exit {exitCode}</span>
          )}
          <button
            type="button"
            aria-label={copied ? "Copied command" : "Copy command"}
            {...stylex.props(sx.actionBtn)}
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
        <pre {...stylex.props(sx.shellOut, Boolean(command) && sx.shellOutBorderTop)}>
          {output}
        </pre>
      )}
    </div>
  );
}

function WorkToolCallRow({
  tool,
  workspaceCwd,
}: {
  readonly tool: AgyToolCallInfo;
  readonly workspaceCwd?: string | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasDetail = Boolean(tool.command || tool.inputPreview || tool.outputPreview);
  const verb = formatToolVerb(tool.kind, tool.status);
  const subject = formatToolSubject(tool, workspaceCwd);
  const isRunning = tool.status === "pending" || tool.status === "in_progress";
  const isFailed = tool.status === "failed";

  return (
    <div {...stylex.props(sx.workRow)}>
      <button
        type="button"
        {...stylex.props(sx.workRowLine, hasDetail && sx.workRowLineClickable)}
        onClick={() => {
          if (hasDetail) setExpanded((v) => !v);
        }}
        aria-expanded={hasDetail ? expanded : undefined}
      >
        <span {...stylex.props(sx.workRowIcon, isFailed && sx.workRowFailed)}>
          {isRunning ? <span {...stylex.props(sx.spinner)} /> : <ToolKindIcon kind={tool.kind} />}
        </span>
        <span {...stylex.props(sx.workRowLabel)}>
          <span {...stylex.props(sx.workVerb, isFailed && sx.workRowFailed)}>{verb}</span>{" "}
          <span {...stylex.props(sx.workSubject)}>{subject}</span>
        </span>
        <span {...stylex.props(sx.workTrailing)}>
          {tool.status === "completed" && (
            <span {...stylex.props(sx.workStatusOk)} aria-label="Completed">✓</span>
          )}
          {isFailed && (
            <span {...stylex.props(sx.workStatusErr)} aria-label="Failed">✕</span>
          )}
          {hasDetail && (
            <span {...stylex.props(sx.workChevron)} aria-hidden="true">
              {expanded ? "▾" : "▸"}
            </span>
          )}
        </span>
      </button>

      {expanded && hasDetail && (
        <div {...stylex.props(sx.workDetails)}>
          {tool.command ? (
            <ShellCommandBlock
              command={tool.command}
              output={tool.outputPreview}
              exitCode={tool.exitCode}
            />
          ) : (
            <div {...stylex.props(sx.shellBlock)}>
              {tool.inputPreview && <pre {...stylex.props(sx.shellIn)}>{tool.inputPreview}</pre>}
              {tool.outputPreview && <pre {...stylex.props(sx.shellOut)}>{tool.outputPreview}</pre>}
            </div>
          )}
        </div>
      )}
    </div>
  );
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
      <span {...stylex.props(sx.planDots)} role="img" aria-label="In progress">
        <span {...stylex.props(sx.planDot, streaming && sx.planDotActive)} />
        <span {...stylex.props(sx.planDot, streaming && sx.planDotActive, streaming && sx.planDotDelay2)} />
        <span {...stylex.props(sx.planDot, streaming && sx.planDotActive, streaming && sx.planDotDelay3)} />
        <span {...stylex.props(sx.planDot, streaming && sx.planDotActive, streaming && sx.planDotDelay4)} />
      </span>
    );
  }
  if (status === "completed") {
    return (
      <svg
        role="img"
        aria-label="Completed"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        {...stylex.props(sx.planIconDone)}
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
        role="img"
        aria-label="Failed"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        {...stylex.props(sx.planIconFailed)}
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
        role="img"
        aria-label="Skipped"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        {...stylex.props(sx.planIconSkipped)}
      >
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.35" opacity="0.45" />
        <path d="M5.5 8H10.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg
      role="img"
      aria-label="Pending"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      {...stylex.props(sx.planIconPending)}
    >
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/**
 * Live todo/plan progress checklist card with animated 2x2 dot indicators for active steps.
 */
export function TodoProgressCard({
  steps,
  streaming,
}: {
  readonly steps: readonly AgyPlanStep[];
  readonly streaming: boolean;
}) {
  if (steps.length === 0) return null;
  return (
    <div {...stylex.props(sx.planCard)} role="region" aria-label="Task progress">
      <div {...stylex.props(sx.planHead)}>
        <span {...stylex.props(sx.planHeadTitle)}>Tasks</span>
        <span>{formatTodoProgressSummary(steps)}</span>
      </div>
      <div {...stylex.props(sx.planList)} role="list" aria-label="Task checklist">
        {steps.map((step, idx) => (
          <div key={`${idx}-${step.title}`} role="listitem" {...stylex.props(sx.planRow)}>
            <span {...stylex.props(sx.planGlyphWrap)}>
              <PlanStepGlyph status={step.status} streaming={streaming} />
            </span>
            <span
              {...stylex.props(
                sx.planTitle,
                (step.status === "pending" || step.status === "completed") && sx.planTitleMuted,
                step.status === "skipped" && sx.planTitleSkipped,
                step.status === "failed" && sx.planTitleFailed,
              )}
            >
              {step.title}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Collapsible reasoning + tool call log displaying thinking traces via
 * `ChatMarkdown` (`variant="thinking"`) and expandable tool rows.
 */
export function WorkLogGroup({
  streaming,
  startedAt,
  focus,
  activity,
  thought,
  toolCalls,
  durationSeconds,
  hasPlanSteps,
  workspaceCwd,
  onOpenFileLink,
}: {
  readonly streaming: boolean;
  readonly startedAt?: number | undefined;
  readonly focus?: string | undefined;
  readonly activity?: string | undefined;
  readonly thought?: string | undefined;
  readonly toolCalls: readonly AgyToolCallInfo[];
  readonly durationSeconds?: number | undefined;
  readonly hasPlanSteps: boolean;
  readonly workspaceCwd?: string | undefined;
  readonly onOpenFileLink?: ((target: ChatFileLinkTarget) => void) | undefined;
}) {
  const [groupOpen, setGroupOpen] = useState(false);
  const [thoughtOpen, setThoughtOpen] = useState(false);
  const [elapsedSec, setElapsedSec] = useState<number>(() =>
    startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0,
  );

  const smoothThought = useSmoothStreamText(thought ?? "", streaming && thoughtOpen);

  const hasTools = toolCalls.length > 0;
  const hasThought = Boolean(thought && thought.trim().length > 0);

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

  useEffect(() => {
    if (streaming && hasTools && !hasPlanSteps) setGroupOpen(true);
  }, [streaming, hasTools, hasPlanSteps]);

  if (!streaming && !hasTools && !hasThought) return null;

  const runningTool = toolCalls.find(
    (t) => t.status === "in_progress" || t.status === "pending",
  );

  if (!hasTools) {
    const label = streaming
      ? focus || activity || "Thinking…"
      : durationSeconds !== undefined
        ? `Thought for ${durationSeconds.toFixed(1)}s`
        : "Thought";

    return (
      <div {...stylex.props(sx.workGroup)}>
        <button
          type="button"
          {...stylex.props(sx.workGroupToggle, !hasThought && sx.workGroupToggleStatic)}
          onClick={() => hasThought && setThoughtOpen((v) => !v)}
          aria-expanded={hasThought ? thoughtOpen : undefined}
        >
          <span {...stylex.props(sx.workRowIcon)}>
            {streaming ? (
              <span {...stylex.props(sx.spinner)} />
            ) : (
              <span {...stylex.props(sx.workChevron)} aria-hidden="true">
                {thoughtOpen ? "▾" : "▸"}
              </span>
            )}
          </span>
          <span {...stylex.props(sx.workGroupTitle, streaming && sx.workGroupTitleActive)}>
            {label}
          </span>
          {streaming && elapsedSec > 0 && (
            <span {...stylex.props(sx.workGroupElapsed)}>
              {formatElapsedSeconds(elapsedSec)}
            </span>
          )}
        </button>

        {thoughtOpen && smoothThought.text.trim().length > 0 && (
          <div {...stylex.props(sx.workDetails, sx.workDetailsIndented)}>
            <div {...stylex.props(sx.thoughtTrace)}>
              <ChatMarkdown
                text={smoothThought.text}
                streaming={smoothThought.isRevealing}
                variant="thinking"
                onOpenFile={onOpenFileLink}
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
        ? `${formatToolVerb(runningTool.kind, runningTool.status)} ${formatToolSubject(runningTool, workspaceCwd)}`
        : activity || "Working…")
    : durationSeconds !== undefined
      ? `Worked for ${durationSeconds.toFixed(1)}s`
      : "Work log";

  return (
    <div {...stylex.props(sx.workGroup)}>
      <button
        type="button"
        {...stylex.props(sx.workGroupToggle)}
        onClick={() => setGroupOpen((v) => !v)}
        aria-expanded={groupOpen}
      >
        <span {...stylex.props(sx.workRowIcon)}>
          {streaming ? (
            <span {...stylex.props(sx.spinner)} />
          ) : (
            <span {...stylex.props(sx.workChevron)} aria-hidden="true">
              {groupOpen ? "▾" : "▸"}
            </span>
          )}
        </span>
        <span {...stylex.props(sx.workGroupTitle, streaming && sx.workGroupTitleActive)}>
          {headerLabel}
        </span>
        {streaming && elapsedSec > 0 ? (
          <span {...stylex.props(sx.workGroupElapsed)}>
            {formatElapsedSeconds(elapsedSec)}
          </span>
        ) : (
          <span {...stylex.props(sx.workGroupSummary)}>{toolCountLabel}</span>
        )}
        {streaming && (
          <span {...stylex.props(sx.workChevron)} aria-hidden="true">
            {groupOpen ? "▾" : "▸"}
          </span>
        )}
      </button>

      {groupOpen && (
        <div {...stylex.props(sx.workList)}>
          {hasThought && (
            <div {...stylex.props(sx.workRow)}>
              <button
                type="button"
                {...stylex.props(sx.workRowLine, sx.workRowLineClickable)}
                onClick={() => setThoughtOpen((v) => !v)}
                aria-expanded={thoughtOpen}
              >
                <span {...stylex.props(sx.workRowIcon)}>
                  <ThoughtIcon />
                </span>
                <span {...stylex.props(sx.workRowLabel)}>
                  <span {...stylex.props(sx.workVerb)}>Thought</span>
                </span>
                <span {...stylex.props(sx.workTrailing)}>
                  <span {...stylex.props(sx.workChevron)} aria-hidden="true">
                    {thoughtOpen ? "▾" : "▸"}
                  </span>
                </span>
              </button>
              {thoughtOpen && smoothThought.text.trim().length > 0 && (
                <div {...stylex.props(sx.workDetails)}>
                  <div {...stylex.props(sx.thoughtTrace)}>
                    <ChatMarkdown
                      text={smoothThought.text}
                      streaming={smoothThought.isRevealing}
                      variant="thinking"
                      onOpenFile={onOpenFileLink}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {toolCalls.map((tool) => (
            <WorkToolCallRow key={tool.id} tool={tool} workspaceCwd={workspaceCwd} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Interactive single-select & multi-select question card rendered inline in assistant turns.
 */
export function AskQuestionCard({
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
    <section {...stylex.props(sx.questionCard)} aria-label={question.title || "Agent question"}>
      {question.title && <div {...stylex.props(sx.questionTitle)}>{question.title}</div>}
      {question.questions.map((q) => {
        const chosen = selected[q.id] ?? [];
        return (
          <div key={q.id} {...stylex.props(sx.questionItem)}>
            <div {...stylex.props(sx.questionPrompt)}>{q.prompt}</div>
            {q.options.length > 0 && (
              <div
                {...stylex.props(sx.questionOptions)}
                role={q.multiSelect ? "group" : "radiogroup"}
                aria-label={q.prompt}
              >
                {q.options.map((opt) => {
                  const isPicked = chosen.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role={q.multiSelect ? "checkbox" : "radio"}
                      aria-checked={isPicked}
                      {...stylex.props(sx.questionOpt, isPicked && sx.questionOptSelected)}
                      onClick={() => toggleOption(q.id, opt.id, Boolean(q.multiSelect))}
                    >
                      <span {...stylex.props(sx.questionOptLabel)}>{opt.label}</span>
                      {opt.description && (
                        <span {...stylex.props(sx.questionOptDesc)}>{opt.description}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {q.allowOther && (
              <input
                type="text"
                {...stylex.props(sx.questionOtherInput)}
                aria-label={q.options.length > 0 ? `Other answer for ${q.prompt}` : q.prompt}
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
      <div {...stylex.props(sx.questionActions)}>
        <button
          type="button"
          {...stylex.props(sx.ctaSecondary, submitting && sx.ctaDisabled)}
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
          {...stylex.props(sx.ctaPrimary, submitting && sx.ctaDisabled)}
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
    </section>
  );
}

/**
 * Amber hairline banner indicating a turn interrupted by restart/disconnect, with Resume CTA.
 */
export function InterruptedBanner({
  reason,
  lastStep,
  onResume,
}: {
  readonly reason?: string | undefined;
  readonly lastStep?: string | undefined;
  readonly onResume?: (() => void) | undefined;
}) {
  return (
    <div {...stylex.props(sx.interruptedBanner)} role="status">
      <div {...stylex.props(sx.interruptedLead)}>
        <span {...stylex.props(sx.interruptedDot)} aria-hidden="true" />
        <div {...stylex.props(sx.interruptedBody)}>
          <div {...stylex.props(sx.interruptedTitle)}>
            {reason || "Turn interrupted when OpenAgents restarted"}
          </div>
          {lastStep && (
            <div {...stylex.props(sx.interruptedStep)}>Stopped during: {lastStep}</div>
          )}
        </div>
      </div>
      {onResume && (
        <button
          type="button"
          {...stylex.props(sx.interruptedResumeBtn)}
          onClick={onResume}
        >
          Resume
        </button>
      )}
    </div>
  );
}

/**
 * Right-aligned user message bubble with Copy/Delete actions and attachment chips.
 */
export function UserTimelineRow({
  message,
  highlighted,
  onDelete,
  onContextMenu,
}: {
  readonly message: TimelineMessage;
  readonly highlighted?: boolean | undefined;
  readonly onDelete?: (() => void) | undefined;
  readonly onContextMenu?: ((e: ReactMouseEvent<HTMLDivElement>) => void) | undefined;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      id={`msg-${message.id}`}
      {...stylex.props(sx.userWrap, highlighted && sx.highlighted)}
      onContextMenu={onContextMenu}
    >
      <div {...stylex.props(sx.userBubble)}>
        {message.attachments && message.attachments.length > 0 && (
          <div {...stylex.props(sx.userAttachments)}>
            {message.attachments.map((att) =>
              att.kind === "image" && att.dataUrl ? (
                <img
                  key={att.id}
                  src={att.dataUrl}
                  alt={att.name}
                  {...stylex.props(sx.userAttachThumb)}
                />
              ) : (
                <span key={att.id} {...stylex.props(sx.userAttachChip)}>
                  {att.name}
                </span>
              ),
            )}
          </div>
        )}
        {message.text}
      </div>
      <div {...stylex.props(sx.userActions)}>
        <button
          type="button"
          aria-label={copied ? "Copied message" : "Copy message"}
          {...stylex.props(sx.actionBtn)}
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
            aria-label="Delete message"
            {...stylex.props(sx.actionBtn)}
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
  onSecretProvided,
  onRoutineEnabled,
}: {
  readonly text: string;
  readonly streaming: boolean;
  readonly onStreamReveal?: (() => void) | undefined;
  readonly onOpenFileLink?: ((target: ChatFileLinkTarget) => void) | undefined;
  readonly onSecretProvided?: ((key: string) => void) | undefined;
  readonly onRoutineEnabled?: ((routine: RoutineRecord) => void) | undefined;
}) {
  const smooth = useSmoothStreamText(text, streaming, onStreamReveal);
  if (smooth.text.trim().length === 0) return null;
  return (
    <div {...stylex.props(sx.assistantProse)}>
      <ChatMarkdown
        text={smooth.text}
        streaming={smooth.isRevealing}
        onOpenFile={onOpenFileLink}
        onSecretProvided={onSecretProvided}
        onRoutineEnabled={onRoutineEnabled}
      />
    </div>
  );
}

/**
 * Borderless editorial assistant timeline row with TodoProgressCard, chronologically
 * interleaved WorkLogGroups & rich Markdown prose, AskQuestionCard, InterruptedBanner,
 * mid-turn error preservation, and completion footer actions.
 */
export function AssistantTimelineRow({
  message,
  conversationId,
  workspaceCwd,
  highlighted,
  onAnswerQuestion,
  onRetry,
  onResumeInterrupted,
  onStreamReveal,
  onOpenFileLink,
  onSecretProvided,
  onRoutineEnabled,
  onDelete,
  onContextMenu,
}: {
  readonly message: TimelineMessage;
  readonly conversationId?: string | undefined;
  readonly workspaceCwd?: string | undefined;
  readonly highlighted?: boolean | undefined;
  readonly onAnswerQuestion?: ((answer: AgyQuestionAnswer) => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onResumeInterrupted?: (() => void) | undefined;
  readonly onStreamReveal?: (() => void) | undefined;
  readonly onOpenFileLink?: ((target: ChatFileLinkTarget) => void) | undefined;
  readonly onSecretProvided?: ((key: string) => void) | undefined;
  readonly onRoutineEnabled?: ((routine: RoutineRecord) => void) | undefined;
  readonly onDelete?: (() => void) | undefined;
  readonly onContextMenu?: ((e: ReactMouseEvent<HTMLDivElement>) => void) | undefined;
}) {
  const [copied, setCopied] = useState(false);
  const toolCalls = message.toolCalls ?? [];
  const planSteps = message.planSteps ?? [];
  const parts = message.parts ?? [];
  const hasInterleavedParts = parts.length > 0;

  const { legacyBodyText, errorBannerText } = resolveAssistantErrorState(message);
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
      {...stylex.props(sx.assistantRow, highlighted && sx.highlighted)}
      onContextMenu={onContextMenu}
    >
      {planSteps.length > 0 && (
        <TodoProgressCard steps={planSteps} streaming={Boolean(message.streaming)} />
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
                workspaceCwd={workspaceCwd}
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
              onSecretProvided={onSecretProvided}
              onRoutineEnabled={onRoutineEnabled}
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
            workspaceCwd={workspaceCwd}
            onOpenFileLink={onOpenFileLink}
          />

          {hasProse && (
            <div {...stylex.props(sx.assistantProse)}>
              <ChatMarkdown
                text={smoothProse.text}
                streaming={smoothProse.isRevealing}
                onOpenFile={onOpenFileLink}
                onSecretProvided={onSecretProvided}
                onRoutineEnabled={onRoutineEnabled}
              />
            </div>
          )}
        </>
      )}

      {errorBannerText && (
        <div {...stylex.props(sx.errorBox)} role="alert">
          {errorBannerText}
        </div>
      )}

      {message.pendingQuestion && onAnswerQuestion && (
        <AskQuestionCard question={message.pendingQuestion} onSubmit={onAnswerQuestion} />
      )}

      {!message.streaming && message.interrupted && (
        <InterruptedBanner
          reason={message.interruptedReason}
          lastStep={message.interruptedLastStep}
          onResume={onResumeInterrupted}
        />
      )}

      {!message.streaming && (hasProse || Boolean(errorBannerText)) && (
        <div {...stylex.props(sx.metaFooter)}>
          {message.error && onRetry && (
            <button type="button" {...stylex.props(sx.actionBtn)} onClick={onRetry}>
              Retry
            </button>
          )}
          <button
            type="button"
            aria-label={copied ? "Copied response" : "Copy response"}
            {...stylex.props(sx.actionBtn)}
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
              aria-label="Delete response"
              {...stylex.props(sx.actionBtn)}
              onClick={onDelete}
              title="Delete message from history"
            >
              Delete
            </button>
          )}
          {message.durationSeconds !== undefined && (
            <span {...stylex.props(sx.metaMono)}>{message.durationSeconds.toFixed(1)}s</span>
          )}
          {message.modelLabel && <span>{message.modelLabel}</span>}
          {conversationId && (
            <span {...stylex.props(sx.metaMono)}>{conversationId.slice(0, 8)}</span>
          )}
        </div>
      )}
    </div>
  );
}

export interface TimelineMessagesDomProps extends TimelineMessagesProps {
  readonly onMessageContextMenu?:
    | ((e: ReactMouseEvent<HTMLDivElement>, message: TimelineMessage) => void)
    | undefined;
}

/**
 * Full chat timeline renderer in pure StyleX Coder Noir.
 */
export function TimelineMessages({
  messages,
  conversationId,
  workspaceCwd,
  highlightedMessageId,
  emptyTitle = "Start a conversation",
  emptySubtitle = "Ask anything about your workspace, attach files, or launch a task.",
  activeRunId,
  onAnswerQuestion,
  onRetryMessage,
  onResumeInterrupted,
  onDeleteMessage,
  onStreamReveal,
  onOpenFile,
  onSecretProvided,
  onRoutineEnabled,
  onMessageContextMenu,
}: TimelineMessagesDomProps) {
  if (messages.length === 0) {
    return (
      <section
        data-scroll-fade="vertical"
        {...stylex.props(sx.timeline)}
        aria-label="Conversation timeline"
      >
        <EmptyState title={emptyTitle} hint={emptySubtitle} />
      </section>
    );
  }

  return (
    <section
      data-scroll-fade="vertical"
      {...stylex.props(sx.timeline)}
      aria-label="Conversation timeline"
    >
      {messages.map((msg, idx) =>
        msg.role === "user" ? (
          <UserTimelineRow
            key={msg.id}
            message={msg}
            highlighted={msg.id === highlightedMessageId}
            onDelete={
              !activeRunId && onDeleteMessage ? () => onDeleteMessage(msg) : undefined
            }
            onContextMenu={
              onMessageContextMenu ? (e) => onMessageContextMenu(e, msg) : undefined
            }
          />
        ) : (
          <AssistantTimelineRow
            key={msg.id}
            message={msg}
            conversationId={conversationId}
            workspaceCwd={workspaceCwd}
            highlighted={msg.id === highlightedMessageId}
            onAnswerQuestion={onAnswerQuestion}
            onStreamReveal={onStreamReveal}
            onOpenFileLink={onOpenFile}
            onSecretProvided={onSecretProvided}
            onRoutineEnabled={onRoutineEnabled}
            onDelete={
              !msg.streaming && onDeleteMessage ? () => onDeleteMessage(msg) : undefined
            }
            onRetry={
              msg.error && !activeRunId && onRetryMessage
                ? () => onRetryMessage(msg, idx)
                : undefined
            }
            onResumeInterrupted={
              msg.interrupted && !activeRunId && onResumeInterrupted
                ? () => onResumeInterrupted(msg)
                : undefined
            }
            onContextMenu={
              onMessageContextMenu ? (e) => onMessageContextMenu(e, msg) : undefined
            }
          />
        ),
      )}
    </section>
  );
}
