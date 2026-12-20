import { control, defineStories } from "../library/story.ts"
import { HtmlRenderFrame } from "./HtmlRenderFrame.ts"

export default defineStories({
  group: "Patterns",
  title: "HtmlRenderFrame",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    theme: control.select(["dark", "light"], "dark"),
    verifiedBy: control.select(["chromium", "static"], "chromium")
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      HtmlRenderFrame(h, {
        key: `${ctx.key}-${args.theme}-${args.verifiedBy}`,
        props: {
          theme: args.theme,
          testId: `${ctx.key}-html-frame`,
          artifact: {
            id: "render-1",
            title: "Latency summary",
            html: "<main><p>p95 latency: 42ms</p></main>",
            height: 180,
            verified: true,
            verifiedBy: args.verifiedBy,
            consoleErrors: [],
            inlinedAssets: 0,
            csp: "default-src 'none'; style-src 'unsafe-inline'",
            createdAtMs: 1_766_220_000_000
          }
        },
        onEmit: {
          RequestedOpenLink: ({ url }) => ctx.action("OpenLink", url)
        }
      })
    ),
  stories: {
    Default: {},
    LightTheme: { args: { theme: "light" } },
    StaticVerified: { args: { verifiedBy: "static" } }
  },
  budget: { words: 25 }
})
