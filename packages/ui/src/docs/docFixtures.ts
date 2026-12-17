/**
 * Fixture docs for stories, tests and local review. Images are inline SVG, so
 * nothing loads from the network.
 */
import type { TeamDocImage, TeamDocSummary } from "@openagentsinc/shared/team-docs.ts"

const svgImage = (label: string, lines: ReadonlyArray<string>): string =>
  `data:image/svg+xml;utf8,${
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 810" width="1440" height="810">` +
        `<rect width="1440" height="810" fill="rgb(14,14,17)"/>` +
        lines
          .map((d) => `<path d="${d}" fill="none" stroke="rgb(161,161,166)" stroke-width="3" stroke-linecap="round"/>`)
          .join("") +
        `<text x="72" y="118" fill="rgb(245,245,247)" font-family="Psionic Sans, sans-serif" font-size="40">${label}</text>` +
        `</svg>`
    )
  }`

export const docFixtureImages: ReadonlyArray<TeamDocImage> = [
  {
    imageId: "img_latency",
    mimeType: "image/svg+xml",
    url: svgImage("Latency, last 30 days", ["M72 620 C 320 600, 420 300, 700 360 S 1100 520, 1368 220", "M72 690 H1368"])
  },
  {
    imageId: "img_regions",
    mimeType: "image/svg+xml",
    url: svgImage("Regions", ["M240 420 a120 120 0 1 0 240 0 a120 120 0 1 0 -240 0", "M660 420 a120 120 0 1 0 240 0 a120 120 0 1 0 -240 0", "M1080 420 a120 120 0 1 0 240 0 a120 120 0 1 0 -240 0", "M480 420 H660", "M900 420 H1080"])
  },
  {
    imageId: "img_rollout",
    mimeType: "image/svg+xml",
    url: svgImage("Rollout", ["M72 300 H1368", "M72 420 H980", "M72 540 H620", "M72 660 H300"])
  }
]

const text = (value: string, ...marks: ReadonlyArray<string | { readonly href: string }>) => ({
  type: "text",
  text: value,
  ...(marks.length > 0
    ? {
      marks: marks.map((mark) =>
        typeof mark === "string" ? { type: mark } : { type: "link", attrs: { href: mark.href } }
      )
    }
    : {})
})
const paragraph = (...content: ReadonlyArray<object>) => ({ type: "paragraph", content })
const heading = (level: number, value: string) => ({ type: "heading", attrs: { level }, content: [text(value)] })
const item = (...content: ReadonlyArray<object>) => ({ type: "list_item", content })
const figure = (imageId: string, caption: string) => ({ type: "image", attrs: { imageId, alt: caption, caption } })

const shortBlocks = [
  paragraph(
    text("The relay moves to "),
    text("three regions", "strong"),
    text(" on Monday. Read the "),
    text("runbook", { href: "https://openagents.com/docs" }),
    text(" first.")
  ),
  {
    type: "bullet_list",
    content: [
      item(paragraph(text("Freeze deploys at 9:00"))),
      item(paragraph(text("Run "), text("release.sh", "code"), text(" from main")))
    ]
  }
]

/** A short doc: a heading, a paragraph with marks and a list. */
export const docFixtureShort = JSON.stringify({
  type: "doc",
  content: [heading(1, "Launch notes"), ...shortBlocks]
})

/** Same short doc without the leading H1, for `DocPage` which renders its own title bar. */
export const docFixtureShortBody = JSON.stringify({
  type: "doc",
  content: shortBlocks
})

const longBlocks = [
  paragraph(
    text("This page is the plan for moving the relay to three regions. It is written for the people who will run it, so it says what to do, in order, and what to watch while it happens.")
  ),
  figure("img_latency", "Median latency by day. The dip is the cache change."),
  heading(2, "What changes"),
  paragraph(
    text("Every write still goes to one primary. Reads go to the "),
    text("nearest region", "strong"),
    text(", which is "),
    text("new", "em"),
    text(". A reader in Sydney stops paying for a round trip to Iowa.")
  ),
  {
    type: "bullet_list",
    content: [
      item(paragraph(text("One primary in us-central1, as today"))),
      item(
        paragraph(text("Two read replicas")),
        {
          type: "bullet_list",
          content: [item(paragraph(text("europe-west4"))), item(paragraph(text("australia-southeast1")))]
        }
      ),
      item(paragraph(text("A health check per region, every 10 seconds")))
    ]
  },
  figure("img_regions", "The three regions and the links between them."),
  heading(2, "Steps"),
  {
    type: "ordered_list",
    attrs: { order: 1 },
    content: [
      item(paragraph(text("Create the replicas and wait for them to catch up."))),
      item(paragraph(text("Point 5% of reads at them with "), text("relay.read_split", "code"), text("."))),
      item(paragraph(text("Watch error rate and replica lag for one hour."))),
      item(paragraph(text("Raise the split to 50%, then to 100%.")))
    ]
  },
  {
    type: "code_block",
    content: [
      text("# Set the read split, then confirm it\nrelay config set read_split 0.05\nrelay config get read_split\nrelay status --region all")
    ]
  },
  heading(3, "If lag grows"),
  paragraph(text("Set the split back to 0. Nothing else needs to be undone, because writes never moved.")),
  {
    type: "blockquote",
    content: [paragraph(text("A replica that is 30 seconds behind is worse than a slow read. Roll back first, then look."))]
  },
  { type: "horizontal_rule" },
  heading(2, "After the rollout"),
  paragraph(
    text("Keep the old dashboards for a week. The comparison in the image below is the one to check each morning, and "),
    text("the runbook", { href: "https://openagents.com/docs" }),
    text(" has the queries behind it.")
  ),
  figure("img_rollout", "Share of reads served by each stage of the rollout."),
  paragraph(text("When a full week passes with no rollback, delete the split flag and close the issue."))
]

/** A long doc with every block the schema has and three images. */
export const docFixtureLong = JSON.stringify({
  type: "doc",
  content: [heading(1, "Relay rollout"), ...longBlocks]
})

/** Same long doc without the leading H1, for `DocPage` which renders its own title bar. */
export const docFixtureLongBody = JSON.stringify({
  type: "doc",
  content: longBlocks
})

const HOUR = 3_600_000

/** Docs as the list shows them, measured from `nowMs`. */
export const docFixtureSummaries = (nowMs: number): ReadonlyArray<TeamDocSummary> => [
  { docId: "doc_rollout", teamId: "team_a", title: "Relay rollout", access: "team", updatedMs: nowMs - 4 * 60_000, updatedByName: "Ada" },
  { docId: "doc_launch", teamId: "team_a", title: "Launch notes", access: "team", updatedMs: nowMs - 3 * HOUR, updatedByName: "Ben" },
  { docId: "doc_pricing", teamId: "team_a", title: "Open pricing questions", access: "people", updatedMs: nowMs - 2 * 24 * HOUR, updatedByName: "Cara" },
  { docId: "doc_retro", teamId: "team_a", title: "November retro", access: "team", updatedMs: nowMs - 20 * 24 * HOUR, updatedByName: null }
]
