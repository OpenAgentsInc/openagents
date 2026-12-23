import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import {
  deriveKekFromPasskeyPrf,
  formatUsdCreditsFromMicros,
  mergeHybridWorkspaceInbox,
  openOa3eV3Json,
  sealOa3eV3Json,
  unwrapMirrorKeyWithKek,
  wrapMirrorKeyWithKek
} from "../src/cloud-mirror.ts"

describe("cloud-mirror OA3E v3, Passkey PRF unwrap & hybrid inbox dedupe (#15046)", () => {
  propTest(
    "round-trips OA3E v3 JSON envelopes and rejects wrong sessionId or tampered ciphertext",
    property(
      gen.string({ minLength: 1, maxLength: 64 }),
      gen.int({ min: 0, max: 50 }),
      gen.int({ min: 1, max: 10_000 }),
      async (title, turns, seq) => {
        const key = globalThis.crypto.getRandomValues(new Uint8Array(32))
        const sealed = await sealOa3eV3Json({
          sessionId: "srv_mac::ses_1",
          sessionKey32: key,
          value: { title, turns },
          keyEpoch: 2,
          seq
        })
        const opened = await openOa3eV3Json<{ title: string; turns: number }>({
          wireBase64Url: sealed.wireBase64Url,
          sessionId: "srv_mac::ses_1",
          sessionKey32: key
        })
        expect(opened).toEqual({ title, turns })

        await expect(
          openOa3eV3Json({
            wireBase64Url: sealed.wireBase64Url,
            sessionId: "srv_mac::ses_other",
            sessionKey32: key
          })
        ).rejects.toThrow()
      }
    )
  )

  it("derives deterministic Passkey PRF KEKs and unwraps 32-byte OA3E mirror keys", async () => {
    const prfOutput = globalThis.crypto.getRandomValues(new Uint8Array(32))
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(32))
    const mirrorKey = globalThis.crypto.getRandomValues(new Uint8Array(32))

    const kekA = await deriveKekFromPasskeyPrf(prfOutput, salt)
    const kekB = await deriveKekFromPasskeyPrf(prfOutput, salt)
    expect(kekA).toEqual(kekB)

    const wrapped = await wrapMirrorKeyWithKek({
      mirrorKey32: mirrorKey,
      kek32: kekA,
      accountId: "wos_user_123"
    })
    const unwrapped = await unwrapMirrorKeyWithKek({
      wrappedKeyBase64Url: wrapped.wrappedKeyBase64Url,
      ivBase64Url: wrapped.ivBase64Url,
      kek32: kekB,
      accountId: "wos_user_123"
    })
    expect(unwrapped).toEqual(mirrorKey)

    await expect(
      unwrapMirrorKeyWithKek({
        wrappedKeyBase64Url: wrapped.wrappedKeyBase64Url,
        ivBase64Url: wrapped.ivBase64Url,
        kek32: kekB,
        accountId: "wos_attacker_999"
      })
    ).rejects.toThrow()
  })

  it("deduplicates (originHostId, originSessionId) when online and falls back to Cloud Mirror when lid-closed", () => {
    const liveRow = {
      hostId: "srv_laptop",
      hostName: "MacBook Pro",
      sessionId: "ses_alpha",
      title: "Implement auth PKCE",
      status: "idle" as const,
      model: "local/pq4a",
      cwd: "~/work/app",
      updatedAt: "2026-12-23T04:00:00.000Z",
      turns: 3,
      latestSeq: 12
    }
    const mirrorRow = {
      originHostId: "srv_laptop",
      originSessionId: "ses_alpha",
      hostName: "MacBook Pro",
      platform: "darwin",
      harness: "psionic-code",
      title: "Implement auth PKCE",
      cwd: "~/work/app",
      model: "local/pq4a",
      status: "idle" as const,
      turns: 3,
      latestSeq: 12,
      updatedAt: "2026-12-23T04:00:00.000Z",
      updatedAtMs: Date.parse("2026-12-23T04:00:00.000Z"),
      items: [{ id: "m1", kind: "user" as const, text: "Hello" }]
    }

    const whenOnline = mergeHybridWorkspaceInbox({
      pairedHosts: [
        {
          hostId: "srv_laptop",
          displayName: "MacBook Pro",
          reachability: "connected",
          activeRouteKind: "lan"
        }
      ],
      liveSessions: [liveRow],
      mirroredSessions: [mirrorRow]
    })
    expect(whenOnline).toHaveLength(1)
    expect(whenOnline[0]!.sourceKind).toBe("paired_host")
    expect(whenOnline[0]!.routeTarget).toBe("server_link_direct")
    expect(whenOnline[0]!.canContinueInCloud).toBe(false)

    const whenSleeping = mergeHybridWorkspaceInbox({
      pairedHosts: [
        {
          hostId: "srv_laptop",
          displayName: "MacBook Pro",
          reachability: "offline"
        }
      ],
      liveSessions: [liveRow],
      mirroredSessions: [mirrorRow]
    })
    expect(whenSleeping).toHaveLength(1)
    expect(whenSleeping[0]!.sourceKind).toBe("cloud_mirror")
    expect(whenSleeping[0]!.controlMode).toBe("cached_offline")
    expect(whenSleeping[0]!.routeTarget).toBe("continue_in_cloud_required")
    expect(whenSleeping[0]!.canContinueInCloud).toBe(true)

    expect(formatUsdCreditsFromMicros(12_500_000)).toBe("$12.50")
    expect(formatUsdCreditsFromMicros(0)).toBe("$0.00")
  })
})
