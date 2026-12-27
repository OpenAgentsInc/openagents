/**
 * OWUI-A9 Clean-Room Primitive: Double-Iframe Closed-CSP Interactive Artifacts
 *
 * Fixes Open WebUI Defects D7/D8/D9:
 * - Short-lived HMAC-signed view tokens with mandatory `exp` (`15m` default — never non-expiring!)
 * - Server-derived closed-mode Content-Security-Policy (never trusting caller-supplied `origin`)
 * - One-shot nonced `MessageChannel` binding in the sandbox bridge (blocks repeated `artifact:connect` hijack)
 * - Bounded persistent KV state (`<= 64 KiB`)
 */
import * as crypto from "node:crypto"

export const ARTIFACT_VIEW_TOKEN_TTL_MS = 900_000 as const
export const ARTIFACT_MAX_STATE_BYTES = 65_536 as const

export interface ArtifactViewTokenPayload {
  readonly artifactId: string
  readonly version: number
  readonly nonce: string
  readonly expMs: number
}

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url")
}

function fromBase64Url(input: string): Buffer {
  return Buffer.from(input, "base64url")
}

export function sha256Hex(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex")
}

export function mintArtifactViewToken(
  secret: string,
  params: {
    readonly artifactId: string
    readonly version: number
    readonly nowMs?: number | undefined
    readonly ttlMs?: number | undefined
  }
): { readonly token: string; readonly nonce: string; readonly expMs: number } {
  const now = params.nowMs ?? Date.now()
  const ttl = Math.max(5_000, Math.min(ARTIFACT_VIEW_TOKEN_TTL_MS, params.ttlMs ?? ARTIFACT_VIEW_TOKEN_TTL_MS))
  const nonce = crypto.randomBytes(16).toString("base64url")
  const expMs = now + ttl
  const payload: ArtifactViewTokenPayload = {
    artifactId: params.artifactId,
    version: params.version,
    nonce,
    expMs
  }
  const encoded = toBase64Url(JSON.stringify(payload))
  const sig = crypto.createHmac("sha256", secret).update(encoded, "utf8").digest("base64url")
  return {
    token: `${encoded}.${sig}`,
    nonce,
    expMs
  }
}

export function verifyArtifactViewToken(
  secret: string,
  token: string,
  nowMs = Date.now()
): ArtifactViewTokenPayload | null {
  const dot = token.indexOf(".")
  if (dot <= 0 || dot === token.length - 1) return null
  const encoded = token.slice(0, dot)
  const providedSig = token.slice(dot + 1)
  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(encoded, "utf8")
    .digest("base64url")
  const a = Buffer.from(providedSig, "utf8")
  const b = Buffer.from(expectedSig, "utf8")
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null

  try {
    const parsed = JSON.parse(fromBase64Url(encoded).toString("utf8")) as Partial<ArtifactViewTokenPayload>
    if (
      typeof parsed.artifactId !== "string" ||
      typeof parsed.version !== "number" ||
      typeof parsed.nonce !== "string" ||
      typeof parsed.expMs !== "number"
    ) {
      return null
    }
    if (nowMs > parsed.expMs) {
      return null
    }
    return parsed as ArtifactViewTokenPayload
  } catch {
    return null
  }
}

/**
 * Closed-mode CSP derived strictly on the server (never from client headers/query params).
 */
export function buildClosedArtifactCsp(): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join("; ")
}

/**
 * Builds the inner opaque-origin artifact HTML document with a one-shot nonced `MessageChannel`
 * bridge (`window.effuseArtifact.{get, set, state}`) so repeated connect attempts cannot hijack `port2`.
 */
export function renderSandboxedArtifactDocument(options: {
  readonly html: string
  readonly initialStateJson: string
  readonly nonce: string
}): string {
  const safeState = options.initialStateJson
    .replace(/&/g, "\\u0026")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
  const safeNonce = JSON.stringify(options.nonce)
  const bridgeScript = `<script>
(function() {
  "use strict";
  var bound = false;
  var bridgePort = null;
  var expectedNonce = ${safeNonce};
  var state = ${safeState || "{}"};
  var listeners = [];

  window.addEventListener("message", function(ev) {
    if (bound) return;
    if (!ev.data || ev.data.type !== "effuse-artifact:connect") return;
    if (ev.data.nonce !== expectedNonce) return;
    if (!ev.ports || !ev.ports[0]) return;
    bound = true;
    bridgePort = ev.ports[0];
    bridgePort.onmessage = function(portEv) {
      if (portEv.data && portEv.data.type === "state:sync" && typeof portEv.data.state === "object") {
        state = portEv.data.state || {};
        for (var i = 0; i < listeners.length; i++) {
          try { listeners[i](state); } catch (_) {}
        }
      }
    };
    bridgePort.postMessage({ type: "artifact:ready", nonce: expectedNonce });
  });

  window.effuseArtifact = Object.freeze({
    get: function(key) {
      return key === undefined ? Object.assign({}, state) : state[key];
    },
    set: function(key, value) {
      state[key] = value;
      if (bridgePort) {
        bridgePort.postMessage({ type: "state:set", key: String(key), value: value });
      }
      return state;
    },
    watch: function(fn) {
      if (typeof fn === "function") listeners.push(fn);
    }
  });
})();
</script>`

  if (/<head[^>]*>/i.test(options.html)) {
    return options.html.replace(/<head[^>]*>/i, (m) => `${m}\n${bridgeScript}`)
  }
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    html, body { margin: 0; padding: 16px; background: #000000; color: #f5f5f7; font-family: "Psionic Sans", sans-serif; }
  </style>
  ${bridgeScript}
</head>
<body>
${options.html}
</body>
</html>`
}
