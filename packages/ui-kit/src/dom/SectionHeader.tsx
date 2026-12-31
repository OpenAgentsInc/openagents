import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import type { SectionHeaderProps } from "../contracts/index.ts";

export type { SectionHeaderProps };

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
      ":hover": noirColors.accentHover,
      ":active": noirColors.accentActive,
    },
    color: noirColors.onAccent,
    fontSize: noirType.sm,
    fontWeight: 600,
    cursor: "pointer",
    transitionProperty: "background-color, opacity",
    transitionDuration: noirMotion.fast,
  },
  textBtn: {
    borderWidth: 0,
    backgroundColor: "transparent",
    paddingBlock: noirSpace.xs,
    paddingInline: noirSpace.sm,
    color: {
      default: noirColors.inkSecondary,
      ":hover": noirColors.ink,
    },
    fontSize: noirType.sm,
    fontWeight: 500,
    cursor: "pointer",
    transitionProperty: "color, opacity",
    transitionDuration: noirMotion.fast,
  },
  disabled: {
    opacity: 0.45,
    cursor: "default",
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
