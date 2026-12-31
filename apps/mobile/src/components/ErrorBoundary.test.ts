import { createElement, isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("nitro-ui-core", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("nitro-ui-renderer", () => ({
  GestureRecognizerState: { Began: 1 },
  TapGestureRecognizer: class {
    isEnabled = true;
    onTap?: () => void;
  },
  LongPressGestureRecognizer: class {
    isEnabled = true;
    minimumPressDuration = 0.45;
    onLongPress?: () => void;
  },
  View: (props: Record<string, unknown>) => createElement("NitroView", props),
  Text: (props: Record<string, unknown>) => createElement("NitroText", props),
}));

vi.mock("../ui/fonts.ts", () => ({
  PSIONIC_FONTS: {
    sans: {
      regular: "PsionicSans-Regular",
      medium: "PsionicSans-Medium",
      semibold: "PsionicSans-SemiBold",
      bold: "PsionicSans-Bold",
    },
    mono: {
      regular: "PsionicMono-Regular",
      medium: "PsionicMono-Medium",
      bold: "PsionicMono-Bold",
    },
  },
}));

vi.mock("../ui/Button.tsx", () => ({
  Button: (props: Record<string, unknown>) => createElement("NitroButton", props),
}));

import {
  ErrorBoundary,
  formatMobileBoundaryError,
  formatMobileBoundaryLog,
  haveResetKeysChanged,
} from "./ErrorBoundary.tsx";

function collectText(node: ReactNode): string[] {
  if (node === null || node === undefined || typeof node === "boolean") {
    return [];
  }
  if (typeof node === "string" || typeof node === "number") {
    return [String(node)];
  }
  if (Array.isArray(node)) {
    return node.flatMap(collectText);
  }
  if (isValidElement(node)) {
    const props = node.props as { label?: string; children?: ReactNode };
    const out: string[] = [];
    if (typeof props.label === "string") {
      out.push(props.label);
    }
    if (props.children !== undefined) {
      out.push(...collectText(props.children));
    }
    return out;
  }
  return [];
}

describe("Mobile ErrorBoundary helpers", () => {
  it("redacts secrets in formatted error messages", () => {
    const anthropicKey = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const githubToken = "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD";
    const awsKey = "AKIAIOSFODNN7EXAMPLE";

    const formatted = formatMobileBoundaryError(
      new Error(`Auth failed with ${anthropicKey}, ${githubToken}, and ${awsKey}`),
    );

    expect(formatted).not.toContain(anthropicKey);
    expect(formatted).not.toContain(githubToken);
    expect(formatted).not.toContain(awsKey);
    expect(formatted).toContain("[Redacted Anthropic key]");
    expect(formatted).toContain("[Redacted GitHub token]");
    expect(formatted).toContain("[Redacted AWS key]");
  });

  it("handles empty, non-Error, multiline, and overly long values cleanly", () => {
    expect(formatMobileBoundaryError(new Error(""))).toBe("Error");
    expect(formatMobileBoundaryError("")).toBe("An unexpected rendering error occurred.");
    expect(formatMobileBoundaryError(null)).toBe("An unexpected rendering error occurred.");
    expect(formatMobileBoundaryError("Line one\n   line two\tline three")).toBe(
      "Line one line two line three",
    );

    const truncated = formatMobileBoundaryError("a".repeat(300), 32);
    expect(truncated.length).toBeLessThanOrEqual(32);
    expect(truncated.endsWith("…")).toBe(true);
  });

  it("redacts secrets in diagnostic logs for both error and component stack", () => {
    const openaiKey = "sk-proj-abcdefghijklmnopqrstuvwxyz1234567890";
    const log = formatMobileBoundaryLog(
      "Chat",
      new Error(`Render failed: ${openaiKey}`),
      `\n    at ChatThreadScreen (key=${openaiKey})\n`,
    );

    expect(log).toContain("[MobileErrorBoundary:Chat]");
    expect(log).not.toContain(openaiKey);
    expect(log.match(/\[Redacted OpenAI key\]/g)?.length).toBe(2);
  });

  it("detects resetKeys changes accurately including length changes and NaN", () => {
    expect(haveResetKeysChanged(undefined, undefined)).toBe(false);
    expect(haveResetKeysChanged([], [])).toBe(false);
    expect(haveResetKeysChanged(["Chat", "s-1", Number.NaN], ["Chat", "s-1", Number.NaN])).toBe(
      false,
    );

    expect(haveResetKeysChanged(["Chat", "s-1"], ["Chat", "s-2"])).toBe(true);
    expect(haveResetKeysChanged(["Chat"], ["Chat", "s-1"])).toBe(true);
    expect(haveResetKeysChanged(undefined, ["Home"])).toBe(true);
    expect(haveResetKeysChanged(["Home"], ["Wallet"])).toBe(true);
  });
});

describe("Mobile ErrorBoundary component", () => {
  it("renders children untouched when no error has occurred", () => {
    const child = createElement("Child", null, "Healthy screen");
    const boundary = new ErrorBoundary({
      scope: "Chat",
      children: child,
    });
    expect(boundary.render()).toBe(child);
  });

  it("renders OLED Coder Noir fallback with scope, redacted error, Try again, and Go home", () => {
    const secret = "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD";
    const onGoHome = vi.fn();
    const boundary = new ErrorBoundary({
      scope: "Wallet",
      onGoHome,
      children: null,
    });
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error(`Crash: ${secret}`));

    const tree = boundary.render();
    expect(isValidElement(tree)).toBe(true);
    const rootProps = (tree as { props: { style?: { background?: string } } }).props;
    expect(rootProps.style?.background).toBe("#000000");

    const texts = collectText(tree);
    expect(texts).toContain("Wallet");
    expect(texts).toContain("Couldn\u2019t load this screen");
    expect(texts).toContain("Try again");
    expect(texts).toContain("Go home");
    expect(texts.some((t) => t.includes("[Redacted GitHub token]"))).toBe(true);
    expect(texts.some((t) => t.includes(secret))).toBe(false);
  });

  it("omits Go home button on root Application boundary when onGoHome is not provided", () => {
    const boundary = new ErrorBoundary({
      scope: "Application",
      children: null,
    });
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error("Root crash"));

    const texts = collectText(boundary.render());
    expect(texts).toContain("Application");
    expect(texts).toContain("Something went wrong");
    expect(texts).toContain("Try again");
    expect(texts).not.toContain("Go home");
  });

  it("logs redacted diagnostics in componentDidCatch and invokes onError", () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    const secret = "AIzaSyD-1234567890abcdefghijklmnopqrstu";

    const boundary = new ErrorBoundary({
      scope: "Settings",
      onError,
      children: null,
    });
    const err = new Error(`Token ${secret}`);
    const info = { componentStack: `\n    at PsionicSettingsScreen (${secret})` };

    boundary.componentDidCatch(err, info);

    expect(onError).toHaveBeenCalledWith(err, info);
    expect(consoleSpy).toHaveBeenCalledTimes(1);
    const logged = String(consoleSpy.mock.calls[0]?.[0] ?? "");
    expect(logged).not.toContain(secret);
    expect(logged).toContain("[Redacted Google API key]");
    consoleSpy.mockRestore();
  });

  it("auto-resets when resetKeys change and clears state on handleReset / handleGoHome", () => {
    const onReset = vi.fn();
    const onGoHome = vi.fn();
    const boundary = new ErrorBoundary({
      scope: "Chat",
      resetKeys: ["Chat", "key-2", "session-2"],
      onReset,
      onGoHome,
      children: null,
    });
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error("Boom"));

    const setStateSpy = vi.fn();
    boundary.setState = setStateSpy;

    // Unchanged resetKeys do not reset
    boundary.componentDidUpdate({
      scope: "Chat",
      resetKeys: ["Chat", "key-2", "session-2"],
      onReset,
      onGoHome,
      children: null,
    });
    expect(setStateSpy).not.toHaveBeenCalled();

    // Changed resetKeys clear the error state automatically
    boundary.componentDidUpdate({
      scope: "Chat",
      resetKeys: ["Chat", "key-1", "session-1"],
      onReset,
      onGoHome,
      children: null,
    });
    expect(setStateSpy).toHaveBeenCalledWith({ hasError: false, error: null });

    // Manual Try again clears state and invokes onReset
    setStateSpy.mockClear();
    boundary.handleReset();
    expect(setStateSpy).toHaveBeenCalledWith({ hasError: false, error: null });
    expect(onReset).toHaveBeenCalledTimes(1);

    // Go home clears state and invokes onGoHome
    setStateSpy.mockClear();
    boundary.handleGoHome();
    expect(setStateSpy).toHaveBeenCalledWith({ hasError: false, error: null });
    expect(onGoHome).toHaveBeenCalledTimes(1);
  });
});
