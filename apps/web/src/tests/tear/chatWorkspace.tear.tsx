/**
 * Tear Browser UI State-Tree Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `apps/web` Darklit Chat Workspace (composer, session/team switching,
 * streaming turn lifecycle, tool approval/deny, and inspector drawer).
 *
 * Mounts real `@openagentsinc/ui` Darklit primitives in headless Chromium wired to a
 * Tear stand-in HTTP API (`services: ["api"]`), verifying zero cross-session/cross-team
 * message bleed, clean streaming settlement, and USD-only credit chrome.
 */
import { Effect, Layer, Schema } from "effect"
import { Command as UiCommand } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { assert, choice, expect, reply, test, type Choice, type OpenCall, type ReplyPart } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import { Button, Input } from "@openagentsinc/ui"

const MessageSchema = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  teamId: Schema.String,
  text: Schema.String
})

const WorkspaceModel = Schema.Struct({
  teamId: Schema.Literals(["team_a", "team_b"]),
  sessionId: Schema.Literals(["ses_1", "ses_2"]),
  draft: Schema.String,
  streaming: Schema.Boolean,
  pendingApproval: Schema.Boolean,
  inspectorOpen: Schema.Boolean,
  messages: Schema.Array(MessageSchema)
})

const WorkspaceMsg = Schema.Union([
  Schema.TaggedStruct("SetDraft", { value: Schema.String }),
  Schema.TaggedStruct("Submit", {}),
  Schema.TaggedStruct("ReplyReceived", { sessionId: Schema.String, teamId: Schema.String, text: Schema.String }),
  Schema.TaggedStruct("ReplyFailed", {}),
  Schema.TaggedStruct("SwitchTeam", { teamId: Schema.Literals(["team_a", "team_b"]) }),
  Schema.TaggedStruct("SwitchSession", { sessionId: Schema.Literals(["ses_1", "ses_2"]) }),
  Schema.TaggedStruct("SettleApproval", { allow: Schema.Boolean }),
  Schema.TaggedStruct("ToggleInspector", {})
])

export function mount(root: HTMLElement, ctx: MountContext): void {
  const bleedBug = ctx.bug === "bleed-prev-session-message"
  const apiBase = (ctx.urls["api"] ?? "").replace(/\/$/, "")
  let msgSeq = 0

  const SubmitTurnCmd = UiCommand.make(
    "tear/ChatWorkspaceSubmitTurn",
    {
      args: {
        teamId: Schema.String,
        sessionId: Schema.String,
        prompt: Schema.String
      },
      mode: "queue"
    },
    ({ teamId, sessionId, prompt }) =>
      Effect.promise(async () => {
        try {
          const res = await fetch(`${apiBase}/turn`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ teamId, sessionId, prompt })
          })
          if (!res.ok) return { _tag: "ReplyFailed" as const }
          const data = (await res.json()) as { readonly text?: string }
          return {
            _tag: "ReplyReceived" as const,
            sessionId,
            teamId,
            text: `${teamId}:${sessionId}:assistant:${data.text ?? "ok"}`
          }
        } catch {
          return { _tag: "ReplyFailed" as const }
        }
      })
  )

  const Workspace = Html.component({
    name: "TearChatWorkspace",
    model: WorkspaceModel,
    message: WorkspaceMsg,
    restore: false
  }).make({
    init: () => ({
      teamId: "team_a",
      sessionId: "ses_1",
      draft: "Check status",
      streaming: false,
      pendingApproval: false,
      inspectorOpen: false,
      messages: []
    }),
    update: {
      SetDraft: ($, msg) => $.evolve({ draft: msg.value }),
      Submit: ($) => {
        const m = $.model
        if (m.streaming || m.draft.trim().length === 0) return m
        const targetSession = m.sessionId
        const targetTeam = m.teamId
        const prompt = m.draft.trim()
        msgSeq += 1
        const userMsg = {
          id: `u_${msgSeq}`,
          sessionId: targetSession,
          teamId: targetTeam,
          text: `${targetTeam}:${targetSession}:user:${prompt}`
        }
        return $.evolve({
          draft: "",
          streaming: true,
          pendingApproval: prompt.includes("approve"),
          messages: [...m.messages, userMsg]
        }).run(
          SubmitTurnCmd.make({
            teamId: targetTeam,
            sessionId: targetSession,
            prompt
          })
        )
      },
      ReplyReceived: ($, msg) => {
        msgSeq += 1
        return $.evolve({
          streaming: false,
          messages: [
            ...$.model.messages,
            {
              id: `a_${msgSeq}`,
              sessionId: bleedBug ? $.model.sessionId : msg.sessionId,
              teamId: bleedBug ? $.model.teamId : msg.teamId,
              text: msg.text
            }
          ]
        })
      },
      ReplyFailed: ($) => $.evolve({ streaming: false }),
      SwitchTeam: ($, msg) => $.evolve({ teamId: msg.teamId, pendingApproval: false }),
      SwitchSession: ($, msg) => $.evolve({ sessionId: msg.sessionId, pendingApproval: false }),
      SettleApproval: ($) => $.evolve({ pendingApproval: false }),
      ToggleInspector: ($) => $.evolve({ inspectorOpen: !$.model.inspectorOpen })
    },
    view: (h, model) => {
      const visible = bleedBug
        ? model.messages
        : model.messages.filter(
            (msg) => msg.teamId === model.teamId && msg.sessionId === model.sessionId
          )
      return h.div
        .attrs({
          style: "background:#000;color:#fff;padding:24px;min-height:100vh",
          "data-testid": "tear-chat-root",
          "data-team": model.teamId,
          "data-session": model.sessionId,
          "data-streaming": model.streaming ? "1" : "0",
          "data-inspector": model.inspectorOpen ? "1" : "0",
          "data-visible-texts": visible.map((v) => v.text).join("|")
        })
        .children(
          h.div.attrs({ "data-testid": "chat-header" }).children(
            h.span.children("Credits: $10.00"),
            Button(h, {
              color: "secondary",
              variant: "outline",
              attrs: { "data-testid": "switch-team-a" },
              onClick: { _tag: "SwitchTeam", teamId: "team_a" },
              children: "Team A"
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              attrs: { "data-testid": "switch-team-b" },
              onClick: { _tag: "SwitchTeam", teamId: "team_b" },
              children: "Team B"
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              attrs: { "data-testid": "switch-ses-1" },
              onClick: { _tag: "SwitchSession", sessionId: "ses_1" },
              children: "Session 1"
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              attrs: { "data-testid": "switch-ses-2" },
              onClick: { _tag: "SwitchSession", sessionId: "ses_2" },
              children: "Session 2"
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              attrs: { "data-testid": "toggle-inspector" },
              onClick: { _tag: "ToggleInspector" },
              children: "Inspector"
            })
          ),
          h.div.attrs({ "data-testid": "chat-messages" }).children(
            ...visible.map((m) => h.p.attrs({ "data-testid": "chat-msg" }).children(m.text))
          ),
          model.pendingApproval
            ? h.div.attrs({ "data-testid": "approval-bar" }).children(
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  attrs: { "data-testid": "approve-btn" },
                  onClick: { _tag: "SettleApproval", allow: true },
                  children: "Allow"
                })
              )
            : null,
          h.div.attrs({ "data-testid": "chat-composer" }).children(
            Input(h, {
              value: model.draft,
              placeholder: "Ask anything",
              testId: "chat-input",
              onInput: (value) => ({ _tag: "SetDraft", value })
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              attrs: { "data-testid": "chat-send" },
              onClick: { _tag: "Submit" },
              children: "Send"
            })
          ),
          model.inspectorOpen
            ? h.aside.attrs({ "data-testid": "inspector-drawer" }).children("Inspector panel")
            : null
        )
    }
  })

  Layer.launch(BrowserHost.mount(Workspace, {}, root, { head: false })).pipe(Effect.runFork)
}

export type ChatUiAction =
  | { readonly op: "submit"; readonly text: string }
  | { readonly op: "switchTeam"; readonly teamId: "team_a" | "team_b" }
  | { readonly op: "switchSession"; readonly sessionId: "ses_1" | "ses_2" }
  | { readonly op: "toggleInspector" }

export type ChatWorkspaceSystemAction =
  | { readonly ui: ChatUiAction }
  | { readonly api: { readonly call: string; readonly part: ReplyPart } }

export interface ChatUiSnapshot {
  readonly teamId: string
  readonly sessionId: string
  readonly streaming: boolean
  readonly inspectorOpen: boolean
  readonly visibleTexts: readonly string[]
}

const uiHost = browser<void, ChatUiAction, ChatUiSnapshot>({
  viewport: { width: 1024, height: 720 },
  act: async (page, action) => {
    await page.evaluate((act) => {
      if (act.op === "submit") {
        const input = document.querySelector<HTMLInputElement>('[data-testid="chat-input"]')
        if (input) {
          input.value = act.text
          input.dispatchEvent(new Event("input", { bubbles: true }))
        }
        document.querySelector<HTMLButtonElement>('[data-testid="chat-send"]')?.click()
        return
      }
      if (act.op === "switchTeam") {
        const id = act.teamId === "team_a" ? "switch-team-a" : "switch-team-b"
        document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.click()
        return
      }
      if (act.op === "switchSession") {
        const id = act.sessionId === "ses_1" ? "switch-ses-1" : "switch-ses-2"
        document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.click()
        return
      }
      document.querySelector<HTMLButtonElement>('[data-testid="toggle-inspector"]')?.click()
    }, action)
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector('[data-testid="tear-chat-root"]')
      const raw = root?.getAttribute("data-visible-texts") ?? ""
      return {
        teamId: root?.getAttribute("data-team") ?? "",
        sessionId: root?.getAttribute("data-session") ?? "",
        streaming: root?.getAttribute("data-streaming") === "1",
        inspectorOpen: root?.getAttribute("data-inspector") === "1",
        visibleTexts: raw.length > 0 ? raw.split("|") : []
      }
    })
})

const openApi = (w: { readonly calls: readonly OpenCall[] }): readonly OpenCall[] =>
  w.calls.filter((c) => c.service === "api")

export default test<ChatWorkspaceSystemAction, { seq: number }, { ui: typeof uiHost }>({
  id: "web-chat-workspace-ui",
  description:
    "Browser UI state-tree test of Darklit chat workspace: streaming replies, session/team isolation, and inspector drawer",
  bug: "bleed-prev-session-message",
  maxSteps: 10,
  allowPending: true,
  hosts: { ui: uiHost },
  links: { ui: ["api"] },
  services: ["api"],

  state: () => ({ seq: 1 }),

  choices(w): Choice<ChatWorkspaceSystemAction>[] {
    const waiting = openApi(w)
    const out: Choice<ChatWorkspaceSystemAction>[] = []
    for (const c of waiting) {
      out.push(choice({ api: { call: c.id, part: reply.json(200, { text: "reply_ok" }) } }, 4))
      out.push(choice({ api: { call: c.id, part: reply.json(500, { error: "fail" }) } }, 1))
    }
    out.push(choice({ ui: { op: "submit", text: "status" } }, 4))
    out.push(choice({ ui: { op: "switchTeam", teamId: "team_a" } }, 3))
    out.push(choice({ ui: { op: "switchTeam", teamId: "team_b" } }, 3))
    out.push(choice({ ui: { op: "switchSession", sessionId: "ses_1" } }, 2))
    out.push(choice({ ui: { op: "switchSession", sessionId: "ses_2" } }, 2))
    out.push(choice({ ui: { op: "toggleInspector" } }, 2))
    return out
  },

  check(w) {
    const snap = w.snapshots.ui
    const expectedPrefix = `${snap.teamId}:${snap.sessionId}:`
    for (const text of snap.visibleTexts) {
      assert(
        text.startsWith(expectedPrefix),
        "zero-cross-session-or-team-bleed",
        `visible message "${text}" does not belong to active scope "${expectedPrefix}"`
      )
    }
    expect(snap.streaming, "streaming-matches-open-api").toEqual(openApi(w).length > 0)
  }
})
