import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
} from "@openagentsinc/design-tokens/tokens.stylex";
import type { SwitchProps } from "../contracts/index.ts";

export type { SwitchProps };

const sx = stylex.create({
  track: {
    position: "relative",
    width: "34px",
    height: "20px",
    borderRadius: noirRadii.pill,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: noirColors.card,
    cursor: noirCursor.control,
    flexShrink: 0,
    padding: 0,
    transitionProperty: "background-color, border-color, opacity",
    transitionDuration: noirMotion.fast,
    transitionTimingFunction: noirMotion.fastOut,
  },
  trackChecked: {
    backgroundColor: noirColors.accent,
    borderColor: noirColors.accent,
  },
  trackDisabled: {
    opacity: 0.45,
    cursor: noirCursor.control,
  },
  thumb: {
    position: "absolute",
    top: "2px",
    left: "2px",
    width: "14px",
    height: "14px",
    borderRadius: noirRadii.pill,
    backgroundColor: noirColors.inkMuted,
    transitionProperty: "transform, background-color",
    transitionDuration: noirMotion.fast,
    transitionTimingFunction: noirMotion.expoOut,
  },
  thumbChecked: {
    transform: "translateX(14px)",
    backgroundColor: noirColors.onAccent,
  },
});

export function Switch({
  checked,
  onCheckedChange,
  ariaLabel,
  disabled = false,
  id,
}: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      data-checked={checked ? "true" : undefined}
      data-active={checked ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      {...stylex.props(
        sx.track,
        checked && sx.trackChecked,
        disabled && sx.trackDisabled,
      )}
      onClick={() => {
        if (!disabled) {
          onCheckedChange?.(!checked);
        }
      }}
    >
      <span {...stylex.props(sx.thumb, checked && sx.thumbChecked)} />
    </button>
  );
}
