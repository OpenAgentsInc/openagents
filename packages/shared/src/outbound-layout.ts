import { recordNonFatalError } from "./error-format.ts"

// Firm reason: 1 (Shared Darklit layout for every outbound email and standalone notice page, #14435).
//
// Email clients strip <style>, block inline SVG and web fonts, and some invert
// colours. So this layout uses tables, inline styles, solid colour fallbacks
// before every translucent value, and a hosted PNG of the mark. Darklit is the
// only theme: there is no light variant.

export const DARKLIT_OUTBOUND = {
  ground: "#000000",
  inkPrimary: "#F5F5F7",
  inkBody: "#A1A1A6",
  inkMuted: "#78787E",
  inkInverse: "#000000",
  /** Solid stand-in for the hairline where rgba() is dropped. */
  hairlineSolid: "#141414",
  hairline: "rgba(255,255,255,0.08)",
  fontStack:
    "'Psionic Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
} as const

/** Path of the hosted mark, served from `apps/web/public/email/mark.png`. */
export const OUTBOUND_MARK_PATH = "/email/mark.png"

const DEFAULT_OUTBOUND_ORIGIN = "https://openagents.com"

export const escapeOutboundHtml = (raw: string): string =>
  raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")

const cleanOrigin = (origin: string | undefined): string => {
  const candidate = (origin ?? "").trim()
  if (candidate.length > 0) {
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin
      }
    } catch (err) {
      recordNonFatalError("outbound-layout.parseOrigin", err)
    }
  }
  return DEFAULT_OUTBOUND_ORIGIN
}

export interface DarklitEmailAction {
  readonly label: string
  readonly href: string
  /** The one inverted button. At most one action per email is primary. */
  readonly primary?: boolean | undefined
  /** Hover title, for example "Recommended". */
  readonly hint?: string | undefined
  /** Content the sender wrote about this choice. Not chrome. */
  readonly note?: string | undefined
}

export interface DarklitEmailInput {
  /** Origin that serves the mark. Falls back to openagents.com. */
  readonly origin?: string | undefined
  /** Document title and hidden inbox preview. */
  readonly preview: string
  /** The one line. Plain text, escaped here. */
  readonly line: string
  /** Optional small line above `line`, for who and where. */
  readonly meta?: string | undefined
  /** Optional message content under the line (a question, for example). */
  readonly body?: string | undefined
  readonly actions: ReadonlyArray<DarklitEmailAction>
  /** Optional quoted content, shown as written. */
  readonly quote?: string | undefined
  /** Footer, 10 words or fewer. Plain text, escaped here. */
  readonly footer: string
  /** Optional link the footer ends with. */
  readonly footerLink?: { readonly label: string; readonly href: string } | undefined
}

const renderAction = (action: DarklitEmailAction, primaryIndex: number, index: number): string => {
  const c = DARKLIT_OUTBOUND
  const isPrimary = index === primaryIndex
  const cellStyle = isPrimary
    ? `border-radius:8px;background-color:${c.inkPrimary};`
    : `border-radius:8px;background-color:${c.ground};border:1px solid ${c.hairlineSolid};border:1px solid ${c.hairline};`
  const linkColor = isPrimary ? c.inkInverse : c.inkPrimary
  const hint = action.hint ? ` title="${escapeOutboundHtml(action.hint)}"` : ""
  const note = action.note
    ? `
              <tr>
                <td style="padding:6px 0 0;font-family:${c.fontStack};font-size:12px;line-height:16px;color:${c.inkMuted};">${escapeOutboundHtml(action.note)}</td>
              </tr>`
    : ""
  return `
          <tr>
            <td style="padding:${index === 0 ? "24px" : "8px"} 0 0;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td${isPrimary ? ` bgcolor="${c.inkPrimary}"` : ` bgcolor="${c.ground}"`} style="${cellStyle}">
                    <a href="${escapeOutboundHtml(action.href)}"${hint} style="display:inline-block;padding:9px 16px;font-family:${c.fontStack};font-size:13px;line-height:18px;font-weight:500;color:${linkColor};text-decoration:none;border-radius:8px;">${escapeOutboundHtml(action.label)}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>${note}`
}

/**
 * The one Darklit email template: the mark, one line, the actions, a footer.
 * Every OpenAgents email renders through this function.
 */
export const renderDarklitEmail = (input: DarklitEmailInput): string => {
  const c = DARKLIT_OUTBOUND
  const markUrl = `${cleanOrigin(input.origin)}${OUTBOUND_MARK_PATH}`
  const explicitPrimary = input.actions.findIndex((a) => a.primary === true)
  const primaryIndex = explicitPrimary >= 0 ? explicitPrimary : input.actions.length === 1 ? 0 : -1

  const meta = input.meta
    ? `
          <tr>
            <td style="padding:0 0 4px;font-family:${c.fontStack};font-size:12px;line-height:16px;color:${c.inkMuted};">${escapeOutboundHtml(input.meta)}</td>
          </tr>`
    : ""
  const body = input.body
    ? `
          <tr>
            <td style="padding:8px 0 0;font-family:${c.fontStack};font-size:14px;line-height:22px;color:${c.inkBody};white-space:pre-wrap;">${escapeOutboundHtml(input.body)}</td>
          </tr>`
    : ""
  const quote = input.quote
    ? `
          <tr>
            <td style="padding:24px 0 0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="padding:12px 16px;border-radius:12px;border:1px solid ${c.hairlineSolid};border:1px solid ${c.hairline};font-family:${c.fontStack};font-size:13px;line-height:20px;color:${c.inkBody};white-space:pre-wrap;word-break:break-word;">${escapeOutboundHtml(input.quote)}</td>
                </tr>
              </table>
            </td>
          </tr>`
    : ""
  const footerLink = input.footerLink
    ? ` <a href="${escapeOutboundHtml(input.footerLink.href)}" style="color:${c.inkPrimary};text-decoration:underline;">${escapeOutboundHtml(input.footerLink.label)}</a>`
    : ""

  return `<!doctype html>
<html lang="en" style="color-scheme:dark;">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="dark">
    <meta name="supported-color-schemes" content="dark">
    <title>${escapeOutboundHtml(input.preview)}</title>
    <style>:root{color-scheme:dark;supported-color-schemes:dark;}body{margin:0;background-color:${c.ground};}</style>
  </head>
  <body bgcolor="${c.ground}" style="margin:0;padding:0;background-color:${c.ground};color:${c.inkBody};font-family:${c.fontStack};-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;color:${c.ground};">${escapeOutboundHtml(input.preview)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${c.ground}" style="background-color:${c.ground};">
      <tr>
        <td align="center" style="padding:40px 24px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;text-align:left;">
          <tr>
            <td style="padding:0 0 24px;">
              <img src="${escapeOutboundHtml(markUrl)}" width="32" height="32" alt="OpenAgents" style="display:block;width:32px;height:32px;border:0;outline:none;color:${c.inkPrimary};font-family:${c.fontStack};font-size:13px;">
            </td>
          </tr>${meta}
          <tr>
            <td style="font-family:${c.fontStack};font-size:15px;line-height:21px;font-weight:500;color:${c.inkPrimary};">${escapeOutboundHtml(input.line)}</td>
          </tr>${body}${input.actions.map((a, i) => renderAction(a, primaryIndex, i)).join("")}${quote}
          <tr>
            <td style="padding:32px 0 0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="padding:16px 0 0;border-top:1px solid ${c.hairlineSolid};border-top:1px solid ${c.hairline};font-family:${c.fontStack};font-size:12px;line-height:16px;color:${c.inkMuted};">${escapeOutboundHtml(input.footer)}${footerLink}</td>
                </tr>
              </table>
            </td>
          </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`
}

export interface DarklitNoticePageInput {
  /** Heading, 4 words or fewer where the caller controls it. */
  readonly title: string
  /** One sentence, 10 words or fewer. */
  readonly line: string
}

/**
 * A standalone Darklit page that states one outcome, for links opened from
 * email or Slack. The viewport is fixed: the page never scrolls or bounces,
 * one inner container scrolls instead.
 */
export const renderDarklitNoticePage = (input: DarklitNoticePageInput): string => {
  const c = DARKLIT_OUTBOUND
  return `<!doctype html>
<html lang="en" style="height:100%;color-scheme:dark;background:${c.ground};">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="color-scheme" content="dark">
    <meta name="theme-color" content="${c.ground}">
    <meta name="robots" content="noindex">
    <title>${escapeOutboundHtml(input.title)}</title>
    <style>
      html,body{height:100%;margin:0;overflow:hidden;overscroll-behavior:none;background:${c.ground};}
      body{font-family:${c.fontStack};color:${c.inkBody};-webkit-font-smoothing:antialiased;}
      .scroller{height:100%;overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box;padding:24px;display:flex;}
      main{margin:auto;width:100%;max-width:400px;}
      svg{display:block;width:32px;height:32px;color:${c.inkPrimary};margin:0 0 24px;}
      h1{margin:0 0 8px;font-size:20px;line-height:26px;font-weight:500;color:${c.inkPrimary};overflow-wrap:anywhere;}
      p{margin:0;font-size:14px;line-height:22px;color:${c.inkBody};}
    </style>
  </head>
  <body>
    <div class="scroller">
      <main>
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="OpenAgents"><path d="M22 18a18 18 0 1 0 20 0" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><path d="M32 10v22" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/></svg>
        <h1>${escapeOutboundHtml(input.title)}</h1>
        <p>${escapeOutboundHtml(input.line)}</p>
      </main>
    </div>
  </body>
</html>`
}
