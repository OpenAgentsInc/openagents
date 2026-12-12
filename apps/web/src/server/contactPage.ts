import crypto from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { renderDarklitEmail } from "@openagentsinc/shared/outbound-layout.ts"

/**
 * Canonical OpenAgents Contact page (`/contact`), Markdown mirror (`/contact.md`),
 * and `POST /api/contact` durable JSONL + Resend notification handler.
 */

const DEFAULT_CONTACT_NOTIFY_EMAIL = "chris@openagents.com"
const DEFAULT_CONTACT_FROM_EMAIL = "OpenAgents <no-reply@openagents.com>"
const DEFAULT_RESEND_API_URL = "https://api.resend.com/emails"
const RESEND_TIMEOUT_MS = 8_000

export const CONTACT_TOPICS = [
  { value: "enterprise", label: "Enterprise fleet & ZDR" },
  { value: "pro", label: "Pro & USD credits" },
  { value: "security", label: "Security & compliance" },
  { value: "general", label: "General inquiry" }
] as const

export type ContactTopic = (typeof CONTACT_TOPICS)[number]["value"]

export interface ContactSubmissionInput {
  readonly firstName: string
  readonly lastName: string
  readonly company: string
  readonly email: string
  readonly topic: ContactTopic
  readonly message: string
  readonly websiteHp: string
}

export interface ContactSubmissionRecord {
  readonly id: string
  readonly receivedAt: string
  readonly firstName: string
  readonly lastName: string
  readonly company: string
  readonly email: string
  readonly topic: ContactTopic
  readonly message: string
  readonly ipHash: string
}

export interface ContactEmailDelivery {
  readonly delivered: boolean
  readonly mode: "live" | "dry_run"
  readonly messageId: string | null
  readonly to: string
  readonly error: string | null
}

export type ContactValidationResult =
  | { readonly ok: true; readonly data: ContactSubmissionInput }
  | { readonly ok: false; readonly error: string }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const VALID_TOPICS = new Set<string>(CONTACT_TOPICS.map((t) => t.value))
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000
const RATE_LIMIT_MAX = 10
const rateBuckets = new Map<string, Array<number>>()

const readString = (obj: Record<string, unknown>, key: string, maxLen: number): string => {
  const raw = obj[key]
  if (typeof raw !== "string") return ""
  return raw.trim().slice(0, maxLen)
}

export const validateContactSubmission = (
  payload: Record<string, unknown>
): ContactValidationResult => {
  const firstName = readString(payload, "firstName", 120) || readString(payload, "name", 120)
  const lastName = readString(payload, "lastName", 120)
  const company = readString(payload, "company", 160)
  const email = readString(payload, "email", 254).toLowerCase()
  const rawTopic = readString(payload, "topic", 40).toLowerCase()
  const topic: ContactTopic = VALID_TOPICS.has(rawTopic) ? (rawTopic as ContactTopic) : "general"
  const message = readString(payload, "message", 5000)
  const websiteHp = readString(payload, "website_hp", 200)

  if (websiteHp.length > 0) {
    return {
      ok: true,
      data: { firstName: "honeypot", lastName: "", company: "", email: "bot@invalid.local", topic, message: "honeypot", websiteHp }
    }
  }
  if (firstName.length < 1) {
    return { ok: false, error: "Enter your first name." }
  }
  if (!EMAIL_RE.test(email)) {
    return { ok: false, error: "Enter a valid email address." }
  }
  if (message.length < 5) {
    return { ok: false, error: "Enter a message of at least 5 characters." }
  }

  return {
    ok: true,
    data: { firstName, lastName, company, email, topic, message, websiteHp: "" }
  }
}

export const checkContactRateLimit = (ipKey: string, nowMs = Date.now()): boolean => {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS
  const existing = (rateBuckets.get(ipKey) ?? []).filter((ts) => ts > cutoff)
  if (existing.length >= RATE_LIMIT_MAX) {
    rateBuckets.set(ipKey, existing)
    return false
  }
  existing.push(nowMs)
  rateBuckets.set(ipKey, existing)
  return true
}

export const resetContactRateLimitsForTests = (): void => {
  rateBuckets.clear()
}

export const resolveContactLogPath = (): string => {
  const override = process.env.OA_CONTACT_LOG_PATH?.trim()
  if (override && override.length > 0) return override
  return path.join(os.homedir(), ".openagents", "web", "contact-inquiries.jsonl")
}

const sanitizeHeaderLine = (raw: string, maxLen = 180): string =>
  raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen)

const topicLabelFor = (topic: ContactTopic): string =>
  CONTACT_TOPICS.find((t) => t.value === topic)?.label ?? topic

export const renderContactNotificationEmail = (
  record: ContactSubmissionRecord,
  origin?: string | undefined
): {
  readonly subject: string
  readonly text: string
  readonly html: string
} => {
  const fullName = sanitizeHeaderLine(`${record.firstName} ${record.lastName}`, 160) || record.email
  const company = sanitizeHeaderLine(record.company, 160)
  const topicLabel = topicLabelFor(record.topic)
  const subjectSuffix = company.length > 0 ? ` (${company})` : ""
  const subject = sanitizeHeaderLine(
    `[OpenAgents Contact · ${topicLabel}] ${fullName}${subjectSuffix}`,
    200
  )

  const detailsLines = [
    `Reference: ${record.id}`,
    `Topic: ${topicLabel}`,
    `Name: ${fullName}`,
    `Email: ${record.email}`,
    ...(company.length > 0 ? [`Company: ${company}`] : []),
    `Received: ${record.receivedAt}`
  ]

  const text = [
    "New contact form submission from openagents.com/contact",
    "",
    ...detailsLines,
    "",
    "Message:",
    record.message
  ].join("\n")

  const replyHref = `mailto:${encodeURIComponent(record.email)}?subject=${encodeURIComponent(`Re: ${subject}`)}`
  const html = renderDarklitEmail({
    origin,
    preview: subject,
    meta: `${topicLabel} · ${record.id}`,
    line: `${fullName}${subjectSuffix} <${record.email}>`,
    body: detailsLines.join("\n"),
    quote: record.message,
    actions: [{ label: `Reply to ${record.firstName}`, href: replyHref, primary: true }],
    footer: "Submitted via openagents.com/contact"
  })

  return { subject, text, html }
}

export const sendContactNotificationEmail = async (
  record: ContactSubmissionRecord,
  opts?: {
    readonly env?: Record<string, string | undefined> | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly origin?: string | undefined
  }
): Promise<ContactEmailDelivery> => {
  const env = opts?.env ?? process.env
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch
  const apiKey = (env["RESEND_API_KEY"] ?? env["OA_RESEND_API_KEY"] ?? "").trim()
  const to = sanitizeHeaderLine(env["OA_CONTACT_NOTIFY_EMAIL"] ?? DEFAULT_CONTACT_NOTIFY_EMAIL, 254) || DEFAULT_CONTACT_NOTIFY_EMAIL
  const from =
    sanitizeHeaderLine(
      env["OA_CONTACT_FROM_EMAIL"] ?? env["OA_TEAM_FROM_EMAIL"] ?? DEFAULT_CONTACT_FROM_EMAIL,
      200
    ) || DEFAULT_CONTACT_FROM_EMAIL
  const apiUrl = (env["OA_RESEND_API_URL"] ?? DEFAULT_RESEND_API_URL).trim() || DEFAULT_RESEND_API_URL

  if (apiKey.length === 0) {
    return { delivered: false, mode: "dry_run", messageId: null, to, error: null }
  }

  const rendered = renderContactNotificationEmail(record, opts?.origin ?? env["OA_PUBLIC_ORIGIN"])
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), RESEND_TIMEOUT_MS)
  timer.unref?.()

  try {
    const res = await fetchImpl(apiUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from,
        to: [to],
        reply_to: record.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html
      }),
      signal: controller.signal
    })
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const errJson = (await res.json()) as Record<string, unknown>
        const msg = errJson["message"] ?? errJson["error"]
        if (typeof msg === "string" && msg.trim().length > 0) {
          detail = sanitizeHeaderLine(msg, 180)
        }
      } catch {
        // ignore non-json error body
      }
      return { delivered: false, mode: "live", messageId: null, to, error: detail }
    }
    let messageId: string | null = null
    try {
      const body = (await res.json()) as Record<string, unknown>
      if (typeof body["id"] === "string" && body["id"].trim().length > 0) {
        messageId = body["id"].trim()
      }
    } catch {
      // ignore missing id
    }
    return { delivered: true, mode: "live", messageId, to, error: null }
  } catch (err) {
    const detail = controller.signal.aborted
      ? "Resend request timed out"
      : err instanceof Error
        ? sanitizeHeaderLine(err.message, 180)
        : "Resend request failed"
    return { delivered: false, mode: "live", messageId: null, to, error: detail }
  } finally {
    clearTimeout(timer)
  }
}

export const persistContactSubmission = async (
  input: ContactSubmissionInput,
  clientIp: string,
  opts?: {
    readonly env?: Record<string, string | undefined> | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly origin?: string | undefined
  }
): Promise<{
  readonly id: string
  readonly receivedAt: string
  readonly email: ContactEmailDelivery
}> => {
  const id = `inq_${crypto.randomBytes(6).toString("hex")}`
  const receivedAt = new Date().toISOString()
  const notifyTo =
    sanitizeHeaderLine((opts?.env ?? process.env)["OA_CONTACT_NOTIFY_EMAIL"] ?? DEFAULT_CONTACT_NOTIFY_EMAIL, 254) ||
    DEFAULT_CONTACT_NOTIFY_EMAIL

  if (input.websiteHp.length > 0) {
    return {
      id,
      receivedAt,
      email: { delivered: false, mode: "dry_run", messageId: null, to: notifyTo, error: null }
    }
  }

  const ipHash = crypto.createHash("sha256").update(clientIp || "unknown").digest("hex").slice(0, 16)
  const record: ContactSubmissionRecord = {
    id,
    receivedAt,
    firstName: input.firstName,
    lastName: input.lastName,
    company: input.company,
    email: input.email,
    topic: input.topic,
    message: input.message,
    ipHash
  }

  const logPath = resolveContactLogPath()
  await fs.mkdir(path.dirname(logPath), { recursive: true, mode: 0o700 })
  await fs.appendFile(logPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 })

  const email = await sendContactNotificationEmail(record, opts)

  const webhookUrl = (opts?.env ?? process.env)["OA_CONTACT_WEBHOOK_URL"]?.trim()
  if (webhookUrl && /^https?:\/\//.test(webhookUrl)) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4000)
    try {
      await (opts?.fetchImpl ?? globalThis.fetch)(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(record),
        signal: controller.signal
      })
    } catch {
      // Durable JSONL record is already persisted; ignore webhook failures.
    } finally {
      clearTimeout(timer)
    }
  }

  return { id, receivedAt, email }
}

const escapeHtml = (input: string): string =>
  input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const GLOBE_SVG =
  `<svg class="oa-contact-detail-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8"/><path d="M3.6 15h16.8"/><path d="M11.5 3a17 17 0 0 0 0 18"/><path d="M12.5 3a17 17 0 0 1 0 18"/></svg>`

const CODE_SVG =
  `<svg class="oa-contact-detail-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 8l-4 4l4 4"/><path d="M17 8l4 4l-4 4"/><path d="M14 4l-4 16"/></svg>`

const DOCS_SVG =
  `<svg class="oa-contact-detail-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"/><path d="M9 13h6"/><path d="M9 17h4"/></svg>`

const CHECK_CIRCLE_SVG =
  `<svg class="oa-contact-receipt-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 12.2l2 2 4-4.2"/></svg>`

export const CONTACT_PAGE_CSS = `
      body[data-layout="contact"] main { max-width: 1080px; padding: 64px 40px 104px; }
      .oa-contact-shell { display: grid; grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr); gap: 56px; align-items: start; }
      .oa-contact-intro { display: flex; flex-direction: column; gap: 16px; }
      body[data-layout="contact"] h1.oa-contact-page-title { margin: 0; color: var(--oa-ink-primary); font-size: 44px; line-height: 48px; letter-spacing: -0.032em; font-weight: 500; text-wrap: balance; }
      .oa-contact-page-sub { margin: 0; color: var(--oa-ink-muted); font-size: 16px; line-height: 24px; text-wrap: pretty; }
      .oa-contact-facts { display: flex; flex-direction: column; gap: 18px; margin: 20px 0 0; padding: 24px 0 0; border-top: 1px solid var(--oa-hairline-subtle); }
      .oa-contact-fact { display: flex; flex-direction: column; gap: 4px; }
      .oa-contact-fact dt { display: inline-flex; align-items: center; gap: 8px; color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; font-weight: 500; }
      .oa-contact-fact dd { margin: 0; padding-left: 24px; color: var(--oa-ink-primary); font-size: 13px; line-height: 20px; }
      .oa-contact-detail-icon { display: block; flex: none; color: var(--oa-ink-muted); }

      .oa-contact-card { padding: 32px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-composer); background: var(--oa-surface-0); }
      .oa-contact-form { display: flex; flex-direction: column; gap: 18px; }
      .oa-contact-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
      .oa-contact-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
      .oa-contact-field label { color: var(--oa-ink-primary); font-size: 13px; line-height: 18px; font-weight: 500; }
      .oa-contact-input { width: 100%; min-height: 38px; padding: 8px 12px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); background: var(--oa-surface-1); color: var(--oa-ink-primary); font-family: var(--font-sans); font-size: 14px; line-height: 20px; transition: border-color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease); }
      .oa-contact-input:focus { outline: none; border-color: var(--oa-hairline-strong); background: var(--oa-surface-2); }
      textarea.oa-contact-input { min-height: 124px; resize: vertical; }
      .oa-contact-hp { position: absolute; left: -9999px; width: 1px; height: 1px; overflow: hidden; }
      .oa-contact-error { margin: 0; color: var(--oa-sem-alert); font-size: 13px; line-height: 18px; }
      .oa-contact-error[hidden] { display: none; }
      .oa-contact-actions { display: flex; flex-direction: column; gap: 12px; margin-top: 4px; }
      .oa-contact-btn { display: inline-flex; align-items: center; justify-content: center; height: 40px; padding: 0 22px; border: 1px solid var(--oa-ink-primary); border-radius: var(--oa-radius-full); background: var(--oa-ink-primary); color: var(--oa-ink-inverse); font-family: var(--font-sans); font-size: 13px; line-height: 18px; font-weight: 500; cursor: pointer; transition: opacity var(--oa-dur-fast) var(--oa-ease); }
      .oa-contact-btn:hover, .oa-contact-btn:focus-visible { opacity: 0.9; }
      .oa-contact-btn:disabled { opacity: 0.5; cursor: default; }
      .oa-contact-btn-secondary { display: inline-flex; align-items: center; justify-content: center; align-self: flex-start; height: 36px; padding: 0 18px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-full); background: var(--oa-surface-2); color: var(--oa-ink-primary); font-family: var(--font-sans); font-size: 13px; line-height: 18px; font-weight: 500; cursor: pointer; transition: border-color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease); }
      .oa-contact-btn-secondary:hover, .oa-contact-btn-secondary:focus-visible { border-color: var(--oa-hairline-strong); background: var(--oa-surface-3); }
      .oa-contact-legal { margin: 0; color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; }
      .oa-contact-receipt { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; }
      .oa-contact-receipt[hidden], .oa-contact-form[hidden] { display: none; }
      .oa-contact-receipt-icon { color: var(--oa-sem-ok); }
      .oa-contact-receipt-title { margin: 0; color: var(--oa-ink-primary); font-size: 20px; line-height: 26px; letter-spacing: -0.02em; font-weight: 500; }
      .oa-contact-receipt-body { margin: 0; color: var(--oa-ink-body); font-size: 14px; line-height: 22px; }
      .oa-contact-receipt-ref { margin: 0; color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; font-variant-numeric: tabular-nums; }

      @media (max-width: 860px) {
        .oa-contact-shell { grid-template-columns: 1fr; gap: 36px; }
      }
      @media (max-width: 720px) {
        body[data-layout="contact"] main { padding: 40px 24px 72px; }
        body[data-layout="contact"] h1.oa-contact-page-title { font-size: 32px; line-height: 36px; }
        .oa-contact-card { padding: 24px; }
        .oa-contact-grid-2 { grid-template-columns: 1fr; }
      }
      @media (prefers-reduced-motion: reduce) {
        .oa-contact-input, .oa-contact-btn, .oa-contact-btn-secondary { transition: none; }
      }
`

export const CONTACT_PAGE_SCRIPT =
  `<script>(function(){var form=document.getElementById("oa-contact-form");var receipt=document.getElementById("oa-contact-receipt");var refEl=document.getElementById("oa-contact-receipt-ref");var errEl=document.getElementById("oa-contact-error");var submitBtn=document.getElementById("oa-contact-submit");var resetBtn=document.getElementById("oa-contact-reset");var topicEl=document.getElementById("contact-topic");if(!form||!receipt)return;var params=new URLSearchParams(window.location.search);var qTopic=params.get("topic");if(qTopic&&topicEl){for(var i=0;i<topicEl.options.length;i++){if(topicEl.options[i].value===qTopic){topicEl.value=qTopic;break}}}if(params.get("sent")==="1"){form.hidden=true;receipt.hidden=false;if(refEl&&params.get("id"))refEl.textContent="Reference "+params.get("id")}function showError(msg){if(!errEl)return;errEl.textContent=msg;errEl.hidden=false}function clearError(){if(!errEl)return;errEl.textContent="";errEl.hidden=true}if(resetBtn){resetBtn.addEventListener("click",function(){form.reset();clearError();receipt.hidden=true;form.hidden=false})}form.addEventListener("submit",function(ev){ev.preventDefault();clearError();var fd=new FormData(form);var payload={firstName:String(fd.get("firstName")||""),lastName:String(fd.get("lastName")||""),company:String(fd.get("company")||""),email:String(fd.get("email")||""),topic:String(fd.get("topic")||"general"),message:String(fd.get("message")||""),website_hp:String(fd.get("website_hp")||"")};if(submitBtn){submitBtn.disabled=true;submitBtn.textContent="Sending..."}fetch("/api/contact",{method:"POST",headers:{"content-type":"application/json",accept:"application/json"},body:JSON.stringify(payload)}).then(function(res){return res.json().then(function(body){return{ok:res.ok,body:body}})}).then(function(r){if(!r.ok){showError((r.body&&r.body.error)||"Could not send message.");return}form.hidden=true;receipt.hidden=false;if(refEl&&r.body&&r.body.id)refEl.textContent="Reference "+r.body.id}).catch(function(){showError("Network error. Please try again.")}).finally(function(){if(submitBtn){submitBtn.disabled=false;submitBtn.textContent="Send message"}})})})();</script>`

export const renderContactMainHtml = (): string => {
  const topicOptions = CONTACT_TOPICS.map(
    (t) => `<option value="${escapeHtml(t.value)}">${escapeHtml(t.label)}</option>`
  ).join("")

  return (
    `<main>` +
    `<section class="oa-contact-shell" aria-label="Contact OpenAgents">` +
    `<div class="oa-contact-intro">` +
    `<h1 class="oa-contact-page-title">Contact</h1>` +
    `<p class="oa-contact-page-sub">Reach the team for Pro USD credits, Enterprise self-hosted fleets, security reviews, or general inquiries.</p>` +
    `<dl class="oa-contact-facts">` +
    `<div class="oa-contact-fact"><dt>${GLOBE_SVG}<span>Location</span></dt><dd>Austin, Texas</dd></div>` +
    `<div class="oa-contact-fact"><dt>${CODE_SVG}<span>Open source</span></dt><dd><a href="https://github.com/OpenAgentsInc/openagents" target="_blank" rel="noopener noreferrer">github.com/OpenAgentsInc/openagents</a></dd></div>` +
    `<div class="oa-contact-fact"><dt>${DOCS_SVG}<span>Documentation</span></dt><dd><a href="/docs">openagents.com/docs</a></dd></div>` +
    `</dl>` +
    `</div>` +
    `<div class="oa-contact-card">` +
    `<form id="oa-contact-form" class="oa-contact-form" method="post" action="/api/contact" novalidate>` +
    `<div class="oa-contact-grid-2">` +
    `<div class="oa-contact-field"><label for="contact-first-name">First name</label><input id="contact-first-name" class="oa-contact-input" type="text" name="firstName" autocomplete="given-name" required /></div>` +
    `<div class="oa-contact-field"><label for="contact-last-name">Last name</label><input id="contact-last-name" class="oa-contact-input" type="text" name="lastName" autocomplete="family-name" /></div>` +
    `</div>` +
    `<div class="oa-contact-field"><label for="contact-company">Company</label><input id="contact-company" class="oa-contact-input" type="text" name="company" autocomplete="organization" /></div>` +
    `<div class="oa-contact-field"><label for="contact-email">Email</label><input id="contact-email" class="oa-contact-input" type="email" name="email" autocomplete="email" required /></div>` +
    `<div class="oa-contact-field"><label for="contact-topic">Topic</label><select id="contact-topic" class="oa-contact-input" name="topic">${topicOptions}</select></div>` +
    `<div class="oa-contact-field"><label for="contact-message">Message</label><textarea id="contact-message" class="oa-contact-input" name="message" rows="5" required></textarea></div>` +
    `<div class="oa-contact-hp" aria-hidden="true"><label for="contact-website-hp">Website</label><input id="contact-website-hp" type="text" name="website_hp" tabindex="-1" autocomplete="off" /></div>` +
    `<p id="oa-contact-error" class="oa-contact-error" role="alert" hidden></p>` +
    `<div class="oa-contact-actions">` +
    `<button id="oa-contact-submit" class="oa-contact-btn" type="submit">Send message</button>` +
    `<p class="oa-contact-legal">Protected under our <a href="/privacy">Privacy Policy</a>.</p>` +
    `</div>` +
    `</form>` +
    `<div id="oa-contact-receipt" class="oa-contact-receipt" role="status" hidden>` +
    CHECK_CIRCLE_SVG +
    `<h2 class="oa-contact-receipt-title">Message received</h2>` +
    `<p class="oa-contact-receipt-body">Thanks for reaching out. Your message has been recorded and our team in Austin, Texas will follow up.</p>` +
    `<p id="oa-contact-receipt-ref" class="oa-contact-receipt-ref"></p>` +
    `<button id="oa-contact-reset" class="oa-contact-btn-secondary" type="button">Send another</button>` +
    `</div>` +
    `</div>` +
    `</section>` +
    `</main>`
  )
}

export const buildContactMarkdown = (origin: string): string => `# Contact OpenAgents

Reach the OpenAgents team in Austin, Texas for Pro USD credits, Enterprise self-hosted fleets, security reviews, or general inquiries.

## Submit via web form

Visit [${origin}/contact](${origin}/contact) and complete the contact form.

## Submit via HTTP API

\`POST ${origin}/api/contact\`

\`\`\`json
{
  "firstName": "Ada",
  "lastName": "Lovelace",
  "company": "Acme Corp",
  "email": "ada@example.com",
  "topic": "enterprise",
  "message": "Interested in a self-hosted Agent Q fleet with ZDR."
}
\`\`\`

Allowed \`topic\` values: \`enterprise\`, \`pro\`, \`security\`, \`general\`.

## Other resources

- Open source repository: https://github.com/OpenAgentsInc/openagents
- Documentation: ${origin}/docs
- Pricing: ${origin}/pricing
- Privacy Policy: ${origin}/privacy
`
