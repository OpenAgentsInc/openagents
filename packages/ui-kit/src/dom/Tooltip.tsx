import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirCursor,
  noirElevation,
  noirRadii,
  noirSpace,
  noirType,
  noirZIndex,
} from "@openagentsinc/design-tokens/tokens.stylex";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type {
  TooltipContractProps,
  TooltipPlacement,
} from "../contracts/index.ts";
import {
  isPointInRect,
  isPointInSafeCorridor,
  shouldAcceptCorridorSample,
  TOOLTIP_CORRIDOR_GRACE_MS,
  type TooltipPoint,
} from "../models/tooltipLogic.ts";

export type { TooltipContractProps, TooltipPlacement };

export interface TooltipProps extends TooltipContractProps {
  readonly children?: ReactNode | undefined;
}

const TOOLTIP_OFFSET_PX = 8;

const sx = stylex.create({
  anchor: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
  },
  fallbackTrigger: {
    display: "inline-flex",
    alignItems: "center",
    height: "28px",
    paddingLeft: "10px",
    paddingRight: "10px",
    borderRadius: noirRadii.sm,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderAlphaThin,
    backgroundColor: noirColors.raised,
    color: noirColors.ink,
    fontFamily: noirType.sans,
    fontSize: noirType.sm,
    cursor: noirCursor.control,
  },
  bubble: {
    zIndex: noirZIndex.tooltip,
    maxWidth: "280px",
    paddingTop: "5px",
    paddingBottom: "5px",
    paddingLeft: noirSpace.sm,
    paddingRight: noirSpace.sm,
    borderRadius: noirRadii.xs,
    backgroundColor: noirColors.popover,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderAlphaThin,
    boxShadow: noirElevation.shadowMedium,
    color: noirColors.ink,
    fontFamily: noirType.sans,
    fontSize: noirType.xs,
    lineHeight: 1.4,
    pointerEvents: "none",
  },
  bubbleInteractive: {
    pointerEvents: "auto",
  },
  inlineTop: {
    position: "absolute",
    bottom: "calc(100% + 8px)",
    left: "50%",
    transform: "translateX(-50%)",
  },
  inlineBottom: {
    position: "absolute",
    top: "calc(100% + 8px)",
    left: "50%",
    transform: "translateX(-50%)",
  },
  inlineLeft: {
    position: "absolute",
    right: "calc(100% + 8px)",
    top: "50%",
    transform: "translateY(-50%)",
  },
  inlineRight: {
    position: "absolute",
    left: "calc(100% + 8px)",
    top: "50%",
    transform: "translateY(-50%)",
  },
  portalTop: {
    position: "fixed",
    transform: "translate(-50%, -100%)",
  },
  portalBottom: {
    position: "fixed",
    transform: "translate(-50%, 0%)",
  },
  portalLeft: {
    position: "fixed",
    transform: "translate(-100%, -50%)",
  },
  portalRight: {
    position: "fixed",
    transform: "translate(0%, -50%)",
  },
  fixedCoords: (left: number, top: number) => ({
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
  }),
});

function resolveInlinePlacement(placement: TooltipPlacement) {
  switch (placement) {
    case "bottom":
      return sx.inlineBottom;
    case "left":
      return sx.inlineLeft;
    case "right":
      return sx.inlineRight;
    default:
      return sx.inlineTop;
  }
}

function resolvePortalPlacement(placement: TooltipPlacement) {
  switch (placement) {
    case "bottom":
      return sx.portalBottom;
    case "left":
      return sx.portalLeft;
    case "right":
      return sx.portalRight;
    default:
      return sx.portalTop;
  }
}

/**
 * Portal-mounted `Tooltip` at `noirZIndex.tooltip` (`1100`) with `6px` radius
 * and a `50ms`-throttled dynamic safe-corridor hit bridge (`150ms` grace timer)
 * so moving diagonally from trigger into an interactive tooltip never dismisses it.
 */
export function Tooltip({
  content,
  triggerLabel = "Hover for details",
  placement = "top",
  open: controlledOpen,
  defaultOpen = false,
  disabled = false,
  interactive = true,
  id,
  children,
}: TooltipProps) {
  const autoId = useId();
  const tooltipId = id ?? autoId;
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const leaveAnchorPointRef = useRef<TooltipPoint | null>(null);
  const lastSampleAtRef = useRef<number>(0);
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const [portalCoords, setPortalCoords] = useState<TooltipPoint | null>(null);

  const isOpen = !disabled && (controlledOpen ?? uncontrolledOpen);

  const clearGraceTimer = useCallback(() => {
    if (graceTimerRef.current !== null) {
      clearTimeout(graceTimerRef.current);
      graceTimerRef.current = null;
    }
  }, []);

  const closeNow = useCallback(() => {
    clearGraceTimer();
    leaveAnchorPointRef.current = null;
    if (controlledOpen === undefined) {
      setUncontrolledOpen(false);
    }
  }, [clearGraceTimer, controlledOpen]);

  const openNow = useCallback(() => {
    if (disabled) return;
    clearGraceTimer();
    leaveAnchorPointRef.current = null;
    if (controlledOpen === undefined) {
      setUncontrolledOpen(true);
    }
  }, [clearGraceTimer, controlledOpen, disabled]);

  const scheduleGraceClose = useCallback(() => {
    if (graceTimerRef.current !== null) return;
    graceTimerRef.current = setTimeout(() => {
      graceTimerRef.current = null;
      closeNow();
    }, TOOLTIP_CORRIDOR_GRACE_MS);
  }, [closeNow]);

  // Measure trigger rect when open in browser to portal-position cleanly.
  useEffect(() => {
    if (!isOpen || typeof window === "undefined") {
      setPortalCoords(null);
      return;
    }
    const updatePosition = () => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      switch (placement) {
        case "bottom":
          setPortalCoords({
            x: rect.left + rect.width / 2,
            y: rect.bottom + TOOLTIP_OFFSET_PX,
          });
          break;
        case "left":
          setPortalCoords({
            x: rect.left - TOOLTIP_OFFSET_PX,
            y: rect.top + rect.height / 2,
          });
          break;
        case "right":
          setPortalCoords({
            x: rect.right + TOOLTIP_OFFSET_PX,
            y: rect.top + rect.height / 2,
          });
          break;
        default:
          setPortalCoords({
            x: rect.left + rect.width / 2,
            y: rect.top - TOOLTIP_OFFSET_PX,
          });
          break;
      }
    };
    updatePosition();
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [isOpen, placement]);

  // 50ms-throttled dynamic safe-corridor pointer tracking when moving toward tooltip.
  useEffect(() => {
    if (!isOpen || !interactive || typeof window === "undefined") return;

    const handleMouseMove = (event: MouseEvent) => {
      const leaveAnchor = leaveAnchorPointRef.current;
      if (!leaveAnchor) return;
      const now = Date.now();
      if (!shouldAcceptCorridorSample(lastSampleAtRef.current, now)) {
        return;
      }
      lastSampleAtRef.current = now;

      const bubbleEl = bubbleRef.current;
      const anchorEl = anchorRef.current;
      if (!bubbleEl || !anchorEl) {
        scheduleGraceClose();
        return;
      }

      const point: TooltipPoint = { x: event.clientX, y: event.clientY };
      const triggerRect = anchorEl.getBoundingClientRect();
      const tooltipRect = bubbleEl.getBoundingClientRect();

      if (isPointInRect(point, triggerRect) || isPointInRect(point, tooltipRect, 4)) {
        clearGraceTimer();
        return;
      }

      if (isPointInSafeCorridor(point, leaveAnchor, tooltipRect)) {
        clearGraceTimer();
      } else {
        scheduleGraceClose();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeNow();
      }
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, interactive, clearGraceTimer, scheduleGraceClose, closeNow]);

  useEffect(() => () => clearGraceTimer(), [clearGraceTimer]);

  const handleAnchorMouseLeave = (event: ReactMouseEvent<HTMLSpanElement>) => {
    if (!interactive) {
      scheduleGraceClose();
      return;
    }
    leaveAnchorPointRef.current = { x: event.clientX, y: event.clientY };
    lastSampleAtRef.current = 0;
    scheduleGraceClose();
  };

  const renderBubble = (usePortalPosition: boolean) => (
    <div
      ref={bubbleRef}
      id={tooltipId}
      role="tooltip"
      data-placement={placement}
      onMouseEnter={interactive ? clearGraceTimer : undefined}
      onMouseLeave={interactive ? scheduleGraceClose : undefined}
      {...stylex.props(
        sx.bubble,
        interactive && sx.bubbleInteractive,
        usePortalPosition && portalCoords
          ? resolvePortalPlacement(placement)
          : resolveInlinePlacement(placement),
        usePortalPosition && portalCoords && sx.fixedCoords(portalCoords.x, portalCoords.y),
      )}
    >
      {content}
    </div>
  );

  const canPortal =
    typeof document !== "undefined" &&
    Boolean(document.body) &&
    portalCoords !== null;

  return (
    <span
      ref={anchorRef}
      aria-describedby={isOpen ? tooltipId : undefined}
      onMouseEnter={openNow}
      onMouseLeave={handleAnchorMouseLeave}
      onFocus={openNow}
      onBlur={closeNow}
      {...stylex.props(sx.anchor)}
    >
      {children ?? (
        <button type="button" {...stylex.props(sx.fallbackTrigger)}>
          {triggerLabel}
        </button>
      )}
      {isOpen
        ? canPortal
          ? createPortal(renderBubble(true), document.body)
          : renderBubble(false)
        : null}
    </span>
  );
}
