import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import type { SearchInputProps } from "../contracts/index.ts";

export type { SearchInputProps };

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
    cursor: "default",
  },
  clear: {
    position: "absolute",
    right: noirSpace.xs,
    width: "22px",
    height: "22px",
    borderWidth: 0,
    borderRadius: noirRadii.xs,
    backgroundColor: "transparent",
    color: {
      default: noirColors.inkSecondary,
      ":hover": noirColors.ink,
    },
    fontSize: noirType.base,
    lineHeight: 1,
    cursor: "pointer",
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
    <div {...stylex.props(sx.wrap)}>
      <input
        type="text"
        disabled={disabled}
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
