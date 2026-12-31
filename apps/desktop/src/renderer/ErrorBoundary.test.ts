import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@stylexjs/stylex", () => ({
  create: <T extends Record<string, unknown>>(styles: T) => styles,
  defineVars: <T extends Record<string, unknown>>(vars: T) => vars,
  defineConsts: <T extends Record<string, unknown>>(consts: T) => consts,
  createTheme: <T extends Record<string, unknown>>(_vars: unknown, overrides: T) => overrides,
  keyframes: () => "oa-anim",
  props: (...styles: unknown[]) => ({
    className: styles.filter(Boolean).length > 0 ? "stylex" : undefined,
  }),
}));
import {
  ErrorBoundary,
  formatBoundaryError,
  formatBoundaryLog,
  haveResetKeysChanged,
} from "./ErrorBoundary.tsx";

describe("ErrorBoundary helpers", () => {
  it("redacts secrets in formatted error messages", () => {
    const anthropicKey = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const githubToken = "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD";
    const awsKey = "AKIAIOSFODNN7EXAMPLE";

    const formatted = formatBoundaryError(
      new Error(`Auth failed with ${anthropicKey}, ${githubToken}, and ${awsKey}`),
    );

    expect(formatted).not.toContain(anthropicKey);
    expect(formatted).not.toContain(githubToken);
    expect(formatted).not.toContain(awsKey);
    expect(formatted).toContain("[Redacted Anthropic key]");
    expect(formatted).toContain("[Redacted GitHub token]");
    expect(formatted).toContain("[Redacted AWS key]");
  });

  it("handles empty, non-Error, multiline, and overly long error values cleanly", () => {
    expect(formatBoundaryError(new Error(""))).toBe("Error");
    expect(formatBoundaryError("")).toBe("An unexpected rendering error occurred.");
    expect(formatBoundaryError(null)).toBe("An unexpected rendering error occurred.");
    expect(formatBoundaryError("Line one\n   line two\tline three")).toBe(
      "Line one line two line three",
    );

    const long = "a".repeat(300);
    const truncated = formatBoundaryError(long, 32);
    expect(truncated.length).toBeLessThanOrEqual(32);
    expect(truncated.endsWith("…")).toBe(true);
  });

  it("redacts secrets in both error message and component stack for logs", () => {
    const openaiKey = "sk-proj-abcdefghijklmnopqrstuvwxyz1234567890";
    const log = formatBoundaryLog(
      "Conversation",
      new Error(`Crash: ${openaiKey}`),
      `\n    at SecretPane (key=${openaiKey})\n`,
    );

    expect(log).toContain("[ErrorBoundary:Conversation]");
    expect(log).not.toContain(openaiKey);
    expect(log.match(/\[Redacted OpenAI key\]/g)?.length).toBe(2);
  });

  it("detects resetKeys changes accurately including length changes and NaN", () => {
    expect(haveResetKeysChanged(undefined, undefined)).toBe(false);
    expect(haveResetKeysChanged([], [])).toBe(false);
    expect(haveResetKeysChanged(["t-1", 42, Number.NaN], ["t-1", 42, Number.NaN])).toBe(false);

    expect(haveResetKeysChanged(["t-1"], ["t-2"])).toBe(true);
    expect(haveResetKeysChanged(["t-1"], ["t-1", "extra"])).toBe(true);
    expect(haveResetKeysChanged(undefined, ["t-1"])).toBe(true);
    expect(haveResetKeysChanged(["t-1", false], ["t-1", true])).toBe(true);
  });
});

describe("ErrorBoundary component behavior", () => {
  it("renders children untouched when no error has occurred", () => {
    const html = renderToStaticMarkup(
      createElement(
        ErrorBoundary,
        { scope: "Conversation" },
        createElement("div", { className: "ok" }, "Hello thread"),
      ),
    );
    expect(html).toBe('<div class="ok">Hello thread</div>');
  });

  it("captures errors via getDerivedStateFromError and renders redacted fallback UI", () => {
    const secret = "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD";
    const derived = ErrorBoundary.getDerivedStateFromError(new Error(`Failed: ${secret}`));
    expect(derived.hasError).toBe(true);
    expect(derived.error).toBeInstanceOf(Error);

    const boundary = new ErrorBoundary({
      scope: "Conversation",
      variant: "panel",
      children: createElement("div", null, "content"),
    });
    boundary.state = derived;

    const html = renderToStaticMarkup(boundary.render() as ReactElement);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Conversation hit an unexpected error");
    expect(html).toContain("[Redacted GitHub token]");
    expect(html).not.toContain(secret);
    expect(html).toContain(">Retry<");
    expect(html).not.toContain("Reload app");
  });

  it("renders Reload app button on root Application boundary when showReload is true", () => {
    const boundary = new ErrorBoundary({
      scope: "Application",
      variant: "full",
      showReload: true,
      children: createElement("div", null, "app"),
    });
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error("Root render boom"));

    const html = renderToStaticMarkup(boundary.render() as ReactElement);
    expect(html).toContain("OpenAgents hit an unexpected error");
    expect(html).toContain("Root render boom");
    expect(html).toContain(">Retry<");
    expect(html).toContain(">Reload app<");
  });

  it("logs redacted diagnostics in componentDidCatch and invokes onError", () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    const secret = "AIzaSyD-1234567890abcdefghijklmnopqrstu";

    const boundary = new ErrorBoundary({
      scope: "Sidebar",
      onError,
      children: null,
    });
    const err = new Error(`Token ${secret}`);
    const info = { componentStack: `\n    at Sidebar (${secret})` };

    boundary.componentDidCatch(err, info);

    expect(onError).toHaveBeenCalledWith(err, info);
    expect(consoleSpy).toHaveBeenCalledTimes(1);
    const logged = String(consoleSpy.mock.calls[0]?.[0] ?? "");
    expect(logged).not.toContain(secret);
    expect(logged).toContain("[Redacted Google API key]");
    consoleSpy.mockRestore();
  });

  it("auto-resets when resetKeys change and invokes onReset on manual retry", () => {
    const onReset = vi.fn();
    const boundary = new ErrorBoundary({
      scope: "Conversation",
      resetKeys: ["thread-2"],
      onReset,
      children: null,
    });
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error("Boom"));

    const setStateSpy = vi.fn();
    boundary.setState = setStateSpy;

    // Unchanged resetKeys do not reset
    boundary.componentDidUpdate({
      scope: "Conversation",
      resetKeys: ["thread-2"],
      onReset,
      children: null,
    });
    expect(setStateSpy).not.toHaveBeenCalled();

    // Changed resetKeys clear the error state automatically
    boundary.componentDidUpdate({
      scope: "Conversation",
      resetKeys: ["thread-1"],
      onReset,
      children: null,
    });
    expect(setStateSpy).toHaveBeenCalledWith({ hasError: false, error: null });

    // Manual retry clears state and calls onReset
    setStateSpy.mockClear();
    boundary.handleReset();
    expect(setStateSpy).toHaveBeenCalledWith({ hasError: false, error: null });
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
