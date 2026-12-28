import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import {
  admitModeCapability,
  admitSyncEgress,
  admitSyncPromotion,
  admitUsdCredit,
  allowModeCost,
  computeAudioCostUsdMicros,
  DEFAULT_LOCAL_MODE_STATE,
  evaluateProEntitlement,
  settleUsdCredit,
  type ModeCapability,
  type SyncScopeKind
} from "../src/mode.ts"
import {
  evaluateModeEgress,
  OpenAgentsModeEgressActionSchema
} from "../src/openagents-mode.ts"

describe("Two-Track Local vs. Pro mode parity (@openagentsinc/shared/mode.ts)", () => {
  it("enforces fail-closed Local, BYO, and Pro capability admission matching mode-authority.coax", () => {
    const localCaps: ReadonlyArray<ModeCapability> = [
      "local_inference",
      "local_audio",
      "local_project",
      "local_memory",
      "local_vault",
      "local_vm",
      "local_routine",
      "tailnet_owner"
    ]
    for (const cap of localCaps) {
      expect(
        admitModeCapability({
          track: "local",
          egressPolicy: "strict_local",
          capability: cap,
          hasProSession: false,
          creditUsdMicros: 0,
          offlineForced: true
        })
      ).toBe("allow")
    }

    for (const cap of ["byo_delegate", "byo_tunnel"] as const) {
      expect(
        admitModeCapability({
          track: "local",
          egressPolicy: "strict_local",
          capability: cap,
          hasProSession: false,
          creditUsdMicros: 0,
          offlineForced: false
        })
      ).toBe("deny")
      expect(
        admitModeCapability({
          track: "local",
          egressPolicy: "local_with_byo",
          capability: cap,
          hasProSession: false,
          creditUsdMicros: 0,
          offlineForced: true
        })
      ).toBe("deny")
      expect(
        admitModeCapability({
          track: "local",
          egressPolicy: "local_with_byo",
          capability: cap,
          hasProSession: false,
          creditUsdMicros: 0,
          offlineForced: false
        })
      ).toBe("allow")
    }

    const proCaps: ReadonlyArray<ModeCapability> = [
      "cloud_inference",
      "cloud_audio",
      "cloud_sandbox",
      "cloud_tool",
      "convex_sync",
      "workos_refresh",
      "gcs_vault",
      "cloud_relay",
      "slack_hosted"
    ]
    for (const cap of proCaps) {
      expect(
        admitModeCapability({
          track: "local",
          egressPolicy: "pro_cloud",
          capability: cap,
          hasProSession: true,
          creditUsdMicros: 1_000_000,
          offlineForced: false
        })
      ).toBe("deny")
      expect(
        admitModeCapability({
          track: "pro",
          egressPolicy: "pro_cloud",
          capability: cap,
          hasProSession: true,
          creditUsdMicros: 1,
          offlineForced: false
        })
      ).toBe("allow")
    }

    expect(
      admitModeCapability({
        track: "pro",
        egressPolicy: "pro_cloud",
        capability: "cloud_audio",
        hasProSession: true,
        creditUsdMicros: 0,
        offlineForced: false
      })
    ).toBe("deny")

    expect(allowModeCost("local", 0, 0)).toBe(true)
    expect(allowModeCost("local", 1, 0)).toBe(false)
    expect(allowModeCost("pro", 2500, 0)).toBe(true)
    expect(DEFAULT_LOCAL_MODE_STATE.track).toBe("local")
  })

  it("enforces pure integer USD-micros admission, settlement conservation, and audio metering", () => {
    expect(
      admitUsdCredit({
        track: "local",
        workKind: "audio",
        balanceUsdMicros: 0,
        estimatedCostUsdMicros: 0
      })
    ).toBe("zero_local")
    expect(
      admitUsdCredit({
        track: "local",
        workKind: "audio",
        balanceUsdMicros: 1_000_000,
        estimatedCostUsdMicros: 1
      })
    ).toBe("deny_invalid")
    expect(
      admitUsdCredit({
        track: "pro",
        workKind: "inference",
        balanceUsdMicros: 500,
        estimatedCostUsdMicros: 500
      })
    ).toBe("allow")
    expect(
      admitUsdCredit({
        track: "pro",
        workKind: "sandbox",
        balanceUsdMicros: 499,
        estimatedCostUsdMicros: 500
      })
    ).toBe("deny_insufficient")
    expect(
      admitUsdCredit({
        track: "pro",
        workKind: "slack",
        balanceUsdMicros: 10_000,
        estimatedCostUsdMicros: 501,
        monthlyCapUsdMicros: 1_000,
        spentMonthUsdMicros: 500
      })
    ).toBe("deny_cap")

    const settled = settleUsdCredit(1000, 300, 120)
    expect(settled).toEqual({
      ok: true,
      newBalanceUsdMicros: 880,
      debitUsdMicros: 120,
      refundUsdMicros: 180
    })
    expect(settleUsdCredit(100, 100, 101).ok).toBe(false)
    expect(computeAudioCostUsdMicros(60_000, 6_000)).toBe(6_000)
    expect(computeAudioCostUsdMicros(1, 1)).toBe(1)
    expect(computeAudioCostUsdMicros(-1, 6_000)).toBe(-1)
  })

  it("enforces fail-closed cloud sync egress, canonical cloud_sync + legacy convex_sync alias parity, and consent-gated Local -> Pro promotion", () => {
    const decodeEgressAction = Schema.decodeUnknownSync(OpenAgentsModeEgressActionSchema)
    expect(decodeEgressAction("cloud_sync")).toBe("cloud_sync")
    expect(decodeEgressAction("convex_sync")).toBe("convex_sync")
    expect(evaluateModeEgress("local", "cloud_sync").allowed).toBe(false)
    expect(evaluateModeEgress("cloud", "cloud_sync").allowed).toBe(true)
    expect(evaluateModeEgress("local", "convex_sync").allowed).toBe(false)
    expect(evaluateModeEgress("cloud", "convex_sync").allowed).toBe(true)

    const scopes: ReadonlyArray<SyncScopeKind> = [
      "conversation",
      "project",
      "memory",
      "transcript",
      "vault"
    ]
    for (const scopeKind of scopes) {
      expect(
        admitSyncEgress({
          track: "pro",
          offlineForced: false,
          syncOptIn: true,
          tokenValid: true,
          scopeKind
        })
      ).toBe(true)
      expect(
        admitSyncEgress({
          track: "local",
          offlineForced: false,
          syncOptIn: true,
          tokenValid: true,
          scopeKind
        })
      ).toBe(false)
    }

    expect(
      admitSyncPromotion({
        track: "pro",
        offlineForced: false,
        explicitUserConsent: false,
        itemMarkedLocalOnly: false,
        secretScanClean: true,
        scopeKind: "project"
      })
    ).toBe("deny_consent")
    expect(
      admitSyncPromotion({
        track: "pro",
        offlineForced: false,
        explicitUserConsent: true,
        itemMarkedLocalOnly: true,
        secretScanClean: true,
        scopeKind: "memory"
      })
    ).toBe("deny_local_only")
    expect(
      admitSyncPromotion({
        track: "pro",
        offlineForced: false,
        explicitUserConsent: true,
        itemMarkedLocalOnly: false,
        secretScanClean: false,
        scopeKind: "transcript"
      })
    ).toBe("deny_secret")
    expect(
      admitSyncPromotion({
        track: "pro",
        offlineForced: false,
        explicitUserConsent: true,
        itemMarkedLocalOnly: false,
        secretScanClean: true,
        scopeKind: "project"
      })
    ).toBe("allow")
  })

  it("evaluates Pro entitlement cleanly for local, pro, enterprise, and dev/self-host modes", () => {
    expect(evaluateProEntitlement({ plan: "local", balanceUsdMicros: 0 }).entitled).toBe(false)
    expect(evaluateProEntitlement({ plan: "local", balanceUsdMicros: 500_000 })).toEqual({
      entitled: true,
      effectivePlan: "pro",
      reason: "pro_entitled"
    })
    expect(
      evaluateProEntitlement({
        plan: "pro",
        balanceUsdMicros: 0,
        requirePositiveBalance: true
      }).entitled
    ).toBe(false)
    expect(evaluateProEntitlement({ plan: "enterprise", balanceUsdMicros: 0 }).entitled).toBe(true)
    expect(evaluateProEntitlement({ authMode: "dev", balanceUsdMicros: 0 }).entitled).toBe(true)
  })
})
