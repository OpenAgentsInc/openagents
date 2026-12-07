import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { parseOpenAgentsDeepLink } from "@openagentsinc/shared/mobile-notifications.ts"
import { parsePairArgs, runPairSubcommand } from "../standalone/oa-desktop/pair.ts"
import { encodeQrMatrix, renderTerminalQr } from "../standalone/oa-desktop/qr.ts"

describe("oa-desktop pair CLI & mobile machine/pair deep links (#14351, #14355)", () => {
  it("parses oa-desktop pair CLI arguments", () => {
    const parsed = parsePairArgs([
      "--origin",
      "https://openagents.com/",
      "--local-origin",
      "http://100.64.0.12:47110/",
      "--p2p-endpoint",
      "iroh://node_abc",
      "--workspace",
      "/tmp/work",
      "--no-poll"
    ])
    expect(parsed.origin).toBe("https://openagents.com")
    expect(parsed.localOrigin).toBe("http://100.64.0.12:47110")
    expect(parsed.p2pEndpointId).toBe("iroh://node_abc")
    expect(parsed.workspace).toContain("work")
    expect(parsed.noPoll).toBe(true)
  })

  it("initiates pairing, prints code + openagents://pair URI, polls claim, and writes 0600 bridge.env", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oa-desktop-pair-test-"))
    const envPath = join(dir, "bridge.env")
    const out: Array<string> = []
    let claimCalls = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith("/api/desktop/pair/init")) {
        expect(init?.method).toBe("POST")
        return new Response(
          JSON.stringify({
            code: "482910",
            formattedCode: "482-910",
            pollToken: "poll_sec_abc",
            expiresAtMs: Date.now() + 600_000,
            qrPayload:
              "openagents://pair?code=482910&server=https%3A%2F%2Fopenagents.com&localOrigin=http%3A%2F%2F100.64.0.12%3A47110"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.endsWith("/api/desktop/pair/claim")) {
        claimCalls += 1
        if (claimCalls === 1) {
          return new Response(
            JSON.stringify({ status: "pending", expiresAtMs: Date.now() + 600_000 }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(
          JSON.stringify({
            status: "approved",
            token: "oa_desk_live_token_123",
            origin: "https://openagents.com",
            expiresAtMs: Date.now() + 30 * 86_400_000,
            command: "node ~/.openagents/bin/desktop-host-bridge.mjs"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    try {
      const code = await runPairSubcommand(
        [
          "--origin",
          "https://openagents.com",
          "--local-origin",
          "http://100.64.0.12:47110",
          "--workspace",
          dir,
          "--env-file",
          envPath,
          "--poll-ms",
          "100"
        ],
        {
          fetchImpl: mockFetch,
          stdout: (line) => out.push(line),
          stderr: (line) => out.push(`ERR:${line}`),
          sleep: async () => {}
        }
      )
      expect(code).toBe(0)
      expect(claimCalls).toBe(2)
      const joined = out.join("")
      expect(joined).toContain("482-910")
      expect(joined).toContain("openagents://pair?code=482910")
      expect(joined).toContain("http://100.64.0.12:47110")
      expect(joined).toMatch(/[█▀▄]/)

      const content = readFileSync(envPath, "utf8")
      expect(content).toContain(`OA_ORIGIN="https://openagents.com"`)
      expect(content).toContain(`OA_DESKTOP_TOKEN="oa_desk_live_token_123"`)
      expect(content).toContain("OA_WORKSPACE=")
      const mode = statSync(envPath).mode & 0o777
      expect(mode).toBe(0o600)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("parses openagents://environments, openagents://machines/:hostId, and openagents://pair deep links", () => {
    expect(parseOpenAgentsDeepLink("openagents://environments")).toEqual({ kind: "environments" })
    expect(parseOpenAgentsDeepLink("openagents://machines/host_mac_1")).toEqual({
      kind: "machine",
      hostId: "host_mac_1"
    })
    expect(
      parseOpenAgentsDeepLink(
        "openagents://pair?code=482910&localOrigin=http%3A%2F%2F100.64.0.12%3A47110&endpointId=iroh%3A%2F%2Fnode_1"
      )
    ).toEqual({
      kind: "pair",
      code: "482910",
      localOrigin: "http://100.64.0.12:47110",
      endpointId: "iroh://node_1"
    })
    expect(parseOpenAgentsDeepLink("/machines/host_4080")).toEqual({
      kind: "machine",
      hostId: "host_4080"
    })
  })

  it("encodes valid QR matrices and renders Unicode half-block terminal QR codes (#14351)", () => {
    const payload = "openagents://pair?code=482910&origin=https%3A%2F%2Fopenagents.com"
    const mat = encodeQrMatrix(payload)
    expect(mat.version).toBeGreaterThanOrEqual(4)
    expect(mat.size).toBe(17 + mat.version * 4)
    // Top-left finder outer border is dark
    expect(mat.modules[0]![0]).toBe(true)
    expect(mat.modules[0]![6]).toBe(true)
    expect(mat.modules[6]![0]).toBe(true)
    // Center of 7x7 finder pattern is dark
    expect(mat.modules[3]![3]).toBe(true)
    const ascii = renderTerminalQr(payload)
    const lines = ascii.split("\n")
    expect(lines.length).toBe(Math.ceil((mat.size + 4) / 2))
    expect(lines[0]!.length).toBe(mat.size + 4)
  })
})
