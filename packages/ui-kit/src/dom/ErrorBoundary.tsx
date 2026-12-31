import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
  noirZIndex,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { Component, type ErrorInfo, type ReactNode } from "react";
import type {
  ErrorBoundaryContractProps,
  ErrorBoundaryFallbackContext,
  ErrorBoundaryVariant,
} from "../contracts/index.ts";
import {
  DEFAULT_ERROR_MESSAGE,
  formatBoundaryError,
  formatBoundaryLog,
  haveResetKeysChanged,
} from "../models/errorBoundaryLogic.ts";

export {
  formatBoundaryError,
  formatBoundaryLog,
  haveResetKeysChanged,
};
export type {
  ErrorBoundaryFallbackContext,
  ErrorBoundaryVariant,
};

export interface ErrorBoundaryProps extends ErrorBoundaryContractProps {
  readonly children?: ReactNode;
  readonly onError?: ((error: Error, info: ErrorInfo) => void) | undefined;
  readonly fallback?:
    | ReactNode
    | ((context: ErrorBoundaryFallbackContext) => ReactNode)
    | undefined;
}

export interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly error: Error | null;
}

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  root: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 0,
    minHeight: 0,
    padding: noirSpace.xl,
    color: noirColors.ink,
  },
  variantFull: {
    width: "100%",
    height: "100%",
    backgroundColor: noirColors.shell,
    padding: noirSpace.xxl,
  },
  variantSidebar: {
    width: "var(--oa-sidebar-width, 256px)",
    height: "100%",
    flexShrink: 0,
    paddingBlock: noirSpace.xl,
    paddingInline: noirSpace.lg,
    backgroundColor: noirColors.shell,
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: noirColors.borderSubtle,
  },
  variantPanel: {
    flex: 1,
    width: "100%",
    height: "100%",
    paddingBlock: noirSpace.xxl,
    paddingInline: noirSpace.xl,
  },
  variantModal: {
    position: "fixed",
    inset: 0,
    zIndex: noirZIndex.fullWindow,
    backgroundColor: noirColors.backdrop,
    backdropFilter: "blur(6px)",
    padding: noirSpace.xl,
  },
  card: {
    width: "100%",
    maxWidth: "420px",
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
    padding: noirSpace.xl,
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.card,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.cardEdge,
  },
  cardSidebar: {
    padding: noirSpace.lg,
  },
  title: {
    fontSize: noirType.prose,
    fontWeight: 600,
    letterSpacing: "-0.015em",
    lineHeight: 1.35,
    color: noirColors.ink,
  },
  detail: {
    margin: 0,
    padding: noirSpace.md,
    borderRadius: noirRadii.md,
    backgroundColor: noirColors.shell,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
    fontSize: noirType.sm,
    fontFamily: noirType.mono,
    lineHeight: 1.5,
    color: noirColors.inkSecondary,
    overflowWrap: "anywhere",
    wordBreak: "break-word",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.sm,
    marginTop: noirSpace.xs,
  },
  btn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    height: "36px",
    paddingInline: noirSpace.lg,
    borderRadius: noirRadii.pill,
    fontSize: noirType.md,
    fontWeight: 500,
    cursor: noirCursor.control,
    transitionProperty: "background-color, color, border-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  btnPrimary: {
    borderWidth: 0,
    backgroundColor: {
      default: noirColors.accent,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.accentHover,
      },
      ":active": noirColors.accentActive,
    },
    color: noirColors.onAccent,
  },
  btnSecondary: {
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.cardEdge,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.cardEdgeStrong,
      },
    },
    backgroundColor: "transparent",
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
  },
});

function variantStyle(variant: ErrorBoundaryVariant) {
  switch (variant) {
    case "full":
      return sx.variantFull;
    case "sidebar":
      return sx.variantSidebar;
    case "modal":
      return sx.variantModal;
    default:
      return sx.variantPanel;
  }
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    hasError: false,
    error: null,
  };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const normalizedError =
      error instanceof Error ? error : new Error(formatBoundaryError(error));
    return {
      hasError: true,
      error: normalizedError,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(formatBoundaryLog(this.props.scope, error, info.componentStack));
    this.props.onError?.(error, info);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (
      this.state.hasError &&
      haveResetKeysChanged(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.setState({ hasError: false, error: null });
    }
  }

  readonly handleReset = (): void => {
    this.setState({ hasError: false, error: null });
    this.props.onReset?.();
  };

  readonly handleReload = (): void => {
    if (typeof window !== "undefined" && typeof window.location?.reload === "function") {
      window.location.reload();
    }
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { scope, variant = "panel", showReload = false, resetLabel = "Retry", fallback } =
      this.props;
    const error = this.state.error ?? new Error(DEFAULT_ERROR_MESSAGE);
    const formattedError = formatBoundaryError(error);

    if (typeof fallback === "function") {
      return fallback({
        scope,
        error,
        formattedError,
        reset: this.handleReset,
      });
    }
    if (fallback !== undefined) {
      return fallback;
    }

    const heading =
      scope === "Application"
        ? "OpenAgents hit an unexpected error"
        : `${scope} hit an unexpected error`;

    return (
      <div
        {...stylex.props(sx.root, variantStyle(variant))}
        role="alert"
        aria-live="assertive"
        data-error-scope={scope}
      >
        <div {...stylex.props(sx.card, variant === "sidebar" && sx.cardSidebar)}>
          <div {...stylex.props(sx.title)}>{heading}</div>
          <p {...stylex.props(sx.detail)}>{formattedError}</p>
          <div {...stylex.props(sx.actions)}>
            <button
              type="button"
              {...stylex.props(sx.btn, sx.btnPrimary)}
              onClick={this.handleReset}
            >
              {resetLabel}
            </button>
            {showReload ? (
              <button
                type="button"
                {...stylex.props(sx.btn, sx.btnSecondary)}
                onClick={this.handleReload}
              >
                Reload app
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }
}
