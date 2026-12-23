// @vitest-environment happy-dom
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  decryptSharedSessionSnapshot,
  encryptSharedSessionSnapshot,
  SHARED_SESSION_ENCRYPTION_ALGO,
  type SharedSessionSnapshotV1
} from "@openagentsinc/shared/session-shares.ts"
import { SharedSessionPage } from "../client/pages/SharedSessionPage.ts"
import { Auth } from "../server/Auth.ts"
import { ShareRoutes } from "../server/routes/shareRoutes.ts"
import { SharedSessionStore } from "../server/SharedSessionStore.ts"

const SAMPLE_SNAPSHOT: SharedSessionSnapshotV1 = {
  version: 1,
  schemaVersion: "ATIF-v2.0",
  title: "Harden blind-tunnel host proof check",
  project: "openagents",
  gitBranch: "main",
  modelNames: ["pq4a"],
  stepCount: 2,
  turnCount: 1,
  toolCallCount: 1,
  promptTokens: 320,
  completionTokens: 140,
  costUsdMicros: 25_000,
  steps: [
    {
      stepId: 1,
      source: "user",
      message: "Verify host signature age bounds.",
      toolBlocks: []
    },
    {
      stepId: 2,
      source: "agent",
      modelName: "pq4a",
      reasoning: "Check skew window [-30s, +120s].",
      message: "Updated host proof verification:\n\n```ts\nexport const MAX_AGE_SEC = 120\n```",
      toolBlocks: [
        {
          callId: "call_diff_1",
          toolName: "Edit",
          summaryLabel: "src/proof.ts",
          argumentsJson: '{"file_path":"src/proof.ts"}',
          outputText: "Updated src/proof.ts",
          isError: false,
          diff: {
            filePath: "src/proof.ts",
            patch: "--- a/src/proof.ts\n+++ b/src/proof.ts\n@@ -1 +1 @@\n-const max = 600\n+const max = 120",
            additions: 1,
            deletions: 1
          }
        }
      ]
    }
  ],
  canonicalAtifJsonl:
    '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}\n'
}

describe("SharedSessionPermalinks (#15050)", () => {
  it("stores E2EE ciphertext with noindex headers, rejects bad HMAC tokens, and returns 404 immediately on revoke or TTL expiry", async () => {
    const store = SharedSessionStore.makeMemory()
    const appLayer = Layer.mergeAll(ShareRoutes, HttpServer.layerServices).pipe(
      Layer.provide(Layer.mergeAll(Layer.succeed(SharedSessionStore, store), Auth.layerDev()))
    )
    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)

    try {
      const encrypted = await encryptSharedSessionSnapshot(SAMPLE_SNAPSHOT)
      const createRes = await handler(
        new Request("http://localhost/api/v1/shares", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            visibility: "e2ee",
            encryptionAlg: SHARED_SESSION_ENCRYPTION_ALGO,
            ivBase64Url: encrypted.ivBase64Url,
            ciphertext: encrypted.ciphertextBase64Url,
            byteLength: encrypted.byteLength,
            ttlSeconds: 300
          })
        })
      )
      assert.strictEqual(createRes.status, 201)
      assert.strictEqual(createRes.headers.get("x-robots-tag"), "noindex, nofollow")
      const created = (await createRes.json()) as {
        shareId: string
        revokeToken: string
        visibility: string
      }
      assert.isTrue(created.shareId.startsWith("shr_"))
      assert.isTrue(created.revokeToken.startsWith("shr_rev_"))

      const getRes = await handler(
        new Request(`http://localhost/api/v1/shares/${created.shareId}`)
      )
      assert.strictEqual(getRes.status, 200)
      assert.strictEqual(getRes.headers.get("x-robots-tag"), "noindex, nofollow")
      const fetched = (await getRes.json()) as {
        ciphertext: string
        ivBase64Url: string
        plaintextSnapshot?: string
      }
      assert.isUndefined(fetched.plaintextSnapshot)

      const roundTripped = await decryptSharedSessionSnapshot({
        ciphertextBase64Url: fetched.ciphertext,
        ivBase64Url: fetched.ivBase64Url,
        fragmentKey: encrypted.fragmentKey
      })
      assert.strictEqual(roundTripped.title, SAMPLE_SNAPSHOT.title)

      // Missing token -> 401; wrong token -> 403
      const noTokenDelete = await handler(
        new Request(`http://localhost/api/v1/shares/${created.shareId}`, { method: "DELETE" })
      )
      assert.strictEqual(noTokenDelete.status, 401)

      const badTokenDelete = await handler(
        new Request(`http://localhost/api/v1/shares/${created.shareId}`, {
          method: "DELETE",
          headers: { "x-openagents-revoke-token": "shr_rev_WrongToken0123456789AbCdEf" }
        })
      )
      assert.strictEqual(badTokenDelete.status, 403)

      // Valid HMAC token -> 200 and immediate 404 thereafter
      const okDelete = await handler(
        new Request(`http://localhost/api/v1/shares/${created.shareId}`, {
          method: "DELETE",
          headers: { "x-openagents-revoke-token": created.revokeToken }
        })
      )
      assert.strictEqual(okDelete.status, 200)

      const afterRevoke = await handler(
        new Request(`http://localhost/api/v1/shares/${created.shareId}`)
      )
      assert.strictEqual(afterRevoke.status, 404)

      // Verify TTL expiry returns null / 404 immediately past expiresAtMs
      const ttlCreated = await Effect.runPromise(
        store.createShare({
          visibility: "e2ee",
          encryptionAlg: SHARED_SESSION_ENCRYPTION_ALGO,
          ivBase64Url: encrypted.ivBase64Url,
          ciphertext: encrypted.ciphertextBase64Url,
          byteLength: encrypted.byteLength,
          ttlSeconds: 60,
          nowMs: 1_000_000
        })
      )
      const beforeExpiry = await Effect.runPromise(
        store.getShare(ttlCreated.shareId, 1_059_999)
      )
      assert.isNotNull(beforeExpiry)
      const atExpiry = await Effect.runPromise(store.getShare(ttlCreated.shareId, 1_060_000))
      assert.isNull(atExpiry)

      // Verify server-side secret tripwire blocks unredacted --public uploads (422)
      const dirtyPublicSnap: SharedSessionSnapshotV1 = {
        ...SAMPLE_SNAPSHOT,
        steps: [
          {
            stepId: 1,
            source: "user",
            message: `Leaked key oa_pat_${"UnredactedServerTripwire123456"}`,
            toolBlocks: []
          }
        ]
      }
      const dirtyJson = JSON.stringify(dirtyPublicSnap)
      const dirtyRes = await handler(
        new Request("http://localhost/api/v1/shares", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            visibility: "public",
            plaintextSnapshot: dirtyJson,
            byteLength: Buffer.byteLength(dirtyJson, "utf8")
          })
        })
      )
      assert.strictEqual(dirtyRes.status, 422)
    } finally {
      await dispose()
    }
  })

  it.effect("renders Darklit v2 Markdown, DiffView, and collapsible tool blocks in SharedSessionPage", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(SharedSessionPage, {
        shareId: "shr_0123456789abcdef01234567",
        initialVisibility: "e2ee",
        initialSnapshot: SAMPLE_SNAPSHOT
      })
      yield* TestHost.settle

      yield* play.expect(Locator.testId("shared-session-title")).toExist()
      yield* play.expect(Locator.testId("shared-diff-call_diff_1")).toExist()
      yield* play.expect(Locator.text(SAMPLE_SNAPSHOT.title)).toExist()
      yield* play.expect(Locator.text("const max = 120")).toExist()

      // Expand collapsible tool row and verify arguments CodeBlock mounts
      yield* play.click(HtmlLocator.role("button", { name: "Edit src/proof.ts" }))
      yield* TestHost.settle

      yield* play.expect(Locator.testId("shared-tool-args-call_diff_1")).toExist()
      yield* play.expect(Locator.text("file_path")).toExist()
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
