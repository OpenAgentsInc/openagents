import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirCursor,
  noirElevation,
  noirMotion,
  noirRadii,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import {
  Children,
  createContext,
  Fragment,
  isValidElement,
  type MouseEventHandler,
  type ReactNode,
  type Ref,
  useContext,
} from "react";
import type {
  ButtonContractProps,
  ButtonGroupContractProps,
  ButtonKind,
  ButtonSize,
  IconButtonContractProps,
} from "../contracts/index.ts";
import {
  resolveButtonHeightPx,
  resolveButtonPaddingPx,
} from "../models/buttonLogic.ts";

export type {
  ButtonContractProps,
  ButtonGroupContractProps,
  ButtonKind,
  ButtonSize,
  IconButtonContractProps,
};

export interface ButtonProps extends ButtonContractProps {
  readonly children?: ReactNode | undefined;
  readonly leadingIcon?: ReactNode | undefined;
  readonly trailingIcon?: ReactNode | undefined;
  readonly href?: string | undefined;
  readonly target?: string | undefined;
  readonly rel?: string | undefined;
  readonly onClick?: MouseEventHandler<HTMLButtonElement | HTMLAnchorElement> | undefined;
  readonly onMouseDown?: MouseEventHandler<HTMLButtonElement | HTMLAnchorElement> | undefined;
  readonly buttonRef?: Ref<HTMLButtonElement> | undefined;
  readonly anchorRef?: Ref<HTMLAnchorElement> | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "aria-pressed"?: boolean | undefined;
  readonly "aria-expanded"?: boolean | undefined;
  readonly "aria-haspopup"?: "menu" | "listbox" | "dialog" | "true" | "false" | undefined;
  readonly "aria-controls"?: string | undefined;
  readonly role?: string | undefined;
  readonly tabIndex?: number | undefined;
}

export interface IconButtonProps extends IconButtonContractProps {
  readonly icon?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
  readonly onClick?: MouseEventHandler<HTMLButtonElement> | undefined;
  readonly onMouseDown?: MouseEventHandler<HTMLButtonElement> | undefined;
  readonly buttonRef?: Ref<HTMLButtonElement> | undefined;
  readonly "aria-pressed"?: boolean | undefined;
  readonly "aria-expanded"?: boolean | undefined;
  readonly "aria-haspopup"?: "menu" | "listbox" | "dialog" | "true" | "false" | undefined;
  readonly "aria-controls"?: string | undefined;
  readonly tabIndex?: number | undefined;
}

export interface ButtonGroupProps extends ButtonGroupContractProps {
  readonly children?: ReactNode | undefined;
}

type GroupPosition = "only" | "first" | "middle" | "last";

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const ButtonGroupPositionContext = createContext<GroupPosition | null>(null);

const sx = stylex.create({
  base: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "6px",
    flexShrink: 0,
    borderWidth: 0,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: noirRadii.sm,
    fontFamily: noirType.sans,
    fontWeight: 500,
    lineHeight: 1,
    whiteSpace: "nowrap",
    textDecoration: "none",
    userSelect: "none",
    cursor: noirCursor.control,
    outlineWidth: {
      default: 0,
      ":focus-visible": "1px",
    },
    outlineStyle: {
      default: "none",
      ":focus-visible": "solid",
    },
    outlineColor: {
      default: "transparent",
      ":focus-visible": noirColors.focusRing,
    },
    outlineOffset: "-1px",
    transitionProperty: "background-color, border-color, color, opacity, box-shadow",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  cursorExternal: {
    cursor: noirCursor.external,
  },
  focusOffsetFilled: {
    outlineOffset: "2px",
  },
  heightPx: (height: number) => ({
    height: `${height}px`,
  }),
  squarePx: (size: number) => ({
    width: `${size}px`,
    height: `${size}px`,
    paddingLeft: 0,
    paddingRight: 0,
  }),
  paddingInlinePx: (left: number, right: number) => ({
    paddingLeft: `${left}px`,
    paddingRight: `${right}px`,
  }),
  negativeMarginInlinePx: (left: number, right: number) => ({
    marginLeft: left > 0 ? `-${left}px` : 0,
    marginRight: right > 0 ? `-${right}px` : 0,
  }),
  fontSmall: {
    fontSize: noirType.sm,
  },
  fontNormal: {
    fontSize: noirType.md,
  },
  radiusLarge: {
    borderRadius: noirRadii.md,
  },
  // Kinds
  primary: {
    backgroundColor: {
      default: noirColors.accent,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.accentHover,
      },
      ":active": noirColors.accentActive,
    },
    color: noirColors.onAccent,
    fontWeight: 600,
  },
  primaryOpen: {
    backgroundColor: noirColors.accentActive,
  },
  secondary: {
    backgroundColor: {
      default: noirColors.raised,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.input,
      },
      ":active": noirColors.surfaceActive,
    },
    backgroundClip: "padding-box",
    borderWidth: noirBorder.thinPixel,
    borderColor: {
      default: noirBorder.borderAlphaThin,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirBorder.borderSolidAlphaThin,
      },
    },
    boxShadow: noirElevation.shadowLow,
    color: noirColors.ink,
  },
  secondaryOpen: {
    backgroundColor: noirColors.input,
    borderColor: noirBorder.borderSolidAlphaThin,
  },
  ghost: {
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
      ":active": noirColors.surfaceActive,
    },
    borderWidth: noirBorder.thinPixel,
    borderStyle: "dashed",
    borderColor: {
      default: noirBorder.borderSolidAlphaThin,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirBorder.borderStrongAlphaThin,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
  },
  ghostOpen: {
    backgroundColor: noirColors.hover,
    color: noirColors.ink,
  },
  borderless: {
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
      ":active": noirColors.surfaceActive,
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
  },
  borderlessOpen: {
    backgroundColor: noirColors.hover,
    color: noirColors.ink,
  },
  muted: {
    backgroundColor: {
      default: noirColors.surfaceTintSoft,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
      ":active": noirColors.surfaceActive,
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
  },
  mutedOpen: {
    backgroundColor: noirColors.surfaceActive,
    color: noirColors.ink,
  },
  danger: {
    backgroundColor: {
      default: noirColors.dangerBg,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.dangerBgHover,
      },
      ":active": noirColors.dangerBgHover,
    },
    borderWidth: noirBorder.thinPixel,
    borderColor: noirColors.dangerBorder,
    color: noirColors.danger,
  },
  dangerOpen: {
    backgroundColor: noirColors.dangerBgHover,
  },
  dangerBorderless: {
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.dangerBg,
      },
      ":active": noirColors.dangerBgHover,
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.danger,
      },
    },
  },
  dangerBorderlessOpen: {
    backgroundColor: noirColors.dangerBg,
    color: noirColors.danger,
  },
  tab: {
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
  },
  tabActive: {
    backgroundColor: noirColors.rowSelected,
    color: noirColors.ink,
  },
  circle: {
    borderRadius: noirRadii.pill,
    backgroundColor: {
      default: noirColors.raised,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.input,
      },
      ":active": noirColors.surfaceActive,
    },
    backgroundClip: "padding-box",
    borderWidth: noirBorder.thinPixel,
    borderColor: {
      default: noirBorder.borderAlphaThin,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirBorder.borderSolidAlphaThin,
      },
    },
    color: noirColors.ink,
  },
  circleActive: {
    backgroundColor: noirColors.accent,
    borderColor: noirColors.accent,
    color: noirColors.onAccent,
  },
  disabled: {
    opacity: 0.6,
    pointerEvents: "none",
  },
  iconSlot: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  iconSmall: {
    width: "14px",
    height: "14px",
  },
  iconNormal: {
    width: "16px",
    height: "16px",
  },
  // ButtonGroup radius collapse
  group: {
    display: "inline-flex",
    alignItems: "stretch",
    borderRadius: noirRadii.sm,
  },
  groupDivider: {
    width: noirBorder.thinPixel,
    alignSelf: "stretch",
    backgroundColor: noirBorder.borderAlphaThin,
    flexShrink: 0,
  },
  groupFirst: {
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
  },
  groupMiddle: {
    borderRadius: 0,
  },
  groupLast: {
    borderTopLeftRadius: 0,
    borderBottomLeftRadius: 0,
  },
});

const FILLED_KINDS = new Set<ButtonKind>([
  "primary",
  "secondary",
  "danger",
  "circle",
]);

function resolveKindStyle(kind: ButtonKind) {
  switch (kind) {
    case "primary":
      return sx.primary;
    case "secondary":
      return sx.secondary;
    case "ghost":
      return sx.ghost;
    case "borderless":
      return sx.borderless;
    case "muted":
      return sx.muted;
    case "danger":
      return sx.danger;
    case "danger-borderless":
      return sx.dangerBorderless;
    case "tab":
      return sx.tab;
    case "circle":
      return sx.circle;
  }
}

function resolveOpenOrActiveStyle(kind: ButtonKind, active: boolean, menuOpen: boolean) {
  if (!active && !menuOpen) return null;
  switch (kind) {
    case "primary":
      return sx.primaryOpen;
    case "secondary":
      return sx.secondaryOpen;
    case "ghost":
      return sx.ghostOpen;
    case "borderless":
      return sx.borderlessOpen;
    case "muted":
      return sx.mutedOpen;
    case "danger":
      return sx.dangerOpen;
    case "danger-borderless":
      return sx.dangerBorderlessOpen;
    case "tab":
      return sx.tabActive;
    case "circle":
      return active ? sx.circleActive : sx.secondaryOpen;
  }
}

function resolveGroupPositionStyle(position: GroupPosition | null) {
  switch (position) {
    case "first":
      return sx.groupFirst;
    case "middle":
      return sx.groupMiddle;
    case "last":
      return sx.groupLast;
    default:
      return null;
  }
}

/**
 * Canonical 9-kind Coder Noir StyleX Button with 4 desktop/touch sizes,
 * optical `-2px` icon-adjacent padding trim, `noInvisiblePadding` flush alignment,
 * asymmetric hover decay (`0s` in / `150ms` out), and `data-active` /
 * `data-menu-open` / `data-disabled` state contracts.
 */
export function Button({
  label,
  children,
  kind = "secondary",
  size = "normal",
  touch = false,
  disabled = false,
  active = false,
  menuOpen = false,
  noInvisiblePadding = false,
  external = false,
  leadingIcon,
  trailingIcon,
  href,
  target,
  rel,
  ariaLabel,
  ariaPressed,
  ariaExpanded,
  ariaHaspopup,
  title,
  type = "button",
  id,
  onPress,
  onClick,
  onMouseDown,
  buttonRef,
  anchorRef,
  "aria-label": ariaLabelAttr,
  "aria-pressed": ariaPressedAttr,
  "aria-expanded": ariaExpandedAttr,
  "aria-haspopup": ariaHaspopupAttr,
  "aria-controls": ariaControls,
  role,
  tabIndex,
}: ButtonProps) {
  const groupPosition = useContext(ButtonGroupPositionContext);
  const content = children ?? label;
  const isCircle = kind === "circle";
  const hasLeading = Boolean(leadingIcon);
  const hasTrailing = Boolean(trailingIcon);
  const iconOnly = isCircle || (content == null && (hasLeading || hasTrailing));

  const heightPx = resolveButtonHeightPx(size, touch);
  const padding = resolveButtonPaddingPx(size, {
    hasLeadingIcon: hasLeading,
    hasTrailingIcon: hasTrailing,
    iconOnly,
  });

  const resolvedAriaLabel = ariaLabelAttr ?? ariaLabel;
  const resolvedAriaPressed = ariaPressedAttr ?? ariaPressed;
  const resolvedAriaExpanded = ariaExpandedAttr ?? ariaExpanded;
  const resolvedAriaHaspopup = ariaHaspopupAttr ?? ariaHaspopup;
  const iconSizeStyle =
    size === "small" || size === "medium" ? sx.iconSmall : sx.iconNormal;

  const styleArgs = [
    sx.base,
    external && sx.cursorExternal,
    FILLED_KINDS.has(kind) && sx.focusOffsetFilled,
    size === "small" || size === "medium" ? sx.fontSmall : sx.fontNormal,
    size === "large" && !isCircle && sx.radiusLarge,
    iconOnly ? sx.squarePx(heightPx) : sx.heightPx(heightPx),
    !iconOnly && sx.paddingInlinePx(padding.left, padding.right),
    noInvisiblePadding &&
      !iconOnly &&
      sx.negativeMarginInlinePx(padding.left, padding.right),
    resolveKindStyle(kind),
    resolveOpenOrActiveStyle(kind, active, menuOpen),
    resolveGroupPositionStyle(groupPosition),
    disabled && sx.disabled,
  ] as const;

  const inner = (
    <>
      {leadingIcon ? (
        <span {...stylex.props(sx.iconSlot, iconSizeStyle)} aria-hidden="true">
          {leadingIcon}
        </span>
      ) : null}
      {content}
      {trailingIcon ? (
        <span {...stylex.props(sx.iconSlot, iconSizeStyle)} aria-hidden="true">
          {trailingIcon}
        </span>
      ) : null}
    </>
  );

  if (href) {
    return (
      <a
        ref={anchorRef}
        id={id}
        href={disabled ? undefined : href}
        target={target ?? (external ? "_blank" : undefined)}
        rel={rel ?? (external ? "noopener noreferrer" : undefined)}
        title={title}
        role={role}
        tabIndex={disabled ? -1 : tabIndex}
        aria-label={resolvedAriaLabel}
        aria-disabled={disabled || undefined}
        data-disabled={disabled ? "true" : undefined}
        data-active={active ? "true" : undefined}
        data-menu-open={menuOpen ? "true" : undefined}
        {...stylex.props(...styleArgs)}
        onMouseDown={onMouseDown}
        onClick={(event) => {
          if (disabled) {
            event.preventDefault();
            return;
          }
          onClick?.(event);
          onPress?.();
        }}
      >
        {inner}
      </a>
    );
  }

  return (
    <button
      ref={buttonRef}
      id={id}
      type={type}
      disabled={disabled}
      title={title}
      role={role}
      tabIndex={tabIndex}
      aria-label={resolvedAriaLabel}
      aria-pressed={resolvedAriaPressed}
      aria-expanded={resolvedAriaExpanded}
      aria-haspopup={resolvedAriaHaspopup}
      aria-controls={ariaControls}
      data-disabled={disabled ? "true" : undefined}
      data-active={active ? "true" : undefined}
      data-menu-open={menuOpen ? "true" : undefined}
      {...stylex.props(...styleArgs)}
      onMouseDown={onMouseDown}
      onClick={(event) => {
        if (disabled) return;
        onClick?.(event);
        onPress?.();
      }}
    >
      {inner}
    </button>
  );
}

/**
 * Square icon-only button matching the 4-step desktop/touch height scale.
 * Always requires an explicit `ariaLabel`.
 */
export function IconButton({
  ariaLabel,
  icon,
  children,
  kind = "borderless",
  size = "normal",
  touch = false,
  disabled = false,
  active = false,
  menuOpen = false,
  noInvisiblePadding = false,
  title,
  type = "button",
  id,
  onPress,
  onClick,
  onMouseDown,
  buttonRef,
  ariaPressed,
  ariaExpanded,
  ariaHaspopup,
  "aria-pressed": ariaPressedAttr,
  "aria-expanded": ariaExpandedAttr,
  "aria-haspopup": ariaHaspopupAttr,
  "aria-controls": ariaControls,
  tabIndex,
}: IconButtonProps) {
  const groupPosition = useContext(ButtonGroupPositionContext);
  const heightPx = resolveButtonHeightPx(size, touch);
  const iconContent = icon ?? children;
  const iconSizeStyle =
    size === "small" || size === "medium" ? sx.iconSmall : sx.iconNormal;
  const flushTrim = Math.max(0, Math.round((heightPx - (size === "small" || size === "medium" ? 14 : 16)) / 2));

  return (
    <button
      ref={buttonRef}
      id={id}
      type={type}
      disabled={disabled}
      title={title}
      tabIndex={tabIndex}
      aria-label={ariaLabel}
      aria-pressed={ariaPressedAttr ?? ariaPressed}
      aria-expanded={ariaExpandedAttr ?? ariaExpanded}
      aria-haspopup={ariaHaspopupAttr ?? ariaHaspopup}
      aria-controls={ariaControls}
      data-disabled={disabled ? "true" : undefined}
      data-active={active ? "true" : undefined}
      data-menu-open={menuOpen ? "true" : undefined}
      {...stylex.props(
        sx.base,
        FILLED_KINDS.has(kind) && sx.focusOffsetFilled,
        sx.squarePx(heightPx),
        noInvisiblePadding && sx.negativeMarginInlinePx(flushTrim, flushTrim),
        resolveKindStyle(kind),
        resolveOpenOrActiveStyle(kind, active, menuOpen),
        resolveGroupPositionStyle(groupPosition),
        disabled && sx.disabled,
      )}
      onMouseDown={onMouseDown}
      onClick={(event) => {
        if (disabled) return;
        onClick?.(event);
        onPress?.();
      }}
    >
      <span {...stylex.props(sx.iconSlot, iconSizeStyle)} aria-hidden="true">
        {iconContent}
      </span>
    </button>
  );
}

/**
 * Splits adjacent `Button` / `IconButton` controls into a single joined bar,
 * collapsing inner corner radii and inserting a `thinPixel` hairline divider.
 */
export function ButtonGroup({ children, ariaLabel }: ButtonGroupProps) {
  const items = Children.toArray(children);

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      {...stylex.props(sx.group)}
    >
      {items.map((child, index) => {
        const position: GroupPosition =
          items.length === 1
            ? "only"
            : index === 0
              ? "first"
              : index === items.length - 1
                ? "last"
                : "middle";
        const key = isValidElement(child) && child.key != null ? child.key : index;
        return (
          <Fragment key={key}>
            {index > 0 ? <span {...stylex.props(sx.groupDivider)} aria-hidden="true" /> : null}
            <ButtonGroupPositionContext.Provider value={position}>
              {child}
            </ButtonGroupPositionContext.Provider>
          </Fragment>
        );
      })}
    </div>
  );
}
