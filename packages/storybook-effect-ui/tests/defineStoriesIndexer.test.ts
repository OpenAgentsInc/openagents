import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ButtonStoryFile from "../../ui/src/Button.stories.ts"
import InputStoryFile from "../../ui/src/Input.stories.ts"
import { countStoryWords as libraryCountStoryWords } from "../../ui/src/library/story.ts"
import RingGlyphStoryFile from "../../ui/src/RingGlyph.stories.ts"
import { describe, expect, it, vi } from "vitest"
import { countStoryWords as stageCountStoryWords } from "../src/darklitStage.ts"
import {
  defineStoriesIndexer,
  transformDefineStoriesModule
} from "../src/defineStoriesIndexer.ts"
import { createCsfFromStoryFile, renderToCanvas } from "../src/index.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const uiSrcDir = path.resolve(here, "../../ui/src")

const collectStoryFiles = (dir: string): Array<string> => {
  const results: Array<string> = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectStoryFiles(full))
    } else if (entry.isFile() && entry.name.endsWith(".stories.ts")) {
      results.push(full)
    }
  }
  return results.sort((a, b) => a.localeCompare(b))
}

describe("defineStoriesIndexer & CSF module transformation", () => {
  it("indexes all 135+ real packages/ui/src/**/*.stories.ts files with zero errors", async () => {
    const files = collectStoryFiles(uiSrcDir)
    expect(files.length).toBeGreaterThanOrEqual(135)

    let totalIndexedStories = 0
    for (const file of files) {
      const inputs = await defineStoriesIndexer.createIndex(file, {
        makeTitle: (userTitle) => userTitle ?? "Default"
      })
      expect(inputs.length, file).toBeGreaterThan(0)
      totalIndexedStories += inputs.length
    }
    expect(totalIndexedStories).toBeGreaterThanOrEqual(570)
  })

  it("emits collision-safe ESM export specifiers when a story name matches a top-level import (Button.stories.ts Icon)", () => {
    const buttonPath = path.join(uiSrcDir, "Button.stories.ts")
    const raw = fs.readFileSync(buttonPath, "utf8")
    const transformed = transformDefineStoriesModule(raw, buttonPath)

    expect(transformed).toBeDefined()
    expect(transformed).toContain('import { Icon } from "./Icon.ts"')
    // Must not emit `export const Icon =` which would collide with `import { Icon }`
    expect(transformed).not.toContain("export const Icon =")
    expect(transformed).toMatch(/export \{ __oaStory_\d+ as Icon \}/)
  })

  it("renders synthesized CSF single stories, Matrix combinatoric grids, and stateful CopyButton stories with exact word-budget parity", async () => {
    const ringCsf = createCsfFromStoryFile(RingGlyphStoryFile)
    expect(ringCsf.meta.title).toBe("Primitives/RingGlyph")
    expect(ringCsf.order).toContain("Matrix")

    const canvas = document.createElement("div")
    document.body.appendChild(canvas)

    const matrixStory = ringCsf.stories["Matrix"]!
    const teardownMatrix = await renderToCanvas(
      {
        id: "primitives-ringglyph--matrix",
        componentId: "primitives-ringglyph",
        tags: [],
        name: matrixStory.name,
        kind: ringCsf.meta.title,
        title: ringCsf.meta.title,
        story: matrixStory.name,
        forceRemount: true,
        showMain: vi.fn(),
        showError: vi.fn(),
        showException: vi.fn(),
        storyFn: matrixStory.render,
        unboundStoryFn: matrixStory.render as never,
        storyContext: {
          id: "primitives-ringglyph--matrix",
          name: matrixStory.name,
          title: ringCsf.meta.title,
          args: matrixStory.args,
          globals: { viewport: 1440, ground: "void", reducedMotion: false },
          parameters: { ...ringCsf.meta.parameters, ...matrixStory.parameters },
          unboundStoryFn: matrixStory.render
        } as never
      },
      canvas
    )
    await new Promise<void>((r) => setTimeout(r, 15))

    expect(canvas.querySelector("[data-testid='library-matrix']")).not.toBeNull()
    const stageHtml =
      canvas.querySelector("[data-testid='storybook-effect-stage']")?.innerHTML ?? ""
    expect(stageCountStoryWords(stageHtml)).toBe(libraryCountStoryWords(stageHtml))
    expect(stageCountStoryWords(stageHtml)).toBe(0)
    await teardownMatrix()

    // Also test Button Copy story (stateful CopyButton Html.component inside defineStories) + Input story
    const buttonCsf = createCsfFromStoryFile(ButtonStoryFile)
    const copyStory = buttonCsf.stories["Copy"]!
    const teardownCopy = await renderToCanvas(
      {
        id: "primitives-button--copy",
        componentId: "primitives-button",
        tags: [],
        name: copyStory.name,
        kind: buttonCsf.meta.title,
        title: buttonCsf.meta.title,
        story: copyStory.name,
        forceRemount: true,
        showMain: vi.fn(),
        showError: vi.fn(),
        showException: vi.fn(),
        storyFn: copyStory.render,
        unboundStoryFn: copyStory.render as never,
        storyContext: {
          id: "primitives-button--copy",
          name: copyStory.name,
          title: buttonCsf.meta.title,
          args: copyStory.args,
          globals: { viewport: 1440, ground: "void", reducedMotion: false },
          parameters: { ...buttonCsf.meta.parameters, ...copyStory.parameters },
          unboundStoryFn: copyStory.render
        } as never
      },
      canvas
    )
    await new Promise<void>((r) => setTimeout(r, 15))
    expect(canvas.textContent).toContain("Copy")
    await teardownCopy()

    const inputCsf = createCsfFromStoryFile(InputStoryFile)
    expect(inputCsf.meta.argTypes["variant"]?.control).toEqual({ type: "inline-radio" })
    expect(inputCsf.stories["Filled"]?.args["value"]).toBe("ada@example.com")

    canvas.remove()
  })
})
