import type { AtLevel, XpClass } from "@openagentsinc/shared/earn-xp.ts"
import type { Html } from "effect/ui/html"
import { Alert } from "../Alert.ts"
import { Badge } from "../Badge.ts"
import { Button } from "../Button.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { Switch } from "../Switch.ts"
import type { BadgeColor } from "../types.ts"
import { SettingsRow, SettingsSection } from "../workbench/SettingsSection.ts"

export type EarnModeKind = "only_me" | "both_me_first" | "dedicated" | "overnight_bare"

export interface EarnModeClassItem {
  readonly xpClass: XpClass
  readonly label: string
  readonly level: number
  readonly xp: number
  readonly enabled: boolean
  readonly postureLabel?: string | undefined
}

export interface EarnModeViewOptions<Msg> {
  readonly enabled: boolean
  readonly mode: EarnModeKind
  readonly overallLevel: number
  readonly totalXp: number
  readonly nextLevelThresholdXp: number
  readonly progressRatio: number
  readonly todayCreditsFormatted: string
  readonly balanceFormatted: string
  readonly claimableFormatted: string | null
  readonly verifiedTier: AtLevel
  readonly hoursLabel: string
  readonly linkedKeyPrefix: string | null
  readonly classes: ReadonlyArray<EarnModeClassItem>
  readonly loading?: boolean | undefined
  readonly busyAction?: "start" | "pause" | "claim" | "toggle" | null | undefined
  readonly notice?: string | null | undefined
  readonly error?: string | null | undefined
  readonly onStart?: Msg | undefined
  readonly onPause?: Msg | undefined
  readonly onClaimCredits?: Msg | undefined
  readonly onToggleClass?: ((xpClass: XpClass, enabled: boolean) => Msg | undefined) | undefined
  readonly onRunDoctor?: Msg | undefined
  readonly testId?: string | undefined
}

const formatTierMeta = (
  tier: AtLevel
): {
  readonly tierBadge: string
  readonly shortName: string
  readonly multiplier: string
  readonly badgeColor: BadgeColor
  readonly ringTone: "ok" | "warn"
} => {
  switch (tier) {
    case "open":
      return {
        tierBadge: "Tier 1",
        shortName: "Standard",
        multiplier: "1.0×",
        badgeColor: "secondary",
        ringTone: "warn"
      }
    case "hardened-os":
      return {
        tierBadge: "Tier 2",
        shortName: "Hardened OS",
        multiplier: "1.5×",
        badgeColor: "success",
        ringTone: "ok"
      }
    case "measured-bare-metal":
      return {
        tierBadge: "Tier 3",
        shortName: "Bare Metal",
        multiplier: "2.25×",
        badgeColor: "success",
        ringTone: "ok"
      }
    case "tee":
      return {
        tierBadge: "Tier 4",
        shortName: "Confidential TEE",
        multiplier: "3.0×",
        badgeColor: "success",
        ringTone: "ok"
      }
    case "tee-gpu":
      return {
        tierBadge: "Tier 4",
        shortName: "Confidential GPU",
        multiplier: "3.0×",
        badgeColor: "success",
        ringTone: "ok"
      }
    case "tee-cloud":
      return {
        tierBadge: "Tier 4",
        shortName: "Confidential Cloud",
        multiplier: "3.0×",
        badgeColor: "success",
        ringTone: "ok"
      }
  }
}

const formatModeLabel = (mode: EarnModeKind): string => {
  switch (mode) {
    case "only_me":
      return "Only me"
    case "both_me_first":
      return "Both, me first"
    case "dedicated":
      return "Dedicated"
    case "overnight_bare":
      return "Overnight bare"
  }
}

const classHintSentence = (xpClass: XpClass): string => {
  switch (xpClass) {
    case "pirate":
      return "Seeds verified model files when your network is idle."
    case "pylon":
      return "Serves private encrypted inference when your GPU is idle."
    case "wizard":
      return "Runs idle adapter training and parity verification checks."
    case "rogue":
      return "Runs authorized sandboxed security audits with signed scope approval."
    case "builder":
      return "Verifies independent software builds when your CPU is idle."
  }
}

/**
 * Darklit Earn Mode surface: centered 640px measure, single 3-column obsidian
 * KPI strip (Trainer Level & XP, Today's USD Credits, Verified Tier), single
 * inverted primary CTA, and compact InlinePair rows for all 5 XP classes with
 * per-class toggles and Tier 1..4 posture pill. Strictly USD credits only.
 */
export const EarnModeView = <Msg>(
  h: Html.H<Msg>,
  options: EarnModeViewOptions<Msg>
) => {
  const hasClaimable =
    options.claimableFormatted !== null && options.claimableFormatted.length > 0
  const loading = options.loading === true
  const busy = loading || (options.busyAction !== undefined && options.busyAction !== null)
  const linked = options.linkedKeyPrefix !== null && options.linkedKeyPrefix.length > 0
  const progressPct = Math.max(0, Math.min(100, Math.round(options.progressRatio * 100)))
  const tierMeta = formatTierMeta(options.verifiedTier)

  const heroPrimaryAction = hasClaimable
    ? Button(h, {
        color: "primary",
        variant: "solid",
        size: "sm",
        disabled: busy,
        attrs: { "data-testid": "earn-mode-primary-cta" },
        ...(options.onClaimCredits !== undefined ? { onClick: options.onClaimCredits } : {}),
        children:
          options.busyAction === "claim" ? "Claiming" : `Claim ${options.claimableFormatted}`
      })
    : options.enabled
      ? Button(h, {
          color: "primary",
          variant: "solid",
          size: "sm",
          disabled: busy,
          attrs: { "data-testid": "earn-mode-primary-cta" },
          ...(options.onPause !== undefined ? { onClick: options.onPause } : {}),
          children: options.busyAction === "pause" ? "Pausing" : "Pause"
        })
      : Button(h, {
          color: "primary",
          variant: "solid",
          size: "sm",
          disabled: busy,
          attrs: { "data-testid": "earn-mode-primary-cta" },
          ...(options.onStart !== undefined ? { onClick: options.onStart } : {}),
          children: options.busyAction === "start" ? "Starting" : "Start Earn Mode"
        })

  return h.div
    .class("oa-swarm-rewards-stack")
    .attrs({ "data-testid": options.testId ?? "earn-mode-view" })
    .children(
      h.header.class("oa-swarm-rewards-header").children(
        h.div.class("oa-swarm-rewards-heading").children(
          h.h2.class("oa-swarm-rewards-title").children("Earn Mode"),
          Badge(h, {
            color: tierMeta.badgeColor,
            size: "sm",
            pill: true,
            attrs: { "data-testid": "earn-mode-tier-pill" },
            children: tierMeta.tierBadge
          })
        ),
        h.div.class("oa-swarm-rewards-actions").children(heroPrimaryAction)
      ),
      h.div
        .class("oa-swarm-kpi-card")
        .attrs({ "data-testid": "earn-mode-kpi-strip" })
        .children(
          h.div
            .class("oa-swarm-kpi-cell")
            .attrs({ "data-testid": "earn-mode-kpi-xp" })
            .children(
              h.div.class("oa-swarm-kpi-value-row").children(
                RingGlyph(h, {
                  size: 12,
                  ...(options.totalXp > 0 ? { state: "semantic", tone: "ok" } : { state: "idle" })
                }),
                h.span
                  .class("oa-swarm-kpi-value")
                  .children(
                    loading && options.totalXp === 0
                      ? "Loading"
                      : `Level ${options.overallLevel}`
                  )
              ),
              h.span
                .class("oa-swarm-kpi-label")
                .children(
                  options.nextLevelThresholdXp > options.totalXp
                    ? `${options.totalXp} / ${options.nextLevelThresholdXp} XP`
                    : `${options.totalXp} XP`
                ),
              h.div.class("oa-swarm-kpi-meter").children(
                h.div.class("oa-swarm-kpi-meter-fill").attr("style", `width: ${progressPct}%`)
              )
            ),
          h.div
            .class("oa-swarm-kpi-cell")
            .attrs({ "data-testid": "earn-mode-kpi-credits" })
            .children(
              h.div.class("oa-swarm-kpi-value-row").children(
                hasClaimable
                  ? RingGlyph(h, { size: 12, state: "semantic", tone: "warn" })
                  : options.enabled
                    ? RingGlyph(h, { size: 12, state: "semantic", tone: "ok" })
                    : null,
                h.span.class("oa-swarm-kpi-value").children(options.todayCreditsFormatted)
              ),
              h.span
                .class("oa-swarm-kpi-label")
                .children(
                  hasClaimable
                    ? `${options.claimableFormatted} ready`
                    : `Pro USD · ${options.balanceFormatted}`
                )
            ),
          h.div
            .class("oa-swarm-kpi-cell")
            .attrs({ "data-testid": "earn-mode-kpi-tier" })
            .children(
              h.div.class("oa-swarm-kpi-value-row").children(
                RingGlyph(h, {
                  size: 12,
                  ...(options.enabled
                    ? { state: "semantic", tone: tierMeta.ringTone }
                    : { state: "idle" })
                }),
                h.span.class("oa-swarm-kpi-value").children(tierMeta.tierBadge)
              ),
              h.span
                .class("oa-swarm-kpi-label")
                .children(`${tierMeta.shortName} · ${tierMeta.multiplier}`)
            )
        ),
      options.notice
        ? Alert(h, {
            color: "primary",
            attrs: { "data-testid": "earn-mode-notice" },
            description: options.notice
          })
        : null,
      options.error
        ? Alert(h, {
            color: "danger",
            attrs: { "data-testid": "earn-mode-error" },
            description: options.error
          })
        : null,
      SettingsSection(h, {
        key: "earn-mode-classes-section",
        title: "Tracks",
        testId: "earn-mode-classes-section",
        rows: options.classes.map((cls) =>
          SettingsRow(h, {
            key: `earn-class-${cls.xpClass}`,
            ring:
              cls.enabled && options.enabled
                ? { state: "semantic", tone: "ok" }
                : { state: "idle" },
            pair: {
              primary: cls.label,
              muted:
                cls.postureLabel !== undefined && cls.postureLabel.length > 0
                  ? `Lv. ${cls.level} · ${cls.postureLabel}`
                  : `Lv. ${cls.level} · ${cls.xp} XP`
            },
            hint: {
              id: `earn-mode-hint-${cls.xpClass}`,
              name: cls.label,
              sentence: classHintSentence(cls.xpClass)
            },
            testId: `earn-class-row-${cls.xpClass}`,
            control: Switch(h, {
              checked: cls.enabled,
              disabled: busy,
              ariaLabel: `Toggle ${cls.label}`,
              testId: `earn-class-toggle-${cls.xpClass}`,
              onCheckedChange: (checked) => options.onToggleClass?.(cls.xpClass, checked)
            })
          })
        )
      }),
      SettingsSection(h, {
        key: "earn-mode-device-section",
        title: "Device",
        testId: "earn-mode-device-section",
        rows: [
          SettingsRow(h, {
            key: "earn-mode-policy-row",
            ring: options.enabled ? { state: "semantic", tone: "ok" } : { state: "idle" },
            pair: {
              primary: "Mode",
              muted: formatModeLabel(options.mode)
            },
            hint: {
              id: "earn-mode-hint-mode",
              name: "Mode",
              sentence: "Local activity always takes priority in owner-first mode."
            },
            testId: "earn-mode-policy-row",
            control:
              options.onRunDoctor !== undefined
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: busy,
                    attrs: { "data-testid": "earn-mode-doctor-btn" },
                    onClick: options.onRunDoctor,
                    children: "Check device"
                  })
                : undefined
          }),
          SettingsRow(h, {
            key: "earn-mode-schedule-row",
            ring: { state: "idle" },
            pair: {
              primary: "Schedule",
              muted: options.hoursLabel
            },
            hint: {
              id: "earn-mode-hint-schedule",
              name: "Schedule",
              sentence: "Active UTC hours permitted for background Earn Mode tasks."
            },
            testId: "earn-mode-schedule-row"
          }),
          SettingsRow(h, {
            key: "earn-mode-key-row",
            ring: linked ? { state: "semantic", tone: "ok" } : { state: "idle" },
            pair: {
              primary: "Device key",
              muted: linked ? options.linkedKeyPrefix! : "Not linked"
            },
            hint: {
              id: "earn-mode-hint-key",
              name: "Device key",
              sentence: "Links this machine across all five contribution tracks."
            },
            testId: "earn-mode-key-row"
          })
        ]
      })
    )
}
