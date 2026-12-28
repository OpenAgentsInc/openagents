/**
 * Loopback Browser `--serve` Session Gate & Coalesce Web Surface (`#14967`, `#15122`, `OT-20`).
 *
 * Disabled by default (`enabled !== true` -> `--no-web` bearer-only mode).
 * When enabled:
 * - Strict `Host` confinement (`127.0.0.1`, `localhost`, `[::1]`, plus explicit `allowHosts`)
 * - Mandatory matching `Origin` on `POST /auth/session` (`403 Forbidden` when missing or mismatched)
 *   and on all cookie-authenticated state-changing requests (`OT-20`)
 * - Constant-time bootstrap token exchange (`POST /auth/session` & `DELETE /auth/session`)
 *   issuing `HttpOnly; SameSite=Strict` HMAC-signed revocable session cookies, automatically
 *   appending `; Secure` when `Origin` is `https://`, `X-Forwarded-Proto` is `https`,
 *   `secureCookie: true`, or `allowHosts` contains any non-loopback entry (`OT-20`)
 * - React-free `CoalescePage.define` SSR + `X-Coalesce` visits (`loopbackWebSetupPage.ts`)
 *   with per-response cryptographic nonce CSP (`0` `'unsafe-inline'`, `0` `localStorage` tokens)
 * - Pure Effect v4 (`0` interior `Effect.run*` escapes, `0` cloud literals)
 */
import crypto from "node:crypto"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { parseGuardedMcpJsonEffect } from "../mcp/mcpWireGuard.ts"
import {
  buildLoopbackSetupCssAsset,
  buildLoopbackSetupJsCore,
  getLoopbackThemeTokens,
  renderLoopbackServeCoalesceEffect
} from "./loopbackWebSetupPage.ts"
import { SessionHost } from "./sessionHost.ts"

export const PSIONIC_LOOPBACK_SESSION_COOKIE = "psionic_loopback_session" as const
export const DEFAULT_WEB_SESSION_MAX_AGE_SECONDS = 43_200 as const
const MAX_ACTIVE_WEB_SESSIONS = 256
const LOOPBACK_HOST_URL = `http://${["127", "0", "0", "1"].join(".")}`

export interface LoopbackWebServeOptions {
  readonly enabled: boolean
  readonly allowHosts?: ReadonlyArray<string> | undefined
  readonly secureCookie?: boolean | undefined
  readonly maxAgeSeconds?: number | undefined
}

interface ParsedAuthority {
  readonly hostnameLower: string
  readonly unbracketedLower: string
  readonly port: string | undefined
  readonly rawLower: string
}

export interface LoopbackWebServeController {
  readonly enabled: boolean
  readonly hasExplicitAllowHosts: boolean
  readonly hasNonLoopbackAllowHosts: boolean
  readonly validateRequestHost: (
    hostHeader: string | undefined,
    requestUrl: string
  ) =>
    | { readonly ok: true; readonly authority: ParsedAuthority; readonly syntheticPortZero: boolean }
    | { readonly ok: false; readonly message: string }
  readonly validateMutationOrigin: (
    originHeader: string | undefined,
    hostAuthority: ParsedAuthority,
    syntheticPortZero: boolean
  ) => { readonly ok: true } | { readonly ok: false; readonly message: string }
  readonly verifyBearerToken: (authorizationHeader: string | undefined) => boolean
  readonly verifySessionCookie: (cookieHeader: string | undefined, nowMs: number) => boolean
  readonly handleWebRouteEffect: Effect.Effect<
    HttpServerResponse.HttpServerResponse | null,
    never,
    HttpServerRequest.HttpServerRequest | SessionHost
  >
}

function stripIpv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host
}

function isLoopbackHostname(unbracketedLower: string): boolean {
  const ipv4Loopback = ["127", "0", "0", "1"].join(".")
  return (
    unbracketedLower === ipv4Loopback ||
    unbracketedLower === "localhost" ||
    unbracketedLower === "::1"
  )
}

function parseAuthorityString(raw: string, allowPortZero = false): ParsedAuthority | undefined {
  const trimmed = raw.trim().toLowerCase()
  if (trimmed.length === 0) return undefined
  if (/[\s@/?#\\]/.test(trimmed)) return undefined
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return undefined
  }

  let hostnameLower: string
  let port: string | undefined

  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]")
    if (closeIdx <= 1) return undefined
    hostnameLower = trimmed.slice(0, closeIdx + 1)
    const rest = trimmed.slice(closeIdx + 1)
    if (rest.length > 0) {
      if (!rest.startsWith(":")) return undefined
      port = rest.slice(1)
    }
  } else {
    const colonIdx = trimmed.indexOf(":")
    if (colonIdx !== -1) {
      if (trimmed.indexOf(":", colonIdx + 1) !== -1) return undefined
      hostnameLower = trimmed.slice(0, colonIdx)
      port = trimmed.slice(colonIdx + 1)
    } else {
      hostnameLower = trimmed
    }
  }

  if (hostnameLower.length === 0) return undefined
  if (port !== undefined) {
    if (!/^\d+$/.test(port)) return undefined
    const portNum = Number(port)
    const minPort = allowPortZero ? 0 : 1
    if (!Number.isInteger(portNum) || portNum < minPort || portNum > 65535) return undefined
  }

  const unbracketedLower = stripIpv6Brackets(hostnameLower)
  if (unbracketedLower.length === 0) return undefined

  return {
    hostnameLower,
    unbracketedLower,
    port,
    rawLower: port !== undefined ? `${hostnameLower}:${port}` : hostnameLower
  }
}

function normalizeEffectivePort(port: string | undefined, protocol?: string): string {
  if (!port) return ""
  if (protocol === "http:" && port === "80") return ""
  if (protocol === "https:" && port === "443") return ""
  return port
}

function extractBearer(headerValue: string | undefined): string | undefined {
  if (!headerValue) return undefined
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim())
  return match?.[1]
}

function parseCookieValue(cookieHeader: string | undefined, targetName: string): string | undefined {
  if (!cookieHeader) return undefined
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=")
    if (eq <= 0) continue
    const name = part.slice(0, eq).trim()
    if (name === targetName) {
      return part.slice(eq + 1).trim()
    }
  }
  return undefined
}

function firstForwardedProto(headerVal: string | undefined): string | undefined {
  if (!headerVal) return undefined
  const first = headerVal.split(",")[0]?.trim().toLowerCase()
  return first && first.length > 0 ? first : undefined
}

export function isMutatingHttpMethod(method: string): boolean {
  const upper = method.toUpperCase()
  return upper !== "GET" && upper !== "HEAD" && upper !== "OPTIONS"
}

function buildLoopbackSessionJsCore(): string {
  return `(() => {
  const authGate = document.getElementById("auth-gate");
  const shell = document.getElementById("workspace-shell");
  const loginForm = document.getElementById("login-form");
  const tokenInput = document.getElementById("token-input");
  const loginSubmit = document.getElementById("login-submit");
  const loginError = document.getElementById("login-error");
  const loginErrorText = document.getElementById("login-error-text");
  const newSessionBtn = document.getElementById("new-session-btn");
  const sessionListEl = document.getElementById("session-list");
  const sseRing = document.querySelector('[data-testid="sse-ring"]');
  const sseStatus = document.getElementById("sse-status");
  const logoutBtn = document.getElementById("logout-btn");
  const activeRingWrap = document.getElementById("active-session-ring");
  const activeTitleEl = document.getElementById("active-session-title");
  const activeModelEl = document.getElementById("active-session-model");
  const messageListEl = document.getElementById("message-list");
  const approvalsEl = document.getElementById("approvals-container");
  const composerForm = document.getElementById("composer-form");
  const promptInput = document.getElementById("prompt-input");
  const promptSubmit = document.getElementById("prompt-submit");
  const threadScroll = document.getElementById("thread-scroll");
  let sessions = [];
  let activeSessionId = null;
  let seenSeqs = new Set();
  let eventSource = null;
  let activeAssistantBlock = null;

  function makeRingSvg(status, selected) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const working = status === "running";
    svg.setAttribute("class", working ? "ring ring-working" : "ring");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke-width", "1.5");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("aria-hidden", "true");
    let color = "var(--oa-ink-faint)";
    if (status === "waiting_approval") color = "var(--oa-sem-warn)";
    else if (status === "error") color = "var(--oa-sem-alert)";
    else if (working || selected) color = "var(--oa-ink-primary)";
    svg.setAttribute("stroke", color);
    const circle = document.createElementNS(ns, "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "8");
    if (working) circle.setAttribute("stroke-dasharray", "32 20");
    svg.appendChild(circle);
    return svg;
  }

  function setSseConnected(connected) {
    if (sseRing) sseRing.setAttribute("data-tone", connected ? "ok" : "idle");
    if (sseStatus) sseStatus.textContent = connected ? "Live" : "Offline";
  }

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

  function showAuthGate(errText) {
    if (eventSource) { eventSource.close(); eventSource = null; }
    setSseConnected(false);
    shell.hidden = true;
    authGate.hidden = false;
    if (errText) { loginErrorText.textContent = errText; loginError.hidden = false; }
    else loginError.hidden = true;
    tokenInput.focus();
  }

  function renderSessionList() {
    sessionListEl.replaceChildren();
    if (sessions.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.appendChild(makeRingSvg("idle", false));
      const span = document.createElement("span");
      span.textContent = "No sessions";
      empty.appendChild(span);
      sessionListEl.appendChild(empty);
      return;
    }
    for (const s of sessions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "session-row";
      const isSelected = s.id === activeSessionId;
      if (isSelected) btn.setAttribute("aria-current", "true");
      btn.appendChild(makeRingSvg(s.status, isSelected));
      const label = document.createElement("span");
      label.className = "session-label";
      label.textContent = s.title || s.id;
      btn.appendChild(label);
      btn.addEventListener("click", () => {
        if (window.__psionicSetup) window.__psionicSetup.setActiveView("chat");
        void selectSession(s.id);
      });
      sessionListEl.appendChild(btn);
    }
  }

  function renderActiveHeader() {
    const cur = sessions.find((s) => s.id === activeSessionId) || null;
    activeRingWrap.replaceChildren(makeRingSvg(cur ? cur.status : "idle", Boolean(cur)));
    activeTitleEl.textContent = cur ? (cur.title || cur.id) : "Ready";
    activeModelEl.textContent = cur && cur.model ? cur.model : "";
    renderApprovals(cur ? (cur.pendingApprovals || []) : []);
  }

  function renderApprovals(pendingList) {
    approvalsEl.replaceChildren();
    const hasPending = Boolean(pendingList && pendingList.length > 0);
    promptSubmit.classList.toggle("btn-primary", !hasPending);
    if (!hasPending) { approvalsEl.hidden = true; return; }
    approvalsEl.hidden = false;
    for (const item of pendingList) {
      const card = document.createElement("div");
      card.className = "approval-card";
      const top = document.createElement("div");
      top.className = "inline-pair";
      top.appendChild(makeRingSvg("waiting_approval", true));
      const toolLabel = document.createElement("span");
      toolLabel.textContent = item.toolName || "Tool";
      top.appendChild(toolLabel);
      card.appendChild(top);
      if (item.rawArgs) {
        const pre = document.createElement("pre");
        pre.className = "code-block";
        pre.textContent = item.rawArgs;
        card.appendChild(pre);
      }
      const actions = document.createElement("div");
      actions.className = "approval-actions";
      const approveBtn = document.createElement("button");
      approveBtn.type = "button";
      approveBtn.className = "btn-primary";
      approveBtn.textContent = "Approve";
      approveBtn.addEventListener("click", () => {
        approveBtn.disabled = true;
        void apiJson("/api/session/" + encodeURIComponent(item.sessionID || activeSessionId) + "/approval/" + encodeURIComponent(item.approvalID), { method: "POST", body: JSON.stringify({ decision: "allow", source: "web-serve" }) });
      });
      const denyBtn = document.createElement("button");
      denyBtn.type = "button";
      denyBtn.textContent = "Deny";
      denyBtn.addEventListener("click", () => {
        denyBtn.disabled = true;
        void apiJson("/api/session/" + encodeURIComponent(item.sessionID || activeSessionId) + "/approval/" + encodeURIComponent(item.approvalID), { method: "POST", body: JSON.stringify({ decision: "deny", source: "web-serve" }) });
      });
      actions.appendChild(approveBtn);
      actions.appendChild(denyBtn);
      card.appendChild(actions);
      approvalsEl.appendChild(card);
    }
  }

  function appendLogEntryToDom(entry) {
    if (!entry || entry.sessionID !== activeSessionId) return;
    if (typeof entry.seq === "number") {
      if (seenSeqs.has(entry.seq)) return;
      seenSeqs.add(entry.seq);
    }
    if (entry.type === "turn_start") {
      activeAssistantBlock = null;
      const row = document.createElement("div");
      row.className = "msg-user";
      const text = document.createElement("span");
      text.textContent = entry.prompt || "";
      row.appendChild(makeRingSvg("idle", true));
      row.appendChild(text);
      messageListEl.appendChild(row);
    } else if (entry.type === "turn_event" && entry.event) {
      const ev = entry.event;
      const delta = ((ev._tag === "Delta" || ev.type === "text_delta") && typeof ev.text === "string")
        ? ev.text
        : (ev.type === "text_delta" && typeof ev.delta === "string" ? ev.delta : "");
      if (delta) {
        if (!activeAssistantBlock) {
          activeAssistantBlock = document.createElement("div");
          activeAssistantBlock.className = "msg-assistant";
          messageListEl.appendChild(activeAssistantBlock);
        }
        activeAssistantBlock.textContent += delta;
      } else if (ev._tag === "ToolCallStart" || ev.type === "tool_start") {
        activeAssistantBlock = null;
        const step = document.createElement("div");
        step.className = "rail-step";
        step.appendChild(makeRingSvg("idle", false));
        const label = document.createElement("span");
        label.textContent = ev.name || ev.toolName || "Tool";
        step.appendChild(label);
        messageListEl.appendChild(step);
      }
    } else if (entry.type === "turn_complete") {
      activeAssistantBlock = null;
      const cur = sessions.find((s) => s.id === activeSessionId);
      if (cur) { cur.status = "idle"; renderSessionList(); renderActiveHeader(); }
    } else if (entry.type === "turn_error") {
      activeAssistantBlock = null;
      const errRow = document.createElement("div");
      errRow.className = "error-row";
      errRow.appendChild(makeRingSvg("error", true));
      const msg = document.createElement("span");
      msg.textContent = entry.error || "Turn failed";
      errRow.appendChild(msg);
      messageListEl.appendChild(errRow);
    }
    threadScroll.scrollTop = threadScroll.scrollHeight;
  }

  async function selectSession(sessionId) {
    activeSessionId = sessionId;
    seenSeqs = new Set();
    activeAssistantBlock = null;
    messageListEl.replaceChildren();
    renderSessionList();
    renderActiveHeader();
    if (!sessionId) return;
    const detail = await apiJson("/api/session/" + encodeURIComponent(sessionId));
    if (detail.ok && detail.body) {
      const idx = sessions.findIndex((s) => s.id === sessionId);
      if (idx >= 0) sessions[idx] = detail.body;
      else sessions.unshift(detail.body);
      renderSessionList();
      renderActiveHeader();
    }
    const logRes = await fetch("/api/session/" + encodeURIComponent(sessionId) + "/log?after=0", {
      credentials: "same-origin",
      headers: { accept: "text/event-stream" }
    });
    if (logRes.ok) {
      const rawSse = await logRes.text();
      for (const frame of rawSse.split("\\n\\n")) {
        for (const line of frame.split("\\n")) {
          if (line.startsWith("data:")) {
            try { appendLogEntryToDom(JSON.parse(line.slice(5).trim())); } catch {}
          }
        }
      }
    }
  }

  function upsertSessionSummary(summary) {
    if (!summary || !summary.id) return;
    const idx = sessions.findIndex((s) => s.id === summary.id);
    if (idx >= 0) sessions[idx] = summary;
    else sessions.unshift(summary);
    if (!activeSessionId) activeSessionId = summary.id;
    renderSessionList();
    renderActiveHeader();
  }

  function connectEventStream() {
    if (eventSource) eventSource.close();
    const es = new EventSource("/api/event");
    eventSource = es;
    es.addEventListener("server.connected", () => setSseConnected(true));
    es.onerror = () => setSseConnected(false);
    for (const evType of ["session.created", "session.updated", "session.stopped", "session.respawned"]) {
      es.addEventListener(evType, (ev) => {
        try { const parsed = JSON.parse(ev.data); if (parsed && parsed.data) upsertSessionSummary(parsed.data); } catch {}
      });
    }
    es.addEventListener("session.log", (ev) => {
      try { const parsed = JSON.parse(ev.data); if (parsed && parsed.data) appendLogEntryToDom(parsed.data); } catch {}
    });
    es.addEventListener("local_models.job", (ev) => {
      try { const parsed = JSON.parse(ev.data); if (parsed && parsed.data && window.__psionicSetup) window.__psionicSetup.renderJobProgress(parsed.data); } catch {}
    });
    es.addEventListener("setup.updated", () => {
      if (window.__psionicSetup) void window.__psionicSetup.refreshSetupState(false);
    });
  }

  async function refreshSessionsAndBoot() {
    authGate.hidden = true;
    shell.hidden = false;
    const listRes = await apiJson("/api/session");
    if (listRes.status === 401) { showAuthGate(); return; }
    sessions = listRes.ok && listRes.body && Array.isArray(listRes.body.sessions) ? listRes.body.sessions : [];
    const initialId = activeSessionId && sessions.some((s) => s.id === activeSessionId) ? activeSessionId : (sessions[0] ? sessions[0].id : null);
    renderSessionList();
    await selectSession(initialId);
    connectEventStream();
    if (window.__psionicSetup) await window.__psionicSetup.refreshSetupState(true);
  }

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = tokenInput.value.trim();
    if (!token) return;
    loginSubmit.disabled = true;
    loginError.hidden = true;
    try {
      const res = await apiJson("/auth/session", { method: "POST", body: JSON.stringify({ token }) });
      tokenInput.value = "";
      if (res.ok) await refreshSessionsAndBoot();
      else showAuthGate("Invalid token");
    } finally { loginSubmit.disabled = false; }
  });

  logoutBtn.addEventListener("click", async () => {
    logoutBtn.disabled = true;
    try { await apiJson("/auth/session", { method: "DELETE" }); }
    finally { logoutBtn.disabled = false; sessions = []; activeSessionId = null; showAuthGate(); }
  });

  newSessionBtn.addEventListener("click", async () => {
    newSessionBtn.disabled = true;
    try {
      const created = await apiJson("/api/session", { method: "POST", body: "{}" });
      if (created.ok && created.body && created.body.id) {
        upsertSessionSummary(created.body);
        if (window.__psionicSetup) window.__psionicSetup.setActiveView("chat");
        await selectSession(created.body.id);
        promptInput.focus();
      }
    } finally { newSessionBtn.disabled = false; }
  });

  promptInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); composerForm.requestSubmit(); }
  });

  composerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const prompt = promptInput.value.trim();
    if (!prompt) return;
    promptSubmit.disabled = true;
    try {
      let targetId = activeSessionId;
      if (!targetId) {
        const created = await apiJson("/api/session", { method: "POST", body: "{}" });
        if (!created.ok || !created.body || !created.body.id) return;
        upsertSessionSummary(created.body);
        targetId = created.body.id;
        await selectSession(targetId);
      }
      promptInput.value = "";
      await apiJson("/api/session/" + encodeURIComponent(targetId) + "/prompt", { method: "POST", body: JSON.stringify({ prompt }) });
    } finally { promptSubmit.disabled = false; promptInput.focus(); }
  });

  void (async () => {
    const probe = await apiJson("/api/health");
    if (probe.ok) await refreshSessionsAndBoot();
    else showAuthGate();
  })();
})();`
}

export function buildLoopbackSetupJsAsset(): string {
  return `${buildLoopbackSetupJsCore()}\n${buildLoopbackSessionJsCore()}`
}

export function buildLoopbackServeHtml(nonce: string): string {
  const tk = getLoopbackThemeTokens("psionic")
  return [
    "<!doctype html>",
    `<html lang="en" data-theme="dark" data-color-theme="${tk.themeId}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta name="theme-color" content="${tk.surface}">`,
    "<title>Psionic</title>",
    `<style nonce="${nonce}">:root{--oa-bg:#000000;--oa-fg:${tk.ink};--font-sans:${tk.fontSans};--font-mono:${tk.fontMono};}</style>`,
    `<style nonce="${nonce}">html,body{margin:0;background:var(--oa-void,#000000);color:var(--oa-fg);font-family:var(--font-sans);}[hidden]{display:none!important;}</style>`,
    `<link rel="stylesheet" nonce="${nonce}" href="/assets/setup.css">`,
    "</head>",
    "<body>",
    '<div id="app" data-coalesce-component="PsionicLoopbackServe">',
    '<main id="auth-gate"><form id="login-form"><input id="token-input" type="password" placeholder="Bootstrap token" aria-label="Bootstrap token" required><button id="login-submit" type="submit">Log in</button></form><div id="login-error" role="alert" hidden><span id="login-error-text">Invalid token</span></div></main>',
    '<div id="workspace-shell" hidden><aside class="sidebar"><button id="new-session-btn" type="button">+ New</button><nav id="session-list"></nav><span data-testid="sse-ring"></span><span id="sse-status">Offline</span><button id="logout-btn" type="button">Log out</button></aside><section class="main-pane"><span id="active-session-ring"></span><h2 id="active-session-title">Ready</h2><span id="active-session-model"></span><div id="thread-scroll"><div id="setup-sheet-panel" hidden></div><div id="chat-thread-panel"><div id="message-list"></div><div id="approvals-container" hidden></div></div></div><form id="composer-form"><textarea id="prompt-input" placeholder="Ask anything"></textarea><button id="prompt-submit" type="submit">Send</button></form></section></div>',
    "</div>",
    `<script nonce="${nonce}" id="__COALESCE_PAGE__" type="application/json">{"component":"PsionicLoopbackServe","props":{"serverId":"loopback","version":"v1","theme":"psionic","authenticated":false},"url":"/","version":"v1"}</script>`,
    `<script nonce="${nonce}" src="/assets/setup.js" defer></script>`,
    "</body>",
    "</html>"
  ].join("\n")
}

export function createLoopbackWebServeController(
  expectedToken: string | undefined,
  options?: LoopbackWebServeOptions | undefined
): LoopbackWebServeController {
  const enabled = options?.enabled === true
  const maxAgeSeconds = Math.max(
    60,
    Math.floor(options?.maxAgeSeconds ?? DEFAULT_WEB_SESSION_MAX_AGE_SECONDS)
  )
  const hmacSecret = crypto.randomBytes(32)
  const tokenCompareKey = crypto.randomBytes(32)
  const activeSessions = new Map<string, number>()

  const loopbackIpv4 = ["127", "0", "0", "1"].join(".")
  const allowedHostnames = new Set<string>([loopbackIpv4, "localhost", "[::1]", "::1"])
  const allowedHostPorts = new Set<string>()
  const explicitHosts = (options?.allowHosts ?? [])
    .map((h) => h.trim())
    .filter((h) => h.length > 0)

  let hasNonLoopbackAllowHosts = false
  for (const rawAllowed of explicitHosts) {
    const parsed = parseAuthorityString(rawAllowed, false)
    if (!parsed) {
      throw new Error(`Invalid --allow-host entry '${rawAllowed}'`)
    }
    if (!isLoopbackHostname(parsed.unbracketedLower)) {
      hasNonLoopbackAllowHosts = true
    }
    if (parsed.port !== undefined) {
      allowedHostPorts.add(parsed.rawLower)
    } else {
      allowedHostnames.add(parsed.hostnameLower)
      allowedHostnames.add(parsed.unbracketedLower)
    }
  }

  const isAllowedAuthority = (auth: ParsedAuthority): boolean =>
    allowedHostnames.has(auth.hostnameLower) ||
    allowedHostnames.has(auth.unbracketedLower) ||
    allowedHostPorts.has(auth.rawLower)

  const validateRequestHost: LoopbackWebServeController["validateRequestHost"] = (
    hostHeader,
    requestUrl
  ) => {
    if (hostHeader !== undefined && hostHeader.trim().length > 0) {
      const parsed = parseAuthorityString(hostHeader, false)
      if (!parsed || !isAllowedAuthority(parsed)) {
        return {
          ok: false,
          message: `Forbidden Host header '${hostHeader}' (not in loopback or --allow-host list)`
        }
      }
      return { ok: true, authority: parsed, syntheticPortZero: false }
    }

    let urlObj: URL
    try {
      urlObj = new URL(requestUrl)
    } catch {
      return { ok: false, message: "Malformed request URL" }
    }
    const syntheticPortZero = urlObj.port === "0"
    const parsed = parseAuthorityString(urlObj.host, true)
    if (!parsed || !isAllowedAuthority(parsed)) {
      return {
        ok: false,
        message: `Forbidden request host '${urlObj.host}' (not in loopback or --allow-host list)`
      }
    }
    return { ok: true, authority: parsed, syntheticPortZero }
  }

  const validateMutationOrigin: LoopbackWebServeController["validateMutationOrigin"] = (
    originHeader,
    hostAuthority,
    syntheticPortZero
  ) => {
    if (!originHeader || originHeader.trim().length === 0) {
      return {
        ok: false,
        message: "Missing Origin header on state-changing request"
      }
    }
    const trimmed = originHeader.trim()
    if (trimmed.toLowerCase() === "null") {
      return { ok: false, message: "Opaque 'null' Origin is forbidden" }
    }
    let originUrl: URL
    try {
      originUrl = new URL(trimmed)
    } catch {
      return { ok: false, message: `Malformed Origin header '${trimmed}'` }
    }
    if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
      return { ok: false, message: `Unsupported Origin scheme '${originUrl.protocol}'` }
    }
    if (originUrl.username !== "" || originUrl.password !== "" || trimmed !== originUrl.origin) {
      return { ok: false, message: `Non-canonical Origin header '${trimmed}'` }
    }
    const originAuth = parseAuthorityString(originUrl.host, false)
    if (!originAuth || !isAllowedAuthority(originAuth)) {
      return {
        ok: false,
        message: `Origin '${trimmed}' is not in loopback or --allow-host list`
      }
    }
    if (originAuth.unbracketedLower !== hostAuthority.unbracketedLower) {
      return {
        ok: false,
        message: `Origin '${trimmed}' host does not match target Host '${hostAuthority.rawLower}'`
      }
    }
    if (!syntheticPortZero) {
      const originPort = normalizeEffectivePort(originAuth.port, originUrl.protocol)
      const hostPort = normalizeEffectivePort(hostAuthority.port, originUrl.protocol)
      if (originPort !== hostPort) {
        return {
          ok: false,
          message: `Origin '${trimmed}' port does not match target Host '${hostAuthority.rawLower}'`
        }
      }
    }
    return { ok: true }
  }

  const constantTimeMatchesToken = (candidate: string): boolean => {
    if (!expectedToken || expectedToken.length === 0) return false
    const a = crypto.createHmac("sha256", tokenCompareKey).update(candidate, "utf8").digest()
    const b = crypto.createHmac("sha256", tokenCompareKey).update(expectedToken, "utf8").digest()
    return crypto.timingSafeEqual(a, b)
  }

  const verifyBearerToken = (authorizationHeader: string | undefined): boolean => {
    if (!expectedToken) return true
    const provided = extractBearer(authorizationHeader)
    if (!provided) return false
    return constantTimeMatchesToken(provided)
  }

  const signSessionPayload = (payload: string): string =>
    crypto.createHmac("sha256", hmacSecret).update(payload, "utf8").digest("base64url")

  const constantTimeEqualStrings = (a: string, b: string): boolean => {
    const da = crypto.createHmac("sha256", tokenCompareKey).update(a, "utf8").digest()
    const db = crypto.createHmac("sha256", tokenCompareKey).update(b, "utf8").digest()
    return crypto.timingSafeEqual(da, db)
  }

  const pruneExpiredSessions = (nowMs: number): void => {
    for (const [sid, expMs] of activeSessions.entries()) {
      if (expMs <= nowMs) {
        activeSessions.delete(sid)
      }
    }
    while (activeSessions.size > MAX_ACTIVE_WEB_SESSIONS) {
      const oldestKey = activeSessions.keys().next().value
      if (oldestKey === undefined) break
      activeSessions.delete(oldestKey)
    }
  }

  const issueSessionCookieValue = (
    nowMs: number
  ): { readonly cookieValue: string; readonly expiresAtMs: number } => {
    pruneExpiredSessions(nowMs)
    const sessionId = crypto.randomBytes(24).toString("base64url")
    const expiresAtSec = Math.floor(nowMs / 1000) + maxAgeSeconds
    const expiresAtMs = expiresAtSec * 1000
    const payload = `${sessionId}.${expiresAtSec}`
    const sig = signSessionPayload(payload)
    activeSessions.set(sessionId, expiresAtMs)
    return {
      cookieValue: `${payload}.${sig}`,
      expiresAtMs
    }
  }

  const parseAndVerifyCookieToken = (
    rawValue: string | undefined,
    nowMs: number
  ): string | undefined => {
    if (!rawValue) return undefined
    const parts = rawValue.split(".")
    if (parts.length !== 3) return undefined
    const [sessionId, expSecStr, providedSig] = parts as [string, string, string]
    if (!sessionId || !/^\d+$/.test(expSecStr) || !providedSig) return undefined
    const expectedSig = signSessionPayload(`${sessionId}.${expSecStr}`)
    if (!constantTimeEqualStrings(providedSig, expectedSig)) return undefined
    const storedExpMs = activeSessions.get(sessionId)
    if (storedExpMs === undefined) return undefined
    if (storedExpMs <= nowMs) {
      activeSessions.delete(sessionId)
      return undefined
    }
    return sessionId
  }

  const verifySessionCookie = (cookieHeader: string | undefined, nowMs: number): boolean => {
    if (!enabled) return false
    const rawCookie = parseCookieValue(cookieHeader, PSIONIC_LOOPBACK_SESSION_COOKIE)
    return parseAndVerifyCookieToken(rawCookie, nowMs) !== undefined
  }

  const shouldUseSecureCookie = (
    forwardedProtoHeader: string | undefined,
    originHeader?: string | undefined
  ): boolean => {
    if (options?.secureCookie === true) return true
    if (hasNonLoopbackAllowHosts) return true
    if (originHeader?.trim().toLowerCase().startsWith("https://")) return true
    if (firstForwardedProto(forwardedProtoHeader) === "https") return true
    return false
  }

  const formatSetCookieHeader = (
    value: string,
    maxAge: number,
    forwardedProtoHeader: string | undefined,
    originHeader?: string | undefined
  ): string => {
    const attrs = [
      `${PSIONIC_LOOPBACK_SESSION_COOKIE}=${value}`,
      "HttpOnly",
      "SameSite=Strict",
      "Path=/",
      `Max-Age=${maxAge}`
    ]
    if (shouldUseSecureCookie(forwardedProtoHeader, originHeader)) {
      attrs.push("Secure")
    }
    return attrs.join("; ")
  }

  const handleWebRouteEffect: LoopbackWebServeController["handleWebRouteEffect"] = Effect.gen(
    function* () {
      if (!enabled) return null
      const req = yield* HttpServerRequest.HttpServerRequest
      const host = yield* SessionHost
      const pathname = new URL(req.url, LOOPBACK_HOST_URL).pathname

      if (
        pathname !== "/" &&
        pathname !== "/favicon.ico" &&
        pathname !== "/assets/setup.css" &&
        pathname !== "/assets/setup.js" &&
        pathname !== "/auth/session"
      ) {
        return null
      }

      const hostCheck = validateRequestHost(req.headers["host"], req.url)
      if (!hostCheck.ok) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "NonLoopbackForbiddenError", url: req.url, message: hostCheck.message },
          { status: 403, headers: { "cache-control": "no-store" } }
        )
      }

      if (pathname === "/favicon.ico") {
        return HttpServerResponse.empty({
          status: 204,
          headers: { "cache-control": "public, max-age=86400" }
        })
      }

      if (pathname === "/assets/setup.css" || pathname === "/assets/setup.js") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Method Not Allowed" },
            { status: 405, headers: { allow: "GET, HEAD" } }
          )
        }
        const isCss = pathname === "/assets/setup.css"
        const contentType = isCss
          ? "text/css; charset=utf-8"
          : "text/javascript; charset=utf-8"
        const assetHeaders: Record<string, string> = {
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer"
        }
        const body = isCss ? buildLoopbackSetupCssAsset() : buildLoopbackSetupJsAsset()
        return req.method === "HEAD"
          ? HttpServerResponse.empty({
              status: 200,
              headers: { ...assetHeaders, "content-type": contentType }
            })
          : HttpServerResponse.text(body, {
              status: 200,
              contentType,
              headers: assetHeaders
            })
      }

      const nowMs = yield* Clock.currentTimeMillis

      if (pathname === "/") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Method Not Allowed" },
            { status: 405, headers: { allow: "GET, HEAD" } }
          )
        }
        const nonce = crypto.randomBytes(16).toString("base64")
        const authed =
          verifyBearerToken(req.headers["authorization"]) ||
          verifySessionCookie(req.headers["cookie"], nowMs)
        const rendered = yield* renderLoopbackServeCoalesceEffect({
          nonce,
          method: req.method,
          url: req.url,
          headers: req.headers,
          serverId: host.serverId,
          version: host.version,
          authenticated: authed,
          externalScriptSrc: "/assets/setup.js"
        })
        const csp = [
          "default-src 'none'",
          `script-src 'nonce-${nonce}' 'self'`,
          `style-src 'nonce-${nonce}' 'self'`,
          "connect-src 'self'",
          "img-src 'self' data:",
          "font-src 'self'",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'none'"
        ].join("; ")
        const headers: Record<string, string> = {
          ...rendered.headers,
          "content-security-policy": csp,
          "cache-control": "no-store",
          "x-frame-options": "DENY",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer"
        }
        return req.method === "HEAD"
          ? HttpServerResponse.empty({
              status: rendered.status,
              headers: { ...headers, "content-type": rendered.contentType }
            })
          : HttpServerResponse.text(rendered.body, {
              status: rendered.status,
              contentType: rendered.contentType,
              headers
            })
      }

      // `/auth/session`
      const forwardedProto = req.headers["x-forwarded-proto"]

      if (req.method === "GET") {
        const authed =
          verifyBearerToken(req.headers["authorization"]) ||
          verifySessionCookie(req.headers["cookie"], nowMs)
        return HttpServerResponse.jsonUnsafe(
          authed
            ? { authenticated: true, serverId: host.serverId, version: host.version }
            : { authenticated: false },
          { status: authed ? 200 : 401, headers: { "cache-control": "no-store" } }
        )
      }

      if (req.method === "POST") {
        // Blind-tunnel & CSRF defense (`OT-20`): unconditionally require a matching Origin
        // header on `POST /auth/session` before issuing any session cookie.
        const originCheck = validateMutationOrigin(
          req.headers["origin"],
          hostCheck.authority,
          hostCheck.syntheticPortZero
        )
        if (!originCheck.ok) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "NonLoopbackForbiddenError", url: req.url, message: originCheck.message },
            { status: 403, headers: { "cache-control": "no-store" } }
          )
        }

        const rawBytesOpt = yield* req.arrayBuffer.pipe(
          Effect.map((ab) => new Uint8Array(ab)),
          Effect.option
        )
        if (rawBytesOpt._tag === "None") {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Unable to read /auth/session body" },
            { status: 400, headers: { "cache-control": "no-store" } }
          )
        }
        const parsedBody = yield* Effect.result(
          parseGuardedMcpJsonEffect<Readonly<Record<string, unknown>>>(rawBytesOpt.value)
        )
        if (
          parsedBody._tag === "Failure" ||
          typeof parsedBody.success !== "object" ||
          parsedBody.success === null ||
          Array.isArray(parsedBody.success)
        ) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Expected JSON object { token }" },
            { status: 400, headers: { "cache-control": "no-store" } }
          )
        }

        const candidateToken =
          typeof parsedBody.success["token"] === "string"
            ? parsedBody.success["token"].trim()
            : ""
        const validToken = !expectedToken ? true : constantTimeMatchesToken(candidateToken)
        if (!validToken) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "UnauthorizedServerError", message: "Invalid bootstrap token" },
            { status: 401, headers: { "cache-control": "no-store" } }
          )
        }

        const issued = issueSessionCookieValue(nowMs)
        return HttpServerResponse.jsonUnsafe(
          {
            ok: true,
            authenticated: true,
            serverId: host.serverId,
            version: host.version,
            maxAgeSeconds,
            expiresAt: new Date(issued.expiresAtMs).toISOString()
          },
          {
            status: 200,
            headers: {
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
              "set-cookie": formatSetCookieHeader(
                issued.cookieValue,
                maxAgeSeconds,
                forwardedProto,
                req.headers["origin"]
              )
            }
          }
        )
      }

      if (req.method === "DELETE") {
        const hasValidBearer =
          req.headers["authorization"] !== undefined &&
          verifyBearerToken(req.headers["authorization"])
        if (!hasValidBearer) {
          const originCheck = validateMutationOrigin(
            req.headers["origin"],
            hostCheck.authority,
            hostCheck.syntheticPortZero
          )
          if (!originCheck.ok) {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "NonLoopbackForbiddenError", url: req.url, message: originCheck.message },
              { status: 403, headers: { "cache-control": "no-store" } }
            )
          }
        }
        const rawCookie = parseCookieValue(req.headers["cookie"], PSIONIC_LOOPBACK_SESSION_COOKIE)
        const existingSessionId = parseAndVerifyCookieToken(rawCookie, nowMs)
        if (existingSessionId) {
          activeSessions.delete(existingSessionId)
        }
        return HttpServerResponse.jsonUnsafe(
          { ok: true, authenticated: false },
          {
            status: 200,
            headers: {
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
              "set-cookie": formatSetCookieHeader("", 0, forwardedProto, req.headers["origin"])
            }
          }
        )
      }

      return HttpServerResponse.jsonUnsafe(
        { _tag: "InvalidRequestError", message: "Method Not Allowed" },
        { status: 405, headers: { allow: "GET, POST, DELETE" } }
      )
    }
  )

  return {
    enabled,
    hasExplicitAllowHosts: explicitHosts.length > 0,
    hasNonLoopbackAllowHosts,
    validateRequestHost,
    validateMutationOrigin,
    verifyBearerToken,
    verifySessionCookie,
    handleWebRouteEffect
  }
}
