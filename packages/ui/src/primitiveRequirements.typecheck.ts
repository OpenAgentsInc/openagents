/**
 * A type-level guard, checked by `pnpm check`. It is not exported.
 *
 * A primitive must not add an untyped requirement to the view it sits in: the
 * app mounts its root view with no requirements, so one `any` breaks the
 * app's typecheck far from its cause. A slot is typed `UiSlot<Msg, R>`, never
 * `UiChild<Msg>`.
 */
import type { Html } from "effect/ui/html"
import type { View } from "effect/ui"
import { Advanced } from "./Advanced.ts"
import { AuthProviderDivider, AuthScreen, AuthShowcasePanel } from "./AuthScreen.ts"
import { BentoCard } from "./BentoCard.ts"
import { BentoGrid } from "./BentoGrid.ts"
import { ContactDirectory, ContactForm, ContactSection } from "./ContactSection.ts"
import {
  PricingClosingCta,
  PricingComparisonTable,
  PricingFaq,
  PricingTierCard,
  PricingTierGrid
} from "./PricingCard.ts"
import { GlyphTile } from "./GlyphTile.ts"
import { InlinePair } from "./InlinePair.ts"
import { PanelHeader } from "./PanelHeader.ts"
import { PresenceOrb } from "./PresenceOrb.ts"
import { Row, RowList } from "./Row.ts"
import { RingGlyph } from "./RingGlyph.ts"
import { SiteFooter } from "./SiteFooter.ts"
import { OpenAgentsMark } from "./icons/brand-marks.ts"
import { ThemeSwitcher } from "./ThemeSwitcher.ts"
import {
  ArcadeActivityIndicator,
  ArcadeAnimatedDonut,
  ArcadeArwesButton,
  ArcadeBackgroundGradient,
  ArcadeBlurredPopup,
  ArcadeCityBackground,
  ArcadeFaerieComposer,
  ArcadeFrame,
  ArcadeListingCard,
  ArcadeSplashDissolve,
  ArcadeSpotlight,
  ArcadeSwipeableItem,
  ArcadeToggle
} from "./arcade/index.ts"
import { LiveVoiceTranscript, VoiceActionRail } from "./voice/VoiceStagePrimitives.ts"
import { VoicePanel, VoiceStage } from "./voice/VoiceStage.ts"

declare const h: Html.H<string>
type ROf<T> = T extends View.Input<any, infer R> ? R : "none"
type IsAny<T> = 0 extends 1 & T ? "ANY" : "ok"
const ok = <T>(_: T): IsAny<ROf<T>> => null as never

export const a: "ok" = ok(GlyphTile(h, { icon: "x", label: "x" }))
export const b: "ok" = ok(InlinePair(h, { primary: "x" }))
export const c: "ok" = ok(PanelHeader(h, { title: "x", onClose: "m" }))
export const d: "ok" = ok(PresenceOrb(h, {}))
export const e: "ok" = ok(Row(h, { label: "x", control: h.span("x") }))
export const f: "ok" = ok(RowList(h, { label: "x", children: [Row(h, { label: "x" }), null] }))
export const g: "ok" = ok(RingGlyph(h, {}))
export const i: "ok" = ok(OpenAgentsMark(h, {}))
export const j: "ok" = ok(LiveVoiceTranscript(h, { transcripts: [], assistantSpeakerName: "x", emptyLabel: "x" }))
export const k: "ok" = ok(VoiceActionRail(h, { actions: [] }))
export const l: "ok" = ok(Advanced(h, { open: false, onOpenChange: () => undefined, children: h.div("x") }))
export const m: "ok" = ok(VoicePanel(h, { onClose: "m", children: [h.div("x"), null] }))
export const n: "ok" = ok(VoiceStage(h, { state: "idle", voiceTile: { icon: "x", label: "x" }, moreOpen: false, onToggleMore: "m" }))
export const o: "ok" = ok(BentoCard(h, { title: "x", media: h.div("m") }))
export const p: "ok" = ok(BentoGrid(h, { children: [BentoCard(h, { title: "x" })] }))
export const q: "ok" = ok(
  PricingTierCard(h, { name: "Pro", summary: "Credits", price: "$0", cta: { label: "Start" }, features: ["Local"] })
)
export const r: "ok" = ok(
  PricingTierGrid(h, {
    children: [PricingTierCard(h, { name: "Local", summary: "Free", price: "$0", cta: { label: "Start" }, features: ["Local"] })]
  })
)
export const s: "ok" = ok(
  PricingComparisonTable(h, { tiers: ["Local", "Pro"], groups: [{ title: "Compute", rows: [{ feature: "Local", values: [true, true] }] }] })
)
export const t: "ok" = ok(PricingFaq(h, { items: [{ question: "Credits?", answer: "Prepaid USD." }] }))
export const u: "ok" = ok(PricingClosingCta(h, { headline: "Built for work.", primaryCta: { label: "Get started" } }))
export const v: "ok" = ok(
  SiteFooter(h, {
    copyright: "© 2026 OpenAgents, Inc.",
    columns: [{ heading: "Platform", links: [{ label: "Playground", href: "/playground", requiresAuth: true }] }]
  })
)
export const w: "ok" = ok(ContactForm(h, { showCompany: true }))
export const x: "ok" = ok(ContactSection(h, { heading: "Contact", form: {} }))
export const y: "ok" = ok(ContactDirectory(h, { heading: "Channels", items: [{ title: "GitHub", detail: "Issues" }] }))
export const z: "ok" = ok(
  AuthScreen(h, {
    heading: "Log in",
    body: AuthProviderDivider(h),
    aside: AuthShowcasePanel(h, { nodes: [{ label: "Local" }], statusRows: [{ label: "Psionic", meta: "ready", tone: "ok" }] })
  })
)
export const aa: "ok" = ok(ThemeSwitcher(h, { value: "darklit", onChange: () => "m" }))
export const ab: "ok" = ok(ArcadeFrame(h, { children: h.span("x") }))
export const ac: "ok" = ok(ArcadeArwesButton(h, { label: "Go", onClick: "m" }))
export const ad: "ok" = ok(ArcadeActivityIndicator(h, { type: "large" }))
export const ae: "ok" = ok(ArcadeAnimatedDonut(h, { percentageComplete: 0.5 }))
export const af: "ok" = ok(ArcadeBackgroundGradient(h, { children: h.span("x") }))
export const ag: "ok" = ok(ArcadeSpotlight(h, { children: h.span("x") }))
export const ah: "ok" = ok(ArcadeCityBackground(h, { children: h.span("x") }))
export const ai: "ok" = ok(ArcadeSplashDissolve(h, { onComplete: "m" }))
export const aj: "ok" = ok(
  ArcadeBlurredPopup(h, {
    open: false,
    onOpenChange: () => "m",
    options: [{ id: "a", label: "Act", onSelect: "m" }]
  })
)
export const ak: "ok" = ok(ArcadeSwipeableItem(h, { onSwipeComplete: "m", children: h.span("x") }))
export const al: "ok" = ok(
  ArcadeFaerieComposer(h, { value: "", onInput: () => "m", onSubmit: "m" })
)
export const am: "ok" = ok(ArcadeToggle(h, { value: true, onChange: () => "m" }))
export const an: "ok" = ok(ArcadeListingCard(h, { action: "Buy", item: "GPU", priceUsd: 500 }))
