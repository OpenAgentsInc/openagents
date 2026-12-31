import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { redactSecrets } from "@openagentsinc/shared/app";
import { Component, type ErrorInfo, type ReactNode } from "react";

export type ErrorBoundaryVariant = "full" | "sidebar" | "panel" | "modal";

export interface ErrorBoundaryFallbackContext {
  readonly scope: string;
  readonly error: Error;
  readonly formattedError: string;
  readonly reset: () => void;
}

export interface ErrorBoundaryProps {
  readonly scope: string;
  readonly children?: ReactNode;
  readonly variant?: ErrorBoundaryVariant;
  readonly resetKeys?: readonly unknown[];
  readonly showReload?: boolean;
  readonly resetLabel?: string;
  readonly onReset?: () => void;
  readonly onError?: (error: Error, info: ErrorInfo) => void;
  readonly fallback?: ReactNode | ((context: ErrorBoundaryFallbackContext) => ReactNode);
}

export interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly error: Error | null;
}

const DEFAULT_ERROR_MESSAGE = "An unexpected rendering error occurred.";
const DEFAULT_MAX_ERROR_LENGTH = 240;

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
    zIndex: 900,
    backgroundColor: "rgba(5, 5, 5, 0.72)",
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
    cursor: "pointer",
    transitionProperty: "background-color, color, border-color",
    transitionDuration: noirMotion.fast,
  },
  btnPrimary: {
    borderWidth: 0,
    backgroundColor: {
      default: noirColors.accent,
      ":hover": noirColors.accentHover,
      ":active": noirColors.accentActive,
    },
    color: noirColors.onAccent,
  },
  btnSecondary: {
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.cardEdge,
      ":hover": noirColors.cardEdgeStrong,
    },
    backgroundColor: "transparent",
    color: {
      default: noirColors.inkSecondary,
      ":hover": noirColors.ink,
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

/**
 * Formats an unknown thrown value into a single-line, secret-redacted message
 * safe to display in Coder Noir fallback UI or write to diagnostic logs.
 */
export function formatBoundaryError(
  error: unknown,
  maxLength = DEFAULT_MAX_ERROR_LENGTH,
): string {
  let raw = "";
  if (error instanceof Error) {
    raw = error.message || error.name || "";
  } else if (typeof error === "string") {
    raw = error;
  } else if (error !== null && error !== undefined) {
    try {
      raw = String(error);
    } catch {
      raw = "";
    }
  }

  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return DEFAULT_ERROR_MESSAGE;
  }

  const redacted = redactSecrets(normalized);
  if (maxLength > 1 && redacted.length > maxLength) {
    return `${redacted.slice(0, maxLength - 1).trimEnd()}…`;
  }
  return redacted;
}

/**
 * Formats a secret-redacted diagnostic log line for `componentDidCatch`.
 */
export function formatBoundaryLog(
  scope: string,
  error: unknown,
  componentStack?: string | null,
): string {
  const message = formatBoundaryError(error, 1000);
  const stackPart = componentStack ? `\n${redactSecrets(componentStack.trim())}` : "";
  return `[ErrorBoundary:${scope}] ${message}${stackPart}`;
}

/**
 * Returns true if two `resetKeys` arrays differ in length or by `Object.is` at any index.
 * Used to automatically clear a boundary when the active thread, tab, or view changes.
 */
export function haveResetKeysChanged(
  prev?: readonly unknown[],
  next?: readonly unknown[],
): boolean {
  const a = prev ?? [];
  const b = next ?? [];
  if (a.length !== b.length) {
    return true;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (!Object.is(a[i], b[i])) {
      return true;
    }
  }
  return false;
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
