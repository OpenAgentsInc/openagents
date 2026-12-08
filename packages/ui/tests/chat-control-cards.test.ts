import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import {
  formatActionCardBlock,
  formatSettingConfirmBlock
} from "@openagentsinc/shared/chat-control-tools.ts"
import {
  ActionCard,
  renderMessageRow,
  resolveActionCardIcon,
  SettingConfirmCard
} from "@openagentsinc/ui/ai"
import { renderView } from "./darklit-helpers.ts"

describe("SettingConfirmCard & ActionCard Darklit inline chat cards (#14574)", () => {
  it("renders SettingConfirmCard and emits Undid on 1-click Undo", async () => {
    const HarnessMsg = UiSchema.TaggedEnum({
      RecordedUndo: {
        id: Schema.String,
        key: Schema.String,
        previousValue: Schema.String
      }
    })
    const Harness = Html.component({
      name: "SettingConfirmCardTestHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({
        undoneKeys: Schema.Array(Schema.String)
      }),
      message: HarnessMsg,
      restore: false
    }).make({
      init: () => ({ undoneKeys: [] }),
      update: {
        RecordedUndo: ($, { key }) =>
          $.evolve({ undoneKeys: [...$.model.undoneKeys, key] })
      },
      view: (h, model) =>
        h.div.children(
          SettingConfirmCard(h, {
            key: "card-1",
            props: {
              change: {
                id: "chg_approvals",
                setting: "Approvals",
                key: "approvals",
                previousValue: "Ask",
                nextValue: "Auto",
                previousRaw: "ask",
                undoable: true
              }
            },
            onEmit: {
              Undid: ({ id, key, previousValue }) =>
                HarnessMsg.RecordedUndo({ id, key, previousValue })
            }
          }),
          h.span
            .attrs({ "data-testid": "undone-log" })
            .children(model.undoneKeys.join(","))
        )
    })

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.expect(Locator.testId("setting-confirm-label")).toHaveText("Approvals")
        yield* play.expect(Locator.testId("setting-confirm-value")).toHaveText("Ask → Auto")

        yield* play.click(Locator.testId("setting-confirm-undo"))
        yield* play.expect(Locator.testId("undone-log")).toHaveText("approvals")
        yield* play.expect(Locator.testId("setting-confirm-value")).toHaveText("Restored to Ask")
        yield* play.expect(Locator.testId("setting-confirm-undone-badge")).toHaveText("Undone")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders ActionCard with href link or callback trigger and rejects unsafe URLs", async () => {
    expect(resolveActionCardIcon("oauth")).toBe("plug")
    expect(resolveActionCardIcon("folder")).toBe("folder")
    expect(resolveActionCardIcon("credits")).toBe("gauge")
    expect(resolveActionCardIcon("pair_device")).toBe("laptop")
    expect(resolveActionCardIcon("sign_in")).toBe("user")

    // 1. Safe external OAuth link card
    const oauthHtml = await renderView((h) =>
      ActionCard(h, {
        key: "oauth",
        props: {
          action: {
            id: "act_drive",
            kind: "oauth",
            title: "Connect Google Drive",
            detail: "Authorize read access to selected folders.",
            actionLabel: "Connect Google Drive",
            href: "https://accounts.google.com/o/oauth2/v2/auth?state=ok",
            external: true,
            provider: "google_drive"
          }
        }
      })
    )
    expect(oauthHtml).toContain("Connect Google Drive")
    expect(oauthHtml).toContain("https://accounts.google.com/o/oauth2/v2/auth?state=ok")
    expect(oauthHtml).toContain("data-testid=\"action-card-primary-link\"")

    // 2. Unsafe javascript: href falls back to button, never renders javascript: link
    const unsafeHtml = await renderView((h) =>
      ActionCard(h, {
        key: "unsafe",
        props: {
          action: {
            id: "act_unsafe",
            kind: "custom",
            title: "Suspicious",
            actionLabel: "Open",
            href: "javascript:alert(1)"
          }
        }
      })
    )
    expect(unsafeHtml).not.toContain("javascript:")
    expect(unsafeHtml).toContain("data-testid=\"action-card-primary-btn\"")

    // 3. Callback action card (e.g., Choose folder) emits Triggered
    const CallbackMsg = UiSchema.TaggedEnum({
      Fired: { actionId: Schema.String, kind: Schema.String }
    })
    const CallbackHarness = Html.component({
      name: "ActionCardCallbackHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({ fired: Schema.String }),
      message: CallbackMsg,
      restore: false
    }).make({
      init: () => ({ fired: "" }),
      update: {
        Fired: ($, { actionId, kind }) => $.evolve({ fired: `${kind}:${actionId}` })
      },
      view: (h, model) =>
        h.div.children(
          ActionCard(h, {
            key: "folder",
            props: {
              action: {
                id: "act_folder",
                kind: "folder",
                title: "Choose folder",
                detail: "Pick a local folder on this Mac.",
                actionLabel: "Choose folder",
                actionId: "native.choose_folder"
              }
            },
            onEmit: {
              Triggered: ({ actionId, kind }) => CallbackMsg.Fired({ actionId, kind })
            }
          }),
          h.span.attrs({ "data-testid": "fired-log" }).children(model.fired)
        )
    })

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(CallbackHarness, {})
        yield* play.expect(Locator.testId("action-card-title")).toHaveText("Choose folder")
        yield* play.click(Locator.testId("action-card-primary-btn"))
        yield* play.expect(Locator.testId("fired-log")).toHaveText("folder:native.choose_folder")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("extracts and renders SettingConfirmCard and ActionCard inline inside MessageRow", async () => {
    const settingBlock = formatSettingConfirmBlock({
      id: "chg_1",
      setting: "Approvals",
      key: "approvals",
      previousValue: "Ask",
      nextValue: "Auto",
      previousRaw: "ask",
      undoable: true
    })
    const creditsBlock = formatActionCardBlock({
      id: "act_credits",
      kind: "credits",
      title: "Add credits",
      detail: "Add USD credits for cloud runs.",
      actionLabel: "Add credits",
      href: "/settings/usage"
    })
    const html = await renderView((h) =>
      renderMessageRow(h, {
        id: "msg_ctrl_1",
        role: "assistant",
        turn: 1,
        text: `Updated your approvals.\n\n${settingBlock}\n\n${creditsBlock}`,
        thinking: "",
        tools: [],
        streaming: false,
        ending: "finished"
      })
    )
    expect(html).toContain("Updated your approvals.")
    expect(html).toContain("data-testid=\"message-setting-confirm-msg_ctrl_1-0\"")
    expect(html).toContain("Ask → Auto")
    expect(html).toContain("data-testid=\"message-action-card-msg_ctrl_1-0\"")
    expect(html).toContain("Add credits")
    expect(html).not.toContain("oa-setting-confirm")
    expect(html).not.toContain("oa-action-card")
    expect(html).not.toMatch(/\bsats\b|\bBitcoin\b|\bLightning\b/i)
  })
})
