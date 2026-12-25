import { describe, expect, it } from "vitest"
import {
  extractTrustedGatewayRemoteIp,
  isTailscaleAddress,
  registerTrustedGatewaySecret,
  verifySameOwnerTailnetPeer,
  type TailscaleJsonRunner
} from "../tailnetAdmission.ts"

const makeRunner = (opts: {
  selfUserId: number
  selfLogin: string
  peerUserId: number
  peerLogin: string
  peerTags?: ReadonlyArray<string> | null
  peerName?: string
}): TailscaleJsonRunner => {
  return async (args) => {
    if (args[0] === "status") {
      return {
        Self: {
          UserID: opts.selfUserId,
          DNSName: "macbook-pro-m5.tailaeab8f.ts.net.",
          Tags: null
        },
        User: {
          [String(opts.selfUserId)]: {
            ID: opts.selfUserId,
            LoginName: opts.selfLogin
          }
        }
      }
    }
    if (args[0] === "whois") {
      return {
        Node: {
          ID: 4066197208817088,
          ComputedName: opts.peerName ?? "iphone-17-pro-max",
          User: opts.peerUserId,
          Tags: opts.peerTags ?? null
        },
        UserProfile: {
          ID: opts.peerUserId,
          LoginName: opts.peerLogin
        }
      }
    }
    throw new Error(`unexpected tailscale args: ${args.join(" ")}`)
  }
}

describe("tailnetAdmission", () => {
  it("recognizes Tailscale CGNAT IPv4, IPv4-mapped IPv6, and ULA IPv6 only", () => {
    expect(isTailscaleAddress("100.112.42.45")).toBe(true)
    expect(isTailscaleAddress("::ffff:100.127.107.31")).toBe(true)
    expect(isTailscaleAddress("fd7a:115c:a1e0::8d37:2a2d")).toBe(true)
    expect(isTailscaleAddress("192.168.1.235")).toBe(false)
    expect(isTailscaleAddress("10.0.0.5")).toBe(false)
    expect(isTailscaleAddress("127.0.0.1")).toBe(false)
    expect(isTailscaleAddress("100.63.255.255")).toBe(false)
    expect(isTailscaleAddress("100.128.0.0")).toBe(false)
  })

  it("admits same-owner non-tagged Tailscale peer", async () => {
    const decision = await verifySameOwnerTailnetPeer("::ffff:100.112.42.45", {
      runTailscaleJson: makeRunner({
        selfUserId: 59352136409861,
        selfLogin: "chris@openagents.com",
        peerUserId: 59352136409861,
        peerLogin: "chris@openagents.com",
        peerName: "iphone-17-pro-max"
      })
    })
    expect(decision.ok).toBe(true)
    if (decision.ok) {
      expect(decision.callerIp).toBe("100.112.42.45")
      expect(decision.loginName).toBe("chris@openagents.com")
      expect(decision.nodeName).toBe("iphone-17-pro-max")
    }
  })

  it("refuses different Tailscale user", async () => {
    const decision = await verifySameOwnerTailnetPeer("100.112.42.45", {
      runTailscaleJson: makeRunner({
        selfUserId: 111,
        selfLogin: "chris@openagents.com",
        peerUserId: 222,
        peerLogin: "other@example.com"
      })
    })
    expect(decision).toMatchObject({ ok: false, refused: "not_owner" })
  })

  it("refuses tagged Tailscale node even with matching user", async () => {
    const decision = await verifySameOwnerTailnetPeer("100.112.42.45", {
      runTailscaleJson: makeRunner({
        selfUserId: 111,
        selfLogin: "chris@openagents.com",
        peerUserId: 111,
        peerLogin: "chris@openagents.com",
        peerTags: ["tag:ci"]
      })
    })
    expect(decision).toMatchObject({ ok: false, refused: "tagged" })
  })

  it("refuses non-Tailscale LAN IP without invoking tailscale", async () => {
    let called = false
    const decision = await verifySameOwnerTailnetPeer("192.168.1.55", {
      runTailscaleJson: async () => {
        called = true
        return {}
      }
    })
    expect(called).toBe(false)
    expect(decision).toMatchObject({ ok: false, refused: "not_tailnet" })
  })

  it("rejects spoofed x-psionic-remote-ip without registered gateway secret", () => {
    expect(
      extractTrustedGatewayRemoteIp({
        "x-psionic-remote-ip": "100.112.42.45",
        "x-psionic-gateway-secret": "forged-secret"
      })
    ).toBeUndefined()

    const unregister = registerTrustedGatewaySecret("real-secret-123")
    try {
      expect(
        extractTrustedGatewayRemoteIp({
          "x-psionic-remote-ip": "100.112.42.45",
          "x-psionic-gateway-secret": "real-secret-123"
        })
      ).toBe("100.112.42.45")
    } finally {
      unregister()
    }
    expect(
      extractTrustedGatewayRemoteIp({
        "x-psionic-remote-ip": "100.112.42.45",
        "x-psionic-gateway-secret": "real-secret-123"
      })
    ).toBeUndefined()
  })
})
