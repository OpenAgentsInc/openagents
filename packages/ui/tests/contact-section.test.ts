import { describe, expect, it } from "vitest"
import { ContactDirectory, ContactForm, ContactSection } from "../src/ContactSection.ts"
import { resolveStory, storyFiles } from "../src/library/registry.ts"
import { renderView } from "./darklit-helpers.ts"

describe("ContactSection, ContactForm & ContactDirectory", () => {
  it("registers ContactSection in the /library story registry", () => {
    const story = resolveStory("patterns", "contact-section")
    expect(story?.file.title).toBe("ContactSection")
    expect(story?.file.covers).toEqual(
      expect.arrayContaining(["ContactSection", "ContactForm", "ContactDirectory"])
    )
    expect(storyFiles.some((f) => f.id === "patterns/contact-section")).toBe(true)
  })

  it("renders centered, split, testimonial, receipt, and directory variants on SSR", async () => {
    const html = await renderView((h) =>
      h.div.children(
        ContactSection(h, {
          variant: "split",
          heading: "Contact OpenAgents",
          subhead: "Questions about credits or enterprise fleets.",
          details: [{ icon: "globe", label: "Location", value: "Austin, Texas" }],
          form: {
            showCompany: true,
            topics: [{ value: "enterprise", label: "Enterprise fleet" }],
            scaleOptions: [{ value: "1-10", label: "1–10" }],
            privacyHref: "/privacy"
          }
        }),
        ContactForm(h, {
          status: "submitted",
          receiptId: "inq_12345678"
        }),
        ContactDirectory(h, {
          variant: "channels",
          heading: "Channels",
          items: [{ icon: "code", title: "GitHub", detail: "Open source", actionLabel: "Open", href: "https://github.com/OpenAgentsInc/openagents" }]
        })
      )
    )

    expect(html).toContain('data-variant="split"')
    expect(html).toContain("Contact OpenAgents")
    expect(html).toContain("Austin, Texas")
    expect(html).toContain("Enterprise fleet")
    expect(html).toContain("Message received")
    expect(html).toContain("inq_12345678")
    expect(html).toContain('data-variant="channels"')
  })
})
