import type { Html } from "effect/ui/html"
import {
  SARAH_EMPLOYEE_CARD,
  SARAH_SERVICE_CATALOG,
  type DealEvaluationResult,
  type ExposureSurfaceAssessment,
  type QuantumExposureScorecard,
  type SarahOfferId,
  type SarahOverallExposureTier,
  type SarahSurfaceSeverity,
  type TlsProbeReceipt
} from "@openagentsinc/shared/sarah-funnel.ts"
import type { PqcKnowledgeFact } from "@openagentsinc/shared/sarah-pqc.ts"
import { Icon } from "../icons/index.ts"
import { Alert, Badge, Button, ButtonLink, Input } from "../primitives/index.ts"

/**
 * Reusable `@openagentsinc/ui/voice` components for the Sarah Quantum Risk
 * Assessment & Lead-Generation Funnel (`https://openagents.com/sarah`).
 */

function severityBadgeColor(
  severity: SarahSurfaceSeverity
): "success" | "info" | "warning" | "danger" | "secondary" {
  switch (severity) {
    case "safe":
      return "success"
    case "watch":
      return "info"
    case "action_needed":
      return "warning"
    case "urgent":
      return "danger"
    default:
      return "secondary"
  }
}

function severityLabel(severity: SarahSurfaceSeverity): string {
  switch (severity) {
    case "safe":
      return "Quantum-Safe / Verified"
    case "watch":
      return "Inventory & Watch"
    case "action_needed":
      return "Action Needed"
    case "urgent":
      return "Urgent HNDL Priority"
    default:
      return "Awaiting Stack Detail"
  }
}

function overallTierBadge(tier: SarahOverallExposureTier): {
  readonly label: string
  readonly color: "success" | "info" | "warning" | "danger" | "secondary"
} {
  switch (tier) {
    case "low":
      return { label: "Low Immediate Exposure", color: "success" }
    case "moderate":
      return { label: "Moderate Exposure", color: "info" }
    case "elevated":
      return { label: "Elevated Migration Risk", color: "warning" }
    case "high_hndl":
      return { label: "High HNDL Urgency", color: "danger" }
    default:
      return { label: "Ready to Assess", color: "secondary" }
  }
}

export const SarahEmployeeCardView = <Msg>(h: Html.H<Msg>) =>
  h.div
    .class("oa-sarah-employee-card")
    .attrs({ "data-testid": "sarah-employee-card" })
    .children(
      h.div.class("oa-sarah-employee-header").children(
        h.div.class("oa-sarah-employee-title-row").children(
          Icon(h, { name: "shield", size: 14 }),
          h.span.class("oa-sarah-employee-title").children("Sarah's AI Employee & Authority Card")
        ),
        Badge(h, {
          size: "sm",
          variant: "soft",
          color: "info",
          pill: true,
          children: `Self-Close Ceiling: $${SARAH_EMPLOYEE_CARD.selfCloseCeilingUsd.toLocaleString("en-US")} USD`
        })
      ),
      h.div.class("oa-sarah-employee-columns").children(
        h.ul.class("oa-sarah-employee-list").children(
          ...SARAH_EMPLOYEE_CARD.canDo.map((line, i) =>
            h.li.key(`can-${i}`).class("oa-sarah-employee-item oa-sarah-employee-can").children(
              Icon(h, { name: "check", size: 12 }),
              h.span(line)
            )
          )
        ),
        h.ul.class("oa-sarah-employee-list").children(
          ...SARAH_EMPLOYEE_CARD.cannotDo.map((line, i) =>
            h.li.key(`cant-${i}`).class("oa-sarah-employee-item oa-sarah-employee-cant").children(
              Icon(h, { name: "x", size: 12 }),
              h.span(line)
            )
          )
        )
      )
    )

export interface TlsProbeBarProps<Msg> {
  readonly domainDraft: string
  readonly probeBusy: boolean
  readonly probes: ReadonlyArray<TlsProbeReceipt>
  readonly onChangeDomainDraft: (value: string) => Msg
  readonly onRunProbe: () => Msg
}

export const TlsProbeBarView = <Msg>(h: Html.H<Msg>, props: TlsProbeBarProps<Msg>) =>
  h.div
    .class("oa-sarah-probe-box")
    .attrs({ "data-testid": "sarah-tls-probe-box" })
    .children(
      h.div.class("oa-sarah-probe-header").children(
        h.div.class("oa-sarah-probe-title-wrap").children(
          Icon(h, { name: "lock", size: 13 }),
          h.span.class("oa-sarah-probe-title").children("Live Hybrid Post-Quantum TLS 1.3 Probe"),
          Badge(h, {
            size: "sm",
            variant: "outline",
            color: "secondary",
            pill: true,
            children: "X25519MLKEM768"
          })
        ),
        h.span
          .class("oa-sarah-probe-subtitle")
          .children("Test any public domain on port 443 in real time (or ask Sarah aloud).")
      ),
      h.div.class("oa-sarah-probe-input-row").children(
        h.div.class("min-w-0 flex-1").children(
          Input(h, {
            size: "sm",
            value: props.domainDraft,
            placeholder: "e.g. openagents.com or api.yourcompany.com",
            ariaLabel: "Public domain to probe for Post-Quantum TLS 1.3",
            testId: "sarah-tls-domain-input",
            disabled: props.probeBusy,
            onInput: (val) => props.onChangeDomainDraft(val),
            onKeyDown: (ev) =>
              ev.key === "Enter" && !ev.composing && props.domainDraft.trim().length > 0
                ? props.onRunProbe()
                : undefined
          })
        ),
        Button(h, {
          size: "sm",
          color: "secondary",
          variant: "outline",
          loading: props.probeBusy,
          disabled: props.domainDraft.trim().length === 0,
          attrs: { "data-testid": "sarah-tls-probe-btn" },
          onClick: props.onRunProbe,
          children: [Icon(h, { name: "globe", size: 13 }), h.span("Probe TLS")]
        })
      ),
      props.probes.length > 0
        ? h.div
            .class("oa-sarah-probe-results")
            .attrs({ "data-testid": "sarah-tls-probe-results" })
            .children(
              ...props.probes.map((probe) =>
                h.div
                  .key(`${probe.domain}-${probe.checkedAtIso}`)
                  .class("oa-sarah-probe-receipt")
                  .attrs({
                    "data-testid": `sarah-tls-receipt-${probe.domain}`,
                    "data-pq-ready": probe.pqReady ? "true" : "false"
                  })
                  .children(
                    h.div.class("oa-sarah-probe-receipt-top").children(
                      h.span.class("oa-sarah-probe-domain").children(probe.domain),
                      Badge(h, {
                        size: "sm",
                        variant: "soft",
                        color: probe.pqReady ? "success" : probe.reachable ? "warning" : "danger",
                        pill: true,
                        children: probe.pqReady
                          ? `PQ-OK · ${probe.negotiatedGroup ?? "Hybrid ML-KEM"}`
                          : probe.reachable
                            ? `CLASSICAL-ONLY · ${probe.negotiatedGroup ?? "ECDH"}`
                            : "UNREACHABLE"
                      }),
                      h.span.class("oa-sarah-probe-meta").children(`${probe.latencyMs} ms`)
                    ),
                    h.p.class("oa-sarah-probe-summary").children(probe.summary)
                  )
              )
            )
        : null
    )

function renderSurfaceCard<Msg>(h: Html.H<Msg>, surface: ExposureSurfaceAssessment) {
  return h.div
    .key(surface.id)
    .class("oa-sarah-surface-card")
    .attrs({
      "data-testid": `sarah-surface-${surface.id}`,
      "data-severity": surface.severity
    })
    .children(
      h.div.class("oa-sarah-surface-header").children(
        h.span.class("oa-sarah-surface-title").children(surface.title),
        Badge(h, {
          size: "sm",
          variant: "soft",
          color: severityBadgeColor(surface.severity),
          pill: true,
          children: severityLabel(surface.severity)
        })
      ),
      h.p.class("oa-sarah-surface-summary").children(surface.summary),
      surface.alreadySafe
        ? h.div.class("oa-sarah-surface-safe").children(
            Icon(h, { name: "check-circle", size: 12 }),
            h.span(surface.alreadySafe)
          )
        : null,
      h.div.class("oa-sarah-surface-action").children(
        h.span.class("oa-sarah-surface-action-label").children("Recommended move: "),
        h.span(surface.recommendedAction)
      )
    )
}

export interface QuantumExposureScorecardViewProps<Msg> {
  readonly scorecard: QuantumExposureScorecard
  readonly domainDraft: string
  readonly probeBusy: boolean
  readonly probes: ReadonlyArray<TlsProbeReceipt>
  readonly onChangeDomainDraft: (value: string) => Msg
  readonly onRunProbe: () => Msg
  readonly onViewRecommendedOffer: (offerId: SarahOfferId) => Msg
  readonly onDownloadBrief: () => Msg
}

export const QuantumExposureScorecardView = <Msg>(
  h: Html.H<Msg>,
  props: QuantumExposureScorecardViewProps<Msg>
) => {
  const tierBadge = overallTierBadge(props.scorecard.overallTier)
  const recOffer = SARAH_SERVICE_CATALOG.find((o) => o.id === props.scorecard.recommendedOfferId)

  return h.div
    .class("oa-sarah-scorecard")
    .attrs({
      "data-testid": "sarah-exposure-scorecard",
      "data-overall-tier": props.scorecard.overallTier
    })
    .children(
      h.div.class("oa-sarah-scorecard-hero").children(
        h.div.class("oa-sarah-scorecard-hero-top").children(
          Badge(h, {
            size: "sm",
            variant: "soft",
            color: tierBadge.color,
            pill: true,
            attrs: { "data-testid": "sarah-overall-tier-badge" },
            children: tierBadge.label
          }),
          h.span
            .class("oa-sarah-completeness")
            .children(`${props.scorecard.completenessPct}% profile captured`),
          Button(h, {
            size: "xs",
            variant: "outline",
            color: "secondary",
            attrs: { "data-testid": "sarah-download-brief-btn" },
            onClick: props.onDownloadBrief,
            children: [Icon(h, { name: "arrow-down", size: 12 }), h.span("Download Brief (.md)")]
          })
        ),
        h.h2.class("oa-sarah-scorecard-headline").children(props.scorecard.headline),
        h.p.class("oa-sarah-scorecard-takeaway").children(props.scorecard.calibratedTakeaway),
        recOffer
          ? h.div.class("oa-sarah-scorecard-rec-strip").children(
              h.span.class("oa-sarah-scorecard-rec-text").children(
                `Matched step: ${recOffer.title} (${recOffer.priceDisplayUsd} · ${recOffer.turnaround})`
              ),
              Button(h, {
                size: "xs",
                color: "primary",
                variant: "soft",
                attrs: { "data-testid": "sarah-jump-recommended-offer" },
                onClick: () => props.onViewRecommendedOffer(recOffer.id),
                children: [h.span("View Package"), Icon(h, { name: "arrow-up-right", size: 11 })]
              })
            )
          : null
      ),

      TlsProbeBarView(h, {
        domainDraft: props.domainDraft,
        probeBusy: props.probeBusy,
        probes: props.probes,
        onChangeDomainDraft: props.onChangeDomainDraft,
        onRunProbe: props.onRunProbe
      }),

      props.scorecard.triggeredBreakageTraps.length > 0
        ? h.div
            .class("oa-sarah-traps-panel")
            .attrs({ "data-testid": "sarah-triggered-traps" })
            .children(
              h.div.class("oa-sarah-traps-title").children(
                Icon(h, { name: "warning", size: 14 }),
                h.span("Production Breakage Traps Triggered by Your Stack")
              ),
              ...props.scorecard.triggeredBreakageTraps.map((trap) =>
                h.div.key(trap.id).class("oa-sarah-trap-item").children(
                  h.strong(`Trap #${trap.number} — ${trap.title}: `),
                  h.span(trap.remediation)
                )
              )
            )
        : null,

      h.div.class("oa-sarah-surfaces-list").children(
        ...props.scorecard.surfaces.map((surface) => renderSurfaceCard(h, surface))
      )
    )
}

export interface SarahServiceCatalogViewProps<Msg> {
  readonly recommendedOfferId: SarahOfferId
  readonly selectedOfferId: SarahOfferId
  readonly activeQuote: DealEvaluationResult | null
  readonly paymentUrl: string | null
  readonly paymentMode: "live" | "dry_run" | null
  readonly leadName: string
  readonly leadEmail: string
  readonly leadCompany: string
  readonly leadSaved: boolean
  readonly escalationSent: boolean
  readonly briefSentMessage: string | null
  readonly actionBusy: boolean
  readonly actionError: string | null
  readonly onSelectOffer: (offerId: SarahOfferId) => Msg
  readonly onChangeLeadName: (val: string) => Msg
  readonly onChangeLeadEmail: (val: string) => Msg
  readonly onChangeLeadCompany: (val: string) => Msg
  readonly onSaveLeadAndSendBrief: () => Msg
  readonly onRequestCheckoutLink: () => Msg
  readonly onEscalateToFounder: () => Msg
}

export const SarahServiceCatalogView = <Msg>(
  h: Html.H<Msg>,
  props: SarahServiceCatalogViewProps<Msg>
) => {
  const pqcOffers = SARAH_SERVICE_CATALOG.filter((o) => o.category === "quantum_hardening")
  const platformOffers = SARAH_SERVICE_CATALOG.filter((o) => o.category === "openagents_platform")
  const selected =
    SARAH_SERVICE_CATALOG.find((o) => o.id === props.selectedOfferId) ?? SARAH_SERVICE_CATALOG[1]!
  const canSubmitLead = props.leadEmail.includes("@") && props.leadName.trim().length > 0

  return h.div
    .class("oa-sarah-catalog")
    .attrs({ "data-testid": "sarah-service-catalog" })
    .children(
      props.actionError
        ? Alert(h, {
            color: "danger",
            variant: "soft",
            title: "Action could not complete",
            description: props.actionError
          })
        : null,

      // Lead capture & Action card for selected package
      h.div
        .class("oa-sarah-deal-box")
        .attrs({ "data-testid": "sarah-deal-box" })
        .children(
          h.div.class("oa-sarah-deal-header").children(
            h.div.class("oa-sarah-deal-titles").children(
              Badge(h, {
                size: "sm",
                color: selected.id === props.recommendedOfferId ? "success" : "info",
                variant: "soft",
                pill: true,
                children:
                  selected.id === props.recommendedOfferId
                    ? "Matched to Your Exposure"
                    : "Selected Offering"
              }),
              h.h3.class("oa-sarah-deal-title").children(selected.title),
              h.span
                .class("oa-sarah-deal-price")
                .children(`${selected.priceDisplayUsd} USD · ${selected.turnaround}`)
            )
          ),
          h.p.class("oa-sarah-deal-summary").children(selected.summary),
          h.ul.class("oa-sarah-deal-deliverables").children(
            ...selected.deliverables.map((item, idx) =>
              h.li.key(`deliv-${idx}`).children(Icon(h, { name: "check", size: 12 }), h.span(item))
            )
          ),
          props.activeQuote
            ? h.div
                .class("oa-sarah-quote-receipt")
                .attrs({ "data-testid": "sarah-quote-receipt" })
                .children(
                  h.div.class("oa-sarah-quote-top").children(
                    h.span.class("oa-sarah-quote-ref").children(`Quote Ref: ${props.activeQuote.quoteRef}`),
                    Badge(h, {
                      size: "sm",
                      color: props.activeQuote.status === "approved" ? "success" : "warning",
                      variant: "soft",
                      pill: true,
                      children: props.activeQuote.status.toUpperCase()
                    })
                  ),
                  h.p.class("oa-sarah-quote-summary").children(props.activeQuote.summary)
                )
            : null,
          h.div.class("oa-sarah-lead-grid").children(
            Input(h, {
              size: "sm",
              value: props.leadName,
              placeholder: "Your name",
              ariaLabel: "Your name",
              testId: "sarah-lead-name-input",
              onInput: props.onChangeLeadName
            }),
            Input(h, {
              size: "sm",
              type: "email",
              value: props.leadEmail,
              placeholder: "Work email (for brief / checkout)",
              ariaLabel: "Work email",
              testId: "sarah-lead-email-input",
              onInput: props.onChangeLeadEmail
            }),
            Input(h, {
              size: "sm",
              value: props.leadCompany,
              placeholder: "Company / Org (optional)",
              ariaLabel: "Company name",
              testId: "sarah-lead-company-input",
              onInput: props.onChangeLeadCompany
            })
          ),
          h.div.class("oa-sarah-deal-actions").children(
            Button(h, {
              size: "sm",
              variant: "outline",
              color: "secondary",
              loading: props.actionBusy,
              disabled: !canSubmitLead,
              attrs: { "data-testid": "sarah-send-brief-btn" },
              onClick: props.onSaveLeadAndSendBrief,
              children: [
                Icon(h, { name: "file-text", size: 13 }),
                h.span(props.leadSaved ? "Update & Email Brief" : "Email Me My Quantum Brief")
              ]
            }),
            selected.priceUsd === 0
              ? ButtonLink(h, {
                  size: "sm",
                  color: "primary",
                  href:
                    selected.id === "pqc-oss-self-serve"
                      ? "https://github.com/OpenAgentsInc/pqc"
                      : "/",
                  external: selected.id === "pqc-oss-self-serve",
                  attrs: { "data-testid": "sarah-free-offer-link" },
                  children: [
                    h.span(
                      selected.id === "pqc-oss-self-serve"
                        ? "Open OpenAgentsInc/pqc"
                        : "Open OpenAgents"
                    ),
                    Icon(h, { name: "arrow-up-right", size: 12 })
                  ]
                })
              : selected.selfCloseable
                ? Button(h, {
                    size: "sm",
                    color: "primary",
                    loading: props.actionBusy,
                    disabled: !canSubmitLead,
                    attrs: { "data-testid": "sarah-create-checkout-btn" },
                    onClick: props.onRequestCheckoutLink,
                    children: [
                      Icon(h, { name: "credit-card", size: 13 }),
                      h.span(`Lock In (${selected.priceDisplayUsd} USD)`)
                    ]
                  })
                : Button(h, {
                    size: "sm",
                    color: "primary",
                    loading: props.actionBusy,
                    disabled: !canSubmitLead,
                    attrs: { "data-testid": "sarah-escalate-founder-btn" },
                    onClick: props.onEscalateToFounder,
                    children: [
                      Icon(h, { name: "user", size: 13 }),
                      h.span("Escalate to Founder (Chris)")
                    ]
                  })
          ),
          props.paymentUrl
            ? h.div
                .class("oa-sarah-checkout-ready")
                .attrs({ "data-testid": "sarah-payment-link-card" })
                .children(
                  Badge(h, {
                    size: "sm",
                    color: props.paymentMode === "live" ? "success" : "warning",
                    variant: "soft",
                    pill: true,
                    children: props.paymentMode === "live" ? "Stripe USD Checkout Ready" : "Preview / Dry-Run Checkout Quote"
                  }),
                  ButtonLink(h, {
                    size: "sm",
                    color: "primary",
                    href: props.paymentUrl,
                    external: true,
                    attrs: { "data-testid": "sarah-stripe-payment-anchor" },
                    children: [
                      h.span(`Proceed to USD Checkout (${selected.priceDisplayUsd})`),
                      Icon(h, { name: "external-link", size: 12 })
                    ]
                  })
                )
            : null,
          props.escalationSent
            ? Alert(h, {
                color: "success",
                variant: "soft",
                title: "Escalated to Chris (Founder)",
                description:
                  "Your stack exposure summary and package scope have been sent directly to Chris for rapid follow-up."
              })
            : null,
          props.briefSentMessage
            ? Alert(h, {
                color: "info",
                variant: "soft",
                title: "Quantum Exposure Brief Ready",
                description: props.briefSentMessage
              })
            : null
        ),

      // Quantum Hardening Service Ladder
      h.div.class("oa-sarah-section-heading").children("Quantum Hardening Service Ladder (USD)"),
      h.div.class("oa-sarah-offer-grid").children(
        ...pqcOffers.map((offer) =>
          h.div
            .key(offer.id)
            .class(
              `oa-sarah-offer-card${offer.id === props.selectedOfferId ? " oa-sarah-offer-card-active" : ""}`
            )
            .attrs({ "data-testid": `sarah-offer-card-${offer.id}` })
            .children(
              h.div.class("oa-sarah-offer-top").children(
                h.span.class("oa-sarah-offer-title").children(offer.title),
                Badge(h, {
                  size: "sm",
                  color: offer.id === props.recommendedOfferId ? "success" : "secondary",
                  variant: offer.id === props.recommendedOfferId ? "soft" : "outline",
                  pill: true,
                  children: offer.priceDisplayUsd
                })
              ),
              h.p.class("oa-sarah-offer-desc").children(offer.summary),
              h.div.class("oa-sarah-offer-footer").children(
                h.span.class("oa-sarah-offer-turnaround").children(offer.turnaround),
                Button(h, {
                  size: "xs",
                  variant: offer.id === props.selectedOfferId ? "solid" : "ghost",
                  color: offer.id === props.selectedOfferId ? "primary" : "secondary",
                  attrs: { "data-testid": `sarah-select-offer-${offer.id}` },
                  onClick: () => props.onSelectOffer(offer.id),
                  children: offer.id === props.selectedOfferId ? "Selected" : "Select"
                })
              )
            )
        )
      ),

      // Broader OpenAgents Platform & Fleet Services
      h.div
        .class("oa-sarah-section-heading")
        .children("OpenAgents Platform & Agentic Engineering Services"),
      h.div.class("oa-sarah-offer-grid").children(
        ...platformOffers.map((offer) =>
          h.div
            .key(offer.id)
            .class(
              `oa-sarah-offer-card${offer.id === props.selectedOfferId ? " oa-sarah-offer-card-active" : ""}`
            )
            .attrs({ "data-testid": `sarah-offer-card-${offer.id}` })
            .children(
              h.div.class("oa-sarah-offer-top").children(
                h.span.class("oa-sarah-offer-title").children(offer.title),
                Badge(h, {
                  size: "sm",
                  color: "secondary",
                  variant: "outline",
                  pill: true,
                  children: offer.priceDisplayUsd
                })
              ),
              h.p.class("oa-sarah-offer-desc").children(offer.summary),
              h.div.class("oa-sarah-offer-footer").children(
                h.span.class("oa-sarah-offer-turnaround").children(offer.turnaround),
                Button(h, {
                  size: "xs",
                  variant: offer.id === props.selectedOfferId ? "solid" : "ghost",
                  color: offer.id === props.selectedOfferId ? "primary" : "secondary",
                  attrs: { "data-testid": `sarah-select-offer-${offer.id}` },
                  onClick: () => props.onSelectOffer(offer.id),
                  children: offer.id === props.selectedOfferId ? "Selected" : "Select"
                })
              )
            )
        )
      )
    )
}

export const SarahPqcKnowledgeSourcesView = <Msg>(
  h: Html.H<Msg>,
  props: {
    readonly facts: ReadonlyArray<PqcKnowledgeFact>
  }
) =>
  h.div
    .class("oa-sarah-sources")
    .attrs({ "data-testid": "sarah-pqc-sources" })
    .children(
      ...props.facts.map((fact) =>
        h.div.key(fact.id).class("oa-sarah-source-card").children(
          h.h4.class("oa-sarah-source-title").children(fact.title),
          h.p.class("oa-sarah-source-summary").children(fact.summary),
          h.ul.class("oa-sarah-source-points").children(
            ...fact.keyPoints.map((pt, i) => h.li.key(`${fact.id}-pt-${i}`).children(pt))
          ),
          h.div.class("oa-sarah-source-links").children(
            ...fact.citations.map((cit, i) =>
              h.span.key(`${fact.id}-cit-${i}`).children(
                ButtonLink(h, {
                  size: "xs",
                  variant: "outline",
                  color: "secondary",
                  href: cit.url,
                  external: true,
                  children: [h.span(cit.label), Icon(h, { name: "external-link", size: 11 })]
                })
              )
            )
          )
        )
      )
    )
