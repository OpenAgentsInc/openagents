/**
 * Production Prerelease Gate & Darklit "Coming Soon" Splash (`openagents#14690`).
 *
 * When enabled (`OA_PRERELEASE_MODE=1` or `prereleaseMode: true` server override unless
 * `OA_PRERELEASE_MODE=0` explicitly disables it):
 *   - Unauthenticated visitors see a clean Darklit v2 "Coming soon" splash at `/` with a
 *     live launch countdown timer and are redirected to `/` from all public marketing, blog,
 *     docs, status, and product routes.
 *   - `/login`, `/api/auth/*`, static assets, health checks, and webhooks stay accessible so
 *     approved users can authenticate. `/status` and `/api/status/*` require an approved
 *     authenticated session while Prerelease Mode is active.
 *   - Authenticated users whose email matches `ADMIN_EMAIL` (`chris@openagents.com`),
 *     `OA_PRERELEASE_ALLOWED_EMAILS`, or `OA_PRERELEASE_ALLOWED_ACCOUNTS` bypass the gate
 *     completely and use the full live service.
 *   - Authenticated users NOT on the allowlist see a clean Darklit "Private preview" gate
 *     with a Log out control (and `403` on API calls).
 */
import { ADMIN_EMAIL, isAdminEmail } from "@openagentsinc/shared/admin.ts"
import type { AuthPrincipal } from "./Auth.ts"

/** Default public launch target: Monday, December 14, 2026 at 2:00 PM CT (CST, UTC-6). */
export const DEFAULT_PRERELEASE_LAUNCH_AT_ISO = "2026-12-14T20:00:00Z"

export const resolvePrereleaseLaunchAtMs = (
  env: Readonly<Record<string, string | undefined>> = process.env
): number => {
  const raw = (env["OA_PRERELEASE_LAUNCH_AT"] ?? "").trim()
  if (raw.length > 0) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return Date.parse(DEFAULT_PRERELEASE_LAUNCH_AT_ISO)
}

export const formatPrereleaseCountdown = (remainingMs: number): string => {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000))
  const days = Math.floor(totalSeconds / 86_400)
  const hours = Math.floor((totalSeconds % 86_400) / 3_600)
  const minutes = Math.floor((totalSeconds % 3_600) / 60)
  const seconds = totalSeconds % 60
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${pad(days)}:${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
}

export const isPrereleaseModeEnabled = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  defaultEnabled = false
): boolean => {
  const raw = (env["OA_PRERELEASE_MODE"] ?? "").trim().toLowerCase()
  if (raw === "0" || raw === "false" || raw === "off") return false
  if (raw === "1" || raw === "true" || raw === "on") return true
  return defaultEnabled
}

const parseCsvSet = (raw: string | undefined): ReadonlySet<string> => {
  if (!raw) return new Set()
  const out = new Set<string>()
  for (const part of raw.split(",")) {
    const clean = part.trim().toLowerCase()
    if (clean.length > 0) out.add(clean)
  }
  return out
}

export const isPrereleaseApprovedPrincipal = (
  principal: AuthPrincipal | null,
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean => {
  if (principal === null) return false
  if (principal.authMethod === "dev_local") return true
  if (typeof principal.meshApiKeyId === "string" && principal.meshApiKeyId.trim().length > 0) {
    return true
  }
  if (isAdminEmail(principal.email)) return true

  const allowedEmails = parseCsvSet(env["OA_PRERELEASE_ALLOWED_EMAILS"])
  const email = (principal.email ?? "").trim().toLowerCase()
  if (email.length > 0 && (email === ADMIN_EMAIL || allowedEmails.has(email))) {
    return true
  }

  const allowedAccounts = parseCsvSet(env["OA_PRERELEASE_ALLOWED_ACCOUNTS"])
  const accountId = principal.accountId.trim().toLowerCase()
  if (accountId.length > 0 && allowedAccounts.has(accountId)) {
    return true
  }

  return false
}

const STATIC_EXT_RE = /\.(?:js|mjs|css|woff2?|ttf|otf|svg|png|jpe?g|webp|ico|map)$/i

export const isPrereleaseBypassPath = (pathname: string): boolean => {
  if (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/fonts/") ||
    pathname.startsWith("/@vite/") ||
    pathname.startsWith("/@fs/") ||
    pathname.startsWith("/src/") ||
    pathname.startsWith("/node_modules/") ||
    pathname === "/favicon.ico" ||
    pathname === "/favicon.svg" ||
    pathname === "/robots.txt" ||
    pathname === "/manifest.json" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/sw.js" ||
    STATIC_EXT_RE.test(pathname)
  ) {
    return true
  }

  if (
    pathname === "/login" ||
    pathname === "/login/" ||
    pathname.startsWith("/api/auth/") ||
    pathname.startsWith("/auth/") ||
    pathname === "/.well-known/jwks.json" ||
    pathname === "/.well-known/openid-configuration" ||
    pathname === "/.well-known/oauth-authorization-server"
  ) {
    return true
  }

  if (
    pathname === "/health" ||
    pathname === "/api/health" ||
    pathname.startsWith("/update/api/") ||
    pathname.startsWith("/api/webhooks/") ||
    pathname === "/api/stripe/webhook" ||
    pathname === "/api/slack/events"
  ) {
    return true
  }

  if (
    pathname === "/AGENTS.md" ||
    pathname === "/agents.md" ||
    pathname === "/skill.md" ||
    pathname === "/SKILL.md" ||
    pathname === "/llms.txt" ||
    pathname === "/llms-full.txt" ||
    pathname === "/auth.md" ||
    (pathname.startsWith("/agents/") && pathname.endsWith(".md")) ||
    pathname === "/.well-known/agent-skills/openagents/SKILL.md" ||
    pathname === "/.well-known/agent-skills/index.json" ||
    pathname === "/api/v1/models" ||
    pathname === "/api/public/models" ||
    pathname === "/api/v1/openapi.json"
  ) {
    return true
  }

  return false
}

export const isPrereleaseApiPath = (pathname: string): boolean =>
  pathname.startsWith("/api/") ||
  pathname.startsWith("/v1/") ||
  pathname.startsWith("/mcp") ||
  pathname.startsWith("/.well-known/") ||
  pathname === "/openapi.json"

const escapeHtml = (raw: string): string =>
  raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")

export const renderPrereleaseSplashHtml = (options?: {
  readonly signedInEmail?: string | null | undefined
  readonly launchAtMs?: number | undefined
  readonly nowMs?: number | undefined
}): string => {
  const email = (options?.signedInEmail ?? "").trim()
  const isRestrictedSignedIn = email.length > 0
  const targetMs = options?.launchAtMs ?? resolvePrereleaseLaunchAtMs(process.env)
  const nowMs = options?.nowMs ?? Date.now()
  const initialCountdown = formatPrereleaseCountdown(targetMs - nowMs)
  const targetIso = new Date(targetMs).toISOString()

  const title = isRestrictedSignedIn ? "OpenAgents — Private preview" : "OpenAgents — Opening soon"
  const heading = isRestrictedSignedIn ? "Private preview" : "Opening soon"

  const bodyHtml = isRestrictedSignedIn
    ? `<time id="oa-countdown" class="countdown" datetime="${targetIso}" data-target-ms="${targetMs}" aria-label="Launch countdown">${initialCountdown}</time>
    <p>${escapeHtml(email)} does not have access yet.</p>`
    : `<time id="oa-countdown" class="countdown" datetime="${targetIso}" data-target-ms="${targetMs}" aria-label="Launch countdown">${initialCountdown}</time>`

  const actionHtml = isRestrictedSignedIn
    ? `<div class="actions">
        <button id="oa-logout-btn" type="button" class="btn-primary">Log out</button>
      </div>
      <script>
        document.getElementById("oa-logout-btn")?.addEventListener("click", async () => {
          try { await fetch("/api/auth/logout", { method: "POST" }); } catch {}
          window.location.href = "/";
        });
      </script>`
    : ""

  const countdownScript = `<script>
    (() => {
      const el = document.getElementById("oa-countdown");
      if (!el) return;
      const target = Number(el.getAttribute("data-target-ms"));
      if (!Number.isFinite(target)) return;
      const pad = (n) => String(n).padStart(2, "0");
      const render = () => {
        const total = Math.max(0, Math.floor((target - Date.now()) / 1000));
        const d = Math.floor(total / 86400);
        const h = Math.floor((total % 86400) / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        el.textContent = pad(d) + ":" + pad(h) + ":" + pad(m) + ":" + pad(s);
      };
      render();
      window.setInterval(render, 1000);
    })();
  </script>`

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="rgb(0, 0, 0)" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${title}</title>
  <style>
    :root {
      color-scheme: dark;
      --oa-void: rgb(0, 0, 0);
      --oa-ink-primary: rgb(245, 245, 247);
      --oa-ink-body: rgb(161, 161, 166);
      --oa-ink-muted: rgb(120, 120, 126);
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      height: 100dvh;
      overflow: hidden;
      overscroll-behavior: none;
      background: var(--oa-void);
      color: var(--oa-ink-primary);
      font-family: "Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    main {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100dvh;
      overflow: hidden;
      overscroll-behavior: none;
      touch-action: none;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 32px 24px;
      text-align: center;
      gap: 20px;
    }
    .mark {
      width: 48px;
      height: 48px;
      display: block;
      color: var(--oa-ink-primary);
    }
    h1 {
      margin: 0;
      font-size: 32px;
      line-height: 38px;
      font-weight: 500;
      letter-spacing: -0.02em;
      color: var(--oa-ink-primary);
    }
    .countdown {
      display: block;
      margin: 0;
      font-family: "Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 22px;
      line-height: 28px;
      font-weight: 400;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.02em;
      color: var(--oa-ink-body);
    }
    p {
      margin: 0;
      max-width: 360px;
      font-size: 14px;
      line-height: 22px;
      color: var(--oa-ink-body);
    }
    .actions {
      display: flex;
      align-items: center;
      gap: 16px;
      margin-top: 8px;
    }
    .btn-primary {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 36px;
      padding: 0 18px;
      border-radius: 9999px;
      border: 1px solid var(--oa-ink-primary);
      background: var(--oa-ink-primary);
      color: var(--oa-void);
      font-family: inherit;
      font-size: 13px;
      font-weight: 500;
      text-decoration: none;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <main data-testid="prerelease-splash">
    <svg class="mark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="48" height="48" aria-hidden="true">
      <path d="M22 18a18 18 0 1 0 20 0" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" />
      <path d="M32 10v22" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" />
    </svg>
    <h1>${heading}</h1>
    ${bodyHtml}
    ${actionHtml}
  </main>
  ${countdownScript}
</body>
</html>`
}
