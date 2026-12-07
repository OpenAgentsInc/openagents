import { PanelHeader } from "../PanelHeader.ts"
import { control, defineStories } from "../library/story.ts"
import { ThreadStructure } from "./ThreadStructure.ts"
import { threadStructureFixture } from "./threadStructureFixture.ts"

/** The Structure view: one thread as typed rows that open the stream. */
export default defineStories({
  group: "Screens",
  title: "ThreadStructure",
  spec: "DESIGN-SYSTEM.md#59-thread-views-and-the-view-dock",
  status: "draft",
  tokens: ["--oa-hairline", "--oa-tile", "--oa-ink-primary", "--oa-ink-muted", "--oa-sem-alert"],
  args: {
    running: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.section
      .attrs({ "aria-labelledby": `${ctx.key}-title` })
      .style({ width: "100%", maxWidth: ctx.viewport === 390 ? "358px" : "560px" })
      .children(
        PanelHeader(h, {
          icon: "rail",
          title: "Structure",
          titleId: `${ctx.key}-title`,
          onClose: ctx.action("Closed", "structure")
        }),
        ThreadStructure(h, {
          messages: threadStructureFixture({ running: args.running }),
          onOpen: (target) => ctx.action("Opened", target.messageId),
          testId: "structure"
        })
      ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.text("Move the tokens to one file")).toExist()
    },
    Opens: {
      play: ({ play, Locator }) => play.click(Locator.testId("structure-head-u2"))
    },
    Running: { args: { running: true } }
  }
  // No budget: row content is the person's prompts and the agent's work.
})
