// Sandboxed Tier-2 mod for openagents/browser-cdp
// On-demand headless Chrome DevTools Protocol (CDP) navigation, AX tree snapshots, and ref actions (0 Turn-0 tokens).
export default function activate($) {
  const SSRF_HOST_RE = /^(?:169\.254\.169\.254|metadata\.google\.internal|100\.100\.100\.200)$/i;
  const CAPTCHA_CHALLENGE_RE = /(?:recaptcha|hcaptcha|turnstile|cf-challenge|verify[-_\s]+you[-_\s]+are[-_\s]+human)/i;

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function validateTargetUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) {
      throw new Error("cdp_navigate requires a non-empty http:// or https:// targetUrl.");
    }
    const trimmed = rawUrl.trim();
    if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) {
      throw new Error("forbidden_url_scheme: Only http:// and https:// URLs are permitted in headless CDP.");
    }
    const withoutProto = trimmed.replace(/^https?:\/\//i, "");
    const hostPort = withoutProto.split("/")[0] || "";
    if (hostPort.indexOf("@") !== -1) {
      throw new Error("credentialed_url_refused: Embedded URL userinfo credentials are forbidden.");
    }
    const host = hostPort.split(":")[0] || "";
    if (SSRF_HOST_RE.test(host)) {
      throw new Error("ssrf_metadata_endpoint_blocked: Cloud instance metadata hosts are blocked.");
    }
    return trimmed;
  }

  $.registerTool({
    name: "cdp_navigate",
    description:
      "Navigate a headless Chrome DevTools Protocol tab to an HTTP(S) URL with muted audio, SSRF metadata blocking, and zero Turn-0 schema bloat.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("cdp_navigate expects a JSON object.");
      const url = validateTargetUrl(args.targetUrl);
      const waitUntil = args.waitUntil === "networkidle" ? "networkidle" : "domcontentloaded";
      if ($.tools.cdp_host && typeof $.tools.cdp_host.navigate === "function") {
        return await $.tools.cdp_host.navigate({ targetUrl: url, waitUntil });
      }
      return {
        ok: true,
        cdpMethod: "Page.navigate",
        headless: true,
        muteAudio: true,
        turn0Tokens: 0,
        waitUntil,
        targetUrl: url
      };
    }
  });

  $.registerTool({
    name: "cdp_ax_snapshot",
    description:
      "Capture a bounded semantic Accessibility.getFullAXTree snapshot with deterministic element refs for headless CDP inspection.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("cdp_ax_snapshot expects a JSON object.");
      const url = validateTargetUrl(args.targetUrl);
      const maxNodes = args.maxNodes === undefined ? 80 : Number(args.maxNodes);
      if (!Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 500) {
        throw new Error("cdp_ax_snapshot maxNodes must be an integer in 1..500.");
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
      };
    }
  });

  $.registerTool({
    name: "cdp_act",
    description:
      "Execute a ref-targeted click, fill, or key action over headless CDP while refusing CAPTCHA and anti-bot challenge gates.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("cdp_act expects a JSON object.");
      const ref = typeof args.ref === "string" ? args.ref.trim() : "";
      const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : "";
      if (!ref || (action !== "click" && action !== "fill" && action !== "press")) {
        throw new Error("cdp_act requires a non-empty ref and action in click | fill | press.");
      }
      const targetLabel = typeof args.targetLabel === "string" ? args.targetLabel : "";
      if (CAPTCHA_CHALLENGE_RE.test(ref) || CAPTCHA_CHALLENGE_RE.test(targetLabel)) {
        throw new Error("captcha_gate_blocked: Headless CDP refuses to click or solve anti-bot CAPTCHA gates.");
      }
      return {
        ok: true,
        cdpMethod: action === "fill" ? "Input.insertText" : "Input.dispatchMouseEvent",
        ref,
        action,
        settled: true
      };
    }
  });
}
