// @vitest-environment happy-dom
// Team docs page on the in-memory API: create a doc, type in it, a second
// person sees the text, and share it with named people.
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { UiSchema } from "effect/ui"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import {
  AttachDocEditor,
  createDocEditor,
  createDocEditorState,
  createMemoryTeamDocsApi,
  docSendable
} from "@openagentsinc/ui/docs"
import { TeamDocsPage } from "../client/pages/TeamDocsPage.ts"
import { teamDocsLayersFromApi } from "../client/queries/TeamDocsQueries.ts"

const settle = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

const HostMsg = UiSchema.TaggedEnum({
  Opened: { docId: Schema.String },
  Header: { title: Schema.String, sync: Schema.String },
  ToggledShare: {}
})

/** What the app does around the page: follow `OpenedDoc`, show the header, open Share. */
const Host = Html.component({
  name: "TeamDocsHarness",
  props: Schema.Struct({ docId: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({
    docId: Schema.NullOr(Schema.String),
    title: Schema.String,
    sync: Schema.String,
    shareOpen: Schema.Boolean
  }),
  message: HostMsg
}).make({
  init: ($) => ({ docId: $.props.docId, title: "", sync: "idle", shareOpen: false }),
  update: {
    Opened: ($, { docId }) => $.evolve({ docId }),
    Header: ($, { title, sync }) => $.evolve({ title, sync }),
    ToggledShare: ($) => $.evolve({ shareOpen: !$.model.shareOpen })
  },
  view: (h, model) =>
    h.div(
      h.span.attrs({ "data-testid": "host-doc" }).children(model.docId ?? ""),
      h.span.attrs({ "data-testid": "host-title" }).children(model.title),
      h.span.attrs({ "data-testid": "host-sync" }).children(model.sync),
      h.button.attrs({ type: "button", "data-testid": "host-share" }).on("click", HostMsg.ToggledShare()).children(
        "Share"
      ),
      TeamDocsPage(h, {
        key: `docs-${model.docId ?? "list"}`,
        props: { teamId: "team_a", docId: model.docId, shareOpen: model.shareOpen },
        onEmit: {
          OpenedDoc: ({ docId }) => HostMsg.Opened({ docId }),
          ChangedHeader: ({ title, sync }) => HostMsg.Header({ title, sync }),
          ClosedShare: () => HostMsg.ToggledShare()
        }
      })
    )
})

/** The steps an editor makes when `text` is typed into an empty doc at `version`. */
const typed = (docJson: string, version: number, text: string) => {
  const state = createDocEditorState({ docJson, version, clientId: "client-ada", canWrite: true })
  const sendable = docSendable(state.apply(state.tr.insertText(text, 1)))
  if (sendable === null) throw new Error("nothing to send")
  return sendable
}

describe("Team docs page (HtmlPlay)", () => {
  it.effect("creates a doc, sends typed text, shows it to a second person, and shares with people", () =>
    Effect.gen(function*() {
      const ada = createMemoryTeamDocsApi({ accountId: "acct_ada", accountName: "Ada" })
      ada.setMembers([
        { accountId: "acct_ada", name: "Ada" },
        { accountId: "acct_ben", name: "Ben" },
        { accountId: "acct_cara", name: "Cara" }
      ])
      const ben = ada.as({ accountId: "acct_ben", accountName: "Ben" })

      const docId = yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Host, { docId: null })
        yield* settle
        yield* play.expect(Locator.testId("docs-empty")).toHaveText("No docs")

        // Create opens the new doc.
        yield* play.click(Locator.testId("docs-new"))
        yield* settle
        yield* play.expect(Locator.testId("doc-page")).toExist()
        yield* play.expect(Locator.testId("host-title")).toHaveText("Untitled")
        const ids = yield* Effect.promise(() =>
          new Promise<ReadonlyArray<string>>((resolve) => {
            const stop = ada.watchList("team_a", (docs) => {
              resolve(docs.map((doc) => doc.docId))
              queueMicrotask(() => stop())
            })
          })
        )
        expect(ids.length).toBe(1)
        const created = ids[0]!
        yield* play.expect(Locator.testId("host-doc")).toHaveText(created)
        const detail = yield* Effect.promise(() => ada.get(created))
        expect(detail?.version).toBe(0)

        // Typing: the editor reports unsent steps, the page pushes them.
        const sendable = typed(detail!.docJson, 0, "Launch notes")
        yield* play.mounted(AttachDocEditor, { _tag: "Ready" })
        yield* play.mounted(AttachDocEditor, { _tag: "Sendable", ...sendable })
        yield* play.expect(Locator.testId("host-sync")).toHaveText("saving")
        yield* settle
        const stored = yield* Effect.promise(() => ada.get(created))
        expect(stored?.docJson).toContain("Launch notes")
        expect(stored?.version).toBe(sendable.steps.length)
        yield* play.mounted(AttachDocEditor, { _tag: "Settled" })
        yield* play.expect(Locator.testId("host-sync")).toHaveText("idle")

        // Offline: the steps are kept and sent again.
        ada.setOffline(true)
        const more = typed(stored!.docJson, stored!.version, "Draft: ")
        yield* play.mounted(AttachDocEditor, { _tag: "Sendable", ...more })
        yield* settle
        yield* play.expect(Locator.testId("host-sync")).toHaveText("offline")
        ada.setOffline(false)
        yield* TestClock.adjust("2 seconds")
        yield* settle
        const after = yield* Effect.promise(() => ada.get(created))
        expect(after?.docJson).toContain("Draft: ")

        // Share with people: Ben is checked, Cara is not.
        yield* play.click(Locator.testId("host-share"))
        yield* play.expect(Locator.testId("doc-share-sheet")).toExist()
        yield* play.click(Locator.testId("doc-share-access-people"))
        yield* settle
        yield* play.click(Locator.testId("doc-share-member-acct_ben"))
        yield* settle
        const shared = yield* Effect.promise(() => ada.get(created))
        expect(shared?.access).toBe("people")
        expect(shared?.memberAccountIds).toContain("acct_ben")
        expect(shared?.memberAccountIds).not.toContain("acct_cara")
        return created
      }).pipe(Effect.provide(Layer.mergeAll(TestHost.layer(), teamDocsLayersFromApi(() => ada))))

      // The second person opens the list, then the doc, and reads the text.
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Host, { docId: null })
        yield* settle
        yield* play.click(Locator.testId(`docs-open-${docId}`))
        yield* settle
        yield* play.expect(Locator.testId("doc-editor")).toHaveText(/Launch notes/)
      }).pipe(Effect.provide(Layer.mergeAll(TestHost.layer(), teamDocsLayersFromApi(() => ben))))
    }), 20_000)
})

describe("Doc editor in a DOM", () => {
  const png = () => new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" })

  it("inserts an image node for an image file and shows it once it is uploaded", async () => {
    const host = document.createElement("div")
    document.body.append(host)
    const editor = createDocEditor(host, {
      docJson: "",
      version: 0,
      clientId: "c1",
      canWrite: true,
      images: [],
      ariaLabel: "Doc",
      onSendable: () => {},
      onReload: () => {},
      onImageFile: async () => ({ imageId: "img_1", url: "data:image/png;base64,AA==" })
    })
    editor.insertImageFiles([png()])
    await new Promise((resolve) => setTimeout(resolve, 10))
    const json = JSON.stringify(editor.view.state.doc.toJSON())
    expect(json).toContain("\"type\":\"image\"")
    expect(json).toContain("img_1")
    expect(host.querySelector("figure.oa-doc-figure img")?.getAttribute("src")).toBe("data:image/png;base64,AA==")
    expect(host.querySelector("figcaption.oa-doc-caption")).not.toBeNull()
    editor.destroy()
  })

  it("blocks edits and image files when the person cannot write", async () => {
    const host = document.createElement("div")
    document.body.append(host)
    let asked = 0
    const editor = createDocEditor(host, {
      docJson: "",
      version: 0,
      clientId: "c1",
      canWrite: false,
      images: [],
      ariaLabel: "Doc",
      onSendable: () => {},
      onReload: () => {},
      onImageFile: async () => {
        asked += 1
        return { imageId: "img_1" }
      }
    })
    const before = JSON.stringify(editor.view.state.doc.toJSON())
    editor.view.dispatch(editor.view.state.tr.insertText("nope", 1))
    editor.insertImageFiles([png()])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(JSON.stringify(editor.view.state.doc.toJSON())).toBe(before)
    expect(asked).toBe(0)
    expect(editor.view.dom.getAttribute("contenteditable")).toBe("false")
    editor.destroy()
  })
})
