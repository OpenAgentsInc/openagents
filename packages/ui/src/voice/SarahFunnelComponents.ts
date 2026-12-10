import type { Html } from "effect/ui/html"
import {
  SARAH_SERVICE_CATALOG,
  type DealEvaluationResult,
  type ExposureSurfaceAssessment,
  type ExposureSurfaceId,
  type QuantumExposureScorecard,
  type SarahOfferId,
  type SarahOverallExposureTier,
  type SarahSurfaceSeverity,
  type TlsProbeReceipt
} from "@openagentsinc/shared/sarah-funnel.ts"
import type { PqcKnowledgeFact, PqcKnowledgeTopicId } from "@openagentsinc/shared/sarah-pqc.ts"
import { Icon } from "../icons/index.ts"
import { InlinePair } from "../InlinePair.ts"
import { Alert, Button, ButtonLink, Input } from "../primitives/index.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { Row, RowList } from "../Row.ts"

/**
 * Darklit v2 Quantum Risk Assessment & Service components (`https://openagents.com/quantum`).
 *
 * Uses RingGlyph, InlinePair, flat RowList, and <= 35-word inspector budgets
 * (docs/design/DESIGN-BIBLE.md).
 */

function severityRing(severity: SarahSurfaceSeverity): RingGlyphOptions {
  switch (severity) {
    case "safe":
      return { state: "semantic", tone: "ok", decorative: true }
    case "watch":
      return { state: "idle", settled: true, decorative: true }
    case "action_needed":
      return { state: "semantic", tone: "warn", decorative: true }
    case "urgent":
      return { state: "semantic", tone: "alert", decorative: true }
    default:
      return { state: "idle", decorative: true }
  }
}

function severityText(severity: SarahSurfaceSeverity): string {
  switch (severity) {
    case "safe":
      return "Safe"
    case "watch":
      return "Watch"
    case "action_needed":
      return "Action needed"
    case "urgent":
      return "Urgent"
    default:
      return "Unchecked"
  }
}

function surfaceShortName(id: ExposureSurfaceId): string {
  switch (id) {
    case "transit_hndl":
      return "Transit"
    case "auth_tokens":
      return "Auth"
    case "signatures_supply_chain":
      return "Signing"
    case "schema_agility":
      return "Schemas"
    case "at_rest_and_boundaries":
      return "At rest"
  }
}

function surfaceHintSentence(id: ExposureSurfaceId): string {
  switch (id) {
    case "transit_hndl":
      return "Checks TLS 1.3 key exchange for hybrid ML-KEM readiness."
    case "auth_tokens":
      return "Flags JWT cookies and proxy headers that overflow with PQ keys."
    case "signatures_supply_chain":
      return "Reviews release, webhook, and certificate signing paths."
    case "schema_agility":
      return "Checks database columns and wire structs for key-size limits."
    case "at_rest_and_boundaries":
      return "Verifies AES-256 and SHA-256 storage posture."
  }
}

function trapShortTitle(id: string): string {
  switch (id) {
    case "cookie_and_header_overflow":
      return "Cookie size"
    case "db_column_truncation":
      return "Column width"
    case "tls_clienthello_middleboxes":
      return "TLS middlebox"
    case "tls_cert_chain_bloat":
      return "Cert chain"
    case "udp_quic_dnssec_mtu":
      return "UDP budget"
    case "fixed_length_wire_structs":
      return "Wire structs"
    default:
      return "Sizing risk"
  }
}

function offerShortName(id: SarahOfferId): string {
  switch (id) {
    case "pqc-oss-self-serve":
      return "Open-source kit"
    case "pqc-readiness-cbom":
      return "CBOM audit"
    case "pqc-hybrid-quick-win":
      return "Hybrid TLS"
    case "pqc-hybrid-multi-service":
      return "Multi-service PQ"
    case "pqc-full-migration":
      return "Full migration"
    case "oa-platform-credits":
      return "Cloud workspace"
    case "oa-agent-quick-win":
      return "Quick win"
    case "oa-fleet-sprint-starter":
      return "Fleet sprint"
    case "oa-fleet-sprint-full":
      return "Enterprise fleet"
    case "oa-autopilot-retainer":
      return "Autopilot"
  }
}

function offerShortPrice(priceDisplayUsd: string): string {
  return priceDisplayUsd === "Free + USD Compute Credits" ? "Free" : priceDisplayUsd
}

function pqcTopicShort(id: PqcKnowledgeTopicId): {
  readonly name: string
  readonly ref: string
  readonly hint: string
} {
  switch (id) {
    case "dec2-2026-advisory-calibration":
      return {
        name: "CISA advisory",
        ref: "Dec 2026",
        hint: "Classical crypto holds tonight, while NIST migration timelines compressed."
      }
    case "nist-fips-203-ml-kem":
      return {
        name: "ML-KEM",
        ref: "FIPS 203",
        hint: "Hybrid key exchange stops harvest-now-decrypt-later traffic capture."
      }
    case "nist-fips-204-ml-dsa":
      return {
        name: "ML-DSA",
        ref: "FIPS 204",
        hint: "Primary lattice signatures for APIs, tokens, and software releases."
      }
    case "nist-fips-205-slh-dsa":
      return {
        name: "SLH-DSA",
        ref: "FIPS 205",
        hint: "Stateless hash signatures for root keys and firmware anchors."
      }
    case "symmetric-and-hashes-safe":
      return {
        name: "Symmetric",
        ref: "AES-256",
        hint: "AES-256 and SHA-256 remain quantum-safe without emergency replacement."
      }
    case "six-production-breakage-traps":
      return {
        name: "Breakage traps",
        ref: "6 checks",
        hint: "Cookie, header, column, MTU, and fixed-array size limits."
      }
    case "vetted-production-libraries":
      return {
        name: "Libraries",
        ref: "FIPS 140-3",
        hint: "Deploy OpenSSL, AWS-LC, BoringSSL, or Go stdlib in production."
      }
    case "bitcoin-nostr-protocol-nuance":
      return {
        name: "Protocol keys",
        ref: "secp256k1",
        hint: "Distinguishes exposed on-chain pubkeys from hash-protected outputs."
      }
    case "bip360-p2mr-and-shrincs":
      return {
        name: "BIP-360",
        ref: "P2MR",
        hint: "Pay-to-Merkle-Root removes exposed elliptic-curve key-path spends."
      }
  }
}

export function overallTierTag(tier: SarahOverallExposureTier): {
  readonly label: string
  readonly ring: RingGlyphOptions
} {
  switch (tier) {
    case "low":
      return { label: "Low risk", ring: { state: "semantic", tone: "ok", decorative: true } }
    case "moderate":
      return { label: "Moderate", ring: { state: "idle", settled: true, decorative: true } }
    case "elevated":
      return { label: "Elevated risk", ring: { state: "semantic", tone: "warn", decorative: true } }
    case "high_hndl":
      return { label: "High urgency", ring: { state: "semantic", tone: "alert", decorative: true } }
    default:
      return { label: "Unchecked", ring: { state: "idle", decorative: true } }
  }
}

export const SarahEmployeeCardView = <Msg>(h: Html.H<Msg>) =>
  h.div
    .class("oa-sarah-employee-line")
    .attrs({ "data-testid": "sarah-employee-card" })
    .children(
      RingGlyph(h, { state: "idle", decorative: true }),
      InlinePair(h, {
        primary: "AI advisor",
        muted: "$10k limit",
        separator: "·"
      })
    )

export interface TlsProbeBarProps<Msg> {
  readonly domainDraft: string
  readonly probeBusy: boolean
  readonly probes: ReadonlyArray<TlsProbeReceipt>
  readonly onChangeDomainDraft: (value: string) => Msg
  readonly onRunProbe: () => Msg
  readonly onDownloadBrief?: (() => Msg) | undefined
}

export const TlsProbeBarView = <Msg>(h: Html.H<Msg>, props: TlsProbeBarProps<Msg>) =>
  h.div
    .class("oa-sarah-card")
    .attrs({ "data-testid": "sarah-tls-probe-box" })
    .children(
      h.div.class("oa-sarah-probe-input-row").children(
        h.div.class("min-w-0 flex-1").children(
          Input(h, {
            size: "sm",
            value: props.domainDraft,
            placeholder: "example.com",
            ariaLabel: "Domain to check",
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
          children: "Check TLS"
        }),
        props.onDownloadBrief
          ? Button(h, {
              size: "sm",
              variant: "ghost",
              color: "secondary",
              attrs: { "data-testid": "sarah-download-brief-btn" },
              onClick: props.onDownloadBrief,
              children: "Brief"
            })
          : null
      ),
      props.probes.length > 0
        ? RowList(h, {
            label: "TLS checks",
            testId: "sarah-tls-probe-results",
            children: props.probes.map((probe) =>
              Row(h, {
                key: `${probe.domain}-${probe.checkedAtIso}`,
                testId: `sarah-tls-receipt-${probe.domain}`,
                attrs: { "data-pq-ready": probe.pqReady ? "true" : "false" },
                ring: probe.pqReady
                  ? { state: "semantic", tone: "ok" }
                  : probe.reachable
                    ? { state: "semantic", tone: "warn" }
                    : { state: "semantic", tone: "alert" },
                pair: {
                  primary: probe.domain,
                  muted: probe.pqReady
                    ? "Hybrid TLS"
                    : probe.reachable
                      ? "Classical TLS"
                      : "Unreachable",
                  separator: "·"
                }
              })
            )
          })
        : null
    )

function renderSurfaceRow<Msg>(h: Html.H<Msg>, surface: ExposureSurfaceAssessment) {
  const shortName = surfaceShortName(surface.id)
  return Row(h, {
    key: surface.id,
    testId: `sarah-surface-${surface.id}`,
    attrs: { "data-severity": surface.severity },
    ring: severityRing(surface.severity),
    pair: {
      primary: shortName,
      muted: severityText(surface.severity),
      separator: "·"
    },
    hint: {
      id: `hint-quantum-${surface.id}`,
      name: shortName,
      sentence: surfaceHintSentence(surface.id)
    }
  })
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
) =>
  h.div
    .class("oa-sarah-scorecard")
    .attrs({
      "data-testid": "sarah-exposure-scorecard",
      "data-overall-tier": props.scorecard.overallTier
    })
    .children(
      TlsProbeBarView(h, {
        domainDraft: props.domainDraft,
        probeBusy: props.probeBusy,
        probes: props.probes,
        onChangeDomainDraft: props.onChangeDomainDraft,
        onRunProbe: props.onRunProbe,
        onDownloadBrief: props.onDownloadBrief
      }),

      props.scorecard.triggeredBreakageTraps.length > 0
        ? h.div
            .class("oa-sarah-card-flush")
            .attrs({ "data-testid": "sarah-triggered-traps" })
            .children(
              RowList(h, {
                label: "Breakage risks",
                children: props.scorecard.triggeredBreakageTraps.map((trap) =>
                  Row(h, {
                    key: trap.id,
                    ring: { state: "semantic", tone: "warn" },
                    pair: {
                      primary: trapShortTitle(trap.id),
                      muted: "Size limit",
                      separator: "·"
                    }
                  })
                )
              })
            )
        : null,

      h.div.class("oa-sarah-card-flush").children(
        RowList(h, {
          label: "Exposure surfaces",
          children: props.scorecard.surfaces.map((surface) => renderSurfaceRow(h, surface))
        })
      )
    )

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
            description: props.actionError
          })
        : null,

      h.div
        .class("oa-sarah-card")
        .attrs({ "data-testid": "sarah-deal-box" })
        .children(
          h.div.class("oa-sarah-bar-row").children(
            h.span.class("oa-sarah-status-pair").children(
              RingGlyph(h, {
                state: selected.id === props.recommendedOfferId ? "semantic" : "active",
                tone: "ok",
                decorative: true
              }),
              InlinePair(h, {
                primary: offerShortName(selected.id),
                muted: offerShortPrice(selected.priceDisplayUsd),
                separator: "·"
              })
            )
          ),
          h.div.class("oa-sarah-lead-grid").children(
            Input(h, {
              size: "sm",
              value: props.leadName,
              placeholder: "Name",
              ariaLabel: "Your name",
              testId: "sarah-lead-name-input",
              onInput: props.onChangeLeadName
            }),
            Input(h, {
              size: "sm",
              type: "email",
              value: props.leadEmail,
              placeholder: "Work email",
              ariaLabel: "Work email",
              testId: "sarah-lead-email-input",
              onInput: props.onChangeLeadEmail
            }),
            Input(h, {
              size: "sm",
              value: props.leadCompany,
              placeholder: "Company",
              ariaLabel: "Company name",
              testId: "sarah-lead-company-input",
              onInput: props.onChangeLeadCompany
            })
          ),
          h.div.class("oa-sarah-actions-row").children(
            Button(h, {
              size: "sm",
              variant: "outline",
              color: "secondary",
              loading: props.actionBusy,
              disabled: !canSubmitLead,
              attrs: { "data-testid": "sarah-send-brief-btn" },
              onClick: props.onSaveLeadAndSendBrief,
              children: props.leadSaved ? "Update brief" : "Email brief"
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
                  children: selected.id === "pqc-oss-self-serve" ? "Open GitHub" : "Open app"
                })
              : selected.selfCloseable
                ? Button(h, {
                    size: "sm",
                    color: "primary",
                    loading: props.actionBusy,
                    disabled: !canSubmitLead,
                    attrs: { "data-testid": "sarah-create-checkout-btn" },
                    onClick: props.onRequestCheckoutLink,
                    children: "Checkout"
                  })
                : Button(h, {
                    size: "sm",
                    color: "primary",
                    loading: props.actionBusy,
                    disabled: !canSubmitLead,
                    attrs: { "data-testid": "sarah-escalate-founder-btn" },
                    onClick: props.onEscalateToFounder,
                    children: "Ask Chris"
                  })
          ),
          props.paymentUrl
            ? h.div
                .class("oa-sarah-bar-row")
                .attrs({ "data-testid": "sarah-payment-link-card" })
                .children(
                  h.span.class("oa-sarah-status-pair").children(
                    RingGlyph(h, { state: "semantic", tone: "ok", decorative: true }),
                    InlinePair(h, {
                      primary: "Checkout ready",
                      muted: offerShortPrice(selected.priceDisplayUsd),
                      separator: "·"
                    })
                  ),
                  ButtonLink(h, {
                    size: "xs",
                    color: "primary",
                    href: props.paymentUrl,
                    external: true,
                    attrs: { "data-testid": "sarah-stripe-payment-anchor" },
                    children: [h.span("Pay"), Icon(h, { name: "external-link", size: 14 })]
                  })
                )
            : null,
          props.escalationSent
            ? Alert(h, {
                color: "success",
                variant: "soft",
                description: "Escalated to Chris"
              })
            : null,
          props.briefSentMessage
            ? Alert(h, {
                color: "info",
                variant: "soft",
                description: "Brief saved"
              })
            : null
        ),

      h.div.class("oa-sarah-card-flush").children(
        RowList(h, {
          label: "Packages",
          children: SARAH_SERVICE_CATALOG.map((offer) =>
            Row(h, {
              key: offer.id,
              testId: `sarah-offer-card-${offer.id}`,
              selected: offer.id === props.selectedOfferId,
              ring:
                offer.id === props.selectedOfferId
                  ? { state: "active" }
                  : { state: "idle" },
              pair: {
                primary: offerShortName(offer.id),
                muted: offerShortPrice(offer.priceDisplayUsd),
                separator: "·"
              },
              control: Button(h, {
                size: "xs",
                variant: offer.id === props.selectedOfferId ? "solid" : "ghost",
                color: offer.id === props.selectedOfferId ? "primary" : "secondary",
                attrs: { "data-testid": `sarah-select-offer-${offer.id}` },
                onClick: () => props.onSelectOffer(offer.id),
                children: offer.id === props.selectedOfferId ? "Selected" : "Select"
              })
            })
          )
        })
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
      h.div.class("oa-sarah-card-flush").children(
        RowList(h, {
          label: "Standards",
          children: props.facts.map((fact) => {
            const meta = pqcTopicShort(fact.id)
            const firstUrl = fact.citations[0]?.url
            return Row(h, {
              key: fact.id,
              ring: { state: "idle" },
              pair: {
                primary: meta.name,
                muted: meta.ref,
                separator: "·"
              },
              hint: {
                id: `hint-pqc-${fact.id}`,
                name: meta.name,
                sentence: meta.hint
              },
              control: firstUrl
                ? ButtonLink(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    href: firstUrl,
                    external: true,
                    children: [h.span("Open"), Icon(h, { name: "external-link", size: 14 })]
                  })
                : undefined
            })
          })
        })
      )
    )
