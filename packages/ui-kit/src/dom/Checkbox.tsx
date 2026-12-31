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
import { useId } from "react";
import type { CheckboxContractProps, CheckboxSize } from "../contracts/index.ts";

export type { CheckboxContractProps, CheckboxSize };
export type CheckboxProps = CheckboxContractProps;

const sx = stylex.create({
  wrapper: {
    display: "inline-flex",
    alignItems: "flex-start",
    gap: noirSpace.sm,
    userSelect: "none",
    cursor: noirCursor.control,
  },
  wrapperDisabled: {
    opacity: 0.5,
    pointerEvents: "none",
  },
  box: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    padding: 0,
    marginTop: "2px",
    borderRadius: "4px",
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: {
      default: noirBorder.borderStrongThin,
      ":hover": noirColors.ink,
    },
    backgroundColor: {
      default: noirColors.input,
      ":hover": noirColors.raised,
    },
    color: noirColors.onAccent,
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
    outlineOffset: "2px",
    transitionProperty: "background-color, border-color, opacity",
    transitionDuration: noirMotion.fast,
    transitionTimingFunction: noirMotion.fastOut,
  },
  boxNormal: {
    width: "14px",
    height: "14px",
  },
  boxSmall: {
    width: "12px",
    height: "12px",
    borderRadius: "3px",
  },
  boxFilled: {
    backgroundColor: {
      default: noirColors.accent,
      ":hover": noirColors.accentHover,
    },
    borderColor: noirColors.accent,
  },
  boxDisabled: {
    opacity: 0.5,
  },
  copy: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  label: {
    fontFamily: noirType.sans,
    fontSize: noirType.sm,
    fontWeight: 500,
    lineHeight: 1.35,
    color: noirColors.ink,
    cursor: noirCursor.control,
  },
  description: {
    fontFamily: noirType.sans,
    fontSize: noirType.xs,
    lineHeight: 1.4,
    color: noirColors.inkSecondary,
  },
  standaloneWrap: {
    display: "inline-flex",
    alignItems: "center",
    borderRadius: noirRadii.xs,
  },
});

/**
 * Accessible `14×14px` (`12×12px` small) Coder Noir Checkbox with
 * `aria-checked="mixed"` indeterminate support and `opacity: 0.5` disabled state.
 */
export function Checkbox({
  checked,
  indeterminate = false,
  onCheckedChange,
  label,
  description,
  ariaLabel,
  size = "normal",
  disabled = false,
  id,
}: CheckboxProps) {
  const autoId = useId();
  const controlId = id ?? autoId;
  const labelId = `${controlId}-label`;
  const descId = `${controlId}-desc`;
  const isFilled = checked || indeterminate;
  const iconDimension = size === "small" ? 8 : 10;

  const toggle = () => {
    if (disabled) return;
    onCheckedChange?.(indeterminate ? true : !checked);
  };

  const buttonEl = (
    <button
      id={controlId}
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={!label ? (ariaLabel ?? "Checkbox") : ariaLabel}
      aria-labelledby={label && !ariaLabel ? labelId : undefined}
      aria-describedby={description ? descId : undefined}
      disabled={disabled}
      data-checked={checked ? "true" : undefined}
      data-indeterminate={indeterminate ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      onClick={toggle}
      {...stylex.props(
        sx.box,
        size === "small" ? sx.boxSmall : sx.boxNormal,
        isFilled && sx.boxFilled,
        !label && disabled && sx.boxDisabled,
      )}
    >
      {indeterminate ? (
        <svg
          aria-hidden="true"
          width={iconDimension}
          height={iconDimension}
          viewBox="0 0 10 10"
          fill="none"
        >
          <path
            d="M2 5H8"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      ) : checked ? (
        <svg
          aria-hidden="true"
          width={iconDimension}
          height={iconDimension}
          viewBox="0 0 10 10"
          fill="none"
        >
          <path
            d="M2 5.2L4.1 7.3L8.2 2.8"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </button>
  );

  if (!label && !description) {
    return <span {...stylex.props(sx.standaloneWrap)}>{buttonEl}</span>;
  }

  return (
    <div
      data-disabled={disabled ? "true" : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          toggle();
        }
      }}
      {...stylex.props(sx.wrapper, disabled && sx.wrapperDisabled)}
    >
      {buttonEl}
      <div {...stylex.props(sx.copy)}>
        {label ? (
          <label
            id={labelId}
            htmlFor={controlId}
            {...stylex.props(sx.label)}
          >
            {label}
          </label>
        ) : null}
        {description ? (
          <span id={descId} {...stylex.props(sx.description)}>
            {description}
          </span>
        ) : null}
      </div>
    </div>
  );
}
