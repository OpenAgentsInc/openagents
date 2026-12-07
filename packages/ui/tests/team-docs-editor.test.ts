import { describe, expect, it } from "vitest"
import type { EditorState } from "prosemirror-state"
import { TextSelection } from "prosemirror-state"
import { EMPTY_TEAM_DOC_JSON, type TeamDocStepsSince } from "@openagentsinc/shared/team-docs.ts"
import { createMemoryTeamDocsApi, type TeamDocsApi } from "../src/docs/TeamDocsApi.ts"
import {
  createDocEditorState,
  docCanWrite,
  docPlainText,
  docSendable,
  docVersion,
  insertDocImage,
  linkPasteTransaction,
  receiveDocSteps,
  setDocCanWrite,
  setDocLink,
  toggleDocMark
} from "../src/docs/docEditorState.ts"
import { formatDocTime } from "../src/docs/DocViews.ts"

/** Lets queued watcher callbacks and resolved promises run. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

/**
 * One editor on the wire, without a DOM: the same loop the page runs. It
 * subscribes to `stepsSince`, applies what arrives, and pushes its unconfirmed
 * steps one push at a time. A refused push waits for the next steps.
 */
const connect = async (api: TeamDocsApi, docId: string, clientId: string) => {
  const detail = await api.get(docId)
  if (detail === null) throw new Error("doc not found")
  const client = {
    state: createDocEditorState({
      docJson: detail.docJson,
      version: detail.version,
      clientId,
      canWrite: detail.canWrite
    }),
    pushing: false,
    reloads: 0,
    paused: false,
    type: (text: string, pos?: number) => {
      const at = pos ?? client.state.selection.from
      client.state = client.state.apply(client.state.tr.insertText(text, at))
      void client.flush()
    },
    flush: async () => {
      if (client.pushing || client.paused) return
      const sendable = docSendable(client.state)
      if (sendable === null) return
      client.pushing = true
      try {
        const result = await api.pushSteps({ docId, ...sendable })
        client.pushing = false
        // Refused: the newer steps arrive through the watch, which flushes again.
        if (!result.ok) return
      } catch {
        client.pushing = false
      }
    },
    receive: (batch: TeamDocStepsSince) => {
      const result = receiveDocSteps(client.state, batch)
      if (result._tag === "applied") client.state = client.state.apply(result.tr)
      if (result._tag === "reload") client.reloads += 1
      void client.flush()
    }
  }
  api.watchSteps(docId, detail.version, client.receive)
  await settle()
  return client
}

const text = (state: EditorState): string => docPlainText(state)

describe("team docs: the editor state (#14466)", () => {
  it("two editors converge after concurrent edits through one authority", async () => {
    const api = createMemoryTeamDocsApi({ now: () => 1000 })
    const { docId } = await api.create({ teamId: "team_a", title: "Plan", access: "team", memberAccountIds: [] })
    const alice = await connect(api, docId, "alice")
    const bob = await connect(api.as({ accountId: "acct_bob", accountName: "Bob" }), docId, "bob")

    // Both type into the same empty paragraph before either hears the other.
    alice.paused = true
    bob.paused = true
    alice.type("Hello", 1)
    bob.type("World", 1)
    alice.type(" there", 6)
    alice.paused = false
    bob.paused = false
    await Promise.all([alice.flush(), bob.flush()])
    await settle()
    await settle()

    const stored = await api.get(docId)
    expect(text(alice.state)).toBe(text(bob.state))
    expect(JSON.stringify(alice.state.doc.toJSON())).toBe(stored?.docJson)
    expect(text(alice.state)).toContain("Hello there")
    expect(text(alice.state)).toContain("World")
    expect(docVersion(alice.state)).toBe(stored?.version)
    expect(docVersion(bob.state)).toBe(stored?.version)
    expect(docSendable(alice.state)).toBeNull()
    expect(docSendable(bob.state)).toBeNull()
    expect(alice.reloads + bob.reloads).toBe(0)
  })

  it("keeps typed text while pushes fail and sends it when the server is back", async () => {
    const api = createMemoryTeamDocsApi({ now: () => 1000 })
    const { docId } = await api.create({ teamId: "team_a", title: "Plan", access: "team", memberAccountIds: [] })
    const alice = await connect(api, docId, "alice")
    api.setOffline(true)
    alice.type("Typed offline", 1)
    await settle()
    expect(docSendable(alice.state)?.steps.length).toBeGreaterThan(0)
    expect((await api.get(docId))?.version).toBe(0)

    api.setOffline(false)
    await alice.flush()
    await settle()
    expect(docSendable(alice.state)).toBeNull()
    expect((await api.get(docId))?.docJson).toContain("Typed offline")
  })

  it("asks for a reload when the content is replaced", async () => {
    const api = createMemoryTeamDocsApi({ now: () => 1000 })
    const { docId } = await api.create({ teamId: "team_a", title: "Plan", access: "team", memberAccountIds: [] })
    const alice = await connect(api, docId, "alice")
    api.replaceContent(
      docId,
      JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "New" }] }] })
    )
    await settle()
    expect(alice.reloads).toBe(1)
  })

  it("inserts an image node where an upload lands", () => {
    const state = createDocEditorState({ docJson: EMPTY_TEAM_DOC_JSON, version: 0, clientId: "a", canWrite: true })
    const next = state.apply(insertDocImage(state, { imageId: "img_1", alt: "chart.png" }, 1))
    const first = next.doc.firstChild
    expect(first?.type.name).toBe("image")
    expect(first?.attrs["imageId"]).toBe("img_1")
    // A paragraph follows, so there is a place to type after the image.
    expect(next.doc.lastChild?.type.name).toBe("paragraph")
    expect(docSendable(next)?.steps.length).toBeGreaterThan(0)
  })

  it("blocks edits while read-only and still applies other people's steps", async () => {
    const api = createMemoryTeamDocsApi({ now: () => 1000 })
    const { docId } = await api.create({ teamId: "team_a", title: "Plan", access: "team", memberAccountIds: [] })
    const writer = await connect(api, docId, "writer")
    const viewer = await connect(api.as({ accountId: "acct_v", accountName: "Vera", viewer: true }), docId, "viewer")
    expect(docCanWrite(viewer.state)).toBe(false)

    viewer.type("nope", 1)
    expect(text(viewer.state)).toBe("")
    expect(docSendable(viewer.state)).toBeNull()

    writer.type("From the writer", 1)
    await settle()
    await settle()
    expect(text(viewer.state)).toBe("From the writer")

    viewer.state = viewer.state.apply(setDocCanWrite(viewer.state, true))
    viewer.state = viewer.state.apply(viewer.state.tr.insertText("!", 1))
    expect(text(viewer.state)).toBe("!From the writer")
  })

  it("turns a pasted address into a link and toggles marks", () => {
    const base = createDocEditorState({
      docJson: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "read this" }] }] }),
      version: 0,
      clientId: "a",
      canWrite: true
    })
    const selected = base.apply(base.tr.setSelection(TextSelection.create(base.doc, 6, 10)))
    const linked = selected.apply(linkPasteTransaction(selected, "https://openagents.com/docs")!)
    expect(JSON.stringify(linked.doc.toJSON())).toContain("\"href\":\"https://openagents.com/docs\"")
    expect(linkPasteTransaction(selected, "not a link")).toBeNull()

    let bold = selected
    toggleDocMark("strong")(selected, (tr) => { bold = selected.apply(tr) })
    expect(JSON.stringify(bold.doc.toJSON())).toContain("\"type\":\"strong\"")

    let unsafe = selected
    expect(setDocLink("javascript:alert(1)")(selected, (tr) => { unsafe = selected.apply(tr) })).toBe(false)
    expect(JSON.stringify(unsafe.doc.toJSON())).not.toContain("javascript")
  })

  it("formats list times from two given instants", () => {
    const now = Date.UTC(2026, 11, 7, 12)
    expect(formatDocTime(now - 20_000, now)).toBe("now")
    expect(formatDocTime(now - 5 * 60_000, now)).toBe("5m")
    expect(formatDocTime(now - 3 * 3_600_000, now)).toBe("3h")
    expect(formatDocTime(now - 2 * 86_400_000, now)).toBe("2d")
  })
})
