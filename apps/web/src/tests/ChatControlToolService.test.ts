import { Context, Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  CHAT_CONTROL_TOOL_NAMES,
  extractChatControlCards,
  type ChatActionCardPayload,
  type ChatSettingChange
} from "@openagentsinc/shared/chat-control-tools.ts"
import { parseLeadingSlashCommand } from "../../../../packages/ui/src/ai/composer/types.ts"
import {
  makeActionInvokeServiceImpl,
  type ActionCallerContext
} from "../server/ActionInvokeService.ts"
import { makeChatControlToolServiceImpl } from "../server/ChatControlToolService.ts"
import { ScopedConnectorService } from "../server/connectors/ScopedConnectorService.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import type { SessionEventStoreApi } from "../server/SessionEventStore.ts"
import type { SessionHub } from "../server/SessionHub.ts"

const TEST_CALLER: ActionCallerContext = {
  accountId: "acc_chat_ctrl_1",
  kind: "person",
  label: "Chris",
  email: "chris@openagents.com",
  sessionId: "ses_chat_ctrl_1",
  scopes: ["mcp:read", "mcp:write"],
  origin: "https://openagents.com"
}

const makeHarness = () => {
  const actionInvoke = makeActionInvokeServiceImpl()
  const teamProjectStore = TeamProjectStore.makeMemory()
  const environmentStore = EnvironmentStore.makeMemory()
  const scopedConnectorService = ScopedConnectorService.makeMemory({
    publicOrigin: "https://openagents.com"
  })

  const appendedEvents: Array<{ readonly conversation: string; readonly event: Record<string, unknown> }> = []
  const fakeEventStore = {
    ensureConversation: () => Effect.succeed(undefined),
    appendEvent: (_accountId: string, entry: { readonly conversation: string; readonly event: Record<string, unknown> }) =>
      Effect.sync(() => {
        appendedEvents.push({ conversation: entry.conversation, event: entry.event })
        return { seq: appendedEvents.length }
      })
  } as unknown as SessionEventStoreApi

  const fakeSessionHub = {
    getSnapshot: (conversationId: string) =>
      Effect.sync(() => {
        const lastCompleted = [...appendedEvents]
          .reverse()
          .find((e) => e.conversation === conversationId && e.event["kind"] === "completed")
        const lastUser = [...appendedEvents]
          .reverse()
          .find((e) => e.conversation === conversationId && e.event["kind"] === "user_message")
        return {
          sessionId: conversationId,
          seq: appendedEvents.length,
          status: "ready" as const,
          activeTurn: 0,
          model: "google/gemini-4-neon",
          messages: [
            ...(lastUser
              ? [
                  {
                    id: "m_u1",
                    role: "user" as const,
                    turn: 1,
                    text: String(lastUser.event["text"] ?? ""),
                    thinking: "",
                    tools: [],
                    streaming: false,
                    ending: null
                  }
                ]
              : []),
            ...(lastCompleted
              ? [
                  {
                    id: "m_a1",
                    role: "assistant" as const,
                    turn: 1,
                    text: String(lastCompleted.event["text"] ?? ""),
                    thinking: "",
                    tools: [],
                    streaming: false,
                    ending: "finished"
                  }
                ]
              : [])
          ],
          todos: [],
          pendingPermit: null
        }
      })
  } as unknown as Context.Service.Shape<typeof SessionHub>

  const service = makeChatControlToolServiceImpl({
    actionInvoke,
    teamProjectStore,
    environmentStore,
    scopedConnectorService,
    sessionEventStore: fakeEventStore,
    sessionHub: fakeSessionHub,
    nowMs: () => 1_760_000_000_000
  })

  return {
    actionInvoke,
    service,
    appendedEvents
  }
}

describe("ChatControlToolService — 18 chat-control tools & /settings slash command (#14574)", () => {
  it("registers all 18 openagents.* chat-control tools into ActionInvokeService catalog", async () => {
    const { actionInvoke } = makeHarness()
    const catalog = await Effect.runPromise(
      actionInvoke.exportCatalog({
        caller: TEST_CALLER,
        catalogMode: "all"
      })
    )
    const names = new Set(catalog.actions.map((a) => a.name))
    for (const toolName of CHAT_CONTROL_TOOL_NAMES) {
      expect(names.has(toolName), `missing ${toolName} in ActionInvokeService catalog`).toBe(true)
    }
  })

  it("reads and updates settings via ActionInvokeService with SettingConfirmCard Undo receipts", async () => {
    const { actionInvoke } = makeHarness()

    const initial = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.settings.get",
          options: { version: 1 },
          input: {}
        }
      })
    )
    const initSettings = (initial.result as { readonly settings: Record<string, unknown> }).settings
    expect(initSettings["approvals"]).toBe("ask")
    expect(initSettings["activityLogMode"]).toBe("show_all")

    const updated = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.settings.set",
          options: { version: 1 },
          input: {
            approvals: "auto",
            activityLogMode: "zen",
            notifications: { desktop: false, push: false },
            voice: { enabled: false },
            defaultModel: "anthropic/claude-sonnet-4",
            defaultHost: "mac-studio"
          }
        }
      })
    )
    const res = updated.result as {
      readonly settings: Record<string, unknown>
      readonly changes: ReadonlyArray<ChatSettingChange>
      readonly markdownBlocks: ReadonlyArray<string>
    }
    expect(res.settings["approvals"]).toBe("auto")
    expect(res.settings["activityLogMode"]).toBe("zen")
    expect(res.settings["defaultModel"]).toBe("anthropic/claude-sonnet-4")
    expect(res.settings["defaultHost"]).toBe("mac-studio")
    expect(res.changes.length).toBe(6)

    const approvalChange = res.changes.find((c) => c.key === "approvals")
    expect(approvalChange).toMatchObject({
      setting: "Approvals",
      previousValue: "Ask",
      nextValue: "Auto",
      previousRaw: "ask",
      undoable: true
    })
    expect(res.markdownBlocks.length).toBe(6)
    const extracted = extractChatControlCards(res.markdownBlocks.join("\n"))
    expect(extracted.settingChanges).toHaveLength(6)

    // Invalid approvals mode fails schema validation cleanly
    const badExit = await Effect.runPromiseExit(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.settings.set",
          options: { version: 1 },
          input: { approvals: "yolo" }
        }
      })
    )
    expect(badExit._tag).toBe("Failure")
  })

  it("executes project CRUD (create, list, update, archive) and team + environment flows", async () => {
    const { actionInvoke } = makeHarness()

    // Create team, invite member, switch team
    const createdTeam = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.team.create",
          options: { version: 1 },
          input: { name: "Core Platform", description: "Main engineering team" }
        }
      })
    )
    const teamId = (createdTeam.result as { readonly team: { readonly id: string } }).team.id
    expect(teamId.length).toBeGreaterThan(0)

    const invited = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.team.invite",
          options: { version: 1 },
          input: { teamId, email: "teammate@openagents.com", role: "member" }
        }
      })
    )
    expect((invited.result as { readonly result: { readonly kind: string } }).result.kind).toBe("invited")

    const switched = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.team.switch",
          options: { version: 1 },
          input: { teamId }
        }
      })
    )
    expect((switched.result as { readonly activeTeamId: string }).activeTeamId).toBe(teamId)

    // Create, list, update, archive project
    const createdProj = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.project.create",
          options: { version: 1 },
          input: {
            name: "Chat Control",
            teamId,
            instructions: "Use Darklit tokens only.",
            githubRepo: "OpenAgentsInc/openagents"
          }
        }
      })
    )
    const projectId = (createdProj.result as { readonly project: { readonly id: string } }).project.id

    const updatedProj = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.project.update",
          options: { version: 1 },
          input: { projectId, goal: "Ship S2A chat-first control tools." }
        }
      })
    )
    expect((updatedProj.result as { readonly project: { readonly goal: string } }).project.goal).toBe(
      "Ship S2A chat-first control tools."
    )

    const listedProjs = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.project.list",
          options: { version: 1 },
          input: { teamId }
        }
      })
    )
    expect((listedProjs.result as { readonly count: number }).count).toBe(1)

    const archivedProj = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.project.archive",
          options: { version: 1 },
          input: { projectId, archived: true }
        }
      })
    )
    expect(
      (archivedProj.result as { readonly project: { readonly archived: boolean } }).project.archived
    ).toBe(true)

    // Environments: upsert, list, select
    const upsertedEnv = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.environment.upsert",
          options: { version: 1 },
          input: {
            name: "GPU Sandbox",
            repos: [{ repo: "OpenAgentsInc/openagents" }]
          }
        }
      })
    )
    const envId = (upsertedEnv.result as { readonly environment: { readonly id: string } }).environment.id

    const selectedEnv = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.environment.select",
          options: { version: 1 },
          input: { environmentId: envId }
        }
      })
    )
    expect(
      (selectedEnv.result as { readonly activeEnvironmentId: string }).activeEnvironmentId
    ).toBe(envId)

    const listedEnvs = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.environment.list",
          options: { version: 1 },
          input: {}
        }
      })
    )
    expect(
      (listedEnvs.result as { readonly activeEnvironmentId: string }).activeEnvironmentId
    ).toBe(envId)
  })

  it("generates OAuth ActionCard payload without ever leaking secrets or PKCE verifiers", async () => {
    const { actionInvoke } = makeHarness()
    const started = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.connectors.start_oauth",
          options: { version: 1 },
          input: {
            provider: "google_drive",
            accessMode: "read_only",
            accountHint: "chris@openagents.com"
          }
        }
      })
    )
    const payload = started.result as {
      readonly provider: string
      readonly actionCard: ChatActionCardPayload
      readonly markdownBlock: string
    }
    expect(payload.provider).toBe("google_drive")
    expect(payload.actionCard.kind).toBe("oauth")
    expect(payload.actionCard.title).toBe("Connect Google Drive")
    expect(payload.actionCard.href).toBeDefined()
    expect(payload.actionCard.href?.startsWith("javascript:")).toBe(false)

    // Strict secret-redaction check across the entire serialized envelope
    const serialized = JSON.stringify(started)
    expect(serialized).not.toMatch(/code_verifier|codeVerifier|client_secret|clientSecret|access_token|refresh_token/i)

    // Extract inline block cleanly
    const extracted = extractChatControlCards(payload.markdownBlock)
    expect(extracted.actionCards).toHaveLength(1)
    expect(extracted.actionCards[0]?.title).toBe("Connect Google Drive")
  })

  it("supports local model status, download, select, and sharing controls", async () => {
    const { actionInvoke } = makeHarness()

    const status = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.local_model.status",
          options: { version: 1 },
          input: {}
        }
      })
    )
    const statusRes = status.result as {
      readonly online: boolean
      readonly actionCard?: ChatActionCardPayload
    }
    expect(statusRes.online).toBe(false)
    expect(statusRes.actionCard?.kind).toBe("pair_device")

    const dl = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.local_model.download",
          options: { version: 1 },
          input: { modelId: "qwen4-27b-q4", hostId: "mac-studio" }
        }
      })
    )
    expect((dl.result as { readonly status: string }).status).toBe("queued")

    const sel = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.local_model.select",
          options: { version: 1 },
          input: { modelId: "qwen4-27b-q4", hostId: "mac-studio" }
        }
      })
    )
    expect((sel.result as { readonly activeModelId: string }).activeModelId).toBe("qwen4-27b-q4")

    const share = await Effect.runPromise(
      actionInvoke.invoke({
        caller: TEST_CALLER,
        request: {
          action: "openagents.local_model.sharing",
          options: { version: 1 },
          input: { enabled: true, maxConcurrent: 4 }
        }
      })
    )
    expect(
      (share.result as { readonly sharing: { readonly enabled: boolean; readonly maxConcurrent: number } }).sharing
    ).toEqual({ enabled: true, hostId: "local", maxConcurrent: 4 })
  })

  it("handles /settings slash commands in OAComposer and server session turns", async () => {
    expect(parseLeadingSlashCommand("/settings")).toEqual({ command: "settings", args: "" })
    expect(parseLeadingSlashCommand("/settings approvals auto")).toEqual({
      command: "settings",
      args: "approvals auto"
    })

    const { service } = makeHarness()
    const summarySnap = await Effect.runPromise(
      service.tryHandleSessionSettingsSlash(TEST_CALLER.accountId, "conv_s1", {
        task: "/settings",
        model: "google/gemini-4-neon",
        effort: "low",
        gated: true,
        mode: "auto"
      })
    )
    expect(summarySnap).not.toBeNull()
    const summaryText = summarySnap!.messages[summarySnap!.messages.length - 1]?.text ?? ""
    expect(summaryText).toContain("Current settings")
    expect(summaryText).toContain("Approvals:")
    const summaryCards = extractChatControlCards(summaryText)
    expect(summaryCards.actionCards).toHaveLength(1)
    expect(summaryCards.actionCards[0]?.title).toBe("Add credits")
    expect(summaryText).not.toMatch(/\bsats\b|\bBitcoin\b|\bLightning\b/i)

    const updateSnap = await Effect.runPromise(
      service.tryHandleSessionSettingsSlash(TEST_CALLER.accountId, "conv_s1", {
        task: "/settings approvals auto",
        model: "google/gemini-4-neon",
        effort: "low",
        gated: true,
        mode: "auto"
      })
    )
    expect(updateSnap).not.toBeNull()
    const updateText = updateSnap!.messages[updateSnap!.messages.length - 1]?.text ?? ""
    const updateCards = extractChatControlCards(updateText)
    expect(updateCards.settingChanges).toHaveLength(1)
    expect(updateCards.settingChanges[0]).toMatchObject({
      setting: "Approvals",
      previousValue: "Ask",
      nextValue: "Auto"
    })
  })
})
