import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  QSplitSessionBinding,
  admitCloudAttestation,
  admitCloudSplitInferenceTarget,
  admitSplitEgress,
  admitSplitInferenceTarget,
  classifyInferenceBaseUrl,
  decideSplitFailover,
  decodeCloudTunnelInvite,
  defaultTrustTierForTargetClass,
  encodeCloudTunnelInvite,
  isPublicHttpsHostname,
  isTailscaleIpv4,
  isTailscaleIpv6,
  isTailscaleMagicDnsHostname,
  makeDefaultSplitSessionBinding,
  makeE2eeTunnelVirtualOrigin
} from "../src/agent-q-routing.ts"
import { DesktopHostPresence, DesktopHostRight } from "../src/desktop-host.ts"
import {
  parseInferSlashCommand,
  redactCloudTunnelInvitesInText,
  REDACTED_CLOUD_INVITE_PLACEHOLDER
} from "../src/composer.ts"

describe("Agent Q split inference & execution routing contracts (#14389)", () => {
  it("classifies loopback, Tailscale CGNAT/ULA/MagicDNS, and rejects SSRF targets fail-closed", () => {
    expect(classifyInferenceBaseUrl("http://127.0.0.1:8093")).toBe("loopback")
    expect(classifyInferenceBaseUrl("http://localhost:8093/v1")).toBe("loopback")
    expect(classifyInferenceBaseUrl("http://100.74.238.61:47110")).toBe("tailnet_direct")
    expect(classifyInferenceBaseUrl("http://100.64.0.1:47110")).toBe("tailnet_direct")
    expect(classifyInferenceBaseUrl("http://100.127.255.254:47110")).toBe("tailnet_direct")
    expect(classifyInferenceBaseUrl("http://[fd7a:115c:a1e0::8a2a:ee3e]:47110")).toBe("tailnet_direct")
    expect(classifyInferenceBaseUrl("https://coderos-4080.tail1234.ts.net")).toBe("tailnet_https")

    // Disallowed SSRF / credential / non-tailnet targets
    expect(classifyInferenceBaseUrl("")).toBe("deny")
    expect(classifyInferenceBaseUrl("not-a-url")).toBe("deny")
    expect(classifyInferenceBaseUrl("http://user:pass@100.74.238.61:47110")).toBe("deny")
    expect(classifyInferenceBaseUrl("http://169.254.169.254/latest/meta-data")).toBe("deny")
    expect(classifyInferenceBaseUrl("http://[fe80::1]:47110")).toBe("deny")
    expect(classifyInferenceBaseUrl("http://0.0.0.0:8093")).toBe("deny")
    expect(classifyInferenceBaseUrl("http://192.168.1.5:8093")).toBe("deny")
    expect(classifyInferenceBaseUrl("http://10.0.0.5:8093")).toBe("deny")
    expect(classifyInferenceBaseUrl("http://100.63.255.255:47110")).toBe("deny")
    expect(classifyInferenceBaseUrl("http://100.128.0.1:47110")).toBe("deny")
    expect(classifyInferenceBaseUrl("http://8.8.8.8:8093")).toBe("deny")
    expect(classifyInferenceBaseUrl("https://example.com")).toBe("deny")
    expect(classifyInferenceBaseUrl("https://ts.net")).toBe("deny")
    expect(classifyInferenceBaseUrl("http://coderos-4080.tail1234.ts.net")).toBe("deny")
    expect(classifyInferenceBaseUrl("file:///etc/passwd")).toBe("deny")

    expect(isTailscaleIpv4("100.74.238.61")).toBe(true)
    expect(isTailscaleIpv4("100.074.238.61")).toBe(false)
    expect(isTailscaleIpv6("fd7a:115c:a1e0::8a2a:ee3e")).toBe(true)
    expect(isTailscaleIpv6("fe80::1")).toBe(false)
    expect(isTailscaleMagicDnsHostname("coderos-4080.tailnet.ts.net")).toBe(true)
    expect(isTailscaleMagicDnsHostname("evil.ts.net.attacker.com")).toBe(false)
  })

  it("mirrors runtime/agent/q_split_routing.coax admission, egress, and failover rules", () => {
    expect(
      admitSplitInferenceTarget({
        targetClass: "loopback",
        hasVerifiedHostId: false,
        hasValidInferGrant: false,
        grantEpochCurrent: false,
        sameOwnerTailnetPeer: false
      })
    ).toBe("allow")

    expect(
      admitSplitInferenceTarget({
        targetClass: "tailnet_direct",
        hasVerifiedHostId: true,
        hasValidInferGrant: true,
        grantEpochCurrent: true,
        sameOwnerTailnetPeer: true
      })
    ).toBe("allow")

    for (const missing of ["hasVerifiedHostId", "hasValidInferGrant", "grantEpochCurrent", "sameOwnerTailnetPeer"] as const) {
      expect(
        admitSplitInferenceTarget({
          targetClass: "tailnet_direct",
          hasVerifiedHostId: missing !== "hasVerifiedHostId",
          hasValidInferGrant: missing !== "hasValidInferGrant",
          grantEpochCurrent: missing !== "grantEpochCurrent",
          sameOwnerTailnetPeer: missing !== "sameOwnerTailnetPeer"
        })
      ).toBe("deny")
    }

    expect(
      admitSplitEgress({
        trustTier: "owner_tailnet",
        sessionTainted: true,
        secretScrubEnabled: true,
        operatorRawOverride: false
      })
    ).toBe("allow_scrub")

    expect(
      admitSplitEgress({
        trustTier: "owner_tailnet",
        sessionTainted: true,
        secretScrubEnabled: false,
        operatorRawOverride: true
      })
    ).toBe("ask")

    expect(
      decideSplitFailover({
        policy: "fallback_local",
        localInstalled: true,
        tokensEmitted: 0,
        targetIsPaidCloud: true
      })
    ).toBe("error")

    expect(
      decideSplitFailover({
        policy: "fallback_local",
        localInstalled: true,
        tokensEmitted: 0,
        targetIsPaidCloud: false
      })
    ).toBe("use_local")

    expect(
      decideSplitFailover({
        policy: "fallback_local",
        localInstalled: true,
        tokensEmitted: 5,
        targetIsPaidCloud: false
      })
    ).toBe("prompt")
  })

  it("decodes QSplitSessionBinding and additive DesktopHostPresence tailnet/inference + infer right", () => {
    const binding = makeDefaultSplitSessionBinding("conv_1", "/Users/you/work/openagents", 1234)
    expect(Schema.decodeUnknownSync(QSplitSessionBinding)(binding)).toEqual(binding)

    const split = Schema.decodeUnknownSync(QSplitSessionBinding)({
      version: 1,
      conversationId: "conv_2",
      inference: {
        kind: "connected_host",
        hostId: "host_linux_4080",
        hostLabel: "coderos-4080",
        preferredTransport: "tailscale_direct",
        tailnetAddress: "100.74.238.61:47110",
        grantId: "g_infer",
        grantEpoch: 2
      },
      execution: {
        kind: "local",
        cwd: "/Users/you/work/openagents",
        sandbox: "host"
      },
      failoverPolicy: "ask",
      secretEgressPolicy: "scrub_secrets",
      updatedAtMs: 5678
    })
    expect(split.inference.kind).toBe("connected_host")
    expect(split.execution.kind).toBe("local")

    expect(Schema.decodeUnknownSync(DesktopHostRight)("infer")).toBe("infer")

    const presence = Schema.decodeUnknownSync(DesktopHostPresence)({
      id: "host_linux_4080",
      accountId: "acct_1",
      label: "coderos-4080",
      hostname: "coderos-4080",
      platform: "linux",
      arch: "x64",
      generation: 1,
      epoch: 1,
      workspaceRoots: ["/home/christopherdavid/openagents"],
      capabilities: ["term", "ws", "infer"],
      online: true,
      lastSeenMs: 1000,
      updatedAtMs: 1000,
      activeGrants: [
        {
          id: "g_1",
          accountId: "acct_1",
          hostId: "host_linux_4080",
          rights: ["infer"],
          workspaceRoots: [],
          epoch: 1,
          issuedAtMs: 900,
          expiresAtMs: 999999,
          revokedAtMs: null
        }
      ],
      tailnet: {
        ipv4: "100.74.238.61",
        rpcPort: 47109,
        inferPort: 47110
      },
      inference: {
        enabled: true,
        state: "ready",
        backend: "cuda",
        gpuName: "NVIDIA GeForce RTX 4080",
        vramTotalGb: 16,
        vramFreeGb: 2.6,
        activeModelId: "qwen4-35b-a3b",
        queueDepth: 0,
        models: [
          {
            id: "qwen4-35b-a3b",
            displayName: "Qwen4 35B-A3B",
            contextTokens: 262144,
            mtpReady: true,
            visionReady: false
          }
        ],
        updatedAtMs: 1000
      }
    })
    expect(presence.inference?.backend).toBe("cuda")
    expect(presence.tailnet?.inferPort).toBe(47110)
  })

  it("classifies & admits non-Tailscale cloud GPU targets and validates oat1_ invites (#14410 Wave C0)", () => {
    const sid = "0123456789abcdef0123456789abcdef"
    const hostPk = "a".repeat(64)
    const claimSecret = "b".repeat(64)
    const virtualOrigin = makeE2eeTunnelVirtualOrigin(sid)
    expect(virtualOrigin).toBe(`https://${sid}.oa-tunnel.invalid`)

    // Default classifyInferenceBaseUrl remains strictly fail-closed for non-Tailscale HTTPS & tunnels
    expect(classifyInferenceBaseUrl("https://pro6000.openagents.com")).toBe("deny")
    expect(classifyInferenceBaseUrl(virtualOrigin)).toBe("deny")

    // Explicit opt-in admits pinned public HTTPS & RFC-2606 virtual tunnel origins while rejecting SSRF
    expect(classifyInferenceBaseUrl("https://pro6000.openagents.com", { allowPinnedHttps: true })).toBe(
      "direct_https_pinned"
    )
    expect(classifyInferenceBaseUrl("https://169.254.169.254", { allowPinnedHttps: true })).toBe("deny")
    expect(classifyInferenceBaseUrl("https://10.0.0.5", { allowPinnedHttps: true })).toBe("deny")
    expect(classifyInferenceBaseUrl("https://metadata.google.internal", { allowPinnedHttps: true })).toBe("deny")
    expect(classifyInferenceBaseUrl("https://intranet.local", { allowPinnedHttps: true })).toBe("deny")
    expect(classifyInferenceBaseUrl("https://localhost", { allowPinnedHttps: true })).toBe("deny")
    expect(classifyInferenceBaseUrl("http://pro6000.openagents.com", { allowPinnedHttps: true })).toBe("deny")
    expect(classifyInferenceBaseUrl(virtualOrigin, { allowE2eeTunnel: true })).toBe("e2ee_tunnel")
    expect(classifyInferenceBaseUrl("https://bad-sid.oa-tunnel.invalid", { allowE2eeTunnel: true })).toBe("deny")

    expect(isPublicHttpsHostname("pro6000.openagents.com")).toBe(true)
    expect(isPublicHttpsHostname("127.0.0.1")).toBe(false)
    expect(isPublicHttpsHostname("169.254.169.254")).toBe(false)
    expect(isPublicHttpsHostname("gpu.internal")).toBe(false)
    expect(isPublicHttpsHostname("coderos.tail123.ts.net")).toBe(false)

    // Trust tier mapping forces cloud targets to external_cloud and denied targets to null
    expect(defaultTrustTierForTargetClass("loopback")).toBe("local_process")
    expect(defaultTrustTierForTargetClass("tailnet_direct")).toBe("owner_tailnet")
    expect(defaultTrustTierForTargetClass("e2ee_tunnel")).toBe("external_cloud")
    expect(defaultTrustTierForTargetClass("direct_https_pinned")).toBe("external_cloud")
    expect(defaultTrustTierForTargetClass("deny")).toBeNull()

    // Cloud admission mirrors runtime/agent/q_split_routing.coax::q_split_admit_cloud_inference_target
    expect(
      admitCloudSplitInferenceTarget({
        targetClass: "e2ee_tunnel",
        hasVerifiedHostId: true,
        hasValidInferGrant: true,
        grantEpochCurrent: true,
        sameOwnerTailnetPeer: false,
        hasPinnedTunnelClaim: true,
        hasPinnedTlsSpki: false,
        zdrVerified: true
      })
    ).toBe("allow")
    expect(
      admitCloudSplitInferenceTarget({
        targetClass: "e2ee_tunnel",
        hasVerifiedHostId: true,
        hasValidInferGrant: true,
        grantEpochCurrent: true,
        sameOwnerTailnetPeer: false,
        hasPinnedTunnelClaim: true,
        hasPinnedTlsSpki: false,
        zdrVerified: false
      })
    ).toBe("ask")
    expect(
      admitCloudSplitInferenceTarget({
        targetClass: "e2ee_tunnel",
        hasVerifiedHostId: true,
        hasValidInferGrant: true,
        grantEpochCurrent: true,
        sameOwnerTailnetPeer: true,
        hasPinnedTunnelClaim: false,
        hasPinnedTlsSpki: true,
        zdrVerified: true
      })
    ).toBe("deny")
    expect(
      admitCloudSplitInferenceTarget({
        targetClass: "direct_https_pinned",
        hasVerifiedHostId: true,
        hasValidInferGrant: true,
        grantEpochCurrent: true,
        sameOwnerTailnetPeer: false,
        hasPinnedTunnelClaim: false,
        hasPinnedTlsSpki: true,
        zdrVerified: true
      })
    ).toBe("allow")
    expect(
      admitCloudSplitInferenceTarget({
        targetClass: "direct_https_pinned",
        hasVerifiedHostId: true,
        hasValidInferGrant: true,
        grantEpochCurrent: true,
        sameOwnerTailnetPeer: true,
        hasPinnedTunnelClaim: true,
        hasPinnedTlsSpki: false,
        zdrVerified: true
      })
    ).toBe("deny")

    // oat1_ invite round-trip & strict rejection of malformed/SSRF invites
    const encoded = encodeCloudTunnelInvite({
      v: 1,
      r: "https://tunnel.openagents.com",
      s: sid,
      h: hostPk,
      k: claimSecret,
      exp: 1796600300000,
      label: "gcp-pro6000-spot",
      zdr: true
    })
    expect(encoded.startsWith("oat1_")).toBe(true)
    const decoded = decodeCloudTunnelInvite(encoded)
    expect(decoded.r).toBe("https://tunnel.openagents.com")
    expect(decoded.s).toBe(sid)
    expect(decoded.h).toBe(hostPk)
    expect(decoded.k).toBe(claimSecret)
    expect(decoded.zdr).toBe(true)
    expect(decoded.label).toBe("gcp-pro6000-spot")

    // Local loopback relay allowed for self-hosted testing, rejected when allowLoopbackRelay: false
    const localEncoded = encodeCloudTunnelInvite({
      v: 1,
      r: "http://127.0.0.1:8080",
      s: sid,
      h: hostPk,
      k: claimSecret,
      exp: 1796600300000
    })
    expect(decodeCloudTunnelInvite(localEncoded).r).toBe("http://127.0.0.1:8080")
    expect(() => decodeCloudTunnelInvite(localEncoded, { allowLoopbackRelay: false })).toThrow()

    // SSRF & malformed invites rejected
    expect(() =>
      encodeCloudTunnelInvite({
        v: 1,
        r: "http://169.254.169.254",
        s: sid,
        h: hostPk,
        k: claimSecret,
        exp: 1796600300000
      })
    ).toThrow()
    expect(() =>
      encodeCloudTunnelInvite({
        v: 1,
        r: "https://user:pass@tunnel.openagents.com",
        s: sid,
        h: hostPk,
        k: claimSecret,
        exp: 1796600300000
      })
    ).toThrow()
    expect(() => decodeCloudTunnelInvite("ot1_invalid_prefix")).toThrow()
    expect(() => decodeCloudTunnelInvite("oat1_not_json!!!")).toThrow()
  })

  it("parses /infer slash commands and strips raw oat1_ bearer invites before persisting logs/history (#14413 Wave C3)", () => {
    const fakeInvite = "oat1_eyJ2IjoxLCJyIjoiaHR0cHM6Ly90dW5uZWwub3BlbmFnZW50cy5jb20iLCJzIjoiMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWYifQ"
    const conn = parseInferSlashCommand(`/infer connect ${fakeInvite}`)
    expect(conn).not.toBeNull()
    expect(conn!.action).toBe("connect")
    if (conn!.action === "connect") {
      expect(conn!.invite).toBe(fakeInvite)
      expect(conn!.redactedCommand).toBe(`/infer connect ${REDACTED_CLOUD_INVITE_PLACEHOLDER}`)
      expect(conn!.redactedCommand).not.toContain("oat1_")
    }

    const shorthand = parseInferSlashCommand(`/infer ${fakeInvite}`)
    expect(shorthand?.action).toBe("connect")
    if (shorthand?.action === "connect") {
      expect(shorthand.invite).toBe(fakeInvite)
      expect(shorthand.redactedCommand).not.toContain("oat1_")
    }

    expect(parseInferSlashCommand("/infer disconnect")).toEqual({ action: "disconnect" })
    expect(parseInferSlashCommand("/infer local")).toEqual({ action: "set", target: "local" })
    expect(parseInferSlashCommand("/infer status")).toEqual({ action: "status" })
    expect(parseInferSlashCommand("/infer")).toEqual({ action: "status" })
    expect(parseInferSlashCommand("/infer help")).toEqual({ action: "help" })
    expect(parseInferSlashCommand("regular prompt")).toBeNull()

    const scrubbed = redactCloudTunnelInvitesInText(`Connecting with ${fakeInvite} now`)
    expect(scrubbed).toBe(`Connecting with ${REDACTED_CLOUD_INVITE_PLACEHOLDER} now`)
    expect(scrubbed).not.toContain("oat1_")
  })

  it("enforces fail-closed Confidential Computing attestation classification without silent downgrade (#14414 Wave C4)", () => {
    expect(
      admitCloudAttestation({
        attKind: "none",
        quotePresent: false,
        reportDataBoundToHostSid: false,
        hwSigVerified: false,
        zdrVerified: false
      })
    ).toBe("external_cloud")
    // Unexpected quote attached to attKind=none fails closed
    expect(
      admitCloudAttestation({
        attKind: "none",
        quotePresent: true,
        reportDataBoundToHostSid: true,
        hwSigVerified: true,
        zdrVerified: true
      })
    ).toBe("deny")
    // Hardware TEE kinds require all four proofs
    for (const kind of ["tdx", "sev_snp", "nvidia_cc"] as const) {
      expect(
        admitCloudAttestation({
          attKind: kind,
          quotePresent: true,
          reportDataBoundToHostSid: true,
          hwSigVerified: true,
          zdrVerified: true
        })
      ).toBe("confidential_cloud")
      expect(
        admitCloudAttestation({
          attKind: kind,
          quotePresent: true,
          reportDataBoundToHostSid: false,
          hwSigVerified: true,
          zdrVerified: true
        })
      ).toBe("deny")
      expect(
        admitCloudAttestation({
          attKind: kind,
          quotePresent: true,
          reportDataBoundToHostSid: true,
          hwSigVerified: false,
          zdrVerified: true
        })
      ).toBe("deny")
      expect(
        admitCloudAttestation({
          attKind: kind,
          quotePresent: true,
          reportDataBoundToHostSid: true,
          hwSigVerified: true,
          zdrVerified: false
        })
      ).toBe("deny")
    }
  })
})
