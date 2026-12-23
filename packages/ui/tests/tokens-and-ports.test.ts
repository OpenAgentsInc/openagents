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
  it("builds Darklit, Arcade, and Psionic themed HTML documents and style tags", () => {
    expect(UI_COLOR_THEMES.map((theme) => theme.id)).toEqual(["darklit", "arcade", "psionic"])
    const tokens = getThemedHtmlTokens(DEFAULT_COLOR_THEME_ID)
    expect(tokens.surface).toBe("#000000")
    expect(tokens.ink).toBe("#f5f5f7")
    expect(tokens.inkMuted).toBe("#78787e")
    expect(tokens.colorScheme).toBe("dark")
    // A retired theme id still yields Darklit.
    expect(getThemedHtmlTokens("light")).toEqual(tokens)

    const arcadeTokens = getThemedHtmlTokens("arcade")
    expect(arcadeTokens.themeId).toBe("arcade")
    expect(arcadeTokens.surface).toBe("#030303")
    expect(arcadeTokens.ink).toBe("#f4f2f1")
    expect(arcadeTokens.colorScheme).toBe("dark")

    const arcadeDoc = buildThemedHtmlDocument({
      title: "Arcade HUD",
      bodyHtml: "<main>hud</main>",
      themeId: "arcade"
    })
    expect(arcadeDoc).toContain('data-theme="dark" data-color-theme="arcade"')
    expect(arcadeDoc).toContain('<meta name="theme-color" content="#030303" />')
    expect(arcadeDoc).toContain("--oa-void:#030303")

    const styleTag = buildThemedBaseStyleTag({ bodyPadding: "12px" })
    expect(styleTag).toContain("--oa-void:#000000")
    expect(styleTag).toContain("--color-surface:var(--oa-void)")
    expect(styleTag).toContain("--color-text:var(--oa-ink-primary)")
    expect(styleTag).toContain('--font-sans:"Psionic Sans"')
    expect(styleTag).toContain('font-feature-settings:"kern" 1')
    expect(styleTag).toContain("padding:12px")
    expect(styleTag).toContain("outline:1px solid var(--color-ring)")
    // Injected into third-party frames, so the document keeps scrolling.
    expect(styleTag).not.toContain("position:fixed")
    expect(styleTag).not.toMatch(/prefers-color-scheme|color-scheme:light/)

    const doc = buildThemedHtmlDocument({
      title: "OAuth <Done>",
      bodyHtml: "<main>ok</main>"
    })
    expect(doc).toContain('data-theme="dark" data-color-theme="darklit"')
    expect(doc).toContain('<meta name="theme-color" content="#000000" />')
    expect(doc).toContain("<title>OAuth &lt;Done&gt;</title>")
    expect(doc).toContain("<body><main>ok</main></body>")
    // Fixed viewport: html never scrolls, body is the one scroll container.
    expect(doc).toContain("html{height:100%;overflow:hidden;overscroll-behavior:none;}")
    expect(doc).toContain(
      "body{position:fixed;inset:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:none;}"
    )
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
