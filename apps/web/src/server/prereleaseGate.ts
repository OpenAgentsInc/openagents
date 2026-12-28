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
import { Context, Layer } from "effect"
import { ADMIN_EMAIL, isAdminEmail } from "@openagentsinc/shared/admin.ts"
import type { AuthPrincipal } from "./Auth.ts"

export interface PrereleaseGateConfigData {
  readonly prereleaseDefault: boolean
  readonly apiConsoleDefault: boolean
  readonly simpleDec14LaunchDefault: boolean
}

export class PrereleaseGateConfig extends Context.Service<
  PrereleaseGateConfig,
  PrereleaseGateConfigData
>()("openagents/PrereleaseGateConfig") {
  static readonly layer = (config: {
    readonly prereleaseDefault?: boolean | undefined
    readonly apiConsoleDefault?: boolean | undefined
    readonly simpleDec14LaunchDefault?: boolean | undefined
  }): Layer.Layer<PrereleaseGateConfig> =>
    Layer.succeed(PrereleaseGateConfig, {
      prereleaseDefault: config.prereleaseDefault === true,
      apiConsoleDefault: config.apiConsoleDefault === true,
      simpleDec14LaunchDefault: config.simpleDec14LaunchDefault === true
    })
}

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

/**
 * When enabled alongside Prerelease Mode (`OA_API_CONSOLE_LAUNCH=1` or `apiConsoleDefault: true`
 * unless `OA_API_CONSOLE_LAUNCH=0` explicitly disables it):
 *   - `/` remains the Darklit v2 countdown splash ("Opening soon") for unauthenticated and
 *     non-admin visitors.
 *   - Any authenticated user can directly access the API Console (`/console`, `/playground`,
 *     `/settings`, `/settings/api-keys`, `/settings/usage`, `/settings/billing`,
 *     `/settings/rate-limits`, `/settings/members`, `/settings/workspaces`, `/settings/privacy`,
 *     `/settings/accounts`, plus console-linked docs/models/pricing/status) and its backend APIs
 *     (including `/api/v1/*`, `/v1/*`, `/api/billing/*`, `/api/credits/*`, `/api/mesh/api-keys*`,
 *     and workspace/member `/api/teams*` CRUD). Unauthenticated visitors to any API Console URL
 *     are redirected `302` to `/login?next=<encoded path>`.
 *   - Project chat & workspace threads (`/chat`, `/c`, `/projects`, `/inbox`, `/environments`,
 *     `/dashboard`, `/settings/connectors`, `/api/conversations*`, `/api/projects*`, etc.)
 *     stay strictly gated behind the prerelease allowlist.
 */
export const isApiConsolePublicEnabled = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  defaultEnabled = false
): boolean => {
  const raw = (env["OA_API_CONSOLE_LAUNCH"] ?? env["OA_PRERELEASE_API_CONSOLE"] ?? "")
    .trim()
    .toLowerCase()
  if (raw === "0" || raw === "false" || raw === "off") return false
  if (raw === "1" || raw === "true" || raw === "on") return true
  return defaultEnabled
}

export const isSimpleDec14LaunchEnabled = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  defaultEnabled = false
): boolean => {
  const raw = (env["OA_SIMPLE_DEC14_LAUNCH"] ?? "").trim().toLowerCase()
  if (raw === "0" || raw === "false" || raw === "off") return false
  if (raw === "1" || raw === "true" || raw === "on") return true
  return defaultEnabled
}

export const resolvePrereleaseSurfaceState = (options: {
  readonly principal: AuthPrincipal | null
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly prereleaseDefault?: boolean | undefined
  readonly apiConsoleDefault?: boolean | undefined
  readonly simpleDec14LaunchDefault?: boolean | undefined
}): {
  readonly prereleaseActive: boolean
  readonly apiConsoleLaunch: boolean
  readonly simpleDec14Launch: boolean
  readonly fullPreviewApproved: boolean
  readonly apiConsoleOnly: boolean
} => {
  const env = options.env ?? process.env
  const prereleaseActive = isPrereleaseModeEnabled(env, options.prereleaseDefault === true)
  const apiConsoleLaunch =
    prereleaseActive && isApiConsolePublicEnabled(env, options.apiConsoleDefault === true)
  const simpleDec14Launch = isSimpleDec14LaunchEnabled(
    env,
    options.simpleDec14LaunchDefault === true
  )
  const fullPreviewApproved = isPrereleaseApprovedPrincipal(options.principal, env)
  return {
    prereleaseActive,
    apiConsoleLaunch,
    simpleDec14Launch,
    fullPreviewApproved,
    apiConsoleOnly: apiConsoleLaunch && !fullPreviewApproved
  }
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
    pathname.startsWith("/api/public/") ||
    pathname === "/openagents" ||
    pathname === "/openagents/" ||
    pathname.startsWith("/openagents/") ||
    pathname === "/p" ||
    pathname === "/p/" ||
    pathname.startsWith("/p/") ||
    pathname.startsWith("/s/") ||
    pathname === "/api/v1/shares" ||
    pathname.startsWith("/api/v1/shares/") ||
    pathname.startsWith("/api/v1/cloud-mirror/") ||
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

const normalizePath = (pathname: string): string =>
  pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname

/**
 * Legal & public model-card reference pages readable without login while API Console Launch
 * is active (so `/login` legal links and shared `/models/pq4a` links work for logged-out visitors).
 */
export const isApiConsoleLegalPath = (pathname: string): boolean => {
  const p = normalizePath(pathname)
  return (
    p === "/terms" ||
    p === "/terms.md" ||
    p === "/privacy" ||
    p === "/privacy.md" ||
    p === "/models" ||
    p.startsWith("/models/") ||
    p === "/docs/models/psionic-qwen-4" ||
    p === "/docs/models/psionic-qwen-4.md" ||
    p === "/docs/models/psionic-zealot" ||
    p === "/docs/models/psionic-zealot.md" ||
    p === "/blog/introducing-psionic-qwen-4-abliterated" ||
    p === "/blog/frozen-exact-core-tassadar-zeratul-coalesce-3d" ||
    p.startsWith("/api/mesh/pirateface/")
  )
}

const API_CONSOLE_EXACT_PAGES = new Set<string>([
  "/console",
  "/playground",
  "/settings",
  "/settings/api-keys",
  "/settings/usage",
  "/settings/billing",
  "/settings/rate-limits",
  "/settings/members",
  "/settings/workspaces",
  "/settings/privacy",
  "/settings/accounts",
  "/pricing",
  "/pricing.md",
  "/status",
  "/docs",
  "/docs.md",
  "/declaude",
  "/declaude.md",
  "/models"
])

/**
 * Authenticated UI & reference pages opened by API Console Launch (`OA_API_CONSOLE_LAUNCH=1`).
 * Unauthenticated requests redirect `302` to `/login?next=<path>`; project chat (`/chat`,
 * `/c`, `/projects`, `/dashboard`, `/inbox`, `/environments`, `/settings/connectors`, etc.)
 * is intentionally excluded and stays gated.
 */
export const isApiConsolePagePath = (pathname: string): boolean => {
  const p = normalizePath(pathname)
  if (API_CONSOLE_EXACT_PAGES.has(p)) return true
  if (
    p.startsWith("/docs/") ||
    p.startsWith("/models/") ||
    p === "/effuse/tps" ||
    p.startsWith("/effuse/tps/")
  ) {
    return true
  }
  return false
}

const TEAM_WORKSPACE_API_RE =
  /^\/api\/teams(?:\/[^/]+(?:\/members(?:\/[^/]+)?)?|\/invitations\/[^/]+(?:\/accept)?)?$/

/**
 * Authenticated backend APIs required by the API Console UI and OpenAI/Anthropic SDK inference.
 * Explicitly excludes chat/project/conversation/environment/sandbox/connector/forge APIs.
 */
export const isApiConsoleApiPath = (pathname: string): boolean => {
  const p = normalizePath(pathname)
  if (
    p === "/api/mode" ||
    p === "/openapi.json" ||
    p === "/api/credits/checkout" ||
    p === "/api/credits/redeem" ||
    p === "/api/credits/status" ||
    p === "/api/mesh/api-keys" ||
    p.startsWith("/api/mesh/api-keys/") ||
    p === "/api/mesh/v1/chat/completions" ||
    p === "/api/mesh/v1/images/generations" ||
    p === "/api/billing/profile" ||
    p === "/api/billing/history" ||
    p === "/api/billing/portal" ||
    p === "/api/status/snapshot" ||
    p === "/api/status/stream" ||
    p.startsWith("/api/effuse/tps/") ||
    p === "/api/v1/invoke" ||
    p === "/mcp" ||
    p.startsWith("/mcp/") ||
    p === "/v1" ||
    p.startsWith("/v1/")
  ) {
    return true
  }

  if (
    p === "/api/v1/chat/completions" ||
    p === "/api/playground/opencode/chat/completions" ||
    p === "/api/v1/completions" ||
    p === "/api/v1/messages" ||
    p.startsWith("/api/v1/messages/") ||
    p === "/api/v1/responses" ||
    p.startsWith("/api/v1/responses/") ||
    p === "/api/v1/embeddings" ||
    p === "/api/v1/images/generations" ||
    p.startsWith("/api/v1/images/artifacts/") ||
    p === "/api/v1/inference" ||
    p === "/api/v1/models" ||
    p.startsWith("/api/v1/models/") ||
    p === "/api/v1/pricing/changes" ||
    p === "/api/v1/checkpoints" ||
    p === "/api/v1/openapi.json" ||
    p === "/api/v1/account/balance" ||
    p === "/api/v1/account/auto-recharge" ||
    p.startsWith("/api/v1/usage/") ||
    p === "/api/v1/credits/ledger" ||
    p.startsWith("/api/v1/keys/") ||
    p === "/api/v1/experiments" ||
    p.startsWith("/api/v1/experiments/") ||
    p === "/api/v1/feedback" ||
    p === "/api/v1/files" ||
    p.startsWith("/api/v1/files/") ||
    p === "/api/v1/batches" ||
    p.startsWith("/api/v1/batches/")
  ) {
    return true
  }

  // Core workspace/member/invitation CRUD on /api/teams plus slim /api/projects telemetry CRUD (#15001).
  if (TEAM_WORKSPACE_API_RE.test(p) || p === "/api/projects" || p.startsWith("/api/projects/")) {
    return true
  }

  return false
}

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
  readonly consoleHref?: string | null | undefined
}): string => {
  const email = (options?.signedInEmail ?? "").trim()
  const isRestrictedSignedIn = email.length > 0
  const consoleHref = (options?.consoleHref ?? "").trim()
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

  const consoleBtnHtml =
    isRestrictedSignedIn && consoleHref.startsWith("/")
      ? `<a href="${escapeHtml(consoleHref)}" class="btn-primary">API Console</a>`
      : ""

  const actionHtml = isRestrictedSignedIn
    ? `<div class="actions">
        ${consoleBtnHtml}
        <button id="oa-logout-btn" type="button" class="${consoleBtnHtml ? "btn-secondary" : "btn-primary"}">Log out</button>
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
      font-family: "Psionic Sans", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    @font-face {
      font-family: "Psionic Sans";
      font-style: normal;
      font-display: swap;
      font-weight: 100 900;
      src: url(/fonts/PsionicSans-Variable.woff2) format("woff2");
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
      font-family: "Psionic Sans", sans-serif;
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
    .btn-secondary {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 36px;
      padding: 0 18px;
      border-radius: 9999px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: transparent;
      color: var(--oa-ink-primary);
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
