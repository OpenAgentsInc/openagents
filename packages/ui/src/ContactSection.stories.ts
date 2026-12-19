import { Effect } from "effect"
import { ContactDirectory, ContactSection } from "./ContactSection.ts"
import { control, defineStories } from "./library/story.ts"

const TOPICS = [
  { value: "enterprise", label: "Enterprise fleet" },
  { value: "pro", label: "Pro credits" },
  { value: "general", label: "General" }
] as const

const SCALE_OPTIONS = [
  { value: "1-10", label: "1–10" },
  { value: "11-50", label: "11–50" },
  { value: "50+", label: "50+" }
] as const

export default defineStories({
  group: "Patterns",
  title: "ContactSection",
  covers: ["ContactSection", "ContactForm", "ContactDirectory"],
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-hairline-strong",
    "--oa-radius-control",
    "--oa-radius-card",
    "--oa-radius-composer",
    "--oa-radius-full",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-alert"
  ],
  args: {
    variant: control.select(["centered", "split", "testimonial"], "centered"),
    showCompany: control.boolean(true),
    status: control.select(["idle", "submitting", "submitted", "error"], "idle")
  },
  render: (h, args, ctx) =>
    ContactSection(h, {
      variant: args.variant,
      heading: "Contact OpenAgents",
      subhead: "Questions about credits or fleets.",
      details: [
        { icon: "globe", label: "Location", value: "Austin, Texas" },
        { icon: "code", label: "Source", value: "GitHub", href: "https://github.com/OpenAgentsInc/openagents" }
      ],
      testimonial: {
        quote: "Local Psionic with cloud sandboxes.",
        author: "Engineering team",
        role: "Austin, Texas"
      },
      form: {
        showCompany: args.showCompany,
        topics: TOPICS,
        scaleLabel: "Team size",
        scaleOptions: args.variant === "split" ? SCALE_OPTIONS : undefined,
        privacyHref: "/privacy",
        status: args.status,
        errorMessage: args.status === "error" ? "Enter a valid email." : undefined,
        receiptId: args.status === "submitted" ? "inq_a81f2c90" : undefined,
        onFieldChange: (field, value) => ctx.action(`Field:${field}`, value),
        onSubmit: ctx.action("SubmittedContact"),
        onReset: ctx.action("ResetContact")
      },
      testId: "contact-section-demo"
    }),
  stories: {
    CenteredForm: {
      play: ({ play, Locator }) =>
        play.click(Locator.testId("contact-submit")).pipe(
          Effect.andThen(
            play.expect(Locator.testId("library-story")).toHaveAttribute("data-last-action", "SubmittedContact")
          )
        )
    },
    SplitLayout: {
      args: { variant: "split" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("contact-section-demo")).toHaveAttribute("data-variant", "split")
    },
    WithTestimonial: {
      args: { variant: "testimonial" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("contact-section-demo")).toHaveAttribute("data-variant", "testimonial")
    },
    SubmittedReceipt: {
      args: { status: "submitted" },
      play: ({ play, Locator }) => play.expect(Locator.text("Message received")).toExist()
    },
    ChannelList: {
      render: (h, _args, ctx) =>
        ContactDirectory(h, {
          variant: "channels",
          heading: "Talk to us",
          subhead: "Pick a channel.",
          items: [
            { icon: "briefcase", title: "Enterprise", detail: "Dedicated fleets and ZDR.", actionLabel: "Contact", href: "/contact" },
            { icon: "code", title: "Bug reports", detail: "Open issues on GitHub.", actionLabel: "GitHub", href: "https://github.com/OpenAgentsInc/openagents" },
            { icon: "shield", title: "Security", detail: "Vaults and proxy reviews.", actionLabel: "Docs", href: "/docs/sandboxes" }
          ],
          onSelect: (title) => ctx.action("Channel", title),
          testId: "contact-channels-demo"
        }),
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("contact-channels-demo")).toHaveAttribute("data-variant", "channels")
    },
    DirectoryGrid: {
      render: (h) =>
        ContactDirectory(h, {
          variant: "grid",
          heading: "Get in touch",
          subhead: "Direct teams.",
          items: [
            { title: "Enterprise", detail: "Self-hosted fleets.", meta: "Austin, TX" },
            { title: "Pro credits", detail: "Team spend caps.", meta: "Prepaid credits" },
            { title: "Security", detail: "ZDR and CMEK.", meta: "Audit logs" },
            { title: "Source available", detail: "MITNC-1.0 repo.", meta: "GitHub" }
          ],
          testId: "contact-grid-demo"
        }),
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("contact-grid-demo")).toHaveAttribute("data-variant", "grid")
    },
    FourColumns: {
      render: (h) =>
        ContactDirectory(h, {
          variant: "columns",
          heading: "Coverage",
          items: [
            { title: "Headquarters", detail: "Austin, Texas" },
            { title: "Desktop", detail: "macOS and Linux" },
            { title: "Cloud", detail: "Confidential GPUs" },
            { title: "Source", detail: "GitHub MITNC-1.0" }
          ],
          testId: "contact-columns-demo"
        }),
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("contact-columns-demo")).toHaveAttribute("data-variant", "columns")
    }
  },
  budget: { words: 45 }
})
