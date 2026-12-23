import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it } from "vitest"
import {
  deriveKekFromPasskeyPrf,
  openOa3eV3Json,
  sealOa3eV3Json,
  unwrapMirrorKeyWithKek,
  wrapMirrorKeyWithKek,
  type CloudMirrorSummaryPayload,
  type CloudMirrorTranscriptPayload
} from "@openagentsinc/shared/cloud-mirror.ts"
import { Auth } from "../server/Auth.ts"
import { CloudMirrorStore } from "../server/CloudMirrorStore.ts"
import { CloudMirrorRoutes } from "../server/routes/cloudMirrorRoutes.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"

describe("Mode-2 OA3E v3 Cloud Mirror & Continue in Cloud HTTP Routes (#15046)", () => {
  const buildTestWebHandler = () => {
    const appLayer = Layer.mergeAll(CloudMirrorRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        Layer.mergeAll(
          Auth.layerDev(),
          CloudMirrorStore.layerMemory,
          SessionEventStore.layerMemory
        )
      )
    )
    return HttpRouter.toWebHandler(appLayer)
  }

  it("stores Passkey PRF wrapped key-ring, mirrors OA3E v3 encrypted sessions, and hydrates Continue in Cloud", async () => {
    const { handler, dispose } = buildTestWebHandler()
    try {
      const prfOutput = globalThis.crypto.getRandomValues(new Uint8Array(32))
      const prfSalt = globalThis.crypto.getRandomValues(new Uint8Array(32))
      const mirrorKey = globalThis.crypto.getRandomValues(new Uint8Array(32))
      const kek = await deriveKekFromPasskeyPrf(prfOutput, prfSalt)
      const wrapped = await wrapMirrorKeyWithKek({
        mirrorKey32: mirrorKey,
        kek32: kek,
        accountId: "local"
      })
      const saltB64 = Buffer.from(prfSalt).toString("base64url")

      const putRingRes = await handler(
        new Request("http://localhost/api/v1/cloud-mirror/key-ring", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            keyEpoch: 1,
            wrappedKeyBase64Url: wrapped.wrappedKeyBase64Url,
            ivBase64Url: wrapped.ivBase64Url,
            prfSaltBase64Url: saltB64,
            credentialId: "cred_passkey_1"
          })
        })
      )
      expect(putRingRes.status).toBe(200)

      const getRingRes = await handler(new Request("http://localhost/api/v1/cloud-mirror/key-ring"))
      expect(getRingRes.status).toBe(200)
      const ringJson = (await getRingRes.json()) as {
        readonly ok: boolean
        readonly keyRing: {
          readonly wrappedKeyBase64Url: string
          readonly ivBase64Url: string
          readonly prfSaltBase64Url: string
        }
      }
      const unwrappedOnPhone = await unwrapMirrorKeyWithKek({
        wrappedKeyBase64Url: ringJson.keyRing.wrappedKeyBase64Url,
        ivBase64Url: ringJson.keyRing.ivBase64Url,
        kek32: kek,
        accountId: "local"
      })
      expect(unwrappedOnPhone).toEqual(mirrorKey)

      const canonicalSessionId = "srv_macbook::ses_42"
      const summaryPayload: CloudMirrorSummaryPayload = {
        title: "Refactor SessionHost persistence",
        cwd: "~/work/openagents",
        gitBranch: "feat/mode2",
        model: "local/pq4a",
        harness: "psionic-code",
        status: "idle",
        turns: 1,
        latestSeq: 4,
        updatedAt: "2026-12-23T04:30:00.000Z"
      }
      const transcriptPayload: CloudMirrorTranscriptPayload = {
        originHostId: "srv_macbook",
        originSessionId: "ses_42",
        hostName: "MacBook Pro",
        summary: summaryPayload,
        items: [
          { id: "u1", kind: "user", text: "Add SQLite persistence to SessionHost" },
          { id: "a1", kind: "assistant", text: "Added daemon_sessions and sequenced log replay." }
        ]
      }

      const oa3eSummary = await sealOa3eV3Json({
        sessionId: canonicalSessionId,
        sessionKey32: mirrorKey,
        value: summaryPayload,
        keyEpoch: 1,
        seq: 1
      })
      const oa3eTranscript = await sealOa3eV3Json({
        sessionId: canonicalSessionId,
        sessionKey32: mirrorKey,
        value: transcriptPayload,
        keyEpoch: 1,
        seq: 2
      })

      const upsertRes = await handler(
        new Request("http://localhost/api/v1/cloud-mirror/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            originHostId: "srv_macbook",
            originSessionId: "ses_42",
            hostName: "MacBook Pro",
            platform: "darwin",
            harness: "psionic-code",
            keyEpoch: 1,
            latestSeq: 4,
            updatedAtMs: Date.parse("2026-12-23T04:30:00.000Z"),
            oa3eSummaryWire: oa3eSummary.wireBase64Url,
            oa3eTranscriptWire: oa3eTranscript.wireBase64Url,
            handoffCheckpoint: {
              cwd: "~/work/openagents",
              gitBranch: "feat/mode2",
              headCommitSha: "76edb31809",
              uncommittedPatch: "diff --git a/src/a.ts b/src/a.ts\n+// clean\n"
            }
          })
        })
      )
      expect(upsertRes.status).toBe(200)

      const detailRes = await handler(
        new Request("http://localhost/api/v1/cloud-mirror/sessions/srv_macbook/ses_42")
      )
      expect(detailRes.status).toBe(200)
      const detailText = await detailRes.text()
      expect(detailText).not.toContain("Refactor SessionHost persistence")
      expect(detailText).not.toContain("daemon_sessions")

      const detailJson = JSON.parse(detailText) as {
        readonly session: {
          readonly oa3eSummaryWire: string
          readonly oa3eTranscriptWire: string
        }
      }
      const decryptedTranscript = await openOa3eV3Json<CloudMirrorTranscriptPayload>({
        wireBase64Url: detailJson.session.oa3eTranscriptWire,
        sessionId: canonicalSessionId,
        sessionKey32: unwrappedOnPhone
      })
      expect(decryptedTranscript.items).toHaveLength(2)

      const continueRes = await handler(
        new Request("http://localhost/api/v1/cloud-mirror/continue", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            originHostId: "srv_macbook",
            originSessionId: "ses_42",
            title: decryptedTranscript.summary.title,
            cwd: decryptedTranscript.summary.cwd,
            model: "psionic/inkling-mini",
            decryptedItems: decryptedTranscript.items,
            handoffCheckpoint: {
              cwd: "~/work/openagents",
              gitBranch: "feat/mode2",
              headCommitSha: "76edb31809"
            }
          })
        })
      )
      expect(continueRes.status).toBe(201)
      const continueJson = (await continueRes.json()) as {
        readonly ok: boolean
        readonly conversationId: string
        readonly sandboxImage: string
        readonly hydratedTurns: number
      }
      expect(continueJson.ok).toBe(true)
      expect(continueJson.sandboxImage).toBe("oa-sandbox:trixie-coax")
      expect(continueJson.hydratedTurns).toBe(1)
      expect(continueJson.conversationId.length).toBeGreaterThan(4)
    } finally {
      await Effect.runPromise(Effect.sync(() => dispose()))
    }
  })
})
