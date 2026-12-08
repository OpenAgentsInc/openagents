// Firm reason: 6 (Reusable Darklit Swarm Seeding Rewards surface: 3-column obsidian KPI strip, single inverted primary CTA, seeded model list, recent USD credit grants, and machine identity #14534 #14537)
import type { Html } from "effect/ui/html"
import { Alert } from "../Alert.ts"
import { Button } from "../Button.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { SettingsRow, SettingsSection } from "../workbench/SettingsSection.ts"

export interface SwarmRewardsQuestItem {
  readonly questId: string
  readonly title: string
  readonly btmh: string
  readonly awardXp: number
  readonly passCount: number
  readonly minPasses: number
  readonly awarded: boolean
}

export interface SwarmRewardsGrantItem {
  readonly grantId: string
  readonly title: string
  readonly amountFormatted: string
  readonly expiryLabel?: string | undefined
  readonly revoked: boolean
}

export interface SwarmRewardsViewOptions<Msg> {
  readonly epoch: string
  readonly level: number
  readonly totalXp: number
  readonly nextLevelThresholdXp: number
  readonly progressRatio: number
  readonly balanceFormatted: string
  readonly claimableFormatted: string | null
  readonly monthlyEarnedFormatted: string
  readonly monthlyCapFormatted: string
  readonly linkedKeyPrefix: string | null
  readonly verifiedAwardsCount: number
  readonly quests: ReadonlyArray<SwarmRewardsQuestItem>
  readonly grants?: ReadonlyArray<SwarmRewardsGrantItem> | undefined
  readonly loading?: boolean | undefined
  readonly busyAction?: "link" | "verify" | "claim" | null | undefined
  readonly notice?: string | null | undefined
  readonly error?: string | null | undefined
  readonly onLinkKey?: Msg | undefined
  readonly onVerifyQuest?: ((btmh: string) => Msg) | undefined
  readonly onClaimCredits?: Msg | undefined
  readonly onRefresh?: Msg | undefined
  readonly testId?: string | undefined
}

/**
 * Darklit Seeding Rewards surface: centered 640px measure, single 3-column
 * obsidian KPI strip (value on top, quiet label below), single inverted primary
 * CTA, flat InlinePair rows for seeded models, recent USD credit grants, and
 * machine identity, with 0 words of description at rest (HintTriad on focus).
 */
export const SwarmRewardsView = <Msg>(
  h: Html.H<Msg>,
  options: SwarmRewardsViewOptions<Msg>
) => {
  const linked = options.linkedKeyPrefix !== null && options.linkedKeyPrefix.length > 0
  const hasClaimable = options.claimableFormatted !== null && options.claimableFormatted.length > 0
  const loading = options.loading === true
  const busy = loading || (options.busyAction !== undefined && options.busyAction !== null)
  const hasBalance = options.balanceFormatted !== "$0.00" && options.balanceFormatted !== "$0"
  const progressPct = Math.max(0, Math.min(100, Math.round(options.progressRatio * 100)))
  const grants = options.grants ?? []

  const heroPrimaryAction = !linked
    ? Button(h, {
        color: "primary",
        variant: "solid",
        size: "sm",
        disabled: busy,
        attrs: { "data-testid": "swarm-xp-link-btn" },
        ...(options.onLinkKey !== undefined ? { onClick: options.onLinkKey } : {}),
        children: options.busyAction === "link" ? "Linking" : "Link key"
      })
    : hasClaimable
      ? Button(h, {
          color: "primary",
          variant: "solid",
          size: "sm",
          disabled: busy,
          attrs: { "data-testid": "swarm-xp-claim-btn" },
          ...(options.onClaimCredits !== undefined ? { onClick: options.onClaimCredits } : {}),
          children:
            options.busyAction === "claim" ? "Claiming" : `Claim ${options.claimableFormatted}`
        })
      : Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          disabled: busy,
          attrs: { "data-testid": "swarm-xp-refresh-btn" },
          ...(options.onRefresh !== undefined ? { onClick: options.onRefresh } : {}),
          children: loading ? "Syncing" : "Refresh"
        })

  return h.div
    .class("oa-swarm-rewards-stack")
    .attrs({ "data-testid": options.testId ?? "swarm-xp-rewards-section" })
    .children(
      h.header.class("oa-swarm-rewards-header").children(
        h.div.class("oa-swarm-rewards-heading").children(
          h.h2.class("oa-swarm-rewards-title").children("Seeding rewards"),
          options.epoch.length > 0
            ? h.span.class("oa-swarm-rewards-epoch").children(options.epoch)
            : null
        ),
        h.div.class("oa-swarm-rewards-actions").children(heroPrimaryAction)
      ),
      h.div.class("oa-swarm-kpi-card").children(
        h.div
          .class("oa-swarm-kpi-cell")
          .attrs({ "data-testid": "swarm-xp-level-row" })
          .children(
            h.div.class("oa-swarm-kpi-value-row").children(
              RingGlyph(h, {
                size: 12,
                ...(options.totalXp > 0 ? { state: "semantic", tone: "ok" } : { state: "idle" })
              }),
              h.span
                .class("oa-swarm-kpi-value")
                .children(loading && options.totalXp === 0 ? "Loading" : `Level ${options.level}`)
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
          .attrs({ "data-testid": "swarm-xp-credits-row" })
          .children(
            h.div.class("oa-swarm-kpi-value-row").children(
              hasClaimable
                ? RingGlyph(h, { size: 12, state: "semantic", tone: "warn" })
                : hasBalance
                  ? RingGlyph(h, { size: 12, state: "semantic", tone: "ok" })
                  : null,
              h.span.class("oa-swarm-kpi-value").children(options.balanceFormatted)
            ),
            h.span
              .class("oa-swarm-kpi-label")
              .children(hasClaimable ? `${options.claimableFormatted} ready` : "Pro credits")
          ),
        h.div.class("oa-swarm-kpi-cell").children(
          h.div.class("oa-swarm-kpi-value-row").children(
            h.span.class("oa-swarm-kpi-value").children(options.monthlyEarnedFormatted),
            h.span.class("oa-swarm-kpi-cap").children(`/ ${options.monthlyCapFormatted}`)
          ),
          h.span.class("oa-swarm-kpi-label").children("Earned this month")
        )
      ),
      options.notice
        ? Alert(h, {
            color: "primary",
            attrs: { "data-testid": "swarm-xp-notice" },
            description: options.notice
          })
        : null,
      options.error
        ? Alert(h, {
            color: "danger",
            attrs: { "data-testid": "swarm-xp-error" },
            description: options.error
          })
        : null,
      options.quests.length > 0
        ? SettingsSection(h, {
            key: "swarm-xp-models-section",
            title: "Seeded models",
            testId: "swarm-xp-models-section",
            rows: options.quests.map((q, index) =>
              SettingsRow(h, {
                key: `swarm-xp-quest-${q.questId}`,
                ring: q.awarded ? { state: "semantic", tone: "ok" } : { state: "idle" },
                pair: {
                  primary: q.title,
                  muted: q.awarded
                    ? `Awarded · +${q.awardXp} XP`
                    : `${q.passCount}/${q.minPasses} checks · +${q.awardXp} XP`
                },
                hint: {
                  id: `swarm-xp-hint-quest-${index}`,
                  name: "Model check",
                  sentence: "Verifies local model blocks to earn seeding XP."
                },
                testId: index === 0 ? "swarm-xp-quest-row" : `swarm-xp-quest-row-${index}`,
                control: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  disabled: busy || !linked,
                  attrs: {
                    "data-testid":
                      index === 0 ? "swarm-xp-verify-btn" : `swarm-xp-verify-btn-${index}`
                  },
                  ...(options.onVerifyQuest !== undefined
                    ? { onClick: options.onVerifyQuest(q.btmh) }
                    : {}),
                  children: options.busyAction === "verify" ? "Checking" : "Verify"
                })
              })
            )
          })
        : null,
      grants.length > 0
        ? SettingsSection(h, {
            key: "swarm-xp-grants-section",
            title: "Recent grants",
            testId: "swarm-xp-grants-section",
            rows: grants.slice(0, 5).map((g) =>
              SettingsRow(h, {
                key: `swarm-xp-grant-${g.grantId}`,
                ring: g.revoked
                  ? { state: "semantic", tone: "alert" }
                  : { state: "semantic", tone: "ok" },
                pair: {
                  primary: g.title,
                  muted: g.revoked
                    ? "Revoked"
                    : `+${g.amountFormatted} · ${g.expiryLabel ?? "30 days"}`
                }
              })
            )
          })
        : null,
      SettingsSection(h, {
        key: "swarm-xp-machine-section",
        title: "Machine",
        testId: "swarm-xp-machine-section",
        rows: [
          SettingsRow(h, {
            key: "swarm-xp-key-row",
            ring: linked ? { state: "semantic", tone: "ok" } : { state: "idle" },
            pair: {
              primary: "Seeder key",
              muted: linked ? options.linkedKeyPrefix! : "Not linked"
            },
            hint: {
              id: "swarm-xp-hint-key",
              name: "Seeder key",
              sentence: "Links this machine to your seeding progress."
            },
            testId: "swarm-xp-key-row",
            control: linked
              ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  disabled: true,
                  attrs: { "data-testid": "swarm-xp-link-btn" },
                  children: "Linked"
                })
              : undefined
          }),
          SettingsRow(h, {
            key: "swarm-xp-awards-row",
            ring:
              options.verifiedAwardsCount > 0
                ? { state: "semantic", tone: "ok" }
                : { state: "idle" },
            pair: {
              primary: "Verified awards",
              muted:
                options.verifiedAwardsCount === 0
                  ? "None yet"
                  : `${options.verifiedAwardsCount} verified`
            },
            hint: {
              id: "swarm-xp-hint-awards",
              name: "Awards",
              sentence: "Signed weekly seeding awards counted toward Pro credits."
            },
            control:
              linked && hasClaimable
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: busy,
                    attrs: { "data-testid": "swarm-xp-refresh-btn" },
                    ...(options.onRefresh !== undefined ? { onClick: options.onRefresh } : {}),
                    children: loading ? "Syncing" : "Refresh"
                  })
                : undefined
          })
        ]
      })
    )
}
