import { describe, expect, it } from "vitest"
import {
  createQwen4WorkspaceContextTracker,
  resolvePsionicQwen4ChatCompletionsUrl,
  resolvePsionicQwen4Endpoint,
  resolvePsionicQwen4PrefixPrewarmUrl,
  resolvePsionicQwen4WorkspaceContextUrl
} from "../src/providers/qwen4WorkspaceContext.ts"

describe("Psionic Qwen4 split endpoint admission & remote workspace-context push (#14389)", () => {
  it("defaults to strict loopback while admitting verified Tailscale targets when allowRemote is true", () => {
    const local = resolvePsionicQwen4Endpoint("http://127.0.0.1:8093")
    expect(local.targetClass).toBe("loopback")
    expect(local.isRemote).toBe(false)
    expect(local.chatCompletionsUrl).toBe("http://127.0.0.1:8093/v1/chat/completions")
    expect(local.cancelUrl).toBe("http://127.0.0.1:8093/v1/cancel")

    // Remote Tailscale blocked unless allowRemote is explicitly opted in
    expect(() => resolvePsionicQwen4ChatCompletionsUrl("http://100.74.238.61:47110")).toThrow(
      /only allows loopback hosts/i
    )

    const tailDirect = resolvePsionicQwen4Endpoint("http://100.74.238.61:47110", {
      allowRemote: true
    })
    expect(tailDirect.targetClass).toBe("tailnet_direct")
    expect(tailDirect.isRemote).toBe(true)
    expect(tailDirect.chatCompletionsUrl).toBe("http://100.74.238.61:47110/v1/chat/completions")
    expect(tailDirect.prefixPrewarmUrl).toBe("http://100.74.238.61:47110/v1/prefix-prewarm")
    expect(tailDirect.workspaceContextUrl).toBe("http://100.74.238.61:47110/v1/workspace-context")
    expect(tailDirect.cancelUrl).toBe("http://100.74.238.61:47110/v1/infer/cancel")
    expect(tailDirect.propsUrl).toBe("http://100.74.238.61:47110/v1/infer/props")

    const tailHttps = resolvePsionicQwen4Endpoint("https://coderos-4080.tail123.ts.net", {
      allowRemote: true
    })
    expect(tailHttps.targetClass).toBe("tailnet_https")
    expect(tailHttps.chatCompletionsUrl).toBe("https://coderos-4080.tail123.ts.net/v1/chat/completions")

    expect(
      resolvePsionicQwen4PrefixPrewarmUrl("http://100.74.238.61:47110", { allowRemote: true })
    ).toBe("http://100.74.238.61:47110/v1/prefix-prewarm")
    expect(
      resolvePsionicQwen4WorkspaceContextUrl("http://100.74.238.61:47110", { allowRemote: true })
    ).toBe("http://100.74.238.61:47110/v1/workspace-context")
  })

  it("refuses SSRF/non-tailnet/credentialed endpoints even when allowRemote is true", () => {
    for (const bad of [
      "http://169.254.169.254/latest/meta-data",
      "http://0.0.0.0:8093",
      "http://192.168.1.25:47110",
      "http://10.0.0.2:47110",
      "http://user:secret@100.74.238.61:47110",
      "http://8.8.8.8:47110",
      "https://evil.example.com",
      "http://[fe80::1]:47110"
    ]) {
      expect(() => resolvePsionicQwen4Endpoint(bad, { allowRemote: true })).toThrow(
        /refused disallowed endpoint/i
      )
    }
  })

  it("forwards scrubbed snippets with auth headers to remote Tailscale /v1/workspace-context", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = []
    const tracker = createQwen4WorkspaceContextTracker({
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: String(url),
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          body: String(init?.body ?? "")
        })
        return new Response(JSON.stringify({ ok: true, ingested_files: 1 }), { status: 200 })
      }) as typeof fetch
    })

    tracker.recordToolCompletion("sess_1", {
      tool: "read",
      input: { path: "src/app.ts" },
      result: { content: "const token = 'sk-secret-1234567890abcdef'" }
    })

    tracker.schedulePush("http://100.74.238.61:47110", "sess_1", {
      allowRemote: true,
      extraHeaders: { "x-oa-session-key": "deadbeef" },
      scrubText: (s) => s.replace(/sk-[a-z0-9-]+/gi, "[REDACTED_SECRET_1]")
    })

    await new Promise((r) => setTimeout(r, 20))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe("http://100.74.238.61:47110/v1/workspace-context")
    expect(calls[0]!.headers["x-oa-session-key"]).toBe("deadbeef")
    expect(calls[0]!.body).toContain("[REDACTED_SECRET_1]")
    expect(calls[0]!.body).not.toContain("sk-secret-1234567890abcdef")

    tracker.clearSession("sess_1")
    tracker.schedulePush("http://100.74.238.61:47110", "sess_1", { allowRemote: true })
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toHaveLength(1)
  })

  it("supports pinned public HTTPS & E2EE tunnel origins and gives remote workspace-context pushes 2s default timeout (#14410)", async () => {
    const sid = "0123456789abcdef0123456789abcdef"
    const tunnelOrigin = `https://${sid}.oa-tunnel.invalid`

    // Refused unless explicitly opted in alongside allowRemote
    expect(() => resolvePsionicQwen4Endpoint("https://pro6000.openagents.com", { allowRemote: true })).toThrow()
    expect(() => resolvePsionicQwen4Endpoint(tunnelOrigin, { allowRemote: true })).toThrow()

    const pinned = resolvePsionicQwen4Endpoint("https://pro6000.openagents.com", {
      allowRemote: true,
      allowPinnedHttps: true
    })
    expect(pinned.targetClass).toBe("direct_https_pinned")
    expect(pinned.isRemote).toBe(true)
    expect(pinned.cancelUrl).toBe("https://pro6000.openagents.com/v1/infer/cancel")
    expect(pinned.propsUrl).toBe("https://pro6000.openagents.com/v1/infer/props")

    const tunnel = resolvePsionicQwen4Endpoint(tunnelOrigin, {
      allowRemote: true,
      allowE2eeTunnel: true
    })
    expect(tunnel.targetClass).toBe("e2ee_tunnel")
    expect(tunnel.isRemote).toBe(true)
    expect(tunnel.chatCompletionsUrl).toBe(`${tunnelOrigin}/v1/chat/completions`)
    expect(tunnel.cancelUrl).toBe(`${tunnelOrigin}/v1/infer/cancel`)
    expect(tunnel.propsUrl).toBe(`${tunnelOrigin}/v1/infer/props`)

    // Remote push survives >500ms latency (previous 400ms hardcoded timeout would abort it)
    const { forwardPsionicQwen4WorkspaceContext } = await import("../src/providers/qwen4WorkspaceContext.ts")
    const res = await forwardPsionicQwen4WorkspaceContext(
      tunnelOrigin,
      [{ path: "src/main.ts", action: "read", content: "export const ok = true" }],
      {
        allowRemote: true,
        allowE2eeTunnel: true,
        fetchImpl: (async (_url, init) => {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, 520)
            init?.signal?.addEventListener("abort", () => {
              clearTimeout(t)
              reject(new Error("aborted"))
            })
          })
          return new Response(JSON.stringify({ ok: true, ingested_files: 1 }), { status: 200 })
        }) as typeof fetch
      }
    )
    expect(res.sent).toBe(true)
    expect(res.ingestedFiles).toBe(1)
  })
})
