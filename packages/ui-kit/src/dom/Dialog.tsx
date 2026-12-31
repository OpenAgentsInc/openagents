import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirElevation,
  noirLayout,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
  noirZIndex,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import type {
  DialogContractProps,
  DialogPaddingTier,
} from "../contracts/index.ts";
import { IconButton } from "./Button.tsx";
import { DialogLayerContext } from "./Menu.tsx";

export type { DialogContractProps, DialogPaddingTier };

export interface DialogProps extends DialogContractProps {
  readonly children?: ReactNode | undefined;
  readonly footer?: ReactNode | undefined;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

const REDUCED_MOTION_MEDIA = "@media (prefers-reduced-motion: reduce)";

const dialogSpringIn = stylex.keyframes({
  from: {
    opacity: 0,
    transform: "translateY(8px) scale(0.985)",
  },
  to: {
    opacity: 1,
    transform: "translateY(0) scale(1)",
  },
});

const sx = stylex.create({
  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: noirZIndex.dialog,
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "center",
    paddingTop: noirLayout.modalTopOffset,
    paddingLeft: noirSpace.lg,
    paddingRight: noirSpace.lg,
    paddingBottom: noirSpace.xl,
    backgroundColor: noirColors.backdrop,
    overflowY: "auto",
  },
  surface: {
    position: "relative",
    width: "100%",
    maxWidth: "520px",
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.lg,
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.raised,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderAlphaThin,
    boxShadow: noirElevation.shadowHigh,
    color: noirColors.ink,
    fontFamily: noirType.sans,
    outline: "none",
    animationName: {
      default: dialogSpringIn,
      [REDUCED_MOTION_MEDIA]: "none",
    },
    animationDuration: {
      default: noirMotion.springOpen,
      [REDUCED_MOTION_MEDIA]: "0s",
    },
    animationTimingFunction: noirMotion.spring,
    transitionProperty: "transform, opacity",
    transitionDuration: {
      default: noirMotion.springClose,
      [REDUCED_MOTION_MEDIA]: "0s",
    },
    transitionTimingFunction: noirMotion.spring,
  },
  paddingStandard: {
    padding: noirSpace.xl,
  },
  paddingReduced: {
    padding: "20px",
  },
  paddingCompact: {
    padding: noirSpace.lg,
  },
  header: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: noirSpace.md,
  },
  headerText: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.xs,
    minWidth: 0,
    flex: 1,
  },
  title: {
    margin: 0,
    fontSize: noirType.base,
    fontWeight: 600,
    lineHeight: 1.3,
    color: noirColors.ink,
  },
  description: {
    margin: 0,
    fontSize: noirType.sm,
    lineHeight: 1.45,
    color: noirColors.inkSecondary,
  },
  body: {
    fontSize: noirType.md,
    lineHeight: 1.5,
    color: noirColors.ink,
  },
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: noirSpace.sm,
    paddingTop: noirSpace.xs,
  },
});

function resolvePaddingStyle(tier: DialogPaddingTier) {
  switch (tier) {
    case "compact":
      return sx.paddingCompact;
    case "reduced":
      return sx.paddingReduced;
    default:
      return sx.paddingStandard;
  }
}

/**
 * Portal-mounted, focus-trapped modal `Dialog` at `noirZIndex.dialog` (`700`)
 * with 3 padding tiers (`standard: 24px`, `reduced: 20px`, `compact: 16px`),
 * Escape + backdrop dismissal, and `DialogLayerContext` so nested `Menu`,
 * `Popover`, `Select`, and `Toast` automatically elevate above the modal.
 */
export function Dialog({
  open,
  title,
  description,
  paddingTier = "standard",
  closeOnEscape = true,
  closeOnBackdropClick = true,
  closeAriaLabel = "Close dialog",
  bodyText,
  onOpenChange,
  children,
  footer,
}: DialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const surfaceRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const surface = surfaceRef.current;

    if (surface) {
      const focusables = surface.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      const first = focusables[0];
      if (first) {
        first.focus();
      } else {
        surface.focus();
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && closeOnEscape) {
        event.preventDefault();
        onOpenChange?.(false);
        return;
      }

      if (event.key === "Tab" && surface) {
        const focusables = Array.from(
          surface.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusables.length === 0) {
          event.preventDefault();
          surface.focus();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (event.shiftKey) {
          if (document.activeElement === first || !surface.contains(document.activeElement)) {
            event.preventDefault();
            last.focus();
          }
        } else if (
          document.activeElement === last ||
          !surface.contains(document.activeElement)
        ) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      previousFocus?.focus?.();
    };
  }, [open, closeOnEscape, onOpenChange]);

  if (!open) {
    return null;
  }

  const content = (
    <DialogLayerContext.Provider value={true}>
      <div
        data-dialog-backdrop="true"
        onMouseDown={(event) => {
          if (closeOnBackdropClick && event.target === event.currentTarget) {
            onOpenChange?.(false);
          }
        }}
        {...stylex.props(sx.backdrop)}
      >
        <div
          ref={surfaceRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={description ? descriptionId : undefined}
          tabIndex={-1}
          data-padding-tier={paddingTier}
          {...stylex.props(sx.surface, resolvePaddingStyle(paddingTier))}
        >
          <div {...stylex.props(sx.header)}>
            <div {...stylex.props(sx.headerText)}>
              <h2 id={titleId} {...stylex.props(sx.title)}>
                {title}
              </h2>
              {description ? (
                <p id={descriptionId} {...stylex.props(sx.description)}>
                  {description}
                </p>
              ) : null}
            </div>
            {onOpenChange ? (
              <IconButton
                size="small"
                kind="borderless"
                ariaLabel={closeAriaLabel}
                onClick={() => onOpenChange(false)}
                icon={
                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
                    <path
                      d="M3 3L9 9M9 3L3 9"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    />
                  </svg>
                }
              />
            ) : null}
          </div>

          {children ?? (bodyText ? <div {...stylex.props(sx.body)}>{bodyText}</div> : null)}

          {footer ? <div {...stylex.props(sx.footer)}>{footer}</div> : null}
        </div>
      </div>
    </DialogLayerContext.Provider>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(content, document.body);
  }
  return content;
}
