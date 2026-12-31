import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import type { SectionHeaderProps } from "../contracts/index.ts";

export type { SectionHeaderProps };

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.md,
    paddingBottom: noirSpace.md,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
  },
  titleGroup: {
    display: "inline-flex",
    alignItems: "baseline",
    gap: noirSpace.sm,
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontSize: noirType.md,
    fontWeight: 600,
    color: noirColors.ink,
  },
  count: {
    fontSize: noirType.sm,
    color: noirColors.inkSecondary,
  },
  primaryBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    height: "32px",
    paddingInline: noirSpace.lg,
    borderWidth: 0,
    borderRadius: noirRadii.pill,
    backgroundColor: {
      default: noirColors.accent,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.accentHover,
      },
      ":active": noirColors.accentActive,
    },
    color: noirColors.onAccent,
    fontSize: noirType.sm,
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
  textBtn: {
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
    transitionProperty: "color, opacity",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  disabled: {
    opacity: 0.45,
    cursor: noirCursor.control,
  },
});

export function SectionHeader({
  title,
  count,
  actionLabel,
  onAction,
  actionDisabled = false,
  actionVariant = "primary",
  showAction = true,
}: SectionHeaderProps) {
  return (
    <div {...stylex.props(sx.header)}>
      <div {...stylex.props(sx.titleGroup)}>
        <h2 {...stylex.props(sx.title)}>{title}</h2>
        {typeof count === "number" && count > 0 ? (
          <span {...stylex.props(sx.count)}>{count}</span>
        ) : null}
      </div>
      {showAction && actionLabel ? (
        <button
          type="button"
          disabled={actionDisabled}
          data-disabled={actionDisabled ? "true" : undefined}
          {...stylex.props(
            actionVariant === "text" ? sx.textBtn : sx.primaryBtn,
            actionDisabled && sx.disabled,
          )}
          onClick={onAction}
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
