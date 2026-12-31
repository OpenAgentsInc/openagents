/**
 * Coalesce Loopback `--serve` Web Setup & Workspace Page (`#15122` Surface 3).
 *
 * Pure `effect/ui/html` SSR + `X-Coalesce` / `__COALESCE_PAGE__` protocol envelope
 * with external `/assets/setup.css` & `/assets/setup.js` (`GET /` HTML < 20 KiB),
 * zero upward `@openagentsinc/ui` or `@openagentsinc/server-core` imports (compatible with
 * `node --experimental-strip-types`), zero React bytes, zero `localStorage` tokens,
 * zero `'unsafe-inline'`, and zero cloud/third-party endpoint strings.
 */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type { View } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"

export const LoopbackServeTheme = Schema.Literals(["psionic", "darklit", "arcade"])
export type LoopbackServeTheme = typeof LoopbackServeTheme.Type

export interface LoopbackServeSetupPageProps {
  readonly serverId: string
  readonly version: string
  readonly theme: LoopbackServeTheme
  readonly authenticated: boolean
}

export const LoopbackServeSetupPageProps = Schema.Struct({
  serverId: Schema.String,
  version: Schema.String,
  theme: LoopbackServeTheme,
  authenticated: Schema.Boolean
}) satisfies Schema.Schema<LoopbackServeSetupPageProps>

interface LoopbackThemeTokens {
  readonly themeId: LoopbackServeTheme
  readonly colorScheme: "dark"
  readonly surface: string
  readonly surface0: string
  readonly surfaceElevated: string
  readonly surface2: string
  readonly surface3: string
  readonly borderSubtle: string
  readonly border: string
  readonly borderStrong: string
  readonly ink: string
  readonly inkBody: string
  readonly inkMuted: string
  readonly inkFaint: string
  readonly inkInverse: string
  readonly semOk: string
  readonly semAlert: string
  readonly semInfo: string
  readonly semWarn: string
  readonly accentBg: string
  readonly accentFg: string
  readonly fontSans: string
  readonly fontMono: string
}

const FONT_SANS_STACK = '"Psionic Sans", sans-serif'
const FONT_MONO_STACK = '"Psionic Mono", monospace'

const LOOPBACK_THEMES: Readonly<Record<LoopbackServeTheme, LoopbackThemeTokens>> = {
  psionic: {
    themeId: "psionic",
    colorScheme: "dark",
    surface: "#000000",
    surface0: "#050506",
    surfaceElevated: "#0a0a0c",
    surface2: "#101013",
    surface3: "#17171b",
    borderSubtle: "rgba(255, 255, 255, 0.05)",
    border: "rgba(255, 255, 255, 0.09)",
    borderStrong: "rgba(255, 255, 255, 0.16)",
    ink: "#f5f5f7",
    inkBody: "#a3a3ab",
    inkMuted: "#76767e",
    inkFaint: "#494951",
    inkInverse: "#060607",
    semOk: "#4ade80",
    semAlert: "#f06458",
    semInfo: "#6bc3d8",
    semWarn: "#e5a94c",
    accentBg: "#6bc3d8",
    accentFg: "#060607",
    fontSans: FONT_SANS_STACK,
    fontMono: FONT_MONO_STACK
  },
  darklit: {
    themeId: "darklit",
    colorScheme: "dark",
    surface: "#000000",
    surface0: "#09090b",
    surfaceElevated: "#0e0e11",
    surface2: "#141418",
    surface3: "#1c1c21",
    borderSubtle: "rgba(255, 255, 255, 0.05)",
    border: "rgba(255, 255, 255, 0.08)",
    borderStrong: "rgba(255, 255, 255, 0.16)",
    ink: "#f5f5f7",
    inkBody: "#a1a1a6",
    inkMuted: "#78787e",
    inkFaint: "#48484d",
    inkInverse: "#09090b",
    semOk: "#4ade80",
    semAlert: "#f06458",
    semInfo: "#7aa2c4",
    semWarn: "#f59e0b",
    accentBg: "#f5f5f7",
    accentFg: "#09090b",
    fontSans: FONT_SANS_STACK,
    fontMono: FONT_MONO_STACK
  },
  arcade: {
    themeId: "arcade",
    colorScheme: "dark",
    surface: "#030303",
    surface0: "#07141a",
    surfaceElevated: "#0a2029",
    surface2: "#0e2c38",
    surface3: "#164e63",
    borderSubtle: "rgba(69, 210, 255, 0.11)",
    border: "#164e63",
    borderStrong: "#5bc6e0",
    ink: "#f4f2f1",
    inkBody: "#d7cec9",
    inkMuted: "#978f8a",
    inkFaint: "#564e4a",
    inkInverse: "#030303",
    semOk: "#22d3ee",
    semAlert: "#f06458",
    semInfo: "#5bc6e0",
    semWarn: "#ffbb50",
    accentBg: "#5bc6e0",
    accentFg: "#030303",
    fontSans: FONT_SANS_STACK,
    fontMono: FONT_MONO_STACK
  }
}

export function normalizeLoopbackServeTheme(raw: unknown): LoopbackServeTheme {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (s === "darklit") return "darklit"
  if (s === "arcade") return "arcade"
  return "psionic"
}

export function getLoopbackThemeTokens(themeId?: unknown): LoopbackThemeTokens {
  return LOOPBACK_THEMES[normalizeLoopbackServeTheme(themeId)]
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

function serializeSafePageJson(envelope: unknown): string {
  return JSON.stringify(envelope)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
}

function themeBlockCss(selector: string, tk: LoopbackThemeTokens): string {
  return `${selector}{color-scheme:${tk.colorScheme};--oa-void:${tk.surface};--oa-surface-0:${tk.surface0};--oa-surface-1:${tk.surfaceElevated};--oa-surface-2:${tk.surface2};--oa-surface-3:${tk.surface3};--oa-hairline-subtle:${tk.borderSubtle};--oa-hairline:${tk.border};--oa-hairline-strong:${tk.borderStrong};--oa-ink-primary:${tk.ink};--oa-ink-body:${tk.inkBody};--oa-ink-muted:${tk.inkMuted};--oa-ink-faint:${tk.inkFaint};--oa-ink-inverse:${tk.inkInverse};--oa-sem-ok:${tk.semOk};--oa-sem-alert:${tk.semAlert};--oa-sem-info:${tk.semInfo};--oa-sem-warn:${tk.semWarn};--oa-accent:${tk.accentBg};--oa-accent-ink:${tk.accentFg};--font-sans:${tk.fontSans};--font-mono:${tk.fontMono};}`
}

export function buildLoopbackSetupCssAsset(): string {
  const psionic = LOOPBACK_THEMES.psionic
  const darklit = LOOPBACK_THEMES.darklit
  const arcade = LOOPBACK_THEMES.arcade
  return [
    themeBlockCss(":root", psionic),
    themeBlockCss('html[data-color-theme="psionic"]', psionic),
    themeBlockCss('html[data-color-theme="darklit"]', darklit),
    themeBlockCss('html[data-color-theme="arcade"]', arcade),
    "*{box-sizing:border-box;}",
    "html,body,#app{margin:0;padding:0;width:100%;height:100%;overflow:hidden;overscroll-behavior:none;background:var(--oa-void);color:var(--oa-ink-primary);font-family:var(--font-sans);font-size:14px;line-height:22px;font-feature-settings:\"kern\" 1;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;}",
    "[hidden]{display:none!important;}",
    "button,input,textarea,select{font-family:var(--font-sans);font-size:13px;line-height:18px;color:var(--oa-ink-primary);}",
    "button,.oa-btn{min-height:36px;padding:0 12px;border-radius:8px;border:1px solid var(--oa-hairline);background:transparent;cursor:pointer;font-weight:450;display:inline-flex;align-items:center;justify-content:center;gap:6px;transition:background 140ms cubic-bezier(0.22,1,0.36,1),border-color 140ms cubic-bezier(0.22,1,0.36,1);}",
    "button:hover:not(:disabled),.oa-btn:hover:not(:disabled){background:var(--oa-surface-2);}",
    "button:active:not(:disabled),.oa-btn:active:not(:disabled){background:var(--oa-surface-3);}",
    "button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:none;border-color:var(--oa-hairline-strong);}",
    "button:disabled,.oa-btn:disabled{color:var(--oa-ink-faint);cursor:default;}",
    ".btn-primary,.oa-btn[data-variant=\"solid\"][data-color=\"primary\"]{background:var(--oa-ink-primary);color:var(--oa-ink-inverse);border-color:transparent;}",
    ".oa-ring,.ring{width:14px;height:14px;flex:0 0 14px;display:inline-flex;align-items:center;justify-content:center;vertical-align:middle;color:var(--oa-ink-muted);}",
    ".oa-ring[data-state=\"active\"],.oa-ring[data-state=\"mark\"]{color:var(--oa-ink-primary);}",
    ".oa-ring[data-tone=\"ok\"]{color:var(--oa-sem-ok);}",
    ".oa-ring[data-tone=\"alert\"]{color:var(--oa-sem-alert);}",
    ".oa-ring[data-tone=\"warn\"]{color:var(--oa-sem-warn);}",
    ".oa-ring[data-tone=\"info\"]{color:var(--oa-sem-info);}",
    ".oa-ring-svg{stroke:currentColor;}",
    "@keyframes oa-spin{to{transform:rotate(360deg);}}",
    ".ring-working,.oa-ring[data-state=\"working\"] .oa-ring-svg{animation:oa-spin 1100ms linear infinite;}",
    "@media (prefers-reduced-motion:reduce){.ring-working,.oa-ring[data-state=\"working\"] .oa-ring-svg{animation:none;}}",
    "#auth-gate{width:100%;height:100%;display:flex;align-items:center;justify-content:center;padding:24px;}",
    ".auth-sheet{width:100%;max-width:340px;display:flex;flex-direction:column;gap:16px;}",
    ".auth-brand{display:flex;align-items:center;gap:10px;}",
    ".auth-title{margin:0;font-size:20px;line-height:26px;font-weight:500;}",
    ".auth-form{display:flex;flex-direction:column;gap:12px;}",
    ".auth-input{min-height:36px;padding:0 12px;border-radius:8px;border:1px solid var(--oa-hairline);background:var(--oa-surface-1);width:100%;}",
    ".error-row{display:flex;align-items:center;gap:8px;font-size:12px;line-height:16px;color:var(--oa-ink-body);}",
    "#workspace-shell{width:100%;height:100%;display:flex;}",
    ".sidebar{width:248px;flex:0 0 248px;height:100%;background:var(--oa-surface-0);border-right:1px solid var(--oa-hairline-subtle);display:flex;flex-direction:column;}",
    ".sidebar-top{padding:16px;display:flex;align-items:center;justify-content:space-between;gap:8px;}",
    ".session-list{flex:1;overflow-y:auto;padding:0 8px;display:flex;flex-direction:column;gap:2px;}",
    ".session-row{width:100%;min-height:36px;padding:8px 10px;border:none;border-radius:8px;display:flex;align-items:center;gap:8px;text-align:left;justify-content:flex-start;color:var(--oa-ink-body);background:transparent;}",
    ".session-row[aria-current=\"true\"]{background:var(--oa-surface-2);color:var(--oa-ink-primary);}",
    ".session-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;}",
    ".sidebar-footer{padding:12px 16px;border-top:1px solid var(--oa-hairline-subtle);display:flex;flex-direction:column;gap:8px;}",
    ".sidebar-footer-row{display:flex;align-items:center;justify-content:space-between;gap:8px;}",
    ".inline-pair,.oa-inline-pair{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:16px;}",
    ".oa-inline-pair-primary{color:var(--oa-ink-primary);}",
    ".oa-inline-pair-muted,.oa-inline-pair-separator,.muted{color:var(--oa-ink-muted);}",
    ".main-pane{flex:1;height:100%;display:flex;flex-direction:column;background:var(--oa-void);min-width:0;}",
    ".thread-header{width:100%;max-width:640px;margin:0 auto;padding:16px 24px 12px;display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid var(--oa-hairline-subtle);}",
    ".thread-header-left{display:flex;align-items:center;gap:10px;min-width:0;}",
    ".thread-header-right{display:flex;align-items:center;gap:8px;}",
    ".thread-title{margin:0;font-size:15px;line-height:21px;font-weight:500;color:var(--oa-ink-primary);}",
    ".oa-word-switcher,.oa-theme-switcher{display:inline-flex;align-items:center;gap:4px;}",
    ".oa-word-switcher-word,.oa-theme-switcher-option{min-height:36px;padding:0 8px;border:none;border-radius:8px;color:var(--oa-ink-muted);background:transparent;}",
    ".oa-word-switcher-word[aria-selected=\"true\"],.oa-theme-switcher-option[aria-selected=\"true\"]{color:var(--oa-ink-primary);background:var(--oa-surface-2);}",
    ".thread-scroll{flex:1;overflow-y:auto;padding:16px 24px 24px;}",
    ".thread-column{width:100%;max-width:540px;margin:0 auto;display:flex;flex-direction:column;gap:16px;}",
    ".setup-sheet{width:100%;max-width:540px;margin:0 auto;padding:20px;border-radius:12px;border:1px solid var(--oa-hairline);background:var(--oa-surface-1);display:flex;flex-direction:column;gap:16px;}",
    ".setup-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;}",
    ".oa-inspector-card{padding:16px;border-radius:12px;border:1px solid var(--oa-hairline);background:var(--oa-surface-0);display:flex;flex-direction:column;gap:10px;}",
    ".oa-inspector-card-header{display:flex;align-items:center;gap:8px;}",
    ".oa-inspector-card-name{margin:0;font-size:15px;line-height:21px;font-weight:500;}",
    ".oa-inspector-card-bullets{margin:0;padding-left:16px;color:var(--oa-ink-muted);font-size:12px;line-height:16px;display:flex;flex-direction:column;gap:4px;}",
    ".oa-inspector-card-summary{margin:0;color:var(--oa-ink-body);font-size:13px;line-height:18px;}",
    ".oa-inspector-card-action{width:100%;background:var(--oa-ink-primary);color:var(--oa-ink-inverse);border-color:transparent;}",
    ".oa-row-list{display:flex;flex-direction:column;border-top:1px solid var(--oa-hairline-subtle);}",
    ".oa-row{min-height:40px;padding:6px 0;border-bottom:1px solid var(--oa-hairline-subtle);display:flex;align-items:center;justify-content:space-between;gap:12px;}",
    ".oa-row-main{display:flex;align-items:center;gap:8px;min-width:0;}",
    ".oa-advanced{display:flex;flex-direction:column;gap:8px;}",
    ".oa-advanced-trigger{justify-content:flex-start;border:none;padding:0 4px;color:var(--oa-ink-muted);}",
    ".oa-advanced-panel{display:flex;flex-direction:column;gap:10px;padding-top:4px;}",
    ".rail-stages{display:flex;align-items:center;gap:16px;padding:8px 0;}",
    ".setup-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}",
    ".msg-user{color:var(--oa-ink-primary);display:flex;align-items:baseline;gap:8px;}",
    ".msg-assistant{color:var(--oa-ink-body);white-space:pre-wrap;word-break:break-word;}",
    ".rail-step{padding-left:12px;border-left:1px solid var(--oa-hairline);display:flex;align-items:center;gap:8px;font-size:12px;line-height:16px;color:var(--oa-ink-muted);}",
    ".code-block{margin:8px 0 0;padding:10px 12px;border-radius:8px;background:var(--oa-surface-1);color:var(--oa-ink-body);font-family:var(--font-mono);font-size:12.5px;line-height:20px;overflow-x:auto;white-space:pre-wrap;word-break:break-all;}",
    ".approval-card{padding:12px;border-radius:12px;background:var(--oa-surface-1);display:flex;flex-direction:column;gap:8px;}",
    ".approval-actions{display:flex;align-items:center;gap:8px;}",
    ".composer-wrap{width:100%;max-width:640px;margin:0 auto;padding:12px 24px 24px;}",
    ".composer{display:flex;align-items:center;gap:8px;padding:6px 8px 6px 16px;border-radius:18px;background:var(--oa-surface-1);}",
    ".composer textarea{flex:1;min-height:36px;max-height:140px;padding:8px 0;border:none;background:transparent;resize:none;color:var(--oa-ink-primary);}",
    ".empty-state{display:flex;align-items:center;gap:8px;color:var(--oa-ink-muted);font-size:13px;line-height:18px;padding:8px 10px;}"
  ].join("\n")
}

export function buildLoopbackCoalesceStyles(nonce: string): string {
  return `<style nonce="${nonce}">\n${buildLoopbackSetupCssAsset()}\n</style>`
}

function ringGlyph(
  h: Html.H<never>,
  opts: {
    readonly state: "idle" | "active" | "working" | "semantic" | "mark"
    readonly tone?: "ok" | "alert" | "warn" | "info" | undefined
    readonly label?: string | undefined
    readonly testId?: string | undefined
  }
) {
  return h.span
    .class("oa-ring")
    .attrs({
      "data-state": opts.state,
      "data-tone": opts.tone,
      "data-testid": opts.testId,
      role: opts.label ? "img" : undefined,
      "aria-label": opts.label,
      "aria-hidden": opts.label ? undefined : "true"
    })
    .children("○")
}

function inlinePair(
  h: Html.H<never>,
  opts: {
    readonly primary: string
    readonly muted: string
    readonly testId?: string | undefined
  }
) {
  return h.span
    .class("oa-inline-pair")
    .attrs({ "data-testid": opts.testId })
    .children(
      h.span.class("oa-inline-pair-primary").children(opts.primary),
      h.span.class("oa-inline-pair-separator").attrs({ "aria-hidden": "true" }).children("·"),
      h.span.class("oa-inline-pair-muted").children(opts.muted)
    )
}

function inspectorCard(
  h: Html.H<never>,
  opts: {
    readonly name: string
    readonly tone: "ok" | "info"
    readonly bullets: ReadonlyArray<string>
    readonly summary: string
    readonly summaryId?: string | undefined
    readonly actionLabel: string
    readonly actionTestId: string
    readonly testId: string
  }
) {
  return h.article
    .class("oa-inspector-card")
    .attrs({ "data-testid": opts.testId })
    .children(
      h.div
        .class("oa-inspector-card-header")
        .children(
          ringGlyph(h, { state: "semantic", tone: opts.tone }),
          h.h3.class("oa-inspector-card-name").children(opts.name)
        ),
      h.ul
        .class("oa-inspector-card-bullets")
        .children(...opts.bullets.map((b) => h.li.children(b))),
      h.p
        .class("oa-inspector-card-summary")
        .attrs({ id: opts.summaryId })
        .children(opts.summary),
      h.button
        .class("oa-btn oa-inspector-card-action")
        .attrs({ type: "button", "data-testid": opts.actionTestId })
        .children(opts.actionLabel)
    )
}

function renderSetupAndWorkspaceView(h: Html.H<never>, props: LoopbackServeSetupPageProps) {
  const themes: ReadonlyArray<{ readonly id: LoopbackServeTheme; readonly label: string }> = [
    { id: "psionic", label: "Psionic" },
    { id: "darklit", label: "Darklit" },
    { id: "arcade", label: "Arcade" }
  ]
  const views: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
    { id: "chat", label: "Chat" },
    { id: "setup", label: "Setup" },
    { id: "models", label: "Models" }
  ]

  return h.div.attrs({ "data-coalesce-surface": "loopback-serve" }).children(
    h.main.id("auth-gate").attrs({ hidden: props.authenticated ? "" : undefined }).children(
      h.section.class("auth-sheet").attrs({ "aria-labelledby": "auth-heading" }).children(
        h.div.class("auth-brand").children(
          ringGlyph(h, { state: "mark", label: "OpenAgents" }),
          h.h1.id("auth-heading").class("auth-title").children("Log in")
        ),
        h.form.id("login-form").class("auth-form").children(
          h.input
            .id("token-input")
            .class("auth-input")
            .attrs({
              type: "password",
              autocomplete: "off",
              placeholder: "Bootstrap token",
              "aria-label": "Bootstrap token",
              required: ""
            }),
          h.button
            .id("login-submit")
            .class("oa-btn btn-primary")
            .attrs({ type: "submit" })
            .children("Log in")
        ),
        h.div.id("login-error").class("error-row").attrs({ role: "alert", hidden: "" }).children(
          ringGlyph(h, { state: "semantic", tone: "alert" }),
          h.span.id("login-error-text").children("Invalid token")
        )
      )
    ),
    h.div.id("workspace-shell").attrs({ hidden: props.authenticated ? undefined : "" }).children(
      h.aside.class("sidebar").attrs({ "aria-label": "Sessions" }).children(
        h.div.class("sidebar-top").children(
          inlinePair(h, { primary: "Psionic", muted: props.version }),
          h.button.id("new-session-btn").class("oa-btn").attrs({ type: "button" }).children("+ New")
        ),
        h.nav.id("session-list").class("session-list").attrs({ "aria-label": "Session list" }),
        h.div.class("sidebar-footer").children(
          h.div
            .class("oa-theme-switcher")
            .attrs({ role: "tablist", "aria-label": "Theme", "data-testid": "loopback-theme-switcher" })
            .children(
              ...themes.map((th) =>
                h.button
                  .class("oa-theme-switcher-option")
                  .attrs({
                    type: "button",
                    role: "tab",
                    "aria-selected": th.id === props.theme ? "true" : "false",
                    "data-theme-id": th.id,
                    "data-testid": `loopback-theme-switcher-${th.id}`
                  })
                  .children(th.label)
              )
            ),
          h.div.class("sidebar-footer-row").children(
            h.span.class("inline-pair").attrs({ "aria-live": "polite" }).children(
              ringGlyph(h, { state: "idle", testId: "sse-ring" }),
              h.span.id("sse-status").class("muted").children("Offline")
            ),
            h.button.id("logout-btn").class("oa-btn").attrs({ type: "button" }).children("Log out")
          )
        )
      ),
      h.section.class("main-pane").attrs({ "aria-label": "Thread" }).children(
        h.header.class("thread-header").children(
          h.div.class("thread-header-left").children(
            h.span.id("active-session-ring").children(ringGlyph(h, { state: "idle" })),
            h.h2.id("active-session-title").class("thread-title").children("Ready"),
            h.span.id("active-session-model").class("inline-pair muted")
          ),
          h.div.class("thread-header-right").children(
            h.div
              .class("oa-word-switcher")
              .attrs({ role: "tablist", "aria-label": "Surface view", "data-testid": "surface-view-switcher" })
              .children(
                ...views.map((v) =>
                  h.button
                    .class("oa-word-switcher-word")
                    .attrs({
                      type: "button",
                      role: "tab",
                      "aria-selected": v.id === "chat" ? "true" : "false",
                      "data-testid": `surface-view-switcher-${v.id}`
                    })
                    .children(v.label)
                )
              )
          )
        ),
        h.div.id("thread-scroll").class("thread-scroll").children(
          h.div.id("setup-sheet-panel").class("setup-sheet").attrs({ hidden: "" }).children(
            h.div.id("setup-diag-banner").class("error-row").attrs({ role: "alert", hidden: "" }).children(
              ringGlyph(h, { state: "semantic", tone: "alert" }),
              h.span.id("setup-diag-message").children("Provider check needed"),
              h.button.id("setup-retry-btn").class("oa-btn").attrs({ type: "button" }).children("Try again")
            ),
            h.div.id("setup-import-pill").class("inline-pair muted").attrs({ hidden: "" }),
            h.div.id("setup-hero-grid").class("setup-grid").children(
              inspectorCard(h, {
                name: "OpenAgents Cloud",
                tone: "ok",
                bullets: ["$5.00 free credits", "Zero local setup"],
                summary: "Log in with browser or email code.",
                actionLabel: "Log in",
                actionTestId: "cloud-login-btn",
                testId: "setup-cloud-card"
              }),
              inspectorCard(h, {
                name: "Local Zeratul",
                tone: "info",
                bullets: ["Runs on device", "Zero per-token cost"],
                summary: "One-click local engine and model setup.",
                summaryId: "setup-local-summary",
                actionLabel: "Run locally",
                actionTestId: "local-quickstart-btn",
                testId: "setup-local-card"
              })
            ),
            h.div.id("quickstart-rail").attrs({ hidden: "" }).children(
              inlinePair(h, {
                primary: "Quickstart",
                muted: "1. Engine  2. Models  3. Ready",
                testId: "quickstart-rail-header"
              }),
              h.div.class("rail-stages").children(
                h.span.id("rail-stage-engine").class("inline-pair").children(ringGlyph(h, { state: "idle" }), h.span.children("Engine")),
                h.span.id("rail-stage-models").class("inline-pair").children(ringGlyph(h, { state: "idle" }), h.span.children("Models")),
                h.span.id("rail-stage-ready").class("inline-pair").children(ringGlyph(h, { state: "idle" }), h.span.children("Ready"))
              ),
              h.div.id("quickstart-telemetry").class("muted").children("Preparing local runtime"),
              h.div.class("setup-actions").children(
                h.button.id("quickstart-pause-btn").class("oa-btn").attrs({ type: "button" }).children("Pause"),
                h.button.id("quickstart-resume-btn").class("oa-btn").attrs({ type: "button", hidden: "" }).children("Resume"),
                h.button.id("quickstart-eject-btn").class("oa-btn").attrs({ type: "button" }).children("Unload memory")
              )
            ),
            h.div.class("oa-advanced").attrs({ "data-testid": "setup-other-providers" }).children(
              h.button
                .class("oa-btn oa-advanced-trigger")
                .attrs({ type: "button", "aria-expanded": "false" })
                .children("Providers"),
              h.div.class("oa-advanced-panel auth-form").attrs({ hidden: "" }).children(
                h.div.class("oa-row-list").attrs({ role: "list", "aria-label": "Provider options" }).children(
                  h.div.class("oa-row").attrs({ role: "listitem" }).children(
                    h.span.class("oa-row-main").children("Email login code"),
                    h.button.id("toggle-magic-form-btn").class("oa-btn").attrs({ type: "button" }).children("Use code")
                  ),
                  h.div.class("oa-row").attrs({ role: "listitem" }).children(
                    h.span.class("oa-row-main").children("Custom endpoint"),
                    h.button.id("probe-custom-url-btn").class("oa-btn").attrs({ type: "button" }).children("Probe URL")
                  )
                ),
                h.div.id("custom-probe-status").class("muted").attrs({ hidden: "" }),
                h.form.id("byok-form").class("auth-form").children(
                  h.input.id("byok-provider-input").class("auth-input").attrs({ type: "text", placeholder: "Provider name", "aria-label": "Provider name" }),
                  h.input.id("byok-key-input").class("auth-input").attrs({ type: "password", autocomplete: "off", placeholder: "API key", "aria-label": "API key" }),
                  h.input.id("custom-url-input").class("auth-input").attrs({ type: "url", placeholder: "Custom base URL", "aria-label": "Custom base URL" }),
                  h.input.id("custom-model-input").class("auth-input").attrs({ type: "text", placeholder: "Model name", "aria-label": "Model name" }),
                  h.button.id("byok-submit-btn").class("oa-btn").attrs({ type: "submit" }).children("Save key")
                ),
                h.form.id("magic-code-form").class("auth-form").attrs({ hidden: "" }).children(
                  h.input.id("magic-email-input").class("auth-input").attrs({ type: "email", placeholder: "Email address", "aria-label": "Email address" }),
                  h.input.id("magic-code-input").class("auth-input").attrs({ type: "text", placeholder: "Six digit code", "aria-label": "Six digit code" }),
                  h.button.id("magic-submit-btn").class("oa-btn").attrs({ type: "submit" }).children("Log in")
                )
              )
            ),
            h.div.class("setup-actions").children(
              h.button.id("setup-skip-btn").class("oa-btn").attrs({ type: "button" }).children("Choose later"),
              h.button.id("setup-start-chat-btn").class("oa-btn btn-primary").attrs({ type: "button" }).children("Start chatting")
            )
          ),
          h.div.id("chat-thread-panel").class("thread-column").children(
            h.div.id("message-list").class("thread-column"),
            h.div.id("approvals-container").class("thread-column").attrs({ hidden: "" })
          )
        ),
        h.div.class("composer-wrap").children(
          h.form.id("composer-form").class("composer").children(
            h.textarea
              .id("prompt-input")
              .attrs({
                rows: "1",
                placeholder: "Ask anything",
                "aria-label": "Ask anything"
              }),
            h.button.id("prompt-submit").class("oa-btn btn-primary").attrs({ type: "submit" }).children("Send")
          )
        )
      )
    )
  )
}

export function buildLoopbackSetupJsCore(): string {
  return `(() => {
  const setupPanel = document.getElementById("setup-sheet-panel");
  const chatPanel = document.getElementById("chat-thread-panel");
  const diagBanner = document.getElementById("setup-diag-banner");
  const diagMsg = document.getElementById("setup-diag-message");
  const retryBtn = document.getElementById("setup-retry-btn");
  const importPill = document.getElementById("setup-import-pill");
  const cloudBtn = document.querySelector('[data-testid="cloud-login-btn"]');
  const localBtn = document.querySelector('[data-testid="local-quickstart-btn"]');
  const localSummaryEl = document.getElementById("setup-local-summary");
  const railEl = document.getElementById("quickstart-rail");
  const railTel = document.getElementById("quickstart-telemetry");
  const pauseBtn = document.getElementById("quickstart-pause-btn");
  const resumeBtn = document.getElementById("quickstart-resume-btn");
  const ejectBtn = document.getElementById("quickstart-eject-btn");
  const skipBtn = document.getElementById("setup-skip-btn");
  const startChatBtn = document.getElementById("setup-start-chat-btn");
  const byokForm = document.getElementById("byok-form");
  const byokProvider = document.getElementById("byok-provider-input");
  const byokKey = document.getElementById("byok-key-input");
  const customUrl = document.getElementById("custom-url-input");
  const customModel = document.getElementById("custom-model-input");
  const probeUrlBtn = document.getElementById("probe-custom-url-btn");
  const probeStatusEl = document.getElementById("custom-probe-status");
  const toggleMagicBtn = document.getElementById("toggle-magic-form-btn");
  const magicForm = document.getElementById("magic-code-form");
  const magicEmail = document.getElementById("magic-email-input");
  const magicCode = document.getElementById("magic-code-input");
  let activeJobId = null;
  let magicAttemptId = null;

  async function apiJson(path, options = {}) {
    const res = await fetch(path, {
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        ...(options.body ? { "content-type": "application/json" } : {})
      },
      ...options
    });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { status: res.status, ok: res.ok, body };
  }

  function setActiveView(view) {
    const showSetup = view === "setup" || view === "models";
    if (setupPanel) setupPanel.hidden = !showSetup;
    if (chatPanel) chatPanel.hidden = showSetup;
    if (railEl && view === "models") railEl.hidden = false;
    document.querySelectorAll('[data-testid^="surface-view-switcher-"]').forEach((btn) => {
      const match = btn.getAttribute("data-testid") === "surface-view-switcher-" + view;
      btn.setAttribute("aria-selected", match ? "true" : "false");
    });
  }

  function renderJobProgress(job) {
    if (!job || !railEl || !railTel) return;
    activeJobId = job.jobId || activeJobId;
    railEl.hidden = false;
    const pct = typeof job.percent === "number" ? Math.round(job.percent) : 0;
    const rate = typeof job.bytesPerSec === "number" && job.bytesPerSec > 0
      ? (job.bytesPerSec / 1048576).toFixed(1) + " MB/s"
      : "";
    const eta = typeof job.etaSec === "number" && job.etaSec > 0
      ? " (" + Math.ceil(job.etaSec) + "s)"
      : "";
    const speedTail = rate ? " · " + rate + eta : eta;
    railTel.textContent = (job.stage || "models") + " " + pct + "%" + speedTail;
    if (pauseBtn) pauseBtn.hidden = job.stage === "paused" || job.stage === "completed";
    if (resumeBtn) resumeBtn.hidden = job.stage !== "paused";
  }

  function applyLocalHardwareCard(localSt) {
    if (!localSt) return;
    const tier = localSt.hardwareTier || "pq4a-ready";
    if (localBtn) {
      localBtn.textContent = tier === "cloud-only"
        ? "Browse models"
        : tier === "compact-only"
          ? "Run Inkling"
          : "Run locally";
    }
    if (localSummaryEl) {
      const savedBytes = typeof localSt.reusableBlobSavedBytes === "number" ? localSt.reusableBlobSavedBytes : 0;
      if (savedBytes >= 104857600) {
        localSummaryEl.textContent = "Reuses " + (savedBytes / 1073741824).toFixed(1) + " GB local cache.";
      } else if (tier === "cloud-only") {
        localSummaryEl.textContent = localSt.deviceSummary || "Cloud recommended for this device.";
      } else if (tier === "compact-only") {
        localSummaryEl.textContent = localSt.deviceSummary || "Compact local model fits memory.";
      } else {
        localSummaryEl.textContent = localSt.deviceSummary || "One-click local engine and model setup.";
      }
    }
  }

  async function refreshSetupState(openIfNeeded) {
    const [statusRes, checkRes, jobsRes, importRes] = await Promise.all([
      apiJson("/api/setup/status"),
      apiJson("/api/setup/runtime-check", { method: "POST", body: "{}" }),
      apiJson("/api/local-models/jobs"),
      apiJson("/api/setup/import-preview")
    ]);
    if (importRes.ok && importRes.body && Array.isArray(importRes.body.sessions) && importPill) {
      const total = importRes.body.sessions.reduce((acc, s) => acc + (s.sessionCount || 0), 0);
      if (total > 0) {
        importPill.textContent = "Found " + total + " sessions";
        importPill.hidden = false;
      }
    }
    if (jobsRes.ok && jobsRes.body && jobsRes.body.activeJob) renderJobProgress(jobsRes.body.activeJob);
    const st = statusRes.ok ? statusRes.body : null;
    if (st && st.local) applyLocalHardwareCard(st.local);
    const chk = checkRes.ok ? checkRes.body : null;
    const isExpectedUnconfigured = Boolean(chk && chk.code === "not_configured" && (!st || !st.configured));
    const hasRealError = Boolean(chk && chk.ok === false && !isExpectedUnconfigured);
    if (hasRealError && diagBanner && diagMsg) {
      diagMsg.textContent = chk.message || "Provider check failed";
      diagBanner.hidden = false;
    } else if (diagBanner) {
      diagBanner.hidden = true;
    }
    if (openIfNeeded && st && ((!st.configured && !st.firstRunSkipped) || hasRealError)) {
      setActiveView("setup");
    }
  }

  window.__psionicSetup = { setActiveView, renderJobProgress, refreshSetupState };

  document.querySelectorAll('[data-testid^="surface-view-switcher-"]').forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = (btn.getAttribute("data-testid") || "").replace("surface-view-switcher-", "");
      if (id) setActiveView(id);
    });
  });

  document.querySelectorAll('[data-testid^="loopback-theme-switcher-"]').forEach((btn) => {
    btn.addEventListener("click", () => {
      const th = btn.getAttribute("data-theme-id");
      if (!th) return;
      document.documentElement.setAttribute("data-color-theme", th);
      document.querySelectorAll('[data-testid^="loopback-theme-switcher-"]').forEach((b) => {
        b.setAttribute("aria-selected", b.getAttribute("data-theme-id") === th ? "true" : "false");
      });
    });
  });

  document.querySelectorAll(".oa-advanced-trigger").forEach((trig) => {
    trig.addEventListener("click", () => {
      const root = trig.closest(".oa-advanced");
      const panel = root ? root.querySelector(".oa-advanced-panel") : null;
      if (!panel) return;
      const open = panel.hasAttribute("hidden");
      if (open) panel.removeAttribute("hidden");
      else panel.setAttribute("hidden", "");
      trig.setAttribute("aria-expanded", open ? "true" : "false");
    });
  });

  if (cloudBtn) cloudBtn.addEventListener("click", async () => {
    const res = await apiJson("/api/auth/cloud/start", { method: "POST", body: JSON.stringify({ method: "device_code" }) });
    if (res.ok && res.body && diagBanner && diagMsg) {
      diagMsg.textContent = res.body.userCode ? "Code " + res.body.userCode + " · " + (res.body.verificationUri || "") : (res.body.authUrl || "Started cloud login");
      diagBanner.hidden = false;
    }
  });
  if (localBtn) localBtn.addEventListener("click", async () => {
    if (localBtn.textContent === "Browse models") { setActiveView("models"); return; }
    if (railEl) railEl.hidden = false;
    const res = await apiJson("/api/local-models/quickstart", { method: "POST", body: "{}" });
    const job = res.body && (res.body.jobId ? res.body : res.body.job);
    if (res.ok && job) renderJobProgress(job);
    else if (!res.ok && diagBanner && diagMsg) {
      diagMsg.textContent = (res.body && res.body.message) || "Quickstart failed";
      diagBanner.hidden = false;
    }
  });
  if (pauseBtn) pauseBtn.addEventListener("click", () => { void apiJson(activeJobId ? "/api/local-models/jobs/" + encodeURIComponent(activeJobId) + "/pause" : "/api/local-models/download/pause", { method: "POST", body: "{}" }); });
  if (resumeBtn) resumeBtn.addEventListener("click", () => { void apiJson(activeJobId ? "/api/local-models/jobs/" + encodeURIComponent(activeJobId) + "/resume" : "/api/local-models/download/resume", { method: "POST", body: "{}" }); });
  if (ejectBtn) ejectBtn.addEventListener("click", () => { void apiJson("/api/local-models/eject", { method: "POST", body: "{}" }); });
  if (skipBtn) skipBtn.addEventListener("click", async () => { await apiJson("/api/setup/skip", { method: "POST", body: JSON.stringify({ skipped: true }) }); setActiveView("chat"); });
  if (startChatBtn) startChatBtn.addEventListener("click", () => { setActiveView("chat"); });
  if (retryBtn) retryBtn.addEventListener("click", () => { void refreshSetupState(false); });
  if (toggleMagicBtn && magicForm) toggleMagicBtn.addEventListener("click", () => { magicForm.hidden = !magicForm.hidden; });
  if (probeUrlBtn && customUrl) probeUrlBtn.addEventListener("click", async () => {
    const u = customUrl.value.trim();
    if (!u) return;
    const res = await apiJson("/api/auth/custom-probe", {
      method: "POST",
      body: JSON.stringify({ baseUrl: u, ...(byokKey && byokKey.value.trim() ? { apiKey: byokKey.value.trim() } : {}) })
    });
    const probe = res.body;
    if (probe && probe.reachable) {
      if (customModel && probe.selectedModel && !customModel.value.trim()) {
        customModel.value = probe.selectedModel;
      }
      if (probeStatusEl) {
        probeStatusEl.textContent = "Endpoint reachable (" + (Array.isArray(probe.models) ? probe.models.length : 0) + " models)";
        probeStatusEl.hidden = false;
      }
    } else if (probeStatusEl) {
      probeStatusEl.textContent = (probe && probe.error) || "Endpoint unreachable";
      probeStatusEl.hidden = false;
    }
  });
  if (byokForm) byokForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await apiJson("/api/auth/byok", {
      method: "POST",
      body: JSON.stringify({
        provider: byokProvider.value.trim() || "custom",
        apiKey: byokKey.value.trim(),
        ...(customUrl.value.trim() ? { baseUrl: customUrl.value.trim() } : {}),
        ...(customModel && customModel.value.trim() ? { model: customModel.value.trim() } : {})
      })
    });
    byokKey.value = "";
    if (!res.ok || (res.body && res.body.ok === false)) {
      if (diagBanner && diagMsg) {
        const checkMsg = res.body && res.body.runtimeCheck && res.body.runtimeCheck.message;
        diagMsg.textContent = checkMsg || (res.body && res.body.message) || "API key validation failed";
        diagBanner.hidden = false;
      }
      return;
    }
    await refreshSetupState(false);
  });
  if (magicForm) magicForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = magicEmail.value.trim(), code = magicCode.value.trim();
    if (!magicAttemptId && email) {
      const started = await apiJson("/api/auth/cloud/magic/start", { method: "POST", body: JSON.stringify({ email }) });
      if (started.ok && started.body) magicAttemptId = started.body.attemptId;
    } else if (magicAttemptId && code) {
      await apiJson("/api/auth/cloud/magic/verify", { method: "POST", body: JSON.stringify({ attemptId: magicAttemptId, code }) });
      magicAttemptId = null;
      await refreshSetupState(false);
    }
  });
})();`
}

export function buildLoopbackSetupScript(nonce: string): string {
  return `<script nonce="${nonce}">${buildLoopbackSetupJsCore()}</script>`
}

export interface RenderedLoopbackCoalescePage {
  readonly status: number
  readonly contentType: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

function parseCommaSet(raw: string | undefined): ReadonlySet<string> | null {
  if (!raw) return null
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return items.length > 0 ? new Set(items) : null
}

export const renderLoopbackServeCoalesceEffect = (input: {
  readonly nonce: string
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly serverId: string
  readonly version: string
  readonly authenticated: boolean
  readonly externalScriptSrc?: string | undefined
}): Effect.Effect<RenderedLoopbackCoalescePage> =>
  Effect.gen(function* () {
    const lowerHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(input.headers)) {
      if (typeof v === "string") {
        lowerHeaders[k.toLowerCase()] = v
      }
    }

    const parsedUrl = new URL(input.url, "http://localhost")
    const requestedTheme = normalizeLoopbackServeTheme(
      parsedUrl.searchParams.get("theme") ?? "psionic"
    )
    const assetVersion = input.version || "v1"
    const isCoalesceVisit = lowerHeaders["x-coalesce"]?.toLowerCase() === "true"
    const clientVersion = lowerHeaders["x-coalesce-version"]
    const upperMethod = input.method.toUpperCase()

    if (
      isCoalesceVisit &&
      (upperMethod === "GET" || upperMethod === "HEAD") &&
      clientVersion !== undefined &&
      clientVersion !== assetVersion
    ) {
      const conflictHeaders: Readonly<Record<string, string>> = {
        "x-coalesce-location": input.url,
        vary: "X-Coalesce"
      }
      return {
        status: 409,
        contentType: "text/plain; charset=utf-8",
        headers: conflictHeaders,
        body: ""
      }
    }

    const decodedRes = yield* Effect.result(
      Schema.decodeEffect(LoopbackServeSetupPageProps)({
        serverId: input.serverId,
        version: input.version,
        theme: requestedTheme,
        authenticated: input.authenticated
      })
    )
    if (Result.isFailure(decodedRes)) {
      const errorHeaders: Readonly<Record<string, string>> = {}
      return {
        status: 500,
        contentType: "application/json; charset=utf-8",
        headers: errorHeaders,
        body: JSON.stringify({ error: "Invalid page props" })
      }
    }
    const validatedProps = decodedRes.success

    const isMatchingPartial =
      lowerHeaders["x-coalesce-partial-component"] === "PsionicLoopbackServe"
    const onlyKeys = isMatchingPartial
      ? parseCommaSet(lowerHeaders["x-coalesce-partial-data"])
      : null
    const exceptKeys = isMatchingPartial
      ? parseCommaSet(lowerHeaders["x-coalesce-partial-except"])
      : null

    const assembledProps: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(validatedProps)) {
      if (exceptKeys !== null && exceptKeys.has(k)) continue
      if (onlyKeys !== null && !onlyKeys.has(k)) continue
      assembledProps[k] = v
    }

    const relativeUrl = `${parsedUrl.pathname}${parsedUrl.search}`
    const envelope = {
      component: "PsionicLoopbackServe",
      props: assembledProps,
      url: relativeUrl,
      version: assetVersion
    }

    if (isCoalesceVisit) {
      const visitHeaders: Readonly<Record<string, string>> = {
        "x-coalesce": "true",
        vary: "X-Coalesce"
      }
      return {
        status: 200,
        contentType: "application/json; charset=utf-8",
        headers: visitHeaders,
        body: JSON.stringify(envelope)
      }
    }

    const RootComponent = Html.component({
      name: "PsionicLoopbackServe",
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => renderSetupAndWorkspaceView(h, validatedProps) as unknown as View.Content<never>
    })

    const ssrRendered = yield* HtmlServer.renderToHtml(RootComponent, {})
    const tk = getLoopbackThemeTokens(requestedTheme)
    const safeJsonPayload = serializeSafePageJson(envelope)
    const scriptSrc = input.externalScriptSrc ?? "/assets/setup.js"

    const html = [
      "<!doctype html>",
      `<html lang="en" data-theme="dark" data-color-theme="${requestedTheme}">`,
      "<head>",
      '  <meta charset="utf-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1">',
      `  <meta name="theme-color" content="${escapeHtmlText(tk.surface)}">`,
      "  <title>Psionic</title>",
      `  <style nonce="${input.nonce}">:root{--oa-bg:#000000;--oa-fg:${tk.ink};--font-sans:${FONT_SANS_STACK};--font-mono:${FONT_MONO_STACK};}</style>`,
      `  <style nonce="${input.nonce}">html,body{margin:0;background:var(--oa-void,#000000);color:var(--oa-fg);font-family:var(--font-sans);}[hidden]{display:none!important;}</style>`,
      `  <link rel="stylesheet" nonce="${input.nonce}" href="/assets/setup.css">`,
      "</head>",
      "<body>",
      `  <div id="app" data-coalesce-component="PsionicLoopbackServe">${ssrRendered.html}</div>`,
      `  <script nonce="${input.nonce}" id="__COALESCE_PAGE__" type="application/json">${safeJsonPayload}</script>`,
      `  <script nonce="${input.nonce}" src="${escapeHtmlText(scriptSrc)}" defer></script>`,
      "</body>",
      "</html>"
    ].join("\n")

    const htmlHeaders: Readonly<Record<string, string>> = { vary: "X-Coalesce" }
    return {
      status: 200,
      contentType: "text/html; charset=utf-8",
      headers: htmlHeaders,
      body: html
    }
  })
