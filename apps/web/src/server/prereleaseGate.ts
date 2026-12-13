/**
 * Production Prerelease Gate & Darklit "Coming Soon" Splash (`openagents#14690`).
 *
 * When enabled (`OA_PRERELEASE_MODE=1` or `prereleaseMode: true` server override unless
 * `OA_PRERELEASE_MODE=0` explicitly disables it):
 *   - Unauthenticated visitors see a clean Darklit v2 "Coming soon" splash at `/` and are
 *     redirected to `/` from all public marketing/blog/docs/product routes (zero blog posts,
 *     docs, or unpublished pages exposed).
 *   - `/login`, `/api/auth/*`, `/status`, `/api/status/*`, static assets, and webhooks stay
 *     accessible so approved users can authenticate and `/status` stays live.
 *   - Authenticated users whose email matches `ADMIN_EMAIL` (`chris@openagents.com`),
 *     `OA_PRERELEASE_ALLOWED_EMAILS`, or `OA_PRERELEASE_ALLOWED_ACCOUNTS` bypass the gate
 *     completely and use the full live service.
 *   - Authenticated users NOT on the allowlist see a clean Darklit "Private preview" gate
 *     with a Log out control (and `403` on API calls).
 */
import { ADMIN_EMAIL, isAdminEmail } from "@openagentsinc/shared/admin.ts"
import type { AuthPrincipal } from "./Auth.ts"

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
    pathname.startsWith("/auth/")
  ) {
    return true
  }

  if (
    pathname === "/status" ||
    pathname === "/status/" ||
    pathname === "/api/status/snapshot" ||
    pathname === "/api/status/stream"
  ) {
    return true
  }

  if (
    pathname === "/health" ||
    pathname === "/api/health" ||
    pathname.startsWith("/api/webhooks/") ||
    pathname === "/api/stripe/webhook" ||
    pathname === "/api/slack/events"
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
}): string => {
  const email = (options?.signedInEmail ?? "").trim()
  const isRestrictedSignedIn = email.length > 0

  const title = isRestrictedSignedIn ? "OpenAgents — Private preview" : "OpenAgents — Coming soon"
  const heading = isRestrictedSignedIn ? "Private preview" : "Coming soon"
  const detail = isRestrictedSignedIn
    ? `${escapeHtml(email)} does not have prerelease access yet.`
    : "OpenAgents is in private preview."

  const actionHtml = isRestrictedSignedIn
    ? `<div class="actions">
        <button id="oa-logout-btn" type="button" class="btn-primary">Log out</button>
        <a href="/status" class="btn-link">Status</a>
      </div>
      <script>
        document.getElementById("oa-logout-btn")?.addEventListener("click", async () => {
          try { await fetch("/api/auth/logout", { method: "POST" }); } catch {}
          window.location.href = "/";
        });
      </script>`
    : `<div class="actions">
        <a href="/login" class="btn-primary">Log in</a>
        <a href="/status" class="btn-link">Status</a>
      </div>`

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
      --oa-hairline-strong: rgba(255, 255, 255, 0.16);
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      background: var(--oa-void);
      color: var(--oa-ink-primary);
      font-family: "Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    main {
      min-height: 100%;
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
    .brand {
      margin: 0;
      font-size: 15px;
      line-height: 21px;
      font-weight: 500;
      color: var(--oa-ink-muted);
    }
    h1 {
      margin: 0;
      font-size: 32px;
      line-height: 38px;
      font-weight: 500;
      letter-spacing: -0.02em;
      color: var(--oa-ink-primary);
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
    .btn-link {
      display: inline-flex;
      align-items: center;
      min-height: 36px;
      padding: 0 4px;
      color: var(--oa-ink-body);
      font-size: 13px;
      text-decoration: none;
      border-bottom: 1px solid var(--oa-hairline-strong);
    }
    .btn-link:hover {
      color: var(--oa-ink-primary);
      border-bottom-color: var(--oa-ink-primary);
    }
  </style>
</head>
<body>
  <main data-testid="prerelease-splash">
    <svg class="mark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="48" height="48" aria-hidden="true">
      <path d="M22 18a18 18 0 1 0 20 0" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" />
      <path d="M32 10v22" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" />
    </svg>
    <div class="brand">OpenAgents</div>
    <h1>${heading}</h1>
    <p>${detail}</p>
    ${actionHtml}
  </main>
</body>
</html>`
}
