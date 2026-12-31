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
import {
  type ChangeEventHandler,
  type ClipboardEventHandler,
  type FocusEventHandler,
  type KeyboardEventHandler,
  type Ref,
  useEffect,
  useRef,
  useState,
} from "react";
import type { TextareaContractProps } from "../contracts/index.ts";

export type { TextareaContractProps };

export interface TextareaProps extends TextareaContractProps {
  readonly onChange?: ChangeEventHandler<HTMLTextAreaElement> | undefined;
  readonly onFocus?: FocusEventHandler<HTMLTextAreaElement> | undefined;
  readonly onBlur?: FocusEventHandler<HTMLTextAreaElement> | undefined;
  readonly onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement> | undefined;
  readonly onPaste?: ClipboardEventHandler<HTMLTextAreaElement> | undefined;
  readonly textareaRef?: Ref<HTMLTextAreaElement> | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly required?: boolean | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "aria-describedby"?: string | undefined;
}

const sx = stylex.create({
  gridWrap: {
    display: "grid",
    width: "100%",
  },
  gridCell: {
    gridArea: "1 / 1 / 2 / 2",
  },
  sizer: {
    visibility: "hidden",
    pointerEvents: "none",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    overflowWrap: "break-word",
    paddingTop: noirSpace.sm,
    paddingBottom: noirSpace.sm,
    paddingLeft: noirSpace.md,
    paddingRight: noirSpace.md,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: "transparent",
    fontFamily: noirType.sans,
    fontSize: noirType.md,
    lineHeight: 1.5,
    fontFeatureSettings: '"calt" 0',
    minHeight: "3lh",
    maxHeight: "30lh",
    overflowY: "hidden",
  },
  textarea: {
    width: "100%",
    minWidth: 0,
    minHeight: "3lh",
    maxHeight: "30lh",
    paddingTop: noirSpace.sm,
    paddingBottom: noirSpace.sm,
    paddingLeft: noirSpace.md,
    paddingRight: noirSpace.md,
    scrollPaddingBlock: "0.5lh",
    borderRadius: noirRadii.sm,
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
    fontSize: noirType.md,
    lineHeight: 1.5,
    fontFeatureSettings: '"calt" 0',
    resize: "none",
    overflowY: "auto",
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
  manualResize: {
    resize: "vertical",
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
});

function assignRef<T>(ref: Ref<T> | undefined, node: T | null) {
  if (!ref) return;
  if (typeof ref === "function") {
    ref(node);
  } else {
    (ref as { current: T | null }).current = node;
  }
}

/**
 * Auto-growing Coder Noir multiline `Textarea` using CSS `field-sizing: content`
 * (`min-height: 3lh`, `max-height: 30lh`, `scroll-padding-block: 0.5lh`,
 * `font-feature-settings: "calt" 0`) paired with an invisible CSS Grid sizer
 * fallback for engines without native `field-sizing` support.
 */
export function Textarea({
  value,
  defaultValue,
  onChangeValue,
  onChange,
  onFocus,
  onBlur,
  onKeyDown,
  onPaste,
  placeholder,
  ariaLabel,
  "aria-label": ariaLabelAttr,
  "aria-describedby": ariaDescribedBy,
  autoGrow = true,
  monospace = false,
  disabled = false,
  readOnly = false,
  invalid = false,
  rows,
  maxLength,
  name,
  id,
  autoFocus,
  required,
  textareaRef,
}: TextareaProps) {
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const [uncontrolledText, setUncontrolledText] = useState(defaultValue ?? "");
  const resolvedAriaLabel = ariaLabelAttr ?? ariaLabel;
  const sizerText = value !== undefined ? value : uncontrolledText;

  useEffect(() => {
    const el = internalRef.current;
    if (!el) return;
    if (autoGrow) {
      el.style.setProperty("field-sizing", "content");
    } else {
      el.style.removeProperty("field-sizing");
    }
  }, [autoGrow]);

  const handleChange: ChangeEventHandler<HTMLTextAreaElement> = (event) => {
    if (value === undefined) {
      setUncontrolledText(event.target.value);
    }
    onChange?.(event);
    onChangeValue?.(event.target.value);
  };

  const textareaEl = (
    <textarea
      ref={(node) => {
        internalRef.current = node;
        assignRef(textareaRef, node);
      }}
      id={id}
      name={name}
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
      rows={rows}
      maxLength={maxLength}
      data-disabled={disabled ? "true" : undefined}
      data-invalid={invalid ? "true" : undefined}
      data-field-sizing={autoGrow ? "content" : undefined}
      onChange={handleChange}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      {...stylex.props(
        sx.textarea,
        autoGrow && sx.gridCell,
        !autoGrow && sx.manualResize,
        monospace && sx.monospace,
        invalid && sx.invalid,
        disabled && sx.disabled,
      )}
    />
  );

  if (!autoGrow) {
    return textareaEl;
  }

  return (
    <div {...stylex.props(sx.gridWrap)}>
      <div
        aria-hidden="true"
        data-textarea-sizer="true"
        {...stylex.props(
          sx.sizer,
          sx.gridCell,
          monospace && sx.monospace,
        )}
      >
        {`${sizerText || placeholder || " "}\n`}
      </div>
      {textareaEl}
    </div>
  );
}
