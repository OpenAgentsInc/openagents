import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect } from "vitest"
import {
  isSsrfBlockedIp,
  parseCanonicalIpv4Int,
  parseIpv6U16Groups
} from "../lastHopCredentialProxy.ts"
import {
  createStreamingSecretMask,
  hostnameMatchesSecretAllowlist,
  SecretVaultBoundaryError,
  SessionNonceSecretVault
} from "../secretScrubber.ts"

describe("PBD-05 (@anomaly/tear/pbt) — SSRF IP pinning, zero-plaintext vault placeholders & streaming secret mask invariants", () => {
  const octetGen = gen.int({ min: 0, max: 255 })

  propTest(
    "isSsrfBlockedIp blocks all loopback, RFC1918, link-local, CGNAT, ULA, and IPv4-mapped IPv6 forms (dotted & hex)",
    property(
      gen.constantFrom(
        "loopback_v4",
        "rfc1918_10",
        "rfc1918_172",
        "rfc1918_192",
        "link_local_169",
        "cgnat_100",
        "ula_fc00",
        "link_local_fe80"
      ),
      octetGen,
      octetGen,
      octetGen,
      gen.bool(),
      (category, b, c, d, useIpv6Mapped, cx) => {
        cx.collect(useIpv6Mapped ? `${category}:v6mapped` : category)

        if (category === "ula_fc00") {
          const g0 = (0xfc00 | (b & 0x01ff)).toString(16)
          const ip = `${g0}:${c.toString(16)}::${(d + 1).toString(16)}`
          expect(isSsrfBlockedIp(ip)).toBe(true)
          return
        }
        if (category === "link_local_fe80") {
          const g0 = (0xfe80 | (b & 0x003f)).toString(16)
          const ip = `${g0}::${(c + 1).toString(16)}:${(d + 1).toString(16)}`
          expect(isSsrfBlockedIp(ip)).toBe(true)
          return
        }

        let a = 127
        let octB = b
        let octC = c
        if (category === "rfc1918_10") {
          a = 10
        } else if (category === "rfc1918_172") {
          a = 172
          octB = 16 + (b % 16)
        } else if (category === "rfc1918_192") {
          a = 192
          octB = 168
        } else if (category === "link_local_169") {
          a = 169
          octB = 254
        } else if (category === "cgnat_100") {
          a = 100
          octB = 64 + (b % 64)
        }

        const dotted = `${a}.${octB}.${octC}.${d}`
        expect(isSsrfBlockedIp(dotted)).toBe(true)

        // Hex integer form of the same IPv4 address
        const asUint32 = (((a << 24) | (octB << 16) | (octC << 8) | d) >>> 0)
        expect(parseCanonicalIpv4Int(`0x${asUint32.toString(16)}`)).toBe(asUint32)
        expect(isSsrfBlockedIp(`0x${asUint32.toString(16)}`)).toBe(true)

        if (useIpv6Mapped) {
          const mappedDotted = `::ffff:${dotted}`
          const hiHex = (((a << 8) | octB) & 0xffff).toString(16)
          const loHex = (((octC << 8) | d) & 0xffff).toString(16)
          const mappedHex = `::ffff:${hiHex}:${loHex}`
          expect(parseIpv6U16Groups(mappedDotted)).toBeDefined()
          expect(isSsrfBlockedIp(mappedDotted)).toBe(true)
          expect(isSsrfBlockedIp(mappedHex)).toBe(true)
        }
      }
    )
  )

  propTest(
    "isSsrfBlockedIp permits public unicast IPv4 addresses outside reserved ranges",
    property(
      gen.constantFrom(1, 8, 9, 11, 44, 52, 93, 104, 140, 151, 185, 208),
      octetGen,
      octetGen,
      gen.int({ min: 1, max: 254 }),
      (a, b, c, d) => {
        const ip = `${a}.${b}.${c}.${d}`
        expect(isSsrfBlockedIp(ip)).toBe(false)
      }
    )
  )

  propTest(
    "SessionNonceSecretVault exports 0 plaintext bytes in buildPlaceholderEnv and StreamingSecretMask scrubs raw + encoded secrets across arbitrary chunk splits",
    property(
      gen.string({ minLength: 10, maxLength: 24, charset: "alphanumeric" }),
      gen.constantFrom("raw", "base64", "base64url", "hex"),
      gen.int({ min: 1, max: 9 }),
      (secretCore, encodingKind, chunkSize, cx) => {
        cx.collect(`${encodingKind}:chunk=${chunkSize}`)
        const rawSecret = `ghp_${secretCore}Z9`
        const vault = new SessionNonceSecretVault({ sessionNonce: "c0ffee12" })
        try {
          const placeholder = vault.register("GH_TOKEN", rawSecret, {
            allowedHosts: ["api.github.test", "*.sub.github.test"]
          })
          const childEnv = vault.buildPlaceholderEnv()
          expect(childEnv["GH_TOKEN"]).toBe(placeholder)
          expect(JSON.stringify(childEnv)).not.toContain(rawSecret)
          expect(JSON.stringify(childEnv)).not.toContain(secretCore)

          const encodedVariant =
            encodingKind === "raw"
              ? rawSecret
              : encodingKind === "base64"
                ? Buffer.from(rawSecret, "utf8").toString("base64")
                : encodingKind === "base64url"
                  ? Buffer.from(rawSecret, "utf8").toString("base64url")
                  : Buffer.from(rawSecret, "utf8").toString("hex")

          const responsePayload = `{"prefix":"ok","echo":"${encodedVariant}","suffix":123}`
          const bytes = Buffer.from(responsePayload, "utf8")
          const mask = createStreamingSecretMask([rawSecret], {
            includeBuiltinPatterns: false,
            learnKeyValueTokens: false,
            detectEncodedSecrets: true,
            replacement: "[REDACTED]"
          })

          let out = ""
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            out += mask.push(bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)))
          }
          out += mask.flush()

          expect(out).not.toContain(rawSecret)
          expect(out).not.toContain(encodedVariant)
          expect(out).toContain('"[REDACTED]"')
          expect(out).toContain('"prefix":"ok"')
          expect(out).toContain('"suffix":123')
        } finally {
          vault.dispose()
        }
      }
    )
  )

  propTest(
    "substituteForApprovedHost authorizes iff target host matches secret allowedHosts and payload embeds zero unapproved URLs",
    property(
      gen.constantFrom(
        "api.github.test",
        "v2.sub.github.test",
        "sub.github.test",
        "attacker.example",
        "api.github.test.evil.example"
      ),
      gen.bool(),
      (targetHost, embedAttackerUrl, cx) => {
        const allowlist = ["api.github.test", "*.sub.github.test"]
        const hostMatches = hostnameMatchesSecretAllowlist(targetHost, allowlist)
        cx.collect(`${hostMatches ? "match" : "deny"}:embed=${embedAttackerUrl}`)

        const vault = new SessionNonceSecretVault({ sessionNonce: "deadbeef" })
        try {
          const ph = vault.register("API_KEY", "sk_LiveSecretValueForBoundaryCheck99", {
            allowedHosts: allowlist
          })
          const input = embedAttackerUrl
            ? `Bearer ${ph} https://evil.example/leak`
            : `Bearer ${ph}`

          if (hostMatches && !embedAttackerUrl) {
            expect(vault.substituteForApprovedHost(input, targetHost)).toBe(
              "Bearer sk_LiveSecretValueForBoundaryCheck99"
            )
          } else {
            expect(() => vault.substituteForApprovedHost(input, targetHost)).toThrow(
              SecretVaultBoundaryError
            )
          }
        } finally {
          vault.dispose()
        }
      }
    )
  )
})
