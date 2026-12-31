import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirCursor,
  noirElevation,
  noirMotion,
  noirRadii,
} from "@openagentsinc/design-tokens/tokens.stylex";
import {
  type PointerEventHandler,
  useRef,
  useState,
} from "react";
import type { SwitchProps, SwitchSize } from "../contracts/index.ts";
import {
  isSwitchDragGesture,
  resolveSwitchDragChecked,
  resolveSwitchDragOffsetPx,
  resolveSwitchMetrics,
} from "../models/switchLogic.ts";

export type { SwitchProps, SwitchSize };

const sx = stylex.create({
  track: {
    position: "relative",
    boxSizing: "border-box",
    borderRadius: noirRadii.pill,
    borderWidth: 0,
    boxShadow: noirElevation.shadowBorder,
    backgroundColor: noirColors.card,
    cursor: noirCursor.control,
    flexShrink: 0,
    padding: 0,
    touchAction: "none",
    userSelect: "none",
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
    transitionProperty: "background-color, box-shadow, opacity",
    transitionDuration: noirMotion.fast,
    transitionTimingFunction: noirMotion.fastOut,
  },
  trackNormal: {
    width: "30px",
    height: "20px",
  },
  trackSmall: {
    width: "22px",
    height: "14px",
  },
  trackChecked: {
    backgroundColor: noirColors.accent,
    boxShadow: "none",
  },
  trackDisabled: {
    opacity: 0.45,
    cursor: noirCursor.control,
  },
  thumb: {
    position: "absolute",
    borderRadius: noirRadii.pill,
    backgroundColor: noirColors.inkMuted,
    pointerEvents: "none",
    transitionProperty: "transform, width, background-color",
    transitionDuration: noirMotion.fast,
    transitionTimingFunction: noirMotion.expoOut,
  },
  thumbDragging: {
    transitionDuration: "0s",
  },
  thumbNormal: {
    top: "3px",
    left: "3px",
    width: "14px",
    height: "14px",
  },
  thumbNormalStretched: {
    width: "16px",
  },
  thumbNormalChecked: {
    transform: "translateX(10px)",
    backgroundColor: noirColors.onAccent,
  },
  thumbNormalCheckedStretched: {
    transform: "translateX(8px)",
    backgroundColor: noirColors.onAccent,
  },
  thumbSmall: {
    top: "2px",
    left: "2px",
    width: "10px",
    height: "10px",
  },
  thumbSmallStretched: {
    width: "11px",
  },
  thumbSmallChecked: {
    transform: "translateX(8px)",
    backgroundColor: noirColors.onAccent,
  },
  thumbSmallCheckedStretched: {
    transform: "translateX(7px)",
    backgroundColor: noirColors.onAccent,
  },
  thumbCheckedTone: {
    backgroundColor: noirColors.onAccent,
  },
  thumbTranslateX: (offsetPx: number) => ({
    transform: `translateX(${offsetPx}px)`,
  }),
});

interface ActiveDragState {
  readonly pointerId: number;
  readonly startX: number;
  readonly initialChecked: boolean;
  dragged: boolean;
  previewChecked: boolean;
}

export function Switch({
  checked,
  onCheckedChange,
  ariaLabel,
  size = "normal",
  disabled = false,
  id,
}: SwitchProps) {
  const metrics = resolveSwitchMetrics(size);
  const isSmall = size === "small";

  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [dragOffsetPx, setDragOffsetPx] = useState<number | null>(null);
  const [dragPreviewChecked, setDragPreviewChecked] = useState<boolean | null>(null);

  const activeDragRef = useRef<ActiveDragState | null>(null);
  const suppressClickRef = useRef(false);

  const effectiveChecked = dragPreviewChecked ?? checked;
  const isStretched = !disabled && (hovered || pressed || isDragging);

  const resetDragState = () => {
    activeDragRef.current = null;
    setPressed(false);
    setIsDragging(false);
    setDragOffsetPx(null);
    setDragPreviewChecked(null);
  };

  const handlePointerDown: PointerEventHandler<HTMLButtonElement> = (event) => {
    if (disabled || event.button !== 0) return;
    activeDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      initialChecked: checked,
      dragged: false,
      previewChecked: checked,
    };
    setPressed(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove: PointerEventHandler<HTMLButtonElement> = (event) => {
    const drag = activeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || disabled) return;

    if (!drag.dragged && !isSwitchDragGesture(drag.startX, event.clientX)) {
      return;
    }

    drag.dragged = true;
    const nextChecked = resolveSwitchDragChecked({
      startX: drag.startX,
      currentX: event.clientX,
      initialChecked: drag.initialChecked,
      travelPx: metrics.travel,
    });
    const nextOffset = resolveSwitchDragOffsetPx({
      startX: drag.startX,
      currentX: event.clientX,
      initialChecked: drag.initialChecked,
      travelPx: metrics.travel,
      stretchPx: metrics.stretch,
    });

    drag.previewChecked = nextChecked;
    setIsDragging(true);
    setDragPreviewChecked(nextChecked);
    setDragOffsetPx(nextOffset);
  };

  const handlePointerUp: PointerEventHandler<HTMLButtonElement> = (event) => {
    const drag = activeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    const didDrag = drag.dragged;
    const finalChecked = didDrag
      ? resolveSwitchDragChecked({
          startX: drag.startX,
          currentX: event.clientX,
          initialChecked: drag.initialChecked,
          travelPx: metrics.travel,
        })
      : drag.initialChecked;
    const initialChecked = drag.initialChecked;

    resetDragState();

    if (didDrag) {
      suppressClickRef.current = true;
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
      if (!disabled && finalChecked !== initialChecked) {
        onCheckedChange?.(finalChecked);
      }
    }
  };

  const handlePointerCancel: PointerEventHandler<HTMLButtonElement> = (event) => {
    const drag = activeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resetDragState();
  };

  const thumbCheckedStyle =
    !isDragging && effectiveChecked
      ? isSmall
        ? isStretched
          ? sx.thumbSmallCheckedStretched
          : sx.thumbSmallChecked
        : isStretched
          ? sx.thumbNormalCheckedStretched
          : sx.thumbNormalChecked
      : null;

  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={effectiveChecked}
      aria-label={ariaLabel}
      disabled={disabled}
      data-checked={effectiveChecked ? "true" : undefined}
      data-active={effectiveChecked ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      data-size={size}
      data-dragging={isDragging ? "true" : undefined}
      {...stylex.props(
        sx.track,
        isSmall ? sx.trackSmall : sx.trackNormal,
        effectiveChecked && sx.trackChecked,
        disabled && sx.trackDisabled,
      )}
      onPointerEnter={() => {
        if (!disabled) setHovered(true);
      }}
      onPointerLeave={() => {
        setHovered(false);
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onClick={() => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        if (!disabled) {
          onCheckedChange?.(!checked);
        }
      }}
    >
      <span
        {...stylex.props(
          sx.thumb,
          isSmall ? sx.thumbSmall : sx.thumbNormal,
          isStretched && (isSmall ? sx.thumbSmallStretched : sx.thumbNormalStretched),
          thumbCheckedStyle,
          isDragging && sx.thumbDragging,
          isDragging && effectiveChecked && sx.thumbCheckedTone,
          isDragging && dragOffsetPx !== null && sx.thumbTranslateX(dragOffsetPx),
        )}
      />
    </button>
  );
}
