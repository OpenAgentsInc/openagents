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
import type {
  ChangeEventHandler,
  FocusEventHandler,
  KeyboardEventHandler,
  ReactNode,
  Ref,
} from "react";
import type { InputContractProps, InputSize } from "../contracts/index.ts";

export type { InputContractProps, InputSize };

export interface InputProps extends InputContractProps {
  readonly leadingAdornment?: ReactNode | undefined;
  readonly trailingAdornment?: ReactNode | undefined;
  readonly onChange?: ChangeEventHandler<HTMLInputElement> | undefined;
  readonly onFocus?: FocusEventHandler<HTMLInputElement> | undefined;
  readonly onBlur?: FocusEventHandler<HTMLInputElement> | undefined;
  readonly onKeyDown?: KeyboardEventHandler<HTMLInputElement> | undefined;
  readonly inputRef?: Ref<HTMLInputElement> | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly autoCorrect?: string | undefined;
  readonly autoCapitalize?: string | undefined;
  readonly spellCheck?: boolean | undefined;
  readonly required?: boolean | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "aria-describedby"?: string | undefined;
}

const INPUT_HEIGHT_PX: Readonly<Record<InputSize, number>> = {
  small: 26,
  medium: 28,
  normal: 32,
  large: 44,
  xlarge: 48,
};

const INPUT_TOUCH_HEIGHT_PX: Readonly<Record<InputSize, number>> = {
  small: 30,
  medium: 32,
  normal: 36,
  large: 44,
  xlarge: 48,
};

const sx = stylex.create({
  shell: {
    width: "100%",
    display: "flex",
    alignItems: "center",
    gap: noirSpace.xs,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: {
      default: noirBorder.borderThin,
      ":hover": noirBorder.borderStrongThin,
      ":focus-within": noirBorder.borderStrongThin,
    },
    backgroundColor: noirColors.input,
    color: noirColors.ink,
    outlineWidth: {
      default: 0,
      ":focus-within": "1px",
    },
    outlineStyle: {
      default: "none",
      ":focus-within": "solid",
    },
    outlineColor: {
      default: "transparent",
      ":focus-within": noirColors.focusRing,
    },
    outlineOffset: "-1px",
    transitionProperty: "border-color, background-color, outline-color",
    transitionDuration: noirMotion.fast,
    transitionTimingFunction: noirMotion.fastOut,
  },
  bareInput: {
    width: "100%",
    minWidth: 0,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: {
      default: noirBorder.borderThin,
      ":hover": noirBorder.borderStrongThin,
      ":focus": noirBorder.borderStrongThin,
    },
    backgroundColor: noirColors.input,
    color: noirColors.ink,
    fontFamily: noirType.sans,
    fontFeatureSettings: '"calt" 0',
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
    transitionProperty: "border-color, background-color, outline-color",
    transitionDuration: noirMotion.fast,
    transitionTimingFunction: noirMotion.fastOut,
  },
  innerInput: {
    flex: 1,
    minWidth: 0,
    height: "100%",
    backgroundColor: "transparent",
    borderWidth: 0,
    outline: "none",
    color: noirColors.ink,
    fontFamily: noirType.sans,
    fontFeatureSettings: '"calt" 0',
  },
  heightPx: (height: number) => ({
    height: `${height}px`,
  }),
  sizeSmall: {
    paddingLeft: noirSpace.sm,
    paddingRight: noirSpace.sm,
    borderRadius: noirRadii.xs,
    fontSize: noirType.sm,
  },
  sizeMedium: {
    paddingLeft: "10px",
    paddingRight: "10px",
    borderRadius: noirRadii.xs,
    fontSize: noirType.sm,
  },
  sizeNormal: {
    paddingLeft: noirSpace.md,
    paddingRight: noirSpace.md,
    borderRadius: noirRadii.sm,
    fontSize: noirType.md,
  },
  sizeLarge: {
    paddingLeft: "14px",
    paddingRight: "14px",
    borderRadius: noirRadii.md,
    fontSize: noirType.base,
  },
  sizeXlarge: {
    paddingLeft: noirSpace.lg,
    paddingRight: noirSpace.lg,
    borderRadius: noirRadii.md,
    fontSize: noirType.prose,
  },
  innerFontSmall: {
    fontSize: noirType.sm,
  },
  innerFontNormal: {
    fontSize: noirType.md,
  },
  innerFontLarge: {
    fontSize: noirType.base,
  },
  innerFontXlarge: {
    fontSize: noirType.prose,
  },
  monospace: {
    fontFamily: noirType.mono,
  },
  invalid: {
    borderColor: noirColors.dangerBorder,
  },
  disabled: {
    opacity: 0.55,
    cursor: noirCursor.control,
  },
  adornment: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    color: noirColors.inkSecondary,
  },
});

function resolveSizeStyle(size: InputSize) {
  switch (size) {
    case "small":
      return sx.sizeSmall;
    case "medium":
      return sx.sizeMedium;
    case "normal":
      return sx.sizeNormal;
    case "large":
      return sx.sizeLarge;
    case "xlarge":
      return sx.sizeXlarge;
  }
}

function resolveInnerFontStyle(size: InputSize) {
  switch (size) {
    case "small":
    case "medium":
      return sx.innerFontSmall;
    case "normal":
      return sx.innerFontNormal;
    case "large":
      return sx.innerFontLarge;
    case "xlarge":
      return sx.innerFontXlarge;
  }
}

/**
 * Canonical single-line Coder Noir Input across 5 height tiers (`small: 26px`,
 * `medium: 28px`, `normal: 32px` / `36px` touch, `large: 44px` with `10px`
 * radius, `xlarge: 48px`) with `thinPixel` borders, `outline-offset: -1px`,
 * and `"calt" 0` ligature suppression.
 */
export function Input({
  value,
  defaultValue,
  onChangeValue,
  onChange,
  onFocus,
  onBlur,
  onKeyDown,
  placeholder,
  ariaLabel,
  "aria-label": ariaLabelAttr,
  "aria-describedby": ariaDescribedBy,
  size = "normal",
  touch = false,
  monospace = false,
  disabled = false,
  readOnly = false,
  invalid = false,
  type = "text",
  name,
  id,
  autoComplete,
  autoCorrect,
  autoCapitalize,
  spellCheck,
  autoFocus,
  required,
  maxLength,
  leadingAdornment,
  trailingAdornment,
  inputRef,
}: InputProps) {
  const heightPx = touch ? INPUT_TOUCH_HEIGHT_PX[size] : INPUT_HEIGHT_PX[size];
  const resolvedAriaLabel = ariaLabelAttr ?? ariaLabel;

  const handleChange: ChangeEventHandler<HTMLInputElement> = (event) => {
    onChange?.(event);
    onChangeValue?.(event.target.value);
  };

  if (leadingAdornment || trailingAdornment) {
    return (
      <div
        data-disabled={disabled ? "true" : undefined}
        data-invalid={invalid ? "true" : undefined}
        {...stylex.props(
          sx.shell,
          sx.heightPx(heightPx),
          resolveSizeStyle(size),
          invalid && sx.invalid,
          disabled && sx.disabled,
        )}
      >
        {leadingAdornment ? (
          <span {...stylex.props(sx.adornment)}>{leadingAdornment}</span>
        ) : null}
        <input
          ref={inputRef}
          id={id}
          name={name}
          type={type}
          value={value}
          defaultValue={defaultValue}
          placeholder={placeholder}
          aria-label={resolvedAriaLabel}
          aria-describedby={ariaDescribedBy}
          aria-invalid={invalid || undefined}
          disabled={disabled}
          readOnly={readOnly}
          required={required}
          autoFocus={autoFocus}
          autoComplete={autoComplete}
          autoCorrect={autoCorrect}
          autoCapitalize={autoCapitalize}
          spellCheck={spellCheck}
          maxLength={maxLength}
          onChange={handleChange}
          onFocus={onFocus}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          {...stylex.props(
            sx.innerInput,
            resolveInnerFontStyle(size),
            monospace && sx.monospace,
          )}
        />
        {trailingAdornment ? (
          <span {...stylex.props(sx.adornment)}>{trailingAdornment}</span>
        ) : null}
      </div>
    );
  }

  return (
    <input
      ref={inputRef}
      id={id}
      name={name}
      type={type}
      value={value}
      defaultValue={defaultValue}
      placeholder={placeholder}
      aria-label={resolvedAriaLabel}
      aria-describedby={ariaDescribedBy}
      aria-invalid={invalid || undefined}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      autoFocus={autoFocus}
      autoComplete={autoComplete}
      autoCorrect={autoCorrect}
      autoCapitalize={autoCapitalize}
      spellCheck={spellCheck}
      maxLength={maxLength}
      data-disabled={disabled ? "true" : undefined}
      data-invalid={invalid ? "true" : undefined}
      onChange={handleChange}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      {...stylex.props(
        sx.bareInput,
        sx.heightPx(heightPx),
        resolveSizeStyle(size),
        monospace && sx.monospace,
        invalid && sx.invalid,
        disabled && sx.disabled,
      )}
    />
  );
}
