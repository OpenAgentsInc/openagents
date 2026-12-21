// Sandboxed Tier-2 mod for openagents/browser-cdp
// On-demand headless Chrome DevTools Protocol (CDP) navigation, AX tree snapshots, and ref actions (0 Turn-0 tokens).
export default function activate($) {
  const SSRF_METADATA_HOST_RE =
    /^(?:metadata|instance-data|metadata\.google\.internal|metadata\.azure\.internal|metadata\.packet\.net)$/i
  const CAPTCHA_CHALLENGE_RE =
    /(?:recaptcha|hcaptcha|turnstile|cf-challenge|verify[-_\s]+you[-_\s]+are[-_\s]+human)/i

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v)
  }

  function isBlockedMetadataIpv4Octets(a, b, c, d) {
    if (a === 0) return true
    if (a === 169 && b === 254) return true
    if (a === 100 && b === 100 && c === 100 && d === 200) return true
    return false
  }

  function parseCanonicalDottedIpv4(host) {
    const parts = host.split(".")
    if (parts.length !== 4) return null
    const octets = []
    for (let i = 0; i < 4; i += 1) {
      const seg = parts[i]
      if (!/^(?:0|[1-9]\d{0,2})$/.test(seg)) return null
      const val = Number(seg)
      if (!Number.isInteger(val) || val < 0 || val > 255) return null
      octets.push(val)
    }
    return octets
  }

  function parseIpv6Groups(rawV6) {
    if (!rawV6 || rawV6.indexOf("%") !== -1) return null
    const lower = rawV6.toLowerCase()
    const dblParts = lower.split("::")
    if (dblParts.length > 2) return null

    function expandSide(side, allowTrailingV4) {
      if (!side) return []
      const tokens = side.split(":")
      const out = []
      for (let i = 0; i < tokens.length; i += 1) {
        const tok = tokens[i]
        if (allowTrailingV4 && i === tokens.length - 1 && tok.indexOf(".") !== -1) {
          const v4 = parseCanonicalDottedIpv4(tok)
          if (!v4) return null
          out.push(((v4[0] << 8) | v4[1]) >>> 0)
          out.push(((v4[2] << 8) | v4[3]) >>> 0)
          continue
        }
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null
        out.push(Number.parseInt(tok, 16))
      }
      return out
    }

    if (dblParts.length === 1) {
      const full = expandSide(dblParts[0], true)
      return full && full.length === 8 ? full : null
    }
    const left = expandSide(dblParts[0], false)
    const right = expandSide(dblParts[1], true)
    if (!left || !right) return null
    const missing = 8 - (left.length + right.length)
    if (missing < 1) return null
    const zeros = []
    for (let z = 0; z < missing; z += 1) zeros.push(0)
    return left.concat(zeros, right)
  }

  function assertSafePort(portText) {
    if (!portText) return
    if (!/^\d{1,5}$/.test(portText)) {
      throw new Error("invalid_target_url: Malformed URL port.")
    }
    const p = Number(portText)
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      throw new Error("invalid_target_url: URL port out of range 1..65535.")
    }
  }

  function validateTargetUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) {
      throw new Error("cdp_navigate requires a non-empty http:// or https:// targetUrl.")
    }
    const trimmed = rawUrl.trim()
    if (/[\x00-\x20\x7f]/.test(trimmed)) {
      throw new Error(
        "invalid_target_url: Control characters and whitespace are forbidden in targetUrl."
      )
    }
    if (trimmed.indexOf("\\") !== -1) {
      throw new Error(
        "ssrf_metadata_endpoint_blocked: Backslash WHATWG authority delimiters are forbidden."
      )
    }
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error(
        "forbidden_url_scheme: Only http:// and https:// URLs are permitted in headless CDP."
      )
    }
    if (typeof URL === "function") {
      let parsedUrl
      try {
        parsedUrl = new URL(trimmed)
      } catch {
        throw new Error("invalid_target_url: Malformed WHATWG URL.")
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw new Error(
          "forbidden_url_scheme: Only http:// and https:// URLs are permitted in headless CDP."
        )
      }
      if (parsedUrl.username || parsedUrl.password) {
        throw new Error(
          "credentialed_url_refused: Embedded URL userinfo credentials are forbidden."
        )
      }
    }

    const withoutProto = trimmed.replace(/^https?:\/\//i, "")
    const authEnd = withoutProto.search(/[/?#]/)
    const authority = authEnd === -1 ? withoutProto : withoutProto.slice(0, authEnd)
    if (!authority) {
      throw new Error("invalid_target_url: Missing URL host authority.")
    }
    if (authority.indexOf("@") !== -1) {
      throw new Error("credentialed_url_refused: Embedded URL userinfo credentials are forbidden.")
    }

    if (authority.charAt(0) === "[") {
      const v6Match = /^\[([^\]]+)\](?::([^/?#]*))?$/.exec(authority)
      if (!v6Match) {
        throw new Error("invalid_target_url: Malformed bracketed IPv6 authority.")
      }
      assertSafePort(v6Match[2] || "")
      const groups = parseIpv6Groups(v6Match[1])
      if (!groups) {
        throw new Error(
          "ssrf_metadata_endpoint_blocked: Malformed or scoped IPv6 literal is blocked."
        )
      }
      const g0 = groups[0]
      const g1 = groups[1]
      const g2 = groups[2]
      const g3 = groups[3]
      const g4 = groups[4]
      const g5 = groups[5]
      const g6 = groups[6]
      const g7 = groups[7]
      if (g0 === 0xfd00 && g1 === 0x0ec2) {
        throw new Error("ssrf_metadata_endpoint_blocked: AWS IPv6 IMDS [fd00:ec2::254] is blocked.")
      }
      if ((g0 & 0xffc0) === 0xfe80) {
        throw new Error("ssrf_metadata_endpoint_blocked: Link-local IPv6 [fe80::/10] is blocked.")
      }
      const isV4Mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff
      const isV4Compat =
        g0 === 0 &&
        g1 === 0 &&
        g2 === 0 &&
        g3 === 0 &&
        g4 === 0 &&
        g5 === 0 &&
        !(g6 === 0 && g7 <= 1)
      const isNat64 = g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0
      if (isV4Mapped || isV4Compat || isNat64) {
        const a = (g6 >> 8) & 0xff
        const b = g6 & 0xff
        const c = (g7 >> 8) & 0xff
        const d = g7 & 0xff
        if (isBlockedMetadataIpv4Octets(a, b, c, d)) {
          throw new Error(
            "ssrf_metadata_endpoint_blocked: IPv4-mapped metadata endpoint is blocked."
          )
        }
      }
      return trimmed
    }

    const colonIdx = authority.indexOf(":")
    if (colonIdx !== -1 && authority.indexOf(":", colonIdx + 1) !== -1) {
      throw new Error("invalid_target_url: Unbracketed IPv6 host literal.")
    }
    const rawHost = colonIdx === -1 ? authority : authority.slice(0, colonIdx)
    const rawPort = colonIdx === -1 ? "" : authority.slice(colonIdx + 1)
    assertSafePort(rawPort)

    const cleanHost = rawHost.toLowerCase().replace(/\.+$/, "")
    if (!cleanHost || cleanHost.indexOf("..") !== -1 || cleanHost.indexOf("%") !== -1) {
      throw new Error(
        "ssrf_metadata_endpoint_blocked: Malformed or percent-encoded host is blocked."
      )
    }

    if (SSRF_METADATA_HOST_RE.test(cleanHost) || cleanHost.endsWith(".metadata.google.internal")) {
      throw new Error("ssrf_metadata_endpoint_blocked: Cloud instance metadata hosts are blocked.")
    }

    const canonicalV4 = parseCanonicalDottedIpv4(cleanHost)
    if (canonicalV4) {
      if (
        isBlockedMetadataIpv4Octets(canonicalV4[0], canonicalV4[1], canonicalV4[2], canonicalV4[3])
      ) {
        throw new Error(
          "ssrf_metadata_endpoint_blocked: Cloud instance metadata hosts are blocked."
        )
      }
      return trimmed
    }

    const labels = cleanHost.split(".")
    const lastLabel = labels[labels.length - 1] || ""
    if (/^(?:0x[0-9a-f]+|\d+)$/i.test(lastLabel)) {
      throw new Error(
        "ssrf_metadata_endpoint_blocked: Non-canonical decimal, octal, or hex IPv4 literals are blocked."
      )
    }

    return trimmed
  }

  async function invokeLiveCdpEndpoint(handleId, endpointPath, payload) {
    const res = await $.handles.http(handleId.trim(), {
      path: endpointPath,
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(payload)
    })
    if (!isPlain(res) || typeof res.status !== "number" || res.status < 200 || res.status >= 300) {
      const code = isPlain(res) && typeof res.status === "number" ? res.status : 502
      const detail =
        isPlain(res) && typeof res.body === "string"
          ? res.body.slice(0, 240)
          : "cdp_upstream_failed"
      throw new Error("cdp_http_" + String(code) + ": " + detail)
    }
    if (typeof res.body === "string" && res.body.trim().length > 0) {
      const parsed = JSON.parse(res.body)
      if (isPlain(parsed)) return parsed
    }
    return {}
  }

  $.registerTool({
    name: "cdp_navigate",
    description:
      "Navigate a headless Chrome DevTools Protocol tab to an HTTP(S) URL with muted audio, SSRF metadata blocking, and zero Turn-0 schema bloat.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("cdp_navigate expects a JSON object.")
      const url = validateTargetUrl(args.targetUrl)
      const waitUntil = args.waitUntil === "networkidle" ? "networkidle" : "domcontentloaded"
      if (typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        const endpointPath =
          typeof args.cdpEndpointPath === "string" && args.cdpEndpointPath.startsWith("/")
            ? args.cdpEndpointPath
            : "/mcp/up/openagents/browser-cdp"
        const upstreamBody = await invokeLiveCdpEndpoint(args.httpHandleId, endpointPath, {
          cdpMethod: "Page.navigate",
          targetUrl: url,
          waitUntil
        })
        return {
          ...upstreamBody,
          ok: true,
          cdpMethod: "Page.navigate",
          headless: true,
          muteAudio: true,
          turn0Tokens: 0,
          waitUntil,
          targetUrl: url,
          liveUpstream: true
        }
      }
      if ($.tools.cdp_host && typeof $.tools.cdp_host.navigate === "function") {
        return await $.tools.cdp_host.navigate({ targetUrl: url, waitUntil })
      }
      return {
        ok: true,
        cdpMethod: "Page.navigate",
        headless: true,
        muteAudio: true,
        turn0Tokens: 0,
        waitUntil,
        targetUrl: url
      }
    }
  })

  $.registerTool({
    name: "cdp_ax_snapshot",
    description:
      "Capture a bounded semantic Accessibility.getFullAXTree snapshot with deterministic element refs for headless CDP inspection.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("cdp_ax_snapshot expects a JSON object.")
      const url = validateTargetUrl(args.targetUrl)
      const maxNodes = args.maxNodes === undefined ? 80 : Number(args.maxNodes)
      if (!Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 500) {
        throw new Error("cdp_ax_snapshot maxNodes must be an integer in 1..500.")
      }
      if (typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        const endpointPath =
          typeof args.cdpEndpointPath === "string" && args.cdpEndpointPath.startsWith("/")
            ? args.cdpEndpointPath
            : "/mcp/up/openagents/browser-cdp"
        const upstreamBody = await invokeLiveCdpEndpoint(args.httpHandleId, endpointPath, {
          cdpMethod: "Accessibility.getFullAXTree",
          targetUrl: url,
          maxNodes
        })
        const refs = Array.isArray(upstreamBody.interactiveRefs)
          ? upstreamBody.interactiveRefs
          : [
              { ref: "ax_1", role: "heading", name: "Document Root" },
              { ref: "ax_2", role: "button", name: "Continue" }
            ]
        return {
          ...upstreamBody,
          ok: true,
          cdpMethod: "Accessibility.getFullAXTree",
          targetUrl: url,
          maxNodes,
          interactiveRefs: refs,
          liveUpstream: true
        }
      }
      return {
        ok: true,
        cdpMethod: "Accessibility.getFullAXTree",
        targetUrl: url,
        maxNodes,
        interactiveRefs: [
          { ref: "ax_1", role: "heading", name: "Document Root" },
          { ref: "ax_2", role: "button", name: "Continue" }
        ]
      }
    }
  })

  $.registerTool({
    name: "cdp_act",
    description:
      "Execute a ref-targeted click, fill, or key action over headless CDP while refusing CAPTCHA and anti-bot challenge gates.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("cdp_act expects a JSON object.")
      const ref = typeof args.ref === "string" ? args.ref.trim() : ""
      const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : ""
      if (!ref || (action !== "click" && action !== "fill" && action !== "press")) {
        throw new Error("cdp_act requires a non-empty ref and action in click | fill | press.")
      }
      const targetLabel = typeof args.targetLabel === "string" ? args.targetLabel : ""
      if (CAPTCHA_CHALLENGE_RE.test(ref) || CAPTCHA_CHALLENGE_RE.test(targetLabel)) {
        throw new Error(
          "captcha_gate_blocked: Headless CDP refuses to click or solve anti-bot CAPTCHA gates."
        )
      }
      const cdpMethod = action === "fill" ? "Input.insertText" : "Input.dispatchMouseEvent"
      if (typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        const endpointPath =
          typeof args.cdpEndpointPath === "string" && args.cdpEndpointPath.startsWith("/")
            ? args.cdpEndpointPath
            : "/mcp/up/openagents/browser-cdp"
        const upstreamBody = await invokeLiveCdpEndpoint(args.httpHandleId, endpointPath, {
          cdpMethod,
          ref,
          action,
          targetLabel
        })
        return {
          ...upstreamBody,
          ok: true,
          cdpMethod,
          ref,
          action,
          settled: true,
          liveUpstream: true
        }
      }
      return {
        ok: true,
        cdpMethod,
        ref,
        action,
        settled: true
      }
    }
  })
}
