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
import { Alert, Button, ButtonLink, Input } from "../primitives/index.ts"

/**
 * Reusable `@openagentsinc/ui/voice` architectural components for the Sarah
 * Quantum Risk Assessment & Lead-Generation Funnel (`https://openagents.com/sarah`),
 * styled after `openagents.com` (`#000000` ground, `1px solid #222222` zero-radius
 * framing, `6px` square status dots, and uppercase monospace micro-headers).
 */

function severitySqClass(severity: SarahSurfaceSeverity): string {
  switch (severity) {
    case "safe":
      return "oa-sarah-sq oa-sarah-sq-ok"
    case "watch":
      return "oa-sarah-sq oa-sarah-sq-ivory"
    case "action_needed":
      return "oa-sarah-sq oa-sarah-sq-warn"
    case "urgent":
      return "oa-sarah-sq oa-sarah-sq-danger"
    default:
      return "oa-sarah-sq"
  }
}

function severityLabel(severity: SarahSurfaceSeverity): string {
  switch (severity) {
    case "safe":
      return "VERIFIED PQ-SAFE"
    case "watch":
      return "INVENTORY & WATCH"
    case "action_needed":
      return "ACTION NEEDED"
    case "urgent":
      return "URGENT HNDL"
    default:
      return "AWAITING DETAIL"
  }
}

export function overallTierTag(tier: SarahOverallExposureTier): {
  readonly label: string
  readonly sqClass: string
} {
  switch (tier) {
    case "low":
      return { label: "LOW EXPOSURE", sqClass: "oa-sarah-sq oa-sarah-sq-ok" }
    case "moderate":
      return { label: "MODERATE", sqClass: "oa-sarah-sq oa-sarah-sq-ivory" }
    case "elevated":
      return { label: "ELEVATED RISK", sqClass: "oa-sarah-sq oa-sarah-sq-warn" }
    case "high_hndl":
      return { label: "HIGH HNDL URGENCY", sqClass: "oa-sarah-sq oa-sarah-sq-danger" }
    default:
      return { label: "READY TO ASSESS", sqClass: "oa-sarah-sq oa-sarah-sq-ivory" }
  }
}

export const SarahEmployeeCardView = <Msg>(h: Html.H<Msg>) =>
  h.div
    .class("oa-sarah-employee-card")
    .attrs({ "data-testid": "sarah-employee-card" })
    .children(
      h.div.class("oa-sarah-arch-head").children(
        h.span.class("oa-sarah-arch-head-left").children(
          h.span.class("oa-sarah-sq oa-sarah-sq-ivory"),
          h.span("SARAH · AI EMPLOYEE & AUTHORITY BOUNDARY")
        ),
        h.span
          .class("oa-sarah-arch-meta")
          .children(
            `SELF-CLOSE CEILING: $${SARAH_EMPLOYEE_CARD.selfCloseCeilingUsd.toLocaleString("en-US")} USD`
          )
      ),
      h.div.class("oa-sarah-employee-columns").children(
        h.ul.class("oa-sarah-employee-list").children(
          ...SARAH_EMPLOYEE_CARD.canDo.map((line, i) =>
            h.li.key(`can-${i}`).class("oa-sarah-employee-item oa-sarah-employee-can").children(
              Icon(h, { name: "check", size: 14 }),
              h.span(line)
            )
          )
        ),
        h.ul.class("oa-sarah-employee-list").children(
          ...SARAH_EMPLOYEE_CARD.cannotDo.map((line, i) =>
            h.li.key(`cant-${i}`).class("oa-sarah-employee-item oa-sarah-employee-cant").children(
              Icon(h, { name: "x", size: 14 }),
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
    .class("oa-sarah-arch-card")
    .attrs({ "data-testid": "sarah-tls-probe-box" })
    .children(
      h.div.class("oa-sarah-arch-head").children(
        h.span.class("oa-sarah-arch-head-left").children(
          h.span.class("oa-sarah-sq oa-sarah-sq-ivory"),
          h.span("LIVE HYBRID POST-QUANTUM TLS 1.3 PROBE")
        ),
        h.span.class("oa-sarah-arch-meta").children("PORT 443 · X25519MLKEM768")
      ),
      h.div.class("oa-sarah-arch-body").children(
        h.p
          .class("oa-sarah-arch-copy")
          .children("Test any public domain on port 443 in real time (or ask Sarah aloud)."),
        h.div.class("oa-sarah-probe-input-row").children(
          h.div.class("min-w-0 flex-1").children(
            Input(h, {
              size: "sm",
              value: props.domainDraft,
              placeholder: "openagents.com or api.yourcompany.com",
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
            color: "primary",
            variant: "solid",
            loading: props.probeBusy,
            disabled: props.domainDraft.trim().length === 0,
            attrs: { "data-testid": "sarah-tls-probe-btn" },
            onClick: props.onRunProbe,
            children: [Icon(h, { name: "globe", size: 14 }), h.span("Probe TLS")]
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
                        h.span.class("oa-sarah-arch-head-left").children(
                          h.span.class(
                            probe.pqReady
                              ? "oa-sarah-sq oa-sarah-sq-ok"
                              : probe.reachable
                                ? "oa-sarah-sq oa-sarah-sq-warn"
                                : "oa-sarah-sq oa-sarah-sq-danger"
                          ),
                          h.span.class("oa-sarah-probe-domain").children(probe.domain)
                        ),
                        h.span.class("oa-sarah-mono-tag").children(
                          probe.pqReady
                            ? `PQ-OK · ${probe.negotiatedGroup ?? "Hybrid ML-KEM"}`
                            : probe.reachable
                              ? `CLASSICAL-ONLY · ${probe.negotiatedGroup ?? "ECDH"}`
                              : "UNREACHABLE"
                        ),
                        h.span.class("oa-sarah-probe-meta").children(`${probe.latencyMs} MS`)
                      ),
                      h.p.class("oa-sarah-probe-summary").children(probe.summary)
                    )
                )
              )
          : null
      )
    )

function renderSurfaceCard<Msg>(h: Html.H<Msg>, surface: ExposureSurfaceAssessment, idx: number) {
  return h.div
    .key(surface.id)
    .class("oa-sarah-surface-row")
    .attrs({
      "data-testid": `sarah-surface-${surface.id}`,
      "data-severity": surface.severity
    })
    .children(
      h.div.class("oa-sarah-surface-header").children(
        h.span.class("oa-sarah-arch-head-left").children(
          h.span.class("oa-sarah-surface-idx").children(`0${idx + 1}`),
          h.span.class("oa-sarah-surface-title").children(surface.title.replace(/^\d+\.\s*/, ""))
        ),
        h.span.class("oa-sarah-mono-tag").children(
          h.span.class(severitySqClass(surface.severity)),
          h.span(severityLabel(surface.severity))
        )
      ),
      h.p.class("oa-sarah-surface-summary").children(surface.summary),
      surface.alreadySafe
        ? h.div.class("oa-sarah-surface-safe").children(
            Icon(h, { name: "check-circle", size: 14 }),
            h.span(surface.alreadySafe)
          )
        : null,
      h.div.class("oa-sarah-surface-action").children(
        h.span.class("oa-sarah-surface-action-label").children("NEXT MOVE // "),
        h.span(surface.recommendedAction)
      )
    )
}

export interface QuantumExposureScorecardViewProps<Msg> {
  readonly scorecard: QuantumExposureScorecard
  readonly domainDraft: string
  readonly probeBusy: boolean
  readonly probes: ReadonlyArray<TlsProbeReceipt>
  readonly repoConnectedSlug?: string | null | undefined
  readonly onChangeDomainDraft: (value: string) => Msg
  readonly onRunProbe: () => Msg
  readonly onOpenRepoAudit: () => Msg
  readonly onViewRecommendedOffer: (offerId: SarahOfferId) => Msg
  readonly onDownloadBrief: () => Msg
}

export const QuantumExposureScorecardView = <Msg>(
  h: Html.H<Msg>,
  props: QuantumExposureScorecardViewProps<Msg>
) => {
  const tier = overallTierTag(props.scorecard.overallTier)
  const recOffer = SARAH_SERVICE_CATALOG.find((o) => o.id === props.scorecard.recommendedOfferId)

  return h.div
    .class("oa-sarah-scorecard")
    .attrs({
      "data-testid": "sarah-exposure-scorecard",
      "data-overall-tier": props.scorecard.overallTier
    })
    .children(
      // Executive Summary Architectural Block
      h.div.class("oa-sarah-arch-card").children(
        h.div.class("oa-sarah-arch-head").children(
          h.span
            .class("oa-sarah-arch-head-left")
            .attrs({ "data-testid": "sarah-overall-tier-badge" })
            .children(h.span.class(tier.sqClass), h.span(`POSTURE // ${tier.label}`)),
          h.div.class("oa-sarah-head-actions").children(
            Button(h, {
              size: "xs",
              variant: "outline",
              color: "secondary",
              attrs: { "data-testid": "sarah-download-brief-btn" },
              onClick: props.onDownloadBrief,
              children: [Icon(h, { name: "arrow-down", size: 14 }), h.span("Brief (.md)")]
            })
          )
        ),
        h.div.class("oa-sarah-arch-body").children(
          h.h2.class("oa-sarah-scorecard-headline").children(props.scorecard.headline),
          h.p.class("oa-sarah-scorecard-takeaway").children(props.scorecard.calibratedTakeaway),
          h.div.class("oa-sarah-scorecard-cta-strip").children(
            Button(h, {
              size: "sm",
              color: "primary",
              variant: "solid",
              attrs: { "data-testid": "sarah-open-repo-audit-btn" },
              onClick: props.onOpenRepoAudit,
              children: [
                Icon(h, { name: "git-branch", size: 14 }),
                h.span(
                  props.repoConnectedSlug
                    ? `Repo Attached (${props.repoConnectedSlug}) · Open Workspace Chat`
                    : "Connect Repo & Audit Codebase"
                )
              ]
            }),
            recOffer
              ? Button(h, {
                  size: "sm",
                  color: "secondary",
                  variant: "outline",
                  attrs: { "data-testid": "sarah-jump-recommended-offer" },
                  onClick: () => props.onViewRecommendedOffer(recOffer.id),
                  children: [
                    h.span(`${recOffer.title} (${recOffer.priceDisplayUsd})`),
                    Icon(h, { name: "arrow-up-right", size: 14 })
                  ]
                })
              : null
          )
        )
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
            .class("oa-sarah-arch-card oa-sarah-traps-panel")
            .attrs({ "data-testid": "sarah-triggered-traps" })
            .children(
              h.div.class("oa-sarah-arch-head").children(
                h.span.class("oa-sarah-arch-head-left").children(
                  h.span.class("oa-sarah-sq oa-sarah-sq-warn"),
                  h.span("PRODUCTION BREAKAGE TRAPS DETECTED")
                ),
                h.span
                  .class("oa-sarah-arch-meta")
                  .children(`${props.scorecard.triggeredBreakageTraps.length} ACTIVE`)
              ),
              h.div.class("oa-sarah-arch-body").children(
                ...props.scorecard.triggeredBreakageTraps.map((trap) =>
                  h.div.key(trap.id).class("oa-sarah-trap-item").children(
                    h.strong(`TRAP 0${trap.number} · ${trap.title.toUpperCase()} — `),
                    h.span(trap.remediation)
                  )
                )
              )
            )
        : null,

      // 5 Cryptographic Surfaces in a crisp 1px hairline architectural stack
      h.div.class("oa-sarah-arch-card").children(
        h.div.class("oa-sarah-arch-head").children(
          h.span.class("oa-sarah-arch-head-left").children(
            h.span.class("oa-sarah-sq oa-sarah-sq-ivory"),
            h.span("CRYPTOGRAPHIC EXPOSURE MATRIX")
          ),
          h.span.class("oa-sarah-arch-meta").children("NIST FIPS 203 · 204 · 205")
        ),
        h.div.class("oa-sarah-surfaces-grid").children(
          ...props.scorecard.surfaces.map((surface, idx) => renderSurfaceCard(h, surface, idx))
        )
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

      h.div
        .class("oa-sarah-arch-card")
        .attrs({ "data-testid": "sarah-deal-box" })
        .children(
          h.div.class("oa-sarah-arch-head").children(
            h.span.class("oa-sarah-arch-head-left").children(
              h.span.class(
                selected.id === props.recommendedOfferId
                  ? "oa-sarah-sq oa-sarah-sq-ok"
                  : "oa-sarah-sq oa-sarah-sq-ivory"
              ),
              h.span(
                selected.id === props.recommendedOfferId
                  ? "MATCHED PACKAGE // USD FIXED SCOPE"
                  : "SELECTED PACKAGE // USD FIXED SCOPE"
              )
            ),
            h.span
              .class("oa-sarah-arch-meta")
              .children(`${selected.priceDisplayUsd} USD · ${selected.turnaround.toUpperCase()}`)
          ),
          h.div.class("oa-sarah-arch-body").children(
            h.h3.class("oa-sarah-deal-title").children(selected.title),
            h.p.class("oa-sarah-deal-summary").children(selected.summary),
            h.ul.class("oa-sarah-deal-deliverables").children(
              ...selected.deliverables.map((item, idx) =>
                h.li.key(`deliv-${idx}`).children(Icon(h, { name: "check", size: 14 }), h.span(item))
              )
            ),
            props.activeQuote
              ? h.div
                  .class("oa-sarah-quote-receipt")
                  .attrs({ "data-testid": "sarah-quote-receipt" })
                  .children(
                    h.div.class("oa-sarah-quote-top").children(
                      h.span.class("oa-sarah-quote-ref").children(`QUOTE // ${props.activeQuote.quoteRef}`),
                      h.span.class("oa-sarah-mono-tag").children(props.activeQuote.status.toUpperCase())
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
                  Icon(h, { name: "file-text", size: 14 }),
                  h.span(props.leadSaved ? "Update & Email Brief" : "Email Quantum Brief")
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
                      Icon(h, { name: "arrow-up-right", size: 14 })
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
                        Icon(h, { name: "credit-card", size: 14 }),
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
                        Icon(h, { name: "user", size: 14 }),
                        h.span("Escalate to Founder (Chris)")
                      ]
                    })
            ),
            props.paymentUrl
              ? h.div
                  .class("oa-sarah-checkout-ready")
                  .attrs({ "data-testid": "sarah-payment-link-card" })
                  .children(
                    h.span
                      .class("oa-sarah-mono-tag")
                      .children(
                        props.paymentMode === "live"
                          ? "STRIPE USD CHECKOUT READY"
                          : "PREVIEW / DRY-RUN QUOTE"
                      ),
                    ButtonLink(h, {
                      size: "sm",
                      color: "primary",
                      href: props.paymentUrl,
                      external: true,
                      attrs: { "data-testid": "sarah-stripe-payment-anchor" },
                      children: [
                        h.span(`Proceed to USD Checkout (${selected.priceDisplayUsd})`),
                        Icon(h, { name: "external-link", size: 14 })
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
          )
        ),

      h.div.class("oa-sarah-section-heading").children("01 // QUANTUM HARDENING SERVICE LADDER (USD)"),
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
                h.span.class("oa-sarah-mono-tag").children(offer.priceDisplayUsd)
              ),
              h.p.class("oa-sarah-offer-desc").children(offer.summary),
              h.div.class("oa-sarah-offer-footer").children(
                h.span.class("oa-sarah-offer-turnaround").children(offer.turnaround),
                Button(h, {
                  size: "xs",
                  variant: offer.id === props.selectedOfferId ? "solid" : "outline",
                  color: offer.id === props.selectedOfferId ? "primary" : "secondary",
                  attrs: { "data-testid": `sarah-select-offer-${offer.id}` },
                  onClick: () => props.onSelectOffer(offer.id),
                  children: offer.id === props.selectedOfferId ? "Selected" : "Select"
                })
              )
            )
        )
      ),

      h.div
        .class("oa-sarah-section-heading")
        .children("02 // OPENAGENTS PLATFORM & AGENTIC ENGINEERING SERVICES"),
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
                h.span.class("oa-sarah-mono-tag").children(offer.priceDisplayUsd)
              ),
              h.p.class("oa-sarah-offer-desc").children(offer.summary),
              h.div.class("oa-sarah-offer-footer").children(
                h.span.class("oa-sarah-offer-turnaround").children(offer.turnaround),
                Button(h, {
                  size: "xs",
                  variant: offer.id === props.selectedOfferId ? "solid" : "outline",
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
      ...props.facts.map((fact, idx) =>
        h.div.key(fact.id).class("oa-sarah-arch-card").children(
          h.div.class("oa-sarah-arch-head").children(
            h.span.class("oa-sarah-arch-head-left").children(
              h.span.class("oa-sarah-sq oa-sarah-sq-ivory"),
              h.span(`REF 0${idx + 1} // ${fact.id.toUpperCase()}`)
            ),
            h.span.class("oa-sarah-arch-meta").children("PRIMARY STANDARD")
          ),
          h.div.class("oa-sarah-arch-body").children(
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
                    children: [h.span(cit.label), Icon(h, { name: "external-link", size: 14 })]
                  })
                )
              )
            )
          )
        )
      )
    )
