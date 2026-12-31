import { redactSecrets } from "@openagentsinc/shared/app";
import {
  formatBoundaryError,
  haveResetKeysChanged,
} from "@openagentsinc/ui-kit/models";
import {
  ErrorBoundary,
  type ErrorBoundaryFallbackContext,
  type ErrorBoundaryProps,
  type ErrorBoundaryState,
} from "@openagentsinc/ui-kit/native";

export { ErrorBoundary, formatBoundaryError as formatMobileBoundaryError, haveResetKeysChanged };
export type { ErrorBoundaryFallbackContext, ErrorBoundaryProps, ErrorBoundaryState };

/**
 * Formats a secret-redacted diagnostic log line for Mobile crash boundaries.
 */
export function formatMobileBoundaryLog(
  scope: string,
  error: unknown,
  componentStack?: string | null,
): string {
  const message = formatBoundaryError(error, 1000);
  const stackPart = componentStack ? `\n${redactSecrets(componentStack.trim())}` : "";
  return `[MobileErrorBoundary:${scope}] ${message}${stackPart}`;
}
