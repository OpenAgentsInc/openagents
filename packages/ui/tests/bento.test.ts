import { describe, expect, it } from "vitest"
import {
  BentoCard,
  BentoCodeWindow,
  BentoDeviceFrame,
  BentoFeedPreview,
  BentoMetricSpark,
  BentoNodeCluster
} from "../src/BentoCard.ts"
import { BentoGrid } from "../src/BentoGrid.ts"
import { resolveStory, storyFiles } from "../src/library/registry.ts"
import { renderView } from "./darklit-helpers.ts"

describe("BentoCard & BentoGrid", () => {
  it("registers BentoCard and BentoGrid in the /library story registry", () => {
    const card = resolveStory("primitives", "bento-card")
    const grid = resolveStory("patterns", "bento-grid")
    expect(card?.file.title).toBe("BentoCard")
    expect(card?.file.covers).toEqual(
      expect.arrayContaining([
        "BentoCard",
        "BentoCodeWindow",
        "BentoDeviceFrame",
        "BentoMetricSpark",
        "BentoNodeCluster",
        "BentoFeedPreview"
      ])
    )
    expect(grid?.file.title).toBe("BentoGrid")
    expect(grid?.file.stories.map((s) => s.slug)).toEqual(
      expect.arrayContaining([
        "three-column",
        "two-row-asymmetric",
        "three-row-asymmetric",
        "two-row-three-col",
        "spotlight",
        "feature-split",
        "quad",
        "dense-metrics",
        "custom-spans",
        "interactive-selection"
      ])
    )
    expect(storyFiles.some((f) => f.id === "primitives/bento-card")).toBe(true)
    expect(storyFiles.some((f) => f.id === "patterns/bento-grid")).toBe(true)
  })

  it("renders three-column bento grid with composable stages on SSR", async () => {
    const html = await renderView((h) =>
      BentoGrid(h, {
        preset: "three-column",
        eyebrow: "Deploy faster",
        heading: "Everything you need",
        align: "center",
        testId: "three-col",
        children: [
          BentoCard(h, {
            title: "Mobile ready",
            media: BentoDeviceFrame(h, {
              header: "Thread",
              rows: [{ label: "Check", value: "ok" }]
            })
          }),
          BentoCard(h, {
            title: "Performance",
            metric: { value: "14 ms", delta: "-32%", tone: "ok" },
            media: BentoMetricSpark(h, { points: [10, 40, 80], tone: "ok" })
          }),
          BentoCard(h, {
            title: "Security",
            media: BentoNodeCluster(h, { nodes: [{ label: "Vault", icon: "lock" }] })
          }),
          BentoCard(h, {
            title: "Powerful APIs",
            mediaPosition: "inset",
            media: BentoCodeWindow(h, {
              tabs: [{ name: "api.ts", active: true }],
              lines: ["export const ok = true"]
            })
          })
        ]
      })
    )
    expect(html).toContain("data-preset=\"three-column\"")
    expect(html).toContain("oa-bento-device")
    expect(html).toContain("oa-bento-spark")
    expect(html).toContain("oa-bento-cluster")
    expect(html).toContain("oa-bento-code-window")
  })

  it("renders top-media cards, feed previews, and interactive buttons/links cleanly", async () => {
    const html = await renderView((h) =>
      BentoGrid(h, {
        preset: "two-row-asymmetric",
        children: [
          BentoCard(h, {
            eyebrow: "Releases",
            title: "Push to deploy",
            mediaPosition: "top",
            href: "/releases",
            media: BentoFeedPreview(h, {
              items: [{ label: "v2", detail: "live", meta: "1m" }]
            })
          }),
          BentoCard(h, {
            eyebrow: "Action",
            title: "Select",
            selected: true,
            onPress: { _tag: "Noop" }
          })
        ]
      })
    )
    expect(html).toContain("data-preset=\"two-row-asymmetric\"")
    expect(html).toContain("href=\"/releases\"")
    expect(html).toContain("oa-bento-feed")
    expect(html).toContain("aria-pressed=\"true\"")
    expect(html).toContain("data-selected=\"true\"")
  })
})
