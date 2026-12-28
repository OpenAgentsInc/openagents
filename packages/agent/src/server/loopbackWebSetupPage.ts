/**
 * Coalesce Loopback `--serve` Web Setup & Workspace Page (`#15122` Surface 3).
 *
 * Strictly imports pure subpaths (`@openagentsinc/coalesce/server/page.ts`,
 * `@openagentsinc/ui/primitives`, `@openagentsinc/ui/tokens`, `effect/ui/html`)
 * with zero React bytes, zero `localStorage` tokens, zero `'unsafe-inline'`,
 * and zero cloud/third-party endpoint strings so `--local` bundles stay pure.
 */
import {
  COALESCE_PAGE_PROTOCOL,
  CoalescePage,
  renderCoalescePageResponse
} from "@openagentsinc/coalesce/server/page.ts"
import {
  Advanced,
  Button,
  InlinePair,
  InspectorCard,
  RingGlyph,
  Row,
  RowList,
  SubmitButton,
  ThemeSwitcher,
  WordSwitcher
} from "@openagentsinc/ui/primitives"
import {
  getThemedHtmlTokens,
  normalizeColorThemeId,
  type ThemedHtmlTokens
} from "@openagentsinc/ui/tokens"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { Html } from "effect/ui/html"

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

function themeBlockCss(selector: string, tk: ThemedHtmlTokens): string {
  return `${selector}{color-scheme:${tk.colorScheme};--oa-void:${tk.surface};--oa-surface-0:${tk.surface0};--oa-surface-1:${tk.surfaceElevated};--oa-surface-2:${tk.surface2};--oa-surface-3:${tk.surface3};--oa-hairline-subtle:${tk.borderSubtle};--oa-hairline:${tk.border};--oa-hairline-strong:${tk.borderStrong};--oa-ink-primary:${tk.ink};--oa-ink-body:${tk.inkBody};--oa-ink-muted:${tk.inkMuted};--oa-ink-faint:${tk.inkFaint};--oa-ink-inverse:${tk.inkInverse};--oa-sem-ok:${tk.semOk};--oa-sem-alert:${tk.semAlert};--oa-sem-info:${tk.semInfo};--oa-sem-warn:${tk.semWarn};--oa-accent:${tk.accentBg};--oa-accent-ink:${tk.accentFg};--font-sans:${tk.fontSans};--font-mono:${tk.fontMono};}`
}

export function buildLoopbackCoalesceStyles(nonce: string): string {
  const psionic = getThemedHtmlTokens("psionic")
  const darklit = getThemedHtmlTokens("darklit")
  const arcade = getThemedHtmlTokens("arcade")
  const css = [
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
    ".oa-ring[data-state=\"active\"]{color:var(--oa-ink-primary);}",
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
  return `<style nonce="${nonce}">\n${css}\n</style>`
}

function renderSetupAndWorkspaceView(
  h: Html.H<never>,
  props: LoopbackServeSetupPageProps
) {
  return h.div.attrs({ "data-coalesce-surface": "loopback-serve" }).children(
    h.main.id("auth-gate").attrs({ hidden: props.authenticated ? "" : undefined }).children(
      h.section.class("auth-sheet").attrs({ "aria-labelledby": "auth-heading" }).children(
        h.div.class("auth-brand").children(
          RingGlyph(h, { state: "mark", size: 14, label: "OpenAgents" }),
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
          SubmitButton(h, {
            type: "submit",
            loading: false,
            block: true,
            className: "btn-primary",
            attrs: { id: "login-submit" },
            children: "Log in"
          })
        ),
        h.div.id("login-error").class("error-row").attrs({ role: "alert", hidden: "" }).children(
          RingGlyph(h, { state: "semantic", tone: "alert", size: 12, decorative: true }),
          h.span.id("login-error-text").children("Invalid token")
        )
      )
    ),
    h.div.id("workspace-shell").attrs({ hidden: props.authenticated ? undefined : "" }).children(
      h.aside.class("sidebar").attrs({ "aria-label": "Sessions" }).children(
        h.div.class("sidebar-top").children(
          InlinePair(h, { primary: "Psionic", muted: props.version }),
          Button(h, {
            variant: "outline",
            size: "sm",
            attrs: { id: "new-session-btn" },
            children: "+ New"
          })
        ),
        h.nav.id("session-list").class("session-list").attrs({ "aria-label": "Session list" }),
        h.div.class("sidebar-footer").children(
          ThemeSwitcher(h, {
            key: "loopback-theme",
            value: props.theme,
            size: "sm",
            syncDocument: false,
            persist: false,
            testId: "loopback-theme-switcher",
            onChange: () => undefined as never
          }),
          h.div.class("sidebar-footer-row").children(
            h.span.class("inline-pair").attrs({ "aria-live": "polite" }).children(
              RingGlyph(h, { state: "idle", size: 12, decorative: true, testId: "sse-ring" }),
              h.span.id("sse-status").class("muted").children("Offline")
            ),
            Button(h, { variant: "ghost", size: "sm", attrs: { id: "logout-btn" }, children: "Log out" })
          )
        )
      ),
      h.section.class("main-pane").attrs({ "aria-label": "Thread" }).children(
        h.header.class("thread-header").children(
          h.div.class("thread-header-left").children(
            h.span.id("active-session-ring").children(RingGlyph(h, { state: "idle", size: 12, decorative: true })),
            h.h2.id("active-session-title").class("thread-title").children("Ready"),
            h.span.id("active-session-model").class("inline-pair muted")
          ),
          h.div.class("thread-header-right").children(
            WordSwitcher(h, {
              key: "surface-view",
              label: "Surface view",
              value: "chat",
              testId: "surface-view-switcher",
              words: [
                { value: "chat", word: "Chat" },
                { value: "setup", word: "Setup" },
                { value: "models", word: "Models" }
              ],
              onSelect: () => undefined as never
            })
          )
        ),
        h.div.id("thread-scroll").class("thread-scroll").children(
          h.div.id("setup-sheet-panel").class("setup-sheet").attrs({ hidden: "" }).children(
            h.div.id("setup-diag-banner").class("error-row").attrs({ role: "alert", hidden: "" }).children(
              RingGlyph(h, { state: "semantic", tone: "alert", size: 12, decorative: true }),
              h.span.id("setup-diag-message").children("Provider check needed"),
              Button(h, { variant: "outline", size: "sm", attrs: { id: "setup-retry-btn" }, children: "Try again" })
            ),
            h.div.id("setup-import-pill").class("inline-pair muted").attrs({ hidden: "" }),
            h.div.id("setup-hero-grid").class("setup-grid").children(
              InspectorCard(h, {
                name: "OpenAgents Cloud",
                ring: { state: "semantic", tone: "ok" },
                bullets: ["$5.00 free credits", "Zero local setup"],
                summary: "Log in with browser or email code.",
                action: { label: "Log in", testId: "cloud-login-btn" },
                testId: "setup-cloud-card"
              }),
              InspectorCard(h, {
                name: "Local Zeratul",
                ring: { state: "semantic", tone: "info" },
                bullets: ["Runs on device", "Zero per-token cost"],
                summary: "One-click local engine and model setup.",
                action: { label: "Run locally", testId: "local-quickstart-btn" },
                testId: "setup-local-card"
              })
            ),
            h.div.id("quickstart-rail").attrs({ hidden: "" }).children(
              InlinePair(h, { primary: "Quickstart", muted: "Engine · Models · Ready", testId: "quickstart-rail-header" }),
              h.div.class("rail-stages").children(
                h.span.id("rail-stage-engine").class("inline-pair").children(RingGlyph(h, { state: "idle", size: 12, decorative: true }), h.span.children("Engine")),
                h.span.id("rail-stage-models").class("inline-pair").children(RingGlyph(h, { state: "idle", size: 12, decorative: true }), h.span.children("Models")),
                h.span.id("rail-stage-ready").class("inline-pair").children(RingGlyph(h, { state: "idle", size: 12, decorative: true }), h.span.children("Ready"))
              ),
              h.div.id("quickstart-telemetry").class("muted").children("Preparing local runtime"),
              h.div.class("setup-actions").children(
                Button(h, { variant: "outline", size: "sm", attrs: { id: "quickstart-pause-btn" }, children: "Pause" }),
                Button(h, { variant: "outline", size: "sm", attrs: { id: "quickstart-resume-btn", hidden: "" }, children: "Resume" }),
                Button(h, { variant: "ghost", size: "sm", attrs: { id: "quickstart-eject-btn" }, children: "Unload memory" })
              )
            ),
            Advanced(h, {
              key: "other-providers",
              open: false,
              label: "Providers",
              testId: "setup-other-providers",
              onOpenChange: () => undefined,
              children: h.div.class("auth-form").children(
                RowList(h, {
                  label: "Provider options",
                  children: [
                    Row(h, {
                      key: "row-email-code",
                      label: "Email login code",
                      control: Button(h, { variant: "outline", size: "sm", attrs: { id: "toggle-magic-form-btn" }, children: "Use code" })
                    }),
                    Row(h, {
                      key: "row-custom-url",
                      label: "Custom endpoint",
                      control: Button(h, { variant: "outline", size: "sm", attrs: { id: "probe-custom-url-btn" }, children: "Probe URL" })
                    })
                  ]
                }),
                h.form.id("byok-form").class("auth-form").children(
                  h.input.id("byok-provider-input").class("auth-input").attrs({ type: "text", placeholder: "Provider name", "aria-label": "Provider name" }),
                  h.input.id("byok-key-input").class("auth-input").attrs({ type: "password", autocomplete: "off", placeholder: "API key", "aria-label": "API key" }),
                  h.input.id("custom-url-input").class("auth-input").attrs({ type: "url", placeholder: "Custom base URL", "aria-label": "Custom base URL" }),
                  SubmitButton(h, { type: "submit", loading: false, variant: "outline", attrs: { id: "byok-submit-btn" }, children: "Save key" })
                ),
                h.form.id("magic-code-form").class("auth-form").attrs({ hidden: "" }).children(
                  h.input.id("magic-email-input").class("auth-input").attrs({ type: "email", placeholder: "Email address", "aria-label": "Email address" }),
                  h.input.id("magic-code-input").class("auth-input").attrs({ type: "text", placeholder: "Six digit code", "aria-label": "Six digit code" }),
                  SubmitButton(h, { type: "submit", loading: false, variant: "outline", attrs: { id: "magic-submit-btn" }, children: "Log in" })
                )
              )
            }),
            h.div.class("setup-actions").children(
              Button(h, { variant: "ghost", size: "sm", attrs: { id: "setup-skip-btn" }, children: "Choose later" }),
              Button(h, { variant: "solid", color: "primary", size: "sm", className: "btn-primary", attrs: { id: "setup-start-chat-btn" }, children: "Start chatting" })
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
            SubmitButton(h, {
              type: "submit",
              loading: false,
              className: "btn-primary",
              attrs: { id: "prompt-submit" },
              children: "Send"
            })
          )
        )
      )
    )
  )
}

export const LoopbackServeSetupPage = CoalescePage.define({
  component: "PsionicLoopbackServe",
  title: "Psionic",
  protocol: COALESCE_PAGE_PROTOCOL,
  propsSchema: LoopbackServeSetupPageProps,
  render: renderSetupAndWorkspaceView
})

export function buildLoopbackSetupScript(nonce: string): string {
  const js = `(() => {
  const setupPanel = document.getElementById("setup-sheet-panel");
  const chatPanel = document.getElementById("chat-thread-panel");
  const diagBanner = document.getElementById("setup-diag-banner");
  const diagMsg = document.getElementById("setup-diag-message");
  const retryBtn = document.getElementById("setup-retry-btn");
  const importPill = document.getElementById("setup-import-pill");
  const cloudBtn = document.querySelector('[data-testid="cloud-login-btn"]');
  const localBtn = document.querySelector('[data-testid="local-quickstart-btn"]');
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
  const probeUrlBtn = document.getElementById("probe-custom-url-btn");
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
      ? " · " + (job.bytesPerSec / 1048576).toFixed(1) + " MB/s"
      : "";
    const eta = typeof job.etaSec === "number" && job.etaSec > 0
      ? " · " + Math.ceil(job.etaSec) + "s"
      : "";
    railTel.textContent = (job.stage || "models") + " · " + pct + "%" + rate + eta;
    if (pauseBtn) pauseBtn.hidden = job.stage === "paused" || job.stage === "completed";
    if (resumeBtn) resumeBtn.hidden = job.stage !== "paused";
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
    const chk = checkRes.ok ? checkRes.body : null;
    if (chk && chk.ok === false && diagBanner && diagMsg) {
      diagMsg.textContent = chk.message || "Provider check failed";
      diagBanner.hidden = false;
    } else if (diagBanner) diagBanner.hidden = true;
    if (openIfNeeded && st && ((!st.configured && !st.firstRunSkipped) || (chk && chk.ok === false))) {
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
    if (railEl) railEl.hidden = false;
    const res = await apiJson("/api/local-models/quickstart", { method: "POST", body: "{}" });
    if (res.ok && res.body && res.body.job) renderJobProgress(res.body.job);
  });
  if (pauseBtn) pauseBtn.addEventListener("click", () => { void apiJson(activeJobId ? "/api/local-models/jobs/" + encodeURIComponent(activeJobId) + "/pause" : "/api/local-models/download/pause", { method: "POST", body: "{}" }); });
  if (resumeBtn) resumeBtn.addEventListener("click", () => { void apiJson(activeJobId ? "/api/local-models/jobs/" + encodeURIComponent(activeJobId) + "/resume" : "/api/local-models/download/resume", { method: "POST", body: "{}" }); });
  if (ejectBtn) ejectBtn.addEventListener("click", () => { void apiJson("/api/local-models/eject", { method: "POST", body: "{}" }); });
  if (skipBtn) skipBtn.addEventListener("click", async () => { await apiJson("/api/setup/skip", { method: "POST", body: JSON.stringify({ skipped: true }) }); setActiveView("chat"); });
  if (startChatBtn) startChatBtn.addEventListener("click", () => { setActiveView("chat"); });
  if (retryBtn) retryBtn.addEventListener("click", () => { void refreshSetupState(false); });
  if (toggleMagicBtn && magicForm) toggleMagicBtn.addEventListener("click", () => { magicForm.hidden = !magicForm.hidden; });
  if (probeUrlBtn && customUrl) probeUrlBtn.addEventListener("click", () => { const u = customUrl.value.trim(); if (u) void apiJson("/api/auth/custom-probe", { method: "POST", body: JSON.stringify({ baseUrl: u }) }); });
  if (byokForm) byokForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    await apiJson("/api/auth/byok", { method: "POST", body: JSON.stringify({ provider: byokProvider.value.trim() || "custom", apiKey: byokKey.value.trim(), ...(customUrl.value.trim() ? { baseUrl: customUrl.value.trim() } : {}) }) });
    byokKey.value = "";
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
  return `<script nonce="${nonce}">${js}</script>`
}

type CoalesceRequestContext = Parameters<typeof renderCoalescePageResponse>[0]

function buildMinimalCoalesceContext(input: {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly assetVersion: string
  readonly defaultTheme: LoopbackServeTheme
}): CoalesceRequestContext {
  const lowerHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(input.headers)) {
    if (typeof v === "string") {
      lowerHeaders[k.toLowerCase()] = v
    }
  }
  const reqStub = {
    method: input.method,
    url: input.url,
    header: (name: string) => lowerHeaders[name.toLowerCase()],
    isEffuseVisit: () => lowerHeaders["x-coalesce"]?.toLowerCase() === "true",
    expectsJson: () => lowerHeaders["accept"]?.includes("application/json") ?? false
  }
  return {
    requestId: "loopback_serve",
    request: reqStub as CoalesceRequestContext["request"],
    params: {},
    models: {},
    query: {},
    parsedQuery: {},
    body: undefined,
    validated: undefined,
    wantsJson: reqStub.expectsJson(),
    user: null,
    auth: {} as CoalesceRequestContext["auth"],
    session: {} as CoalesceRequestContext["session"],
    sharedProps: {},
    meta: {},
    assetVersion: input.assetVersion,
    defaultTheme: input.defaultTheme,
    pageProtocol: COALESCE_PAGE_PROTOCOL
  } as CoalesceRequestContext
}

export function stampNonceOnCoalesceHtml(
  rawHtml: string,
  nonce: string,
  extraHeadStyleTag: string,
  extraBodyScriptTags: string
): string {
  const tokens = getThemedHtmlTokens("psionic")
  return rawHtml
    .replace("<style>", `<meta name="theme-color" content="${tokens.surface}">\n  <style nonce="${nonce}">`)
    .replace(
      '<script id="__COALESCE_PAGE__" type="application/json">',
      `<script nonce="${nonce}" id="__COALESCE_PAGE__" type="application/json">`
    )
    .replace("</head>", `  ${extraHeadStyleTag}\n</head>`)
    .replace("</body>", `  ${extraBodyScriptTags}\n</body>`)
}

export interface RenderedLoopbackCoalescePage {
  readonly status: number
  readonly contentType: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

export const renderLoopbackServeCoalesceEffect = (input: {
  readonly nonce: string
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly serverId: string
  readonly version: string
  readonly authenticated: boolean
  readonly extraClientScriptTag?: string | undefined
}): Effect.Effect<RenderedLoopbackCoalescePage> =>
  Effect.gen(function* () {
    const parsedUrl = new URL(input.url, "http://localhost")
    const requestedTheme = normalizeColorThemeId(
      parsedUrl.searchParams.get("theme") ?? "psionic"
    ) as LoopbackServeTheme
    const ctx = buildMinimalCoalesceContext({
      method: input.method,
      url: input.url,
      headers: input.headers,
      assetVersion: input.version || "v1",
      defaultTheme: "psionic"
    })
    const res = yield* renderCoalescePageResponse(
      ctx,
      {
        component: LoopbackServeSetupPage.component,
        title: "Psionic",
        theme: requestedTheme,
        protocol: COALESCE_PAGE_PROTOCOL,
        propsSchema: LoopbackServeSetupPageProps,
        render: renderSetupAndWorkspaceView
      },
      {
        serverId: input.serverId,
        version: input.version,
        theme: requestedTheme,
        authenticated: input.authenticated
      }
    ).pipe(
      Effect.catch((err) =>
        Effect.succeed({
          statusCode: 500,
          headers: { "Content-Type": "application/json; charset=utf-8" },
          bodyPayload: JSON.stringify({ error: err.message })
        })
      )
    )

    const normalizedHeaders: Record<string, string> = {}
    if (res.headers instanceof Headers) {
      res.headers.forEach((hv, hk) => {
        normalizedHeaders[hk.toLowerCase()] = hv
      })
    } else {
      for (const [hk, hv] of Object.entries(res.headers as Record<string, string>)) {
        normalizedHeaders[hk.toLowerCase()] = hv
      }
    }
    const rawPayload = typeof res.bodyPayload === "string" ? res.bodyPayload : ""
    const isHtml =
      res.statusCode === 200 &&
      (normalizedHeaders["content-type"]?.includes("text/html") ||
        rawPayload.startsWith("<!doctype html>"))

    if (!isHtml) {
      return {
        status: res.statusCode,
        contentType: normalizedHeaders["content-type"] ?? "application/json; charset=utf-8",
        headers: normalizedHeaders,
        body: rawPayload
      }
    }

    const scripts = [buildLoopbackSetupScript(input.nonce), input.extraClientScriptTag ?? ""]
      .filter((s) => s.length > 0)
      .join("\n  ")
    const stamped = stampNonceOnCoalesceHtml(
      rawPayload,
      input.nonce,
      buildLoopbackCoalesceStyles(input.nonce),
      scripts
    )
    return {
      status: 200,
      contentType: "text/html; charset=utf-8",
      headers: normalizedHeaders,
      body: stamped
    }
  })
