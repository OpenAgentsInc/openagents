import { HIT_TARGET, RADIUS, SCREEN_MARGIN, SPACING, THEME } from "@openagentsinc/design-tokens";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";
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
import { NativePressable } from "./NativePressable.tsx";

export { formatBoundaryError, formatBoundaryLog, haveResetKeysChanged };
export type { ErrorBoundaryFallbackContext, ErrorBoundaryVariant };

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

const OLED_BLACK = "#000000";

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
    const formattedError = formatBoundaryError(error);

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
            fontWeight="medium"
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {scope}
          </Text>
          <Text color={THEME.inkPrimary} fontWeight="bold" fontSize={22} lineHeight={28}>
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
            fontWeight="regular"
            fontSize={13}
            lineHeight={20}
            numberOfLines={6}
          >
            {formattedError}
          </Text>
        </View>

        <View layout={{ gap: SPACING.xs, alignSelf: "stretch" }}>
          <NativePressable
            onPress={this.handleReset}
            accessibilityTitle={resetLabel}
            layout={{
              minHeight: HIT_TARGET,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: SPACING.md,
              paddingVertical: SPACING.sm,
            }}
            style={{ background: THEME.inkPrimary, cornerRadius: RADIUS.pill }}
          >
            <Text
              color={OLED_BLACK}
              fontWeight="bold"
              fontSize={15}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {resetLabel}
            </Text>
          </NativePressable>
          {onGoHome ? (
            <NativePressable
              onPress={this.handleGoHome}
              accessibilityTitle={goHomeLabel}
              layout={{
                minHeight: HIT_TARGET,
                alignItems: "center",
                justifyContent: "center",
                paddingHorizontal: SPACING.md,
                paddingVertical: SPACING.xs,
              }}
            >
              <Text
                color={THEME.inkSecondary}
                fontWeight="medium"
                fontSize={14}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {goHomeLabel}
              </Text>
            </NativePressable>
          ) : null}
        </View>
      </View>
    );
  }
}
