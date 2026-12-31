import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import type { ReactNode } from "react";
import type {
  BadgeContractProps,
  BadgeSize,
  BadgeTone,
  ChipContractProps,
  ChipVariant,
} from "../contracts/index.ts";

export type {
  BadgeContractProps,
  BadgeSize,
  BadgeTone,
  ChipContractProps,
  ChipVariant,
};

export interface BadgeProps extends BadgeContractProps {
  readonly children?: ReactNode | undefined;
  readonly leadingIcon?: ReactNode | undefined;
}

export interface ChipProps extends ChipContractProps {
  readonly leadingIcon?: ReactNode | undefined;
}

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  badge: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    borderRadius: noirRadii.sm,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderAlphaThin,
    backgroundColor: noirColors.surfaceTintSoft,
    color: noirColors.inkSecondary,
    fontFamily: noirType.sans,
    fontSize: noirType.xs,
    fontWeight: 500,
    lineHeight: 1.2,
    whiteSpace: "nowrap",
    flexShrink: 0,
  },
  badgeSmall: {
    paddingTop: "1px",
    paddingBottom: "1px",
    paddingLeft: "6px",
    paddingRight: "6px",
  },
  badgeNormal: {
    paddingTop: "2px",
    paddingBottom: "2px",
    paddingLeft: noirSpace.sm,
    paddingRight: noirSpace.sm,
  },
  toneNeutral: {
    backgroundColor: noirColors.surfaceTintSoft,
    borderColor: noirBorder.borderAlphaThin,
    color: noirColors.inkSecondary,
  },
  toneAccent: {
    backgroundColor: noirColors.surfaceActive,
    borderColor: noirBorder.borderSolidAlphaThin,
    color: noirColors.ink,
  },
  toneSuccess: {
    backgroundColor: noirColors.successBg,
    borderColor: noirColors.successBorder,
    color: noirColors.success,
  },
  toneWarning: {
    backgroundColor: noirColors.warningBg,
    borderColor: noirColors.warningBorder,
    color: noirColors.warning,
  },
  toneDanger: {
    backgroundColor: noirColors.dangerBg,
    borderColor: noirColors.dangerBorder,
    color: noirColors.danger,
  },
  toneInfo: {
    backgroundColor: noirColors.blueBg,
    borderColor: noirColors.blueBorder,
    color: noirColors.blue,
  },
  dot: {
    width: "5px",
    height: "5px",
    borderRadius: noirRadii.pill,
    backgroundColor: "currentColor",
    flexShrink: 0,
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderAlphaThin,
    backgroundColor: noirColors.raised,
    color: noirColors.ink,
    fontFamily: noirType.sans,
    fontWeight: 500,
    lineHeight: 1.25,
    whiteSpace: "nowrap",
    flexShrink: 0,
    transitionProperty: "background-color, border-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  chipInline: {
    borderRadius: "0.35em",
    paddingTop: "1px",
    paddingBottom: "1px",
    paddingLeft: "6px",
    paddingRight: "6px",
    fontSize: noirType.sm,
    fontFamily: noirType.mono,
  },
  chipFilter: {
    borderRadius: noirRadii.sm,
    height: "24px",
    paddingLeft: noirSpace.sm,
    paddingRight: noirSpace.sm,
    fontSize: noirType.sm,
  },
  chipInteractive: {
    cursor: noirCursor.control,
    backgroundColor: {
      default: noirColors.raised,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.input,
      },
    },
    borderColor: {
      default: noirBorder.borderAlphaThin,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirBorder.borderSolidAlphaThin,
      },
    },
  },
  chipActive: {
    backgroundColor: noirColors.surfaceActive,
    borderColor: noirBorder.borderStrongAlphaThin,
    color: noirColors.ink,
  },
  chipDisabled: {
    opacity: 0.55,
    pointerEvents: "none",
  },
  chipBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    fontSize: "inherit",
    fontWeight: "inherit",
    cursor: noirCursor.control,
  },
  chipDetail: {
    color: noirColors.inkSecondary,
    fontWeight: 400,
  },
  removeBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "16px",
    height: "16px",
    marginRight: "-3px",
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
    fontSize: noirType.sm,
    lineHeight: 1,
    cursor: noirCursor.control,
    padding: 0,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
});

function resolveToneStyle(tone: BadgeTone) {
  switch (tone) {
    case "accent":
      return sx.toneAccent;
    case "success":
      return sx.toneSuccess;
    case "warning":
      return sx.toneWarning;
    case "danger":
      return sx.toneDanger;
    case "info":
      return sx.toneInfo;
    default:
      return sx.toneNeutral;
  }
}

/**
 * Status and neutral `Badge` with `8px` radius and `thinPixel` alpha hairline.
 */
export function Badge({
  label,
  children,
  tone = "neutral",
  size = "normal",
  dot = false,
  leadingIcon,
  title,
  dataStatus,
}: BadgeProps) {
  const content = children ?? label;
  return (
    <span
      {...stylex.props(
        sx.badge,
        size === "small" ? sx.badgeSmall : sx.badgeNormal,
        resolveToneStyle(tone),
      )}
      title={title}
      data-status={dataStatus}
    >
      {dot ? <span {...stylex.props(sx.dot)} aria-hidden="true" /> : null}
      {leadingIcon ? <span aria-hidden="true">{leadingIcon}</span> : null}
      {content}
    </span>
  );
}

/**
 * Inline mention/file `Chip` (`0.35em` radius) and `8px` filter `Chip` with
 * `thinPixel` alpha hairline and optional remove action.
 */
export function Chip({
  label,
  detail,
  variant = "inline",
  active = false,
  disabled = false,
  removable = false,
  removeAriaLabel,
  leadingIcon,
  onPress,
  onRemove,
}: ChipProps) {
  const isInteractive = Boolean(onPress) && !disabled;

  return (
    <span
      data-active={active ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      data-chip-variant={variant}
      {...stylex.props(
        sx.chip,
        variant === "inline" ? sx.chipInline : sx.chipFilter,
        isInteractive && sx.chipInteractive,
        active && sx.chipActive,
        disabled && sx.chipDisabled,
      )}
    >
      {onPress ? (
        <button
          type="button"
          disabled={disabled}
          aria-pressed={active || undefined}
          onClick={() => {
            if (!disabled) onPress();
          }}
          {...stylex.props(sx.chipBtn)}
        >
          {leadingIcon ? <span aria-hidden="true">{leadingIcon}</span> : null}
          <span>{label}</span>
          {detail ? <span {...stylex.props(sx.chipDetail)}>{detail}</span> : null}
        </button>
      ) : (
        <>
          {leadingIcon ? <span aria-hidden="true">{leadingIcon}</span> : null}
          <span>{label}</span>
          {detail ? <span {...stylex.props(sx.chipDetail)}>{detail}</span> : null}
        </>
      )}
      {removable && onRemove ? (
        <button
          type="button"
          disabled={disabled}
          aria-label={removeAriaLabel ?? `Remove ${label}`}
          onClick={() => {
            if (!disabled) onRemove();
          }}
          {...stylex.props(sx.removeBtn)}
        >
          ×
        </button>
      ) : null}
    </span>
  );
}
