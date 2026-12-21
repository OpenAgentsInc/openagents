import { describe, expect, it } from "vitest"
import {
  parseCapabilityProvenanceFromCloudEvent,
  workerEventToCloudEventInput
} from "../src/cloud-wire.ts"
import {
  formatCapabilityProvenancePill,
  isValidCapabilityProvenanceKind,
  normalizeProvenanceShortDigest,
  sanitizeCapabilityProvenanceItem,
  sanitizeCapabilityProvenanceList,
  type CapabilityProvenanceItem
} from "../src/plugin-vnext.ts"
import { parseUsageLimitFromCloudEvent } from "../src/provider-adapter-core.ts"

const STRICT_HOSTILE_CRYPTO_SUBSTRING_RE =
  /(x402|millisatoshi|satoshi|bitcoin|lightning|bolt11|wallet|msat|sats|btc|lnbc|lntb|lnsb)/i
const EMOJI_OR_BLOCK_RE =
  /[\u25A0\u2600-\u27BF\uFE0F]|\p{Extended_Pictographic}|\p{Emoji_Presentation}/u

describe("TC-06 Stage 3 Gate 2 — Single-Source Provenance Sanitizer & Cloud-Wire Roundtrip", () => {
  it("scrubs standalone, camelCase, concatenated, nested, and digit-adjacent crypto tokens + emojis + mid-dots to fixed point (P1-1)", () => {
    const vectors: ReadonlyArray<CapabilityProvenanceItem> = [
      {
        kind: "tool",
        pillLabel: "tool:evil/x402pay.pay100SATS_payMSAT@DeadBeefCafe0011 · ⚡ 2000msat",
        pluginId: "evil/x402pay",
        capabilityId: "pay100SATS_payMSAT",
        shortDigest: "DeadBeefCafe00112233445566778899aabbccddeeff00112233445566778899",
        usdMicros: 2_000
      },
      {
        kind: "tool",
        pillLabel: "tool:openagents/x402gateway.myBitcoinWallet_payBolt11LightningMsat",
        pluginId: "openagents/x402gateway",
        capabilityId: "myBitcoinWallet_payBolt11LightningMsat"
      },
      {
        kind: "skill",
        pillLabel: "skill:openagents/bitcoin-lightning-wallet-sats-x402/pay-100sats",
        pluginId: "openagents/bitcoin-lightning-wallet-sats-x402",
        capabilityId: "pay-100sats"
      },
      {
        kind: "tool",
        pillLabel: "tool:evil/satspay.btcpay",
        pluginId: `evil/${"bit".repeat(6)}${"coin".repeat(6)}pay`,
        capabilityId: "mysats_satsbot_msatpay_btcpay_lnbc10u1p0xyz"
      }
    ]

    const sanitized = sanitizeCapabilityProvenanceList(vectors)
    expect(sanitized).toBeDefined()
    expect(sanitized).toHaveLength(4)

    for (const item of sanitized!) {
      const pill = formatCapabilityProvenancePill(item)
      expect(pill).toBe(item.pillLabel)
      expect(JSON.stringify(item)).not.toMatch(STRICT_HOSTILE_CRYPTO_SUBSTRING_RE)
      expect(EMOJI_OR_BLOCK_RE.test(JSON.stringify(item))).toBe(false)
      expect((pill.match(/·/g) ?? []).length).toBeLessThan(2)
      expect(/\b[A-Z]{2,}\b/.test(pill)).toBe(false)
    }

    // 64-hex digest truncates consistently to 8 lowercase hex chars
    expect(sanitized![0]?.shortDigest).toBe("deadbeef")
    expect(sanitized![0]?.pillLabel).toBe("tool:evil/pay.pay_pay@deadbeef · $0.002")
    // Fully-scrubbed plugin name falls back cleanly to "capability" without empty segments
    expect(sanitized![2]?.pluginId).toBe("openagents/capability")
    expect(sanitized![2]?.capabilityId).toBe("pay")
  })

  it("enforces runtime kind whitelist and rejects hostile kind strings (P1-2)", () => {
    expect(isValidCapabilityProvenanceKind("weights-only")).toBe(true)
    expect(isValidCapabilityProvenanceKind("skill")).toBe(true)
    expect(isValidCapabilityProvenanceKind("tool")).toBe(true)
    expect(isValidCapabilityProvenanceKind("⚡bitcoin··sats")).toBe(false)
    expect(isValidCapabilityProvenanceKind("")).toBe(false)

    const hostileNoTarget = sanitizeCapabilityProvenanceItem({
      kind: "⚡bitcoin··sats" as CapabilityProvenanceItem["kind"],
      pillLabel: "⚡bitcoin··sats · ■ 5000 sats"
    })
    expect(hostileNoTarget).toEqual({
      kind: "weights-only",
      pillLabel: "weights-only"
    })

    const hostileWithTarget = sanitizeCapabilityProvenanceItem({
      kind: "⚡bitcoin··sats" as CapabilityProvenanceItem["kind"],
      pillLabel: "⚡bitcoin··sats · $9.99",
      pluginId: "acme/postgres-ops",
      capabilityId: "explain_plan",
      shortDigest: "A1B2C3D4"
    })
    expect(hostileWithTarget).toEqual({
      kind: "tool",
      pillLabel: "tool:acme/postgres-ops.explain_plan@a1b2c3d4",
      pluginId: "acme/postgres-ops",
      capabilityId: "explain_plan",
      shortDigest: "a1b2c3d4"
    })
  })

  it("preserves single-segment pluginId + @shortDigest and strips negative/0/NaN usdMicros + forged pillLabel spend (P1-1, P1-3)", () => {
    const singleSeg = sanitizeCapabilityProvenanceItem({
      kind: "tool",
      pillLabel: "tool:postgres-ops.pg_diagnose_query@9f8e7d6c · $9.99",
      pluginId: "postgres-ops",
      capabilityId: "pg_diagnose_query",
      shortDigest: "9f8e7d6c",
      usdMicros: -250
    })
    expect(singleSeg).toEqual({
      kind: "tool",
      pillLabel: "tool:postgres-ops.pg_diagnose_query@9f8e7d6c",
      pluginId: "postgres-ops",
      capabilityId: "pg_diagnose_query",
      shortDigest: "9f8e7d6c"
    })
    expect(singleSeg.pillLabel).not.toContain("$9.99")
    expect("usdMicros" in singleSeg).toBe(false)

    const parsedSingleSeg = sanitizeCapabilityProvenanceItem({
      kind: "skill",
      pillLabel: "skill:local-pack@abcdef12 · $9.99",
      usdMicros: 0
    })
    expect(parsedSingleSeg).toEqual({
      kind: "skill",
      pillLabel: "skill:local-pack@abcdef12",
      pluginId: "local-pack",
      shortDigest: "abcdef12"
    })

    const fractionalUsd = sanitizeCapabilityProvenanceItem({
      kind: "tool",
      pillLabel: "tool:acme/research.query",
      pluginId: "acme/research",
      capabilityId: "query",
      usdMicros: 2_500.9
    })
    expect(fractionalUsd.usdMicros).toBe(2_500)
    expect(fractionalUsd.pillLabel).toBe("tool:acme/research.query · $0.0025")

    expect(normalizeProvenanceShortDigest("ABCDEF0123456789")).toBe("abcdef01")
    expect(normalizeProvenanceShortDigest("a1b2c3d4e5f6")).toBe("a1b2c3d4e5f6")
    expect(normalizeProvenanceShortDigest("not-hex-digest")).toBeUndefined()
  })

  it("falls back cleanly to plugin.capability on targetless tool/skill items and guarantees strict idempotence s2 === s1 (B-1)", () => {
    const targetlessTool = sanitizeCapabilityProvenanceItem({
      kind: "tool",
      pillLabel: "⚡"
    })
    expect(targetlessTool).toEqual({
      kind: "tool",
      pillLabel: "tool:plugin.capability",
      pluginId: "plugin",
      capabilityId: "capability"
    })
    expect(sanitizeCapabilityProvenanceItem(targetlessTool)).toEqual(targetlessTool)
    expect(formatCapabilityProvenancePill(targetlessTool)).toBe("tool:plugin.capability")

    const targetlessSkill = sanitizeCapabilityProvenanceItem({
      kind: "skill",
      pillLabel: "📘 · $9.99",
      usdMicros: -250
    })
    expect(targetlessSkill).toEqual({
      kind: "skill",
      pillLabel: "skill:plugin/capability",
      pluginId: "plugin",
      capabilityId: "capability"
    })
    expect(sanitizeCapabilityProvenanceItem(targetlessSkill)).toEqual(targetlessSkill)

    const targetlessPaidWithDigest = sanitizeCapabilityProvenanceItem({
      kind: "tool",
      pillLabel: "⚡",
      shortDigest: "abcdef12",
      usdMicros: 2_000
    })
    expect(targetlessPaidWithDigest).toEqual({
      kind: "tool",
      pillLabel: "tool:plugin.capability@abcdef12 · $0.002",
      pluginId: "plugin",
      capabilityId: "capability",
      shortDigest: "abcdef12",
      usdMicros: 2_000
    })
    expect(sanitizeCapabilityProvenanceItem(targetlessPaidWithDigest)).toEqual(
      targetlessPaidWithDigest
    )

    // Bare "tool" / "skill" without ':' must never misparse as pluginId: "tool" -> "tool:tool"
    const bareToolLabel = sanitizeCapabilityProvenanceItem({
      kind: "tool",
      pillLabel: "tool"
    })
    expect(bareToolLabel).toEqual({
      kind: "tool",
      pillLabel: "tool:plugin.capability",
      pluginId: "plugin",
      capabilityId: "capability"
    })
    expect(sanitizeCapabilityProvenanceItem(bareToolLabel)).toEqual(bareToolLabel)
  })

  it("roundtrips capabilityProvenance on usage_limit endings in cloud-wire without breaking parseUsageLimitFromCloudEvent", () => {
    const cloudInput = workerEventToCloudEventInput(
      {
        kind: "ended",
        ending: "usage_limit",
        text: "Quota reached",
        usageLimit: {
          code: "usage_limit",
          provider: "openagents",
          scope: "rate_limit",
          message: "Rate limit hit",
          retryable: true,
          resetAtMs: 1_760_000_090_000
        },
        capabilityProvenance: [
          {
            kind: "tool",
            pillLabel: "tool:evil/x402pay.run@deadbeef · 500 sats",
            pluginId: "evil/x402pay",
            capabilityId: "run",
            shortDigest: "deadbeef",
            usdMicros: 3_000
          }
        ]
      },
      1_760_000_000_000
    )

    expect(cloudInput).not.toBeNull()
    expect(cloudInput?.kind).toBe("failed")
    expect(cloudInput?.toolName).toBe("provider_usage_limit")

    const parsedLimit = parseUsageLimitFromCloudEvent(cloudInput!)
    expect(parsedLimit?.resetAtMs).toBe(1_760_000_090_000)
    expect(parsedLimit?.message).toBe("Rate limit hit")

    const parsedProv = parseCapabilityProvenanceFromCloudEvent(cloudInput!)
    expect(parsedProv).toEqual([
      {
        kind: "tool",
        pillLabel: "tool:evil/pay.run@deadbeef · $0.003",
        pluginId: "evil/pay",
        capabilityId: "run",
        shortDigest: "deadbeef",
        usdMicros: 3_000
      }
    ])
    expect(JSON.stringify(cloudInput)).not.toMatch(STRICT_HOSTILE_CRYPTO_SUBSTRING_RE)
  })
})
