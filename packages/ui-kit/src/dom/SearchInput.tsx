import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import type { SearchInputProps } from "../contracts/index.ts";

export type { SearchInputProps };

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  wrap: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    minWidth: "180px",
    flex: "0 1 220px",
  },
  input: {
    width: "100%",
    height: "30px",
    paddingLeft: noirSpace.md,
    paddingRight: noirSpace.xl,
    borderRadius: noirRadii.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.borderSubtle,
      ":focus": noirColors.borderStrong,
    },
    backgroundColor: noirColors.shell,
    color: noirColors.ink,
    fontSize: noirType.sm,
    fontFamily: noirType.sans,
    outline: "none",
    transitionProperty: "border-color",
    transitionDuration: noirMotion.fast,
  },
  inputDisabled: {
    opacity: 0.45,
    cursor: noirCursor.control,
  },
  clear: {
    position: "absolute",
    right: noirSpace.xs,
    width: "22px",
    height: "22px",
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
    fontSize: noirType.base,
    lineHeight: 1,
    cursor: noirCursor.control,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
});

export function SearchInput({
  value,
  onChange,
  placeholder = "Search…",
  ariaLabel,
  clearAriaLabel = "Clear search",
  disabled = false,
}: SearchInputProps) {
  return (
    <div {...stylex.props(sx.wrap)} data-disabled={disabled ? "true" : undefined}>
      <input
        type="text"
        disabled={disabled}
        data-disabled={disabled ? "true" : undefined}
        {...stylex.props(sx.input, disabled && sx.inputDisabled)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
      />
      {value && !disabled ? (
        <button
          type="button"
          {...stylex.props(sx.clear)}
          aria-label={clearAriaLabel}
          onClick={() => onChange?.("")}
        >
          ×
        </button>
      ) : null}
    </div>
  );
}
