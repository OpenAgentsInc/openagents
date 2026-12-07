import { CodeBlock } from "./CodeBlock.ts"
import { control, defineStories } from "./library/story.ts"

const samples = {
  typescript: `export const add = (a: number, b: number): number => a + b`,
  bash: `pnpm --filter @openagentsinc/ui test`,
  json: `{ "theme": "darklit" }`
} as const

export default defineStories({
  group: "Primitives",
  title: "CodeBlock",
  spec: "COMPONENT-LIBRARY.md#429-code-surfaces-codeblock-diffview-terminalworkspace-fileeditor",
  status: "draft",
  tokens: ["--oa-surface-0", "--oa-hairline", "--oa-radius-control", "--text-code"],
  args: {
    language: control.select(["typescript", "bash", "json"], "typescript"),
    showCopyButton: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      CodeBlock(h, {
        code: samples[args.language],
        language: args.language,
        keyPrefix: ctx.key,
        showCopyButton: args.showCopyButton,
        testId: "story-code"
      })
    ),
  stories: {
    Default: {},
    Bare: { args: { showCopyButton: false } },
    Languages: { matrix: { language: "*" } }
  }
  // No budget: the words are the code a person asked to see.
})
