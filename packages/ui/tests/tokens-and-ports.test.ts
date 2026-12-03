import { Effect, Schema } from "effect"
import { Html, HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import {
  primitiveButton,
  primitiveInput,
  primitiveSelect,
  primitiveTextarea
} from "../src/primitives/index.ts"
import {
  getUiStorage,
  resetUiHttpTransportForTests,
  resetUiStoragePortForTests,
  setUiHttpTransport,
  setUiStoragePort,
  uiFetch
} from "../src/dom/index.ts"
import {
  buildThemedBaseStyleTag,
  buildThemedHtmlDocument,
  DEFAULT_COLOR_THEME_ID,
  getThemedHtmlTokens,
  UI_COLOR_THEMES
} from "../src/tokens/index.ts"

describe("@openagentsinc/ui tokens & dom ports", () => {
  it("builds Institute Noir themed HTML documents and style tags from UI_COLOR_THEMES", () => {
    expect(UI_COLOR_THEMES.length).toBe(8)
    const tokens = getThemedHtmlTokens(DEFAULT_COLOR_THEME_ID)
    expect(tokens.surface).toBe("#09090a")
    expect(tokens.ink).toBe("#f3f2ee")
    expect(tokens.colorScheme).toBe("dark")

    const styleTag = buildThemedBaseStyleTag({ bodyPadding: "12px" })
    expect(styleTag).toContain("--color-surface:#09090a")
    expect(styleTag).toContain("--color-text:#f3f2ee")
    expect(styleTag).toContain("padding:12px")

    const doc = buildThemedHtmlDocument({
      title: "OAuth <Done>",
      bodyHtml: "<main>ok</main>"
    })
    expect(doc).toContain('data-color-theme="institute-noir"')
    expect(doc).toContain("<title>OAuth &lt;Done&gt;</title>")
    expect(doc).toContain("<body><main>ok</main></body>")
  })

  it("routes uiFetch through injectable UiHttpTransport", async () => {
    const calls: Array<string> = []
    setUiHttpTransport((async (input: RequestInfo | URL) => {
      calls.push(String(input))
      return new Response("ok", { status: 200 })
    }) as typeof fetch)
    try {
      const res = await uiFetch("/api/health")
      expect(res.status).toBe(200)
      expect(calls).toEqual(["/api/health"])
    } finally {
      resetUiHttpTransportForTests()
    }
  })

  it("routes getUiStorage through injectable UiStoragePort", () => {
    const map = new Map<string, string>()
    setUiStoragePort({
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v)
      },
      removeItem: (k) => {
        map.delete(k)
      }
    })
    try {
      const storage = getUiStorage()
      expect(storage).not.toBeNull()
      storage?.setItem("oa.test", "1")
      expect(storage?.getItem("oa.test")).toBe("1")
      storage?.removeItem?.("oa.test")
      expect(storage?.getItem("oa.test")).toBeNull()
    } finally {
      resetUiStoragePortForTests()
    }
  })

  it("exposes accessible ControlPrimitives (button defaults to type='button', input/textarea/select)", async () => {
    const Demo = Html.component({
      name: "ControlPrimitivesDemo",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: {},
      view: (h) =>
        h.div.children(
          primitiveButton(h).class("test-btn").children("Click"),
          primitiveInput(h).attrs({ type: "search", placeholder: "Find" }),
          primitiveTextarea(h).attrs({ rows: "2" }),
          primitiveSelect(h).children(h.option.attrs({ value: "a" }).children("A"))
        )
    })
    const result = await Effect.runPromise(HtmlServer.renderToHtml(Demo, {}))
    expect(result.html).toContain('<button type="button" class="test-btn">Click</button>')
    expect(result.html).toContain('<input type="search" placeholder="Find">')
    expect(result.html).toContain('<textarea rows="2"></textarea>')
    expect(result.html).toContain('<select><option value="a">A</option></select>')
  })
})
