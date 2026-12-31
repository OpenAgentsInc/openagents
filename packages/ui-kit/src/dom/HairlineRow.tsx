import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import type { ReactNode } from "react";
import type { HairlineRowContractProps } from "../contracts/index.ts";
import { useCrampedRow } from "./useCrampedRow.ts";

export interface HairlineRowProps extends HairlineRowContractProps {
  readonly trailing?: ReactNode;
  readonly cramped?: boolean | undefined;
}

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  row: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: noirSpace.md,
    paddingBlock: noirSpace.md,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
    borderRadius: noirRadii.xs,
    transitionProperty: "background-color, outline-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  rowInteractive: {
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hoverSubtle,
      },
    },
  },
  rowSelected: {
    backgroundColor: noirColors.rowSelected,
  },
  rowFocused: {
    outlineWidth: "1px",
    outlineStyle: "solid",
    outlineColor: noirColors.focusRing,
    outlineOffset: "-1px",
  },
  mainStatic: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.xs,
  },
  mainInteractive: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.xs,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    cursor: noirCursor.control,
  },
  mainDisabled: {
    opacity: 0.45,
    cursor: noirCursor.control,
  },
  titleLine: {
    display: "flex",
    alignItems: "baseline",
    gap: noirSpace.sm,
    minWidth: 0,
  },
  title: {
    fontSize: noirType.base,
    fontWeight: 550,
    color: noirColors.ink,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  titleCramped: {
    textOverflow: "clip",
  },
  badge: {
    fontSize: noirType.xs,
    fontWeight: 500,
    color: noirColors.inkSecondary,
    flexShrink: 0,
  },
  subtitle: {
    fontSize: noirType.sm,
    lineHeight: 1.45,
    color: noirColors.inkSecondary,
    wordBreak: "break-word",
  },
  meta: {
    fontSize: noirType.sm,
    color: noirColors.inkSecondary,
  },
  trailing: {
    display: "inline-flex",
    alignItems: "center",
    gap: noirSpace.sm,
    flexShrink: 0,
  },
});

export function HairlineRow({
  title,
  subtitle,
  meta,
  badge,
  trailing,
  onPress,
  ariaExpanded,
  selected = false,
  focused = false,
  disabled = false,
  cramped,
}: HairlineRowProps) {
  const { containerRef, titleRef, trailingRef, isCramped: measuredCramped } = useCrampedRow({
    disabled: cramped !== undefined,
  });
  const isCramped = cramped ?? measuredCramped;

  const body = (
    <>
      <div {...stylex.props(sx.titleLine)}>
        <span
          ref={titleRef}
          data-cramped-title="true"
          {...stylex.props(sx.title, isCramped && sx.titleCramped)}
        >
          {title}
        </span>
        {badge ? (
          <span data-cramped-badge="true" {...stylex.props(sx.badge)}>
            {badge}
          </span>
        ) : null}
      </div>
      {subtitle ? <div {...stylex.props(sx.subtitle)}>{subtitle}</div> : null}
      {meta ? <div {...stylex.props(sx.meta)}>{meta}</div> : null}
    </>
  );

  return (
    <div
      ref={containerRef}
      data-list-row="true"
      data-cramped={isCramped ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-focused={focused ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      {...stylex.props(
        sx.row,
        Boolean(onPress) && !disabled && sx.rowInteractive,
        selected && sx.rowSelected,
        focused && sx.rowFocused,
      )}
    >
      {onPress ? (
        <button
          type="button"
          disabled={disabled}
          aria-expanded={ariaExpanded}
          data-selected={selected ? "true" : undefined}
          data-focused={focused ? "true" : undefined}
          data-disabled={disabled ? "true" : undefined}
          {...stylex.props(sx.mainInteractive, disabled && sx.mainDisabled)}
          onClick={onPress}
        >
          {body}
        </button>
      ) : (
        <div {...stylex.props(sx.mainStatic)}>{body}</div>
      )}
      {trailing ? (
        <div ref={trailingRef} data-cramped-trailing="true" {...stylex.props(sx.trailing)}>
          {trailing}
        </div>
      ) : null}
    </div>
  );
}
