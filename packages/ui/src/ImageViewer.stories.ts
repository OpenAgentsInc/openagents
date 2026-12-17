import { defineStories } from "./library/story.ts"
import { ImageViewer } from "./ImageViewer.ts"

const svgImage = (label: string, lines: ReadonlyArray<string>): string =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 810" width="1440" height="810">` +
      `<rect width="1440" height="810" fill="rgb(14,14,17)"/>` +
      lines
        .map(
          (d) =>
            `<path d="${d}" fill="none" stroke="rgb(161,161,166)" stroke-width="3" stroke-linecap="round"/>`
        )
        .join("") +
      `<text x="72" y="118" fill="rgb(245,245,247)" font-family="Psionic Sans, sans-serif" font-size="40">${label}</text>` +
      `</svg>`
  )}`

const docFixtureImages = [
  {
    url: svgImage("Latency, last 30 days", [
      "M72 620 C 320 600, 420 300, 700 360 S 1100 520, 1368 220",
      "M72 690 H1368"
    ])
  },
  {
    url: svgImage("Rollout", ["M72 300 H1368", "M72 420 H980", "M72 540 H620", "M72 660 H300"])
  }
] as const

export default defineStories({
  group: "Patterns",
  title: "ImageViewer",
  spec: "../docs/UI-AND-SURFACES.md",
  status: "draft",
  tokens: ["--oa-void", "--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-ink-muted"],
  render: (h) =>
    h.div.style({ maxWidth: "560px", width: "100%" }).children(
      ImageViewer(h, {
        src: docFixtureImages[0]!.url,
        alt: "Architecture diagram",
        caption: "Click to zoom, drag to pan, scroll or press +/- to scale, 1 for native pixels.",
        gallery: docFixtureImages.map((img, idx) => ({
          src: img.url,
          alt: `Sample ${idx + 1}`,
          caption: `Sample image ${idx + 1} of ${docFixtureImages.length}`
        })),
        galleryIndex: 0,
        testId: "story-image-viewer"
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("story-image-viewer")).toExist()
    }
  }
})
