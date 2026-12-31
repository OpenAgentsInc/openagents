import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import type { EmptyStateProps } from "../contracts/index.ts";

export type { EmptyStateProps };

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  stacked: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: noirSpace.xs,
    paddingBlock: noirSpace.xl,
  },
  inline: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.md,
    paddingBlock: noirSpace.lg,
    fontSize: noirType.md,
    color: noirColors.inkSecondary,
  },
  title: {
    fontSize: noirType.base,
    fontWeight: 500,
    color: noirColors.ink,
  },
  titleInline: {
    fontSize: noirType.md,
    fontWeight: 400,
    color: noirColors.inkSecondary,
  },
  hint: {
    fontSize: noirType.md,
    lineHeight: 1.45,
    color: noirColors.inkSecondary,
  },
  actionBtn: {
    borderWidth: 0,
    backgroundColor: "transparent",
    paddingBlock: noirSpace.xs,
    paddingInline: noirSpace.sm,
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
    transitionProperty: "color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  actionSpacer: {
    marginTop: noirSpace.xs,
  },
});

export function EmptyState({
  title,
  hint,
  actionLabel,
  onAction,
  layout = "stacked",
}: EmptyStateProps) {
  if (layout === "inline") {
    return (
      <div {...stylex.props(sx.inline)}>
        <span {...stylex.props(sx.titleInline)}>{title}</span>
        {actionLabel ? (
          <button
            type="button"
            {...stylex.props(sx.actionBtn)}
            onClick={onAction}
          >
            {actionLabel}
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div {...stylex.props(sx.stacked)}>
      <div {...stylex.props(sx.title)}>{title}</div>
      {hint ? <div {...stylex.props(sx.hint)}>{hint}</div> : null}
      {actionLabel ? (
        <button
          type="button"
          {...stylex.props(sx.actionBtn, sx.actionSpacer)}
          onClick={onAction}
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
