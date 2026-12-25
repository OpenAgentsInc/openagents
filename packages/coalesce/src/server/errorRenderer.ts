/**
 * Theme-Aware Interactive Debug Error Renderer (`Psionic` / `Darklit` / `Arcade` on `#000000`
 * ground, `Psionic Sans` + `Psionic Mono`, ZERO `Protomolecule`) & Redacted Production Envelopes
 * (`#15085`, `docs/errors.md`).
 */
import { Effect } from "effect"
import { scrubFreeformTelemetryText, scrubTelemetryPath } from "./telemetry.js"

export type CoalesceColorTheme = "psionic" | "darklit" | "arcade"

export const ADMITTED_COLOR_THEMES = ["psionic", "darklit", "arcade"] as const

export function isAdmittedColorTheme(theme: string): theme is CoalesceColorTheme {
  return theme === "psionic" || theme === "darklit" || theme === "arcade"
}

export function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export interface ClassifiedStackFrame {
  readonly raw: string
  readonly functionName: string
  readonly location: string
  readonly origin: "application" | "internal"
}

const INTERNAL_FRAME_MARKERS = [
  "node:",
  "node_modules/",
  "node_modules\\",
  "packages/coalesce/src/server/",
  "effect/dist/"
]

export function parseAndClassifyStackFrames(rawStack: string | undefined): ReadonlyArray<ClassifiedStackFrame> {
  if (!rawStack || rawStack.trim().length === 0) return []
  const lines = rawStack.split(/\r?\n/)
  const frames: Array<ClassifiedStackFrame> = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed.startsWith("at ")) continue
    const scrubbed = scrubFreeformTelemetryText(trimmed)
    const body = scrubbed.slice(3).trim()
    let functionName = "<anonymous>"
    let location = body
    const openParen = body.lastIndexOf("(")
    if (openParen > 0 && body.endsWith(")")) {
      functionName = body.slice(0, openParen).trim() || "<anonymous>"
      location = body.slice(openParen + 1, -1).trim()
    }
    const isInternal = INTERNAL_FRAME_MARKERS.some((marker) => location.includes(marker))
    frames.push({
      raw: scrubbed,
      functionName,
      location,
      origin: isInternal ? "internal" : "application"
    })
  }
  return frames
}

const SENSITIVE_HEADER_NAMES: ReadonlySet<string> = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-csrf-token",
  "x-xsrf-token",
  "x-api-key",
  "openagents-api-key",
  "proxy-authorization"
])

export function redactHeadersForDisplay(
  headers: Headers | Readonly<Record<string, string | undefined>>
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {}
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      out[lower] = SENSITIVE_HEADER_NAMES.has(lower)
        ? "[REDACTED]"
        : scrubFreeformTelemetryText(value)
    })
    return out
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    out[lower] = SENSITIVE_HEADER_NAMES.has(lower)
      ? "[REDACTED]"
      : scrubFreeformTelemetryText(value)
  }
  return out
}

const THEME_ACCENT_TOKENS: Readonly<
  Record<CoalesceColorTheme, { readonly accent: string; readonly ring: string; readonly muted: string }>
> = {
  psionic: { accent: "#5eead4", ring: "#14b8a6", muted: "#9ca3af" },
  darklit: { accent: "#e5e7eb", ring: "#6b7280", muted: "#9ca3af" },
  arcade: { accent: "#fbbf24", ring: "#f59e0b", muted: "#a1a1aa" }
}

export interface DebugErrorRenderOptions {
  readonly status?: number | undefined
  readonly requestId: string
  readonly method?: string | undefined
  readonly path?: string | undefined
  readonly routePattern?: string | undefined
  readonly middlewareChain?: ReadonlyArray<string> | undefined
  readonly headers?: Headers | Readonly<Record<string, string | undefined>> | undefined
  readonly theme?: CoalesceColorTheme | undefined
  readonly debug: boolean
  readonly wantsJson?: boolean | undefined
}

export interface RenderedErrorOutput {
  readonly status: number
  readonly contentType: string
  readonly body: string
}

function extractErrorSummary(error: unknown): {
  readonly name: string
  readonly debugSummary: string
  readonly stack: string | undefined
} {
  if (error instanceof Error) {
    const tagProp = "_tag" in error ? error._tag : undefined
    const name = typeof tagProp === "string" && tagProp.length > 0 ? tagProp : error.name || "Error"
    return {
      name,
      debugSummary: scrubFreeformTelemetryText(error.message || name),
      stack: error.stack
    }
  }
  if (typeof error === "object" && error !== null) {
    const tagProp = "_tag" in error ? error._tag : undefined
    const msgProp = "message" in error ? error.message : undefined
    const name = typeof tagProp === "string" ? tagProp : "UnhandledError"
    const msg = typeof msgProp === "string" ? scrubFreeformTelemetryText(msgProp) : name
    return { name, debugSummary: msg, stack: undefined }
  }
  return {
    name: "UnhandledError",
    debugSummary: scrubFreeformTelemetryText(String(error)),
    stack: undefined
  }
}

export function renderDebugErrorHtml(
  error: unknown,
  options: Omit<DebugErrorRenderOptions, "debug" | "wantsJson">
): string {
  const rawTheme = options.theme ?? "psionic"
  const safeTheme: CoalesceColorTheme = isAdmittedColorTheme(rawTheme) ? rawTheme : "psionic"
  const tokens = THEME_ACCENT_TOKENS[safeTheme]
  const status = options.status ?? 500
  const { name, debugSummary, stack } = extractErrorSummary(error)
  const frames = parseAndClassifyStackFrames(stack)
  const appFrames = frames.filter((f) => f.origin === "application")
  const internalFrames = frames.filter((f) => f.origin === "internal")
  const safePath = scrubTelemetryPath(options.path ?? "/")
  const safeMethod = escapeHtmlText(options.method ?? "GET")
  const safeRoute = escapeHtmlText(options.routePattern ?? safePath)
  const safeMiddleware = escapeHtmlText((options.middlewareChain ?? []).join(" -> ") || "none")
  const safeHeaders = options.headers ? redactHeadersForDisplay(options.headers) : {}

  const renderFrameRow = (frame: ClassifiedStackFrame, highlight: boolean): string =>
    `<li class="oa-frame${highlight ? " oa-frame-caller" : ""}" data-frame-origin="${frame.origin}">` +
    `<span class="oa-frame-fn">${escapeHtmlText(frame.functionName)}</span>` +
    `<code class="oa-mono oa-frame-loc">${escapeHtmlText(frame.location)}</code>` +
    `</li>`

  const callerMarkup =
    appFrames.length > 0
      ? appFrames.map((f, idx) => renderFrameRow(f, idx === 0)).join("\n")
      : `<li class="oa-frame-empty">No application frames recorded</li>`

  const internalMarkup =
    internalFrames.length > 0
      ? `<details class="oa-advanced"><summary>Internal runtime frames (${internalFrames.length})</summary><ol class="oa-frame-list">${internalFrames
          .map((f) => renderFrameRow(f, false))
          .join("\n")}</ol></details>`
      : ""

  const headerRows = Object.entries(safeHeaders)
    .map(
      ([k, v]) =>
        `<div class="oa-pair"><span>${escapeHtmlText(k)}</span><code class="oa-mono">${escapeHtmlText(v)}</code></div>`
    )
    .join("\n")

  return [
    "<!doctype html>",
    `<html lang="en" data-theme="dark" data-color-theme="${safeTheme}">`,
    "<head>",
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${escapeHtmlText(name)} · ${status}</title>`,
    "  <style>",
    "    :root {",
    "      --oa-bg: #000000;",
    "      --oa-fg: #f5f5f7;",
    `      --oa-muted: ${tokens.muted};`,
    `      --oa-accent: ${tokens.accent};`,
    `      --oa-ring: ${tokens.ring};`,
    '      --oa-font-sans: "Psionic Sans", ui-sans-serif, system-ui, -apple-system, sans-serif;',
    '      --oa-font-mono: "Psionic Mono", ui-monospace, SFMono-Regular, Menlo, monospace;',
    "    }",
    "    body { margin: 0; background: var(--oa-bg); color: var(--oa-fg); font-family: var(--oa-font-sans); line-height: 1.5; }",
    "    main { max-width: 60rem; margin: 0 auto; padding: 2.5rem 1.5rem; }",
    "    .oa-ring-glyph { display: inline-block; width: 0.625rem; height: 0.625rem; border-radius: 9999px; border: 2px solid var(--oa-ring); margin-inline-end: 0.5rem; }",
    "    h1 { font-size: 1.375rem; font-weight: 500; margin: 0 0 0.5rem 0; }",
    "    .oa-summary { color: var(--oa-muted); margin: 0 0 1.5rem 0; }",
    "    .oa-mono { font-family: var(--oa-font-mono); font-size: 0.8125rem; }",
    "    .oa-card { border: 1px solid #1f2937; border-radius: 0.5rem; padding: 1rem 1.25rem; margin-bottom: 1rem; }",
    "    .oa-frame-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.5rem; }",
    "    .oa-frame { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.5rem; padding: 0.5rem 0.75rem; border-radius: 0.375rem; border: 1px solid #18181b; }",
    "    .oa-frame-caller { border-color: var(--oa-ring); background: rgba(20, 184, 166, 0.08); }",
    "    .oa-advanced summary { cursor: pointer; color: var(--oa-muted); padding: 0.5rem 0; }",
    "    .oa-pair { display: flex; justify-content: space-between; gap: 1rem; padding: 0.25rem 0; border-bottom: 1px solid #111827; }",
    "  </style>",
    "</head>",
    "<body>",
    '  <main role="main" aria-labelledby="oa-error-heading">',
    `    <h1 id="oa-error-heading"><span class="oa-ring-glyph" aria-hidden="true"></span>${escapeHtmlText(name)} · ${status}</h1>`,
    `    <p class="oa-summary">${escapeHtmlText(debugSummary)}</p>`,
    '    <section class="oa-card" aria-label="Request context">',
    `      <div class="oa-pair"><span>Request</span><code class="oa-mono">${safeMethod} ${escapeHtmlText(safePath)}</code></div>`,
    `      <div class="oa-pair"><span>Route</span><code class="oa-mono">${safeRoute}</code></div>`,
    `      <div class="oa-pair"><span>Middleware</span><code class="oa-mono">${safeMiddleware}</code></div>`,
    `      <div class="oa-pair"><span>Request id</span><code class="oa-mono">${escapeHtmlText(options.requestId)}</code></div>`,
    "    </section>",
    '    <section class="oa-card" aria-label="Application stack frames">',
    '      <ol class="oa-frame-list">',
    callerMarkup,
    "      </ol>",
    internalMarkup,
    "    </section>",
    headerRows.length > 0
      ? `    <section class="oa-card" aria-label="Redacted headers">${headerRows}</section>`
      : "",
    "  </main>",
    "</body>",
    "</html>"
  ]
    .filter((line) => line.length > 0)
    .join("\n")
}

function statusPublicMessage(status: number): string {
  if (status === 404) return "Not found."
  if (status === 403) return "Forbidden."
  if (status === 401) return "Unauthenticated."
  return "Server error."
}

export function renderErrorOutput(
  error: unknown,
  options: DebugErrorRenderOptions
): RenderedErrorOutput {
  const status = options.status ?? 500
  const rawTheme = options.theme ?? "psionic"
  const safeTheme: CoalesceColorTheme = isAdmittedColorTheme(rawTheme) ? rawTheme : "psionic"

  if (!options.debug) {
    // Production / non-debug mode: ZERO stack traces, ZERO SQL, ZERO file paths, ZERO secrets!
    const publicMessage = statusPublicMessage(status)
    if (options.wantsJson) {
      return {
        status,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({
          message: publicMessage,
          requestId: options.requestId
        })
      }
    }
    const tokens = THEME_ACCENT_TOKENS[safeTheme]
    const minimalHtml = [
      "<!doctype html>",
      `<html lang="en" data-theme="dark" data-color-theme="${safeTheme}">`,
      "<head>",
      '  <meta charset="utf-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1">',
      `  <title>${escapeHtmlText(publicMessage)}</title>`,
      "  <style>",
      '    body { margin: 0; background: #000000; color: #f5f5f7; font-family: "Psionic Sans", system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; }',
      `    .oa-box { border: 1px solid #1f2937; border-radius: 0.5rem; padding: 1.5rem 2rem; } .oa-id { color: ${tokens.muted}; font-family: "Psionic Mono", monospace; font-size: 0.75rem; }`,
      "  </style>",
      "</head>",
      "<body>",
      `  <main class="oa-box"><h1>${escapeHtmlText(publicMessage)}</h1><p class="oa-id">${escapeHtmlText(options.requestId)}</p></main>`,
      "</body>",
      "</html>"
    ].join("\n")
    return {
      status,
      contentType: "text/html; charset=utf-8",
      body: minimalHtml
    }
  }

  if (options.wantsJson) {
    const { name, debugSummary, stack } = extractErrorSummary(error)
    const frames = parseAndClassifyStackFrames(stack)
    return {
      status,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        error: name,
        message: debugSummary,
        requestId: options.requestId,
        callerFrames: frames
          .filter((f) => f.origin === "application")
          .map((f) => `${f.functionName} (${f.location})`)
      })
    }
  }

  return {
    status,
    contentType: "text/html; charset=utf-8",
    body: renderDebugErrorHtml(error, options)
  }
}

export interface CustomErrorHandler<Ctx, Resp> {
  readonly _kind: "CoalesceCustomErrorHandler"
  readonly render: (error: unknown, ctx: Ctx) => Effect.Effect<Resp | undefined>
}

export const ErrorHandler = {
  define: <Ctx, Resp>(options: {
    readonly render: (error: unknown, ctx: Ctx) => Effect.Effect<Resp | undefined>
  }): CustomErrorHandler<Ctx, Resp> => ({
    _kind: "CoalesceCustomErrorHandler",
    render: options.render
  })
} as const
