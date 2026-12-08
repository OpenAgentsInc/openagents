// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { createDocEditor } from "@openagentsinc/ui/docs"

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
