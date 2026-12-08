// Firm reason: 1 (Unit & integration tests for #14491: Gmail send/reply sync, Slack Bot DM/thread asks, and Dropbox folder connector).
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import {
  isScopedOAuthProviderKind,
  SCOPED_OAUTH_PROVIDERS
} from "@openagentsinc/shared/scoped-connectors.ts"
import {
  isDropboxPathInsideRoot,
  makeDropboxAdapter
} from "../server/connectors/DropboxAdapter.ts"
import {
  buildGmailRawMimeMessage,
  pollGmailThreadReplies,
  sendGmailAsk
} from "../server/connectors/GmailAdapter.ts"
import { parseStoredResourceFilter } from "../server/connectors/ScopedConnectorStore.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"

const b64url = (s: string) =>
  Buffer.from(s, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "")

describe("Gmail, Slack Bot DM/Thread & Dropbox Connectors (#14491)", () => {
  it.effect("sends RFC 2822 [ASK] email via Gmail API, records threadId, and polls replies", () =>
    Effect.gen(function*() {
      const mime = buildGmailRawMimeMessage({
        to: "evan@arenahall.com",
        fromEmail: "jordan@arenahall.com",
        subject: "[ASK] Toast POS integration",
        text: "Should we use Toast for SXSW?",
        html: "<p>Should we use Toast for SXSW?</p>",
        interactionId: "ixn_gmail_1"
      })
      expect(mime).toContain("X-OpenAgents-Interaction-Id: ixn_gmail_1")
      expect(mime).toContain("multipart/alternative")

      const seenCalls: Array<{ url: string; method: string }> = []
      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input)
        const method = init?.method ?? "GET"
        seenCalls.push({ url, method })
        if (url.includes("/messages/send")) {
          return new Response(
            JSON.stringify({ id: "gmail_msg_101", threadId: "gmail_thr_900" }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.includes("/threads/gmail_thr_900")) {
          return new Response(
            JSON.stringify({
              messages: [
                {
                  id: "gmail_msg_101",
                  threadId: "gmail_thr_900",
                  internalDate: "1796400000000",
                  payload: {
                    headers: [{ name: "From", value: "Jordan <jordan@arenahall.com>" }],
                    mimeType: "text/plain",
                    body: { data: b64url("Should we use Toast?") }
                  }
                },
                {
                  id: "gmail_msg_102",
                  threadId: "gmail_thr_900",
                  internalDate: "1796400120000",
                  payload: {
                    headers: [{ name: "From", value: "Evan <evan@arenahall.com>" }],
                    mimeType: "text/plain",
                    body: {
                      data: b64url("1 - Yes, ship Toast for SXSW.\n\nOn Mon Jordan wrote:\n> Should we use Toast?")
                    }
                  }
                }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      }

      const sent = yield* sendGmailAsk(
        {
          accessToken: "ya29.mock_gmail_token",
          to: "evan@arenahall.com",
          subject: "[ASK] Toast POS integration",
          text: "Should we use Toast?",
          html: "<p>Should we use Toast?</p>",
          interactionId: "ixn_gmail_1"
        },
        mockFetch
      )
      expect(sent.delivered).toBe(true)
      expect(sent.messageId).toBe("gmail_msg_101")
      expect(sent.threadId).toBe("gmail_thr_900")

      const replies = yield* pollGmailThreadReplies(
        {
          accessToken: "ya29.mock_gmail_token",
          threadId: "gmail_thr_900",
          sentMessageId: "gmail_msg_101",
          selfEmail: "jordan@arenahall.com"
        },
        mockFetch
      )
      expect(replies).toHaveLength(1)
      expect(replies[0]!.sender).toContain("evan@arenahall.com")
      expect(replies[0]!.text).toBe("1 - Yes, ship Toast for SXSW.")
    })
  )

  it.effect(
    "routes InteractionService email asks via user Gmail and Slack asks via Slack Bot DM lookup + chat.postMessage",
    () =>
      Effect.gen(function*() {
        const calls: Array<{ url: string; body?: string }> = []
        const mockFetch: typeof fetch = async (input, init) => {
          const url = String(input)
          const body = typeof init?.body === "string" ? init.body : undefined
          calls.push({ url, ...(body ? { body } : {}) })
          if (url.includes("gmail.googleapis.com/gmail/v1/users/me/messages/send")) {
            return new Response(
              JSON.stringify({ id: "gm_msg_1", threadId: "gm_thr_1" }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url.includes("slack.com/api/users.lookupByEmail")) {
            return new Response(JSON.stringify({ ok: true, user: { id: "U_EVAN" } }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          if (url.includes("slack.com/api/conversations.open")) {
            return new Response(JSON.stringify({ ok: true, channel: { id: "D_EVAN_DM" } }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          if (url.includes("slack.com/api/chat.postMessage")) {
            return new Response(
              JSON.stringify({ ok: true, channel: "D_EVAN_DM", ts: "1796400001.000100" }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("{}", { status: 404 })
        }

        const baseStores = Layer.mergeAll(
          SessionEventStore.layerMemory,
          EnvironmentStore.layerMemory,
          WorkerBackend.layerUnattached(),
          ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
        )
        const coreHub = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
        const ixnLayer = InteractionService.layerMemory({
          replyTokenSecret: "test-secret-0123456789-connectors",
          fetchImpl: mockFetch,
          gmailAccessTokenProvider: () =>
            Effect.succeed({ accessToken: "ya29.user_gmail", email: "jordan@arenahall.com" }),
          slackBotTokenProvider: () => Effect.succeed({ botToken: "xoxb-team-slack-bot" })
        }).pipe(Layer.provideMerge(coreHub))

        yield* Effect.scoped(
          Effect.gen(function*() {
            const teamStore = yield* TeamProjectStore
            const ixnSvc = yield* InteractionService
            const proj = yield* teamStore.upsertProject("acct_jordan", { name: "Arena OS" })

            // Email ask -> sent via Gmail API with threadId & messageId stored in externalBindings
            const emailRes = yield* ixnSvc.createInteraction("acct_jordan", proj.id, {
              channel: "email",
              recipientRef: "evan@arenahall.com",
              title: "Valet vendor decision",
              prompt: "Confirm valet vendor before March?",
              resumeMode: "confirm"
            })
            expect(emailRes.delivery.delivered).toBe(true)
            const emailBind = emailRes.interaction.externalBindings.find((b) => b.channel === "email")
            expect(emailBind?.externalThreadId).toBe("gm_thr_1")
            expect(emailBind?.externalMessageId).toBe("gm_msg_1")

            // Slack ask -> looks up Evan by email, opens DM, posts via chat.postMessage with channel:ts
            const slackRes = yield* ixnSvc.createInteraction("acct_jordan", proj.id, {
              channel: "slack",
              recipientRef: "evan@arenahall.com",
              title: "Member onboarding SMS",
              prompt: "Approve Linq onboarding copy?",
              resumeMode: "confirm"
            })
            expect(slackRes.delivery.delivered).toBe(true)
            const slackBind = slackRes.interaction.externalBindings.find((b) => b.channel === "slack")
            expect(slackBind?.externalThreadId).toBe("D_EVAN_DM:1796400001.000100")
            expect(slackBind?.externalMessageId).toBe("1796400001.000100")
          }).pipe(Effect.provide(ixnLayer))
        )
      })
  )

  it.effect("browses, lists, and reads jailed Dropbox folders while blocking path traversal", () =>
    Effect.gen(function*() {
      expect(isScopedOAuthProviderKind("dropbox")).toBe(true)
      expect(SCOPED_OAUTH_PROVIDERS.dropbox.authorizeEndpoint).toContain("dropbox.com/oauth2")
      expect(isDropboxPathInsideRoot("/Arena Context/specs/gibson.md", "/Arena Context")).toBe(true)
      expect(isDropboxPathInsideRoot("/Arena Context/../Private/payroll.csv", "/Arena Context")).toBe(false)
      expect(isDropboxPathInsideRoot("/Other/secret.txt", "/Arena Context")).toBe(false)

      const parsedFilter = parseStoredResourceFilter(
        JSON.stringify({
          kind: "dropbox",
          rootPath: "/Arena Context",
          rootFolderName: "Arena Context",
          includeSubfolders: true,
          syncMode: "pull_only"
        })
      )
      expect(parsedFilter.kind).toBe("dropbox")

      const mockFetch: typeof fetch = async (input) => {
        const url = String(input)
        if (url.endsWith("/files/list_folder")) {
          return new Response(
            JSON.stringify({
              entries: [
                { ".tag": "folder", id: "id:folder1", name: "Arena Context", path_lower: "/arena context", path_display: "/Arena Context" },
                { ".tag": "file", id: "id:file1", name: "gibson-spec.md", path_lower: "/arena context/gibson-spec.md", path_display: "/Arena Context/gibson-spec.md", size: 42 }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.endsWith("/files/download")) {
          return new Response("# Gibson Opening Spec\nTarget: SXSW", { status: 200 })
        }
        return new Response("not found", { status: 404 })
      }

      const adapter = makeDropboxAdapter(mockFetch)
      const folders = yield* adapter.browseFolders("sl.mock_dropbox")
      expect(folders).toHaveLength(1)
      expect(folders[0]!.name).toBe("Arena Context")

      const filter = {
        kind: "dropbox" as const,
        rootPath: "/Arena Context",
        rootFolderName: "Arena Context",
        includeSubfolders: true,
        syncMode: "pull_only" as const
      }
      const files = yield* adapter.listFilesInFolder("sl.mock_dropbox", filter)
      expect(files).toHaveLength(1)
      expect(files[0]!.name).toBe("gibson-spec.md")

      const doc = yield* adapter.readFileText(
        "sl.mock_dropbox",
        "/Arena Context/gibson-spec.md",
        filter
      )
      expect(doc.text).toContain("Gibson Opening Spec")

      // Outside-mount path is rejected with 403 forbidden_outside_mount
      const escaped = yield* adapter
        .readFileText("sl.mock_dropbox", "/Private/tax.txt", filter)
        .pipe(Effect.flip)
      expect(escaped.code).toBe("forbidden_outside_mount")
      expect(escaped.status).toBe(403)
    })
  )
})
