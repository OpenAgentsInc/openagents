import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import {
  P2P_ALPN,
  P2P_MAX_PERMIT_TTL_MS,
  P2P_MAX_TRANSFER_BYTES,
  P2pBlobStreamManifestSchema,
  P2pEndpointAddrSchema,
  P2pTransferPermitSchema,
  admitSandboxTransferPermit,
  canonicalTransferPermitMessage,
  evaluateAfterHandshakeHook,
  evaluateBeforeConnectHook,
  evaluateIncomingFilter,
  formatCustomAddr,
  isValidEndpointIdHex,
  parseCustomAddr,
  selectBestP2pPath,
  shouldTriggerHolepunch
} from "../src/p2p-endpoint.ts"

describe("p2p-endpoint (#14440 Wave P0 parity)", () => {
  it("validates EndpointId hex and CustomAddr codecs", () => {
    expect(isValidEndpointIdHex("0123456789abcdef".repeat(4))).toBe(true)
    expect(isValidEndpointIdHex("0".repeat(64))).toBe(false)
    expect(isValidEndpointIdHex("xyz")).toBe(false)

    const parsed = parseCustomAddr("424c45_010203040506")
    expect(parsed).toEqual({ transportId: 0x424c45n, dataHex: "010203040506" })
    expect(formatCustomAddr(0x424c45n, "010203040506")).toBe("424c45_010203040506")
    expect(parseCustomAddr("missingsep")).toBeNull()
    expect(parseCustomAddr("20_abc")).toBeNull()
  })

  it("enforces BiasedRttPathSelector Primary > Backup, IPv6 3ms bias, and 5ms stickiness", () => {
    // Primary immediately beats Backup even with worse RTT
    expect(
      selectBestP2pPath(
        [
          { active: true, kind: "relay", rttUs: 10_000 },
          { active: true, kind: "ipv4", rttUs: 40_000 }
        ],
        0
      )
    ).toBe(1)

    // Same-tier hysteresis: 4.999ms stays sticky; 5.000ms switches
    expect(
      selectBestP2pPath(
        [
          { active: true, kind: "ipv4", rttUs: 20_000 },
          { active: true, kind: "ipv4", rttUs: 15_001 }
        ],
        0
      )
    ).toBe(0)
    expect(
      selectBestP2pPath(
        [
          { active: true, kind: "ipv4", rttUs: 20_000 },
          { active: true, kind: "ipv4", rttUs: 15_000 }
        ],
        0
      )
    ).toBe(1)

    // IPv6 3ms advantage: IPv4 @ 20ms vs IPv6 @ 18ms -> biased 15ms (5ms gain) -> switches
    expect(
      selectBestP2pPath(
        [
          { active: true, kind: "ipv4", rttUs: 20_000 },
          { active: true, kind: "ipv6", rttUs: 18_000 }
        ],
        0
      )
    ).toBe(1)

    // Holepunch cadence
    expect(
      shouldTriggerHolepunch({
        hasSelectedPrimary: true,
        selectedRttUs: 9_500,
        candidatesChanged: true,
        hasLastAttempt: false,
        nowMs: 1000,
        lastAttemptMs: 0
      })
    ).toBe(false)
    expect(
      shouldTriggerHolepunch({
        hasSelectedPrimary: false,
        selectedRttUs: 25_000,
        candidatesChanged: false,
        hasLastAttempt: true,
        nowMs: 5999,
        lastAttemptMs: 1000
      })
    ).toBe(false)
    expect(
      shouldTriggerHolepunch({
        hasSelectedPrimary: false,
        selectedRttUs: 25_000,
        candidatesChanged: false,
        hasLastAttempt: true,
        nowMs: 6000,
        lastAttemptMs: 1000
      })
    ).toBe(true)
  })

  it("enforces bilateral EndpointHooks and pre-handshake IncomingFilter", () => {
    expect(
      evaluateBeforeConnectHook({
        alpn: P2P_ALPN.BLOB,
        hasValidRemoteId: true,
        hasAnyTransportAddr: true,
        requirePeerAllowlist: true,
        peerInAllowlist: true,
        peerBlocklisted: false
      })
    ).toBe("accept")
    expect(
      evaluateBeforeConnectHook({
        alpn: "/unknown/0",
        hasValidRemoteId: true,
        hasAnyTransportAddr: true,
        requirePeerAllowlist: false,
        peerInAllowlist: false,
        peerBlocklisted: false
      })
    ).toBe("reject")
    expect(
      evaluateAfterHandshakeHook({
        alpn: P2P_ALPN.BLOB,
        alpnSupportedByRouter: true,
        remoteIdVerified: true,
        peerBlocklisted: false,
        requirePqKex: true,
        pqKexVerified: false,
        requireBilateralPermit: true,
        bilateralPermitValid: true,
        requirePeerAllowlist: false,
        peerInAllowlist: false
      })
    ).toBe("reject")
    expect(
      evaluateIncomingFilter({
        sourceBlocklisted: true,
        activeConns: 0,
        maxConns: 64,
        underLoadPressure: false,
        requireAddrValidation: false,
        remoteAddrValidated: true
      })
    ).toBe("ignore")
    expect(
      evaluateIncomingFilter({
        sourceBlocklisted: false,
        activeConns: 5,
        maxConns: 64,
        underLoadPressure: true,
        requireAddrValidation: false,
        remoteAddrValidated: false
      })
    ).toBe("retry")
  })

  it("enforces bilateral sandbox TransferPermit policy parity with sandbox-p2p-policy.coax", () => {
    const base = {
      brainSigValid: true,
      sameProjectScope: true,
      peerIdMatchesPermit: true,
      permitRole: "send" as const,
      expectedRole: "send" as const,
      alpnIsBlob: true,
      hasValidBep52Root: true,
      requestedBytes: 1024,
      permitMaxBytes: 4096,
      nowMs: 1_500,
      issuedMs: 1_000,
      expiresMs: 1_000 + P2P_MAX_PERMIT_TTL_MS,
      sessionTainted: false,
      containsSecretFiles: false,
      taintExplicitlyApproved: false
    }
    expect(admitSandboxTransferPermit(base)).toBe("allow")
    expect(admitSandboxTransferPermit({ ...base, brainSigValid: false })).toBe("deny")
    expect(admitSandboxTransferPermit({ ...base, sameProjectScope: false })).toBe("deny")
    expect(admitSandboxTransferPermit({ ...base, peerIdMatchesPermit: false })).toBe("deny")
    expect(admitSandboxTransferPermit({ ...base, permitRole: "recv" })).toBe("deny")
    expect(admitSandboxTransferPermit({ ...base, containsSecretFiles: true, taintExplicitlyApproved: true })).toBe("deny")
    expect(admitSandboxTransferPermit({ ...base, permitMaxBytes: P2P_MAX_TRANSFER_BYTES + 1 })).toBe("deny")
    expect(admitSandboxTransferPermit({ ...base, expiresMs: 1_000 + P2P_MAX_PERMIT_TTL_MS + 1 })).toBe("deny")
    expect(admitSandboxTransferPermit({ ...base, sessionTainted: true })).toBe("ask")
    expect(admitSandboxTransferPermit({ ...base, sessionTainted: true, taintExplicitlyApproved: true })).toBe("allow")
  })

  it("decodes golden wire schemas and formats canonical TransferPermit message", () => {
    const addr = Schema.decodeUnknownSync(P2pEndpointAddrSchema)({
      schema: "openagents.p2p.endpoint-addr.v1",
      version: 1,
      endpointIdHex: "0123456789abcdef".repeat(4),
      addrs: [{ kind: "relay", relayUrl: "https://relay.openagents.com" }]
    })
    expect(addr.addrs.length).toBe(1)

    const permit = Schema.decodeUnknownSync(P2pTransferPermitSchema)({
      schema: "openagents.p2p.transfer-permit.v1",
      version: 1,
      permitId: "perm_0123456789abcdef",
      projectId: "prj_alpha",
      role: "send",
      alpn: P2P_ALPN.BLOB,
      localEndpointIdHex: "1".repeat(64),
      peerEndpointIdHex: "2".repeat(64),
      bep52RootHex: "3".repeat(64),
      maxBytes: 65536,
      issuedAtMs: 1000,
      expiresAtMs: 61000,
      brainPubkeyHex: "4".repeat(64),
      brainSigHex: "5".repeat(128)
    })
    expect(canonicalTransferPermitMessage(permit)).toContain("openagents.p2p.transfer-permit.v1\nperm_0123456789abcdef")

    const blob = Schema.decodeUnknownSync(P2pBlobStreamManifestSchema)({
      schema: "openagents.p2p.blob-stream.v1",
      version: 1,
      hashKind: "bep52_sha256",
      rootHex: "8".repeat(64),
      totalBytes: 65536,
      chunkBytes: 16384,
      chunkCount: 4
    })
    expect(blob.chunkCount).toBe(4)
  })
})
