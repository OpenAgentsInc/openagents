// @vitest-environment happy-dom
import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { afterEach, describe, expect, it, vi } from "vitest"
import { CodeBlock } from "../src/CodeBlock.ts"
import { copyTextToClipboard } from "../src/dom/clipboard.ts"
import { MarkdownView } from "../src/Markdown.ts"

const NoopMsg = UiSchema.TaggedEnum({ Noop: {} })
const EmptyModel = Schema.Struct({})

const MarkdownHarness = Html.component({
  name: "MarkdownCopyHarness",
  props: Schema.Struct({
    content: Schema.String,
    copyKey: Schema.optional(Schema.String),
    showCopyButton: Schema.optional(Schema.Boolean),
    streaming: Schema.optional(Schema.Boolean)
  }),
  model: EmptyModel,
  message: NoopMsg,
  restore: false
}).make({
  init: () => ({}),
  update: { Noop: ($) => $.model },
  view: (h) =>
    MarkdownView(h, {
      content: h.props.content,
      copyKey: h.props.copyKey,
      showCopyButton: h.props.showCopyButton,
      streaming: h.props.streaming
    })
})

const CodeBlockHarness = Html.component({
  name: "CodeBlockCopyHarness",
  props: Schema.Struct({
    code: Schema.String,
    language: Schema.optional(Schema.String),
    showCopyButton: Schema.optional(Schema.Boolean)
  }),
  model: EmptyModel,
  message: NoopMsg,
  restore: false
}).make({
  init: () => ({}),
  update: { Noop: ($) => $.model },
  view: (h) =>
    CodeBlock(h, {
      code: h.props.code,
      language: h.props.language,
      showCopyButton: h.props.showCopyButton
    })
})

let mountSeq = 0
const mountInDom = <Props>(
  component: Parameters<typeof BrowserHost.mount>[0],
  props: Props
) =>
  Effect.gen(function*() {
    const root = document.createElement("div")
    document.body.appendChild(root)
    yield* Effect.addFinalizer(() => Effect.sync(() => root.remove()))
    yield* Layer.build(
      BrowserHost.mount(component as any, props as any, root, {
        head: false,
        key: `mount-${++mountSeq}`
      })
    )
    return root
  })

const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 10))

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard")

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ""
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor)
  } else {
    Reflect.deleteProperty(navigator, "clipboard")
  }
})

describe("Markdown & CodeBlock top-right copy button", () => {
  it("renders a top-right copy button on fenced markdown and code blocks even without copyKey and copies exact contents", async () => {
    const written: Array<string> = []
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn((text: string) => {
          written.push(text)
          return Promise.resolve()
        })
      }
    })

    const markdownSample = [
      "Here is the snippet:",
      "",
      "```markdown",
      "# Launch Plan",
      "- Ship copy button",
      "```",
      "",
      "```ts",
      "export const answer = 42",
      "```",
      "",
      "```",
      "plain unlabeled block",
      "```"
    ].join("\n")

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const root = yield* mountInDom(MarkdownHarness, {
            content: markdownSample
          })

          const copyButtons = Array.from(
            root.querySelectorAll<HTMLButtonElement>('[data-testid="oa-codeblock-copy"]')
          )
          expect(copyButtons).toHaveLength(3)
          expect(copyButtons[0]?.getAttribute("aria-label")).toBe("Copy markdown")
          expect(copyButtons[1]?.getAttribute("aria-label")).toBe("Copy code")
          expect(copyButtons[2]?.getAttribute("aria-label")).toBe("Copy code")

          // Labeled blocks use `.oa-codeblock-header` (language top-left, copy top-right);
          // unlabeled block uses `.oa-codeblock-copy-floating` at top-right inside `.oa-codeblock`.
          expect(copyButtons[0]?.closest(".oa-codeblock-header")?.textContent).toContain("markdown")
          expect(copyButtons[1]?.closest(".oa-codeblock-header")?.textContent).toContain("typescript")
          expect(copyButtons[2]?.closest(".oa-codeblock-copy-floating")).not.toBeNull()

          copyButtons[0]!.click()
          yield* Effect.promise(flushAsync)
          expect(written[0]).toBe("# Launch Plan\n- Ship copy button")
          expect(copyButtons[0]?.hasAttribute("data-copied")).toBe(true)
          expect(copyButtons[0]?.getAttribute("aria-label")).toBe("Copied")

          copyButtons[1]!.click()
          yield* Effect.promise(flushAsync)
          expect(written[1]).toBe("export const answer = 42")

          copyButtons[2]!.click()
          yield* Effect.promise(flushAsync)
          expect(written[2]).toBe("plain unlabeled block")
        })
      )
    )
  })

  it("renders top-right copy buttons while streaming MarkdownView", async () => {
    const written: Array<string> = []
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn((text: string) => {
          written.push(text)
          return Promise.resolve()
        })
      }
    })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const root = yield* mountInDom(MarkdownHarness, {
            content: "```markdown\n# Streaming Doc\n```",
            streaming: true
          })

          const btn = root.querySelector<HTMLButtonElement>('[data-testid="oa-codeblock-copy"]')
          expect(btn).not.toBeNull()
          btn!.click()
          yield* Effect.promise(flushAsync)
          expect(written[0]).toBe("# Streaming Doc")
        })
      )
    )
  })

  it("supports showCopyButton: false opt-out on MarkdownView", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const root = yield* mountInDom(MarkdownHarness, {
            content: "```markdown\n# Hidden copy\n```",
            showCopyButton: false
          })
          expect(root.querySelectorAll('[data-testid="oa-codeblock-copy"]')).toHaveLength(0)
        })
      )
    )
  })

  it("renders top-right copy button on CodeBlock for markdown and unlabeled code and copies to clipboard", async () => {
    const written: Array<string> = []
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn((text: string) => {
          written.push(text)
          return Promise.resolve()
        })
      }
    })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const mdRoot = yield* mountInDom(CodeBlockHarness, {
            code: "## Title\nBody",
            language: "md"
          })
          const mdBtn = mdRoot.querySelector<HTMLButtonElement>('[data-testid="oa-codeblock-copy"]')
          expect(mdBtn).not.toBeNull()
          expect(mdBtn?.getAttribute("aria-label")).toBe("Copy markdown")
          expect(mdRoot.querySelector(".oa-codeblock-header")?.textContent).toContain("markdown")
          mdBtn!.click()
          yield* Effect.promise(flushAsync)
          expect(written[0]).toBe("## Title\nBody")

          const plainRoot = yield* mountInDom(CodeBlockHarness, {
            code: "echo hi"
          })
          const plainBtn = plainRoot.querySelector<HTMLButtonElement>('[data-testid="oa-codeblock-copy"]')
          expect(plainBtn).not.toBeNull()
          expect(plainBtn?.closest(".oa-codeblock-copy-floating")).not.toBeNull()
          plainBtn!.click()
          yield* Effect.promise(flushAsync)
          expect(written[1]).toBe("echo hi")
        })
      )
    )
  })

  it("falls back to document.execCommand('copy') when navigator.clipboard is unavailable or rejects", async () => {
    const execSpy = vi.fn(() => true)
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execSpy
    })

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined
    })
    expect(await copyTextToClipboard("fallback-missing")).toBe(true)
    expect(execSpy).toHaveBeenCalledWith("copy")

    execSpy.mockClear()
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn(() => Promise.reject(new Error("permission denied")))
      }
    })
    expect(await copyTextToClipboard("fallback-rejected")).toBe(true)
    expect(execSpy).toHaveBeenCalledWith("copy")
  })
})
