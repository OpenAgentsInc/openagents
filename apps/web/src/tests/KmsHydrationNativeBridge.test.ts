import { assert, describe, it } from "@effect/vitest"
import {
  clearKmsHydrationCache,
  ENCRYPTED_CONVERSATION_FALLBACK_TITLE,
  hydrateConvexConversationsIfEncrypted,
  hydrateConvexEventsIfEncrypted,
  hydrateConvexProjectWorkspaceIfEncrypted,
  hydrateConvexSnapshotIfEncrypted,
  type KmsCloudJsonGetter
} from "../client/services/kmsHydrationBridge.ts"
import { AppConvexSyncClient } from "../client/services/AppConvexSync.ts"
import { mapConvexSnapshotToAppMessages } from "../client/services/SharedSyncNormalizer.ts"

const FAKE_CIPHERTEXT_TITLE =
  "oa_v2:1:NafJHX7SHw1SaPMO:I1fNQX53334GA-9WDm236g:K37hWVpxpJT7Sr4ZyuU_N2z_"
const FAKE_CIPHERTEXT_USER =
  "oa_v2:1:LYHlyZUuWvQ2QN6d:5RkzOnikENDRxj5zS84RsQ:HJKvhUCYafST8Uo"
const FAKE_CIPHERTEXT_DELTA_1 =
  "oa_v2:1:qE9reWPvcMOyy1J_:FCltidLTm2s6cl0xDsNQVQ:C5lraQ_83L6Z0jyUEvfnFhegKYKX9LlXSgNMeoWto"
const FAKE_CIPHERTEXT_DELTA_2 =
  "oa_v2:1:m16qOuUFLetddvLI:U5RuBU0dqWA4ryOCRkFxCg:BC2JxtTyzcBjxre4NYz9Vqdy7xg38GkYjOgFA0SFpR"

describe("kmsHydrationBridge native cloudApi & oa_v2 sanitization", () => {
  it("hydrates encrypted conversations, snapshots, events, and project workspaces via cloudApiGetJson without browser fetch", async () => {
    clearKmsHydrationCache()
    const seenPaths: Array<string> = []
    const getJson: KmsCloudJsonGetter = async (path) => {
      seenPaths.push(path)
      if (path.startsWith("/api/v1/conversations?")) {
        return {
          conversations: [
            {
              id: "conv_1",
              title: "Fix Desktop Login Encryption",
              triageSummary: "Ready for review",
              blockedQuestion: "Ship now?"
            }
          ]
        }
      }
      if (path === "/api/v1/conversations/conv_1") {
        return {
          conversation: {
            id: "conv_1",
            title: "Fix Desktop Login Encryption"
          },
          events: [
            { eventId: 1, sequence: 1, text: "Hello from user" },
            { eventId: 2, sequence: 2, text: "Hello " },
            { eventId: 3, sequence: 3, text: "world!" }
          ]
        }
      }
      return null
    }

    const hydratedList = await hydrateConvexConversationsIfEncrypted(
      [
        {
          externalId: "conv_1",
          title: FAKE_CIPHERTEXT_TITLE,
          triageSummary: FAKE_CIPHERTEXT_USER,
          blockedQuestion: FAKE_CIPHERTEXT_DELTA_1
        }
      ],
      50,
      getJson
    )
    assert.strictEqual(hydratedList[0]?.title, "Fix Desktop Login Encryption")
    assert.strictEqual(hydratedList[0]?.triageSummary, "Ready for review")
    assert.strictEqual(hydratedList[0]?.blockedQuestion, "Ship now?")

    const hydratedSnap = await hydrateConvexSnapshotIfEncrypted(
      "conv_1",
      { title: FAKE_CIPHERTEXT_TITLE },
      [
        { sequence: 1, kind: "user_message", text: FAKE_CIPHERTEXT_USER },
        { sequence: 2, kind: "text_delta", text: FAKE_CIPHERTEXT_DELTA_1 },
        { sequence: 3, kind: "text_delta", text: FAKE_CIPHERTEXT_DELTA_2 }
      ],
      getJson
    )
    assert.isFalse(hydratedSnap.hydrationFailed)
    assert.strictEqual(hydratedSnap.conversation?.title, "Fix Desktop Login Encryption")
    const mapped = mapConvexSnapshotToAppMessages(
      {
        conversation: { externalId: "conv_1", title: hydratedSnap.conversation?.title },
        events: hydratedSnap.events
      },
      { conversationId: "conv_1" }
    )
    assert.strictEqual(mapped.messages.length, 2)
    assert.strictEqual(mapped.messages[0]?.text, "Hello from user")
    assert.strictEqual(mapped.messages[1]?.text, "Hello world!")

    const hydratedEvents = await hydrateConvexEventsIfEncrypted(
      "conv_1",
      [{ sequence: 1, text: FAKE_CIPHERTEXT_USER }],
      getJson
    )
    assert.strictEqual(hydratedEvents[0]?.text, "Hello from user")

    const hydratedWs = await hydrateConvexProjectWorkspaceIfEncrypted(
      {
        project: { id: "proj_1" },
        threads: [{ externalId: "conv_1", title: FAKE_CIPHERTEXT_TITLE }]
      },
      50,
      getJson
    )
    assert.strictEqual(hydratedWs?.threads?.[0]?.title, "Fix Desktop Login Encryption")
    assert.isTrue(seenPaths.some((p) => p.startsWith("/api/v1/conversations?")))
    assert.isTrue(seenPaths.includes("/api/v1/conversations/conv_1"))
  })

  it("never leaks raw oa_v2 ciphertext when control-plane hydration is unavailable, and preserves cached titles", async () => {
    clearKmsHydrationCache()
    const failingGetter: KmsCloudJsonGetter = async () => null

    const uncachedList = await hydrateConvexConversationsIfEncrypted(
      [
        {
          externalId: "conv_offline",
          title: FAKE_CIPHERTEXT_TITLE,
          triageSummary: FAKE_CIPHERTEXT_USER
        }
      ],
      50,
      failingGetter
    )
    assert.strictEqual(uncachedList[0]?.title, ENCRYPTED_CONVERSATION_FALLBACK_TITLE)
    assert.isUndefined(uncachedList[0]?.triageSummary)

    const uncachedSnap = await hydrateConvexSnapshotIfEncrypted(
      "conv_offline",
      { title: FAKE_CIPHERTEXT_TITLE },
      [{ sequence: 1, text: FAKE_CIPHERTEXT_USER, toolArgs: FAKE_CIPHERTEXT_DELTA_1 }],
      failingGetter
    )
    assert.isTrue(uncachedSnap.hydrationFailed)
    assert.strictEqual(uncachedSnap.conversation?.title, ENCRYPTED_CONVERSATION_FALLBACK_TITLE)
    assert.strictEqual(uncachedSnap.events[0]?.text, "")
    assert.strictEqual(uncachedSnap.events[0]?.toolArgs, "")

    // Warm cache, then verify subsequent offline update keeps the decrypted title.
    await hydrateConvexConversationsIfEncrypted(
      [{ externalId: "conv_cached", title: FAKE_CIPHERTEXT_TITLE }],
      50,
      async () => ({
        conversations: [{ id: "conv_cached", title: "Cached Plaintext Title" }]
      })
    )
    const afterOffline = await hydrateConvexConversationsIfEncrypted(
      [{ externalId: "conv_cached", title: FAKE_CIPHERTEXT_TITLE }],
      50,
      failingGetter
    )
    assert.strictEqual(afterOffline[0]?.title, "Cached Plaintext Title")
  })

  it("AppConvexSyncClient routes KMS hydration through cloudApiGetJson for list, snapshot, loadConversation, and workspace", async () => {
    clearKmsHydrationCache()
    const syncClient = new AppConvexSyncClient({
      getSyncToken: async () => ({
        token: "sync_tok",
        expiresAtMs: Date.now() + 60_000,
        accountId: "acct_1",
        convexUrl: "https://convex.example.test"
      }),
      fetchImpl: (async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly path?: string
        }
        if (body.path === "conversations:list") {
          return new Response(
            JSON.stringify({
              status: "success",
              value: [
                {
                  externalId: "conv_sync_1",
                  title: FAKE_CIPHERTEXT_TITLE,
                  lastEventSeq: 2,
                  updatedMs: 100
                }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (body.path === "snapshots:getSessionSnapshot") {
          return new Response(
            JSON.stringify({
              status: "success",
              value: {
                conversation: { externalId: "conv_sync_1", title: FAKE_CIPHERTEXT_TITLE, lastEventSeq: 2 },
                events: [
                  { sequence: 1, kind: "user_message", text: FAKE_CIPHERTEXT_USER, createdMs: 10 },
                  { sequence: 2, kind: "text_delta", text: FAKE_CIPHERTEXT_DELTA_1, createdMs: 20 }
                ],
                streamDeltas: [{ deltaSeq: 1, kind: "text_delta", text: FAKE_CIPHERTEXT_DELTA_2 }]
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (body.path === "events:listEvents") {
          return new Response(
            JSON.stringify({
              status: "success",
              value: [{ sequence: 1, kind: "user_message", text: FAKE_CIPHERTEXT_USER, createdMs: 10 }]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (body.path === "projectWorkspace:getWorkspace") {
          return new Response(
            JSON.stringify({
              status: "success",
              value: {
                threads: [{ externalId: "conv_sync_1", title: FAKE_CIPHERTEXT_TITLE }]
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ status: "success", value: null }), { status: 200 })
      }) as typeof fetch,
      cloudApiGetJson: async (path) => {
        if (path.startsWith("/api/v1/conversations?")) {
          return {
            conversations: [{ id: "conv_sync_1", title: "Decrypted via Desktop RPC" }]
          }
        }
        if (path === "/api/v1/conversations/conv_sync_1") {
          return {
            conversation: { id: "conv_sync_1", title: "Decrypted via Desktop RPC" },
            events: [
              { sequence: 1, text: "User prompt" },
              { sequence: 2, text: "Assistant reply" }
            ]
          }
        }
        return null
      }
    })

    try {
      const list = await syncClient.listConversations(50)
      assert.strictEqual(list?.[0]?.title, "Decrypted via Desktop RPC")

      const snap = await syncClient.loadConversationSnapshot("conv_sync_1")
      assert.strictEqual(snap?.messages.length, 2)
      assert.strictEqual(snap?.messages[0]?.text, "User prompt")
      assert.strictEqual(snap?.messages[1]?.text, "Assistant reply")
      assert.isFalse(snap?.messages[1]?.text.includes("oa_v2:"))

      const msgs = await syncClient.loadConversation("conv_sync_1")
      assert.strictEqual(msgs?.[0]?.text, "User prompt")

      const ws = (await syncClient.getProjectWorkspace("proj_1")) as {
        readonly threads?: ReadonlyArray<{ readonly title?: string }>
      }
      assert.strictEqual(ws?.threads?.[0]?.title, "Decrypted via Desktop RPC")
    } finally {
      await syncClient.dispose()
    }
  })
})
