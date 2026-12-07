import { defineStories } from "../library/story.ts"
import { docFixtureImages } from "./docFixtures.ts"
import { ImageViewer } from "./ImageViewer.ts"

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
