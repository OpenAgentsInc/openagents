import { describe, expect, it } from "vitest"
import {
  buildPairingQrPayload,
  DesktopPairingStore,
  formatPairingCode,
  normalizePairingCode,
  PAIRING_TTL_MS
} from "../server/DesktopPairingStore.ts"

describe("DesktopPairingStore (#14351 dual-track pairing)", () => {
  it("normalizes and formats 6-digit codes and builds dual-track QR payloads", () => {
    expect(normalizePairingCode("123-456")).toBe("123456")
    expect(formatPairingCode("123456")).toBe("123-456")
    const qr = buildPairingQrPayload({
      code: "123456",
      origin: "https://openagents.com",
      localOrigin: "http://100.64.0.12:47110",
      p2pEndpointId: "ed25519_abc123"
    })
    expect(qr).toContain("openagents://pair?")
    expect(qr).toContain("code=123456")
    expect(qr).toContain("localOrigin=http%3A%2F%2F100.64.0.12%3A47110")
    expect(qr).toContain("endpointId=ed25519_abc123")
  })

  it("completes init -> pending claim -> approve -> single-use claim lifecycle", () => {
    const store = new DesktopPairingStore()
    const now = 1_700_000_000_000
    const init = store.initPairing(
      {
        hostname: "Christophers-MacBook-Pro",
        platform: "darwin",
        arch: "arm64",
        workspaceRoots: ["/Users/chris/work/openagents"],
        localOrigin: "http://100.64.0.12:47110/"
      },
      { origin: "https://openagents.com", nowMs: now }
    )
    expect(init.code).toMatch(/^\d{6}$/)
    expect(init.formattedCode).toMatch(/^\d{3}-\d{3}$/)
    expect(init.pollToken).toHaveLength(64)
    expect(init.qrPayload).toContain(`code=${init.code}`)
    expect(init.expiresAtMs).toBe(now + PAIRING_TTL_MS)

    const pending = store.claimPairing(init.pollToken, now + 1_000)
    expect(pending.status).toBe("pending")

    const approved = store.approvePairing(
      init.formattedCode,
      {
        accountId: "acct_1",
        token: "tok_secret_14d",
        origin: "https://openagents.com",
        expiresAtMs: now + 86_400_000,
        command: "node bridge.mjs --token tok_secret_14d"
      },
      now + 2_000
    )
    expect(approved.ok).toBe(true)
    if (approved.ok) {
      expect(approved.hostname).toBe("Christophers-MacBook-Pro")
    }

    // Duplicate approval is rejected
    const dup = store.approvePairing(
      init.code,
      {
        accountId: "acct_2",
        token: "tok_other",
        origin: "https://openagents.com",
        expiresAtMs: now + 86_400_000,
        command: ""
      },
      now + 3_000
    )
    expect(dup.ok).toBe(false)
    if (!dup.ok) expect(dup.status).toBe(409)

    // First claim succeeds and consumes session
    const claimed = store.claimPairing(init.pollToken, now + 4_000)
    expect(claimed.status).toBe("approved")
    if (claimed.status === "approved") {
      expect(claimed.token).toBe("tok_secret_14d")
      expect(claimed.origin).toBe("https://openagents.com")
    }

    // Second claim is rejected (single-use)
    const secondClaim = store.claimPairing(init.pollToken, now + 5_000)
    expect(secondClaim.status).toBe("not_found")
  })

  it("rejects malformed or expired pairing codes", () => {
    const store = new DesktopPairingStore()
    const now = 1_700_000_000_000
    const bad = store.approvePairing(
      "12",
      {
        accountId: "acct_1",
        token: "tok",
        origin: "https://openagents.com",
        expiresAtMs: now + 10_000,
        command: ""
      },
      now
    )
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.status).toBe(400)

    const init = store.initPairing({ hostname: "Mac" }, { origin: "https://openagents.com", nowMs: now })
    const expired = store.approvePairing(
      init.code,
      {
        accountId: "acct_1",
        token: "tok",
        origin: "https://openagents.com",
        expiresAtMs: now + 10_000,
        command: ""
      },
      now + PAIRING_TTL_MS + 1
    )
    expect(expired.ok).toBe(false)
  })
})
