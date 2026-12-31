import { redactSecrets } from "@openagentsinc/shared/app";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export interface ErrorBoundaryFallbackContext {
  readonly scope: string;
  readonly error: Error;
  readonly formattedError: string;
  readonly reset: () => void;
  readonly goHome?: () => void;
}

export interface ErrorBoundaryProps {
  readonly scope: string;
  readonly children?: ReactNode;
  readonly resetKeys?: readonly unknown[];
  readonly resetLabel?: string;
  readonly goHomeLabel?: string;
  readonly onReset?: () => void;
  readonly onGoHome?: () => void;
  readonly onError?: (error: Error, info: ErrorInfo) => void;
  readonly fallback?: ReactNode | ((context: ErrorBoundaryFallbackContext) => ReactNode);
}

export interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly error: Error | null;
}

const OLED_BLACK = "#000000";
const DEFAULT_ERROR_MESSAGE = "An unexpected rendering error occurred.";
const DEFAULT_MAX_ERROR_LENGTH = 240;

/**
 * Formats an unknown thrown value into a single-line, secret-redacted message
 * safe to display in the Mobile Coder Noir fallback UI or diagnostic logs.
 */
export function formatMobileBoundaryError(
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
export function formatMobileBoundaryLog(
  scope: string,
  error: unknown,
  componentStack?: string | null,
): string {
  const message = formatMobileBoundaryError(error, 1000);
  const stackPart = componentStack ? `\n${redactSecrets(componentStack.trim())}` : "";
  return `[MobileErrorBoundary:${scope}] ${message}${stackPart}`;
}

/**
 * Returns true if two `resetKeys` arrays differ in length or by `Object.is` at any index.
 * Used to automatically clear a screen boundary when navigation or active thread state changes.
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
      error instanceof Error ? error : new Error(formatMobileBoundaryError(error));
    return {
      hasError: true,
      error: normalizedError,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(formatMobileBoundaryLog(this.props.scope, error, info.componentStack));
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

  readonly handleGoHome = (): void => {
    this.setState({ hasError: false, error: null });
    this.props.onGoHome?.();
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const {
      scope,
      resetLabel = "Try again",
      goHomeLabel = "Go home",
      onGoHome,
      fallback,
    } = this.props;
    const error = this.state.error ?? new Error(DEFAULT_ERROR_MESSAGE);
    const formattedError = formatMobileBoundaryError(error);

    if (typeof fallback === "function") {
      return fallback({
        scope,
        error,
        formattedError,
        reset: this.handleReset,
        ...(onGoHome ? { goHome: this.handleGoHome } : {}),
      });
    }
    if (fallback !== undefined) {
      return fallback;
    }

    const heading =
      scope === "Application" ? "Something went wrong" : "Couldn\u2019t load this screen";

    return (
      <View
        layout={{
          flex: 1,
          justifyContent: "center",
          paddingHorizontal: SCREEN_MARGIN.entry,
          paddingVertical: SPACING.xxl,
          gap: SPACING.lg,
        }}
        style={{ background: OLED_BLACK }}
      >
        <View layout={{ gap: SPACING.xs }}>
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {scope}
          </Text>
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.bold}
            fontSize={24}
            lineHeight={30}
          >
            {heading}
          </Text>
        </View>

        <View
          layout={{
            alignSelf: "stretch",
            padding: SPACING.md,
            borderWidth: 1,
          }}
          style={{
            background: THEME.card,
            borderColor: THEME.border,
            cornerRadius: RADIUS.container,
          }}
        >
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.mono.regular}
            fontSize={13}
            lineHeight={20}
            numberOfLines={6}
          >
            {formattedError}
          </Text>
        </View>

        <View layout={{ gap: SPACING.xs, alignSelf: "stretch" }}>
          <Button
            label={resetLabel}
            variant="primary"
            size="lg"
            fullWidth={true}
            onPress={this.handleReset}
          />
          {onGoHome ? (
            <Button
              label={goHomeLabel}
              variant="ghost"
              size="md"
              fullWidth={true}
              onPress={this.handleGoHome}
            />
          ) : null}
        </View>
      </View>
    );
  }
}
