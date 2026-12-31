import * as stylex from "@stylexjs/stylex";
import type { DesktopBridgeApi } from "@openagentsinc/app-contracts";
import { noirSurfaces } from "./noirThemes.ts";

export interface SignInSplashProps {
  readonly signingIn: boolean;
  readonly error: string | null;
  readonly desktopApi: DesktopBridgeApi | undefined;
  readonly onSignIn: () => void;
  readonly onCancelSignIn: () => void;
}

/**
 * Full-window forced sign-in splash gate matching OpenAgents' calm OLED restraint:
 * - Centered brand lockup (`OpenAgents` mark + wordmark)
 * - Concise 2-line tagline
 * - Single primary white pill CTA (`Sign in →`)
 * - Subtle bottom `Terms` link
 */
export function SignInSplash({
  signingIn,
  error,
  desktopApi,
  onSignIn,
  onCancelSignIn,
}: SignInSplashProps) {
  const splashRootProps = stylex.props(noirSurfaces.splashRoot);
  const primaryBtnProps = stylex.props(noirSurfaces.primaryPillButton);
  return (
    <div {...splashRootProps} className={`oa-splash-root ${splashRootProps.className ?? ""}`}>
      <div className="oa-splash-bg" aria-hidden="true">
        <div className="oa-splash-horizon-glow" />
        <div className="oa-splash-grid-stage">
          <div className="oa-splash-grid-plane" />
        </div>
        <div className="oa-splash-vignette" />
      </div>

      <div className="oa-splash-dragbar" aria-hidden="true" />

      <main className="oa-splash-center">
        <div className="oa-splash-brand">
          <svg
            aria-hidden="true"
            width="60"
            height="60"
            viewBox="0 0 64 64"
            fill="none"
            className="oa-splash-mark"
          >
            <path
              d="M22 19.5a18 18 0 1 0 20 0"
              stroke="currentColor"
              strokeWidth="5.4"
              strokeLinecap="round"
            />
            <path
              d="M32 11.5v22"
              stroke="currentColor"
              strokeWidth="5.4"
              strokeLinecap="round"
            />
          </svg>
          <span className="oa-splash-wordmark">OpenAgents</span>
        </div>

        <p className="oa-splash-tagline">Agents that work for you.</p>

        <div className="oa-splash-actions">
          <button
            type="button"
            {...primaryBtnProps}
            className={`oa-splash-signin-btn ${primaryBtnProps.className ?? ""}`}
            disabled={signingIn}
            onClick={onSignIn}
          >
            {signingIn ? (
              <>
                <span className="oa-splash-spinner" />
                <span>Waiting for browser…</span>
              </>
            ) : (
              <>
                <span>Log in</span>
                <span aria-hidden="true">→</span>
              </>
            )}
          </button>

          {signingIn && (
            <button
              type="button"
              className="oa-splash-cancel-btn"
              onClick={onCancelSignIn}
            >
              Cancel
            </button>
          )}

          {error && !signingIn && (
            <div className="oa-splash-error" role="alert">
              {error}
            </div>
          )}
        </div>
      </main>

      <footer className="oa-splash-footer">
        <span>By using OpenAgents, you agree to these </span>
        <button
          type="button"
          className="oa-splash-terms-link"
          onClick={() => desktopApi?.bridge.openUrl("https://openagents.com/terms")}
        >
          Terms
        </button>
      </footer>
    </div>
  );
}
