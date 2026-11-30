import type { Html } from "@effect/ui/html"
import {
  formatCreditExpiryRemaining,
  formatUsdCredits,
  STARTER_CREDIT_DOLLARS
} from "../../shared/credits.ts"
import {
  formatCompactTokens,
  formatResetCountdown,
  formatUsdSpend,
  quotaToneForPct,
  type ProviderQuotaSnapshot,
  type UsageSummary
} from "../../shared/usage.ts"
import { Button, Icon } from "../../ui/index.ts"

export interface UsageStripOptions<Msg> {
  readonly summary: UsageSummary | null
  readonly contextPct: number
  readonly creditsMicros?: number | null | undefined
  readonly creditsExpiresAtMs?: number | null | undefined
  readonly starterClaimed?: boolean | undefined
  readonly signedIn?: boolean | undefined
  readonly onOpenDetails: Msg
  readonly onClaimCredits?: Msg | undefined
  readonly onRefresh?: Msg | undefined
}

const highestProviderWindow = (
  providers: ReadonlyArray<ProviderQuotaSnapshot>
): ReadonlyArray<{
  readonly id: string
  readonly label: string
  readonly usedPct: number
  readonly resetText: string
}> => {
  const rows: Array<{
    readonly id: string
    readonly label: string
    readonly usedPct: number
    readonly resetText: string
  }> = []
  for (const p of providers) {
    if (p.id === "openagents-cloud") continue
    if (p.status === "signed_out" || p.windows.length === 0) continue
    let worst = p.windows[0]!
    for (const w of p.windows) {
      if (w.usedPct > worst.usedPct) worst = w
    }
    const shortProfile = p.profile && p.profile !== "Default" ? ` (${p.profile})` : ""
    rows.push({
      id: `${p.id}-${worst.label}`,
      label: `${p.provider}${shortProfile} ${worst.label}`,
      usedPct: Math.min(100, Math.max(0, Math.round(worst.usedPct))),
      resetText: formatResetCountdown(worst.resetAtSec)
    })
  }
  rows.sort((a, b) => b.usedPct - a.usedPct)
  return rows.slice(0, 2)
}

/**
 * Condensed Usage Strip pinned inside the sidebar footer above the account row.
 * Collapses to a single slim line when idle (credits or today spend + ctx %) and only
 * reveals token spend or real external provider quota bars when non-empty.
 */
export const UsageStrip = <Msg>(
  h: Html.H<Msg>,
  options: UsageStripOptions<Msg>
) => {
  const summary = options.summary
  const ctxPct = Math.min(100, Math.max(0, Math.round(options.contextPct)))
  const ctxTone = quotaToneForPct(ctxPct)
  const creditsMicros =
    options.creditsMicros !== undefined && options.creditsMicros !== null
      ? Math.max(options.creditsMicros, summary?.usdCreditsMicros ?? 0)
      : (summary?.usdCreditsMicros ?? 0)
  const expiresAtMs =
    options.creditsExpiresAtMs !== undefined
      ? options.creditsExpiresAtMs
      : (summary?.creditsExpiresAtMs ?? null)
  const starterClaimed = options.starterClaimed ?? summary?.starterClaimed ?? false
  const expiryText = formatCreditExpiryRemaining(expiresAtMs)
  const showClaimCta =
    options.signedIn === true &&
    creditsMicros <= 0 &&
    !starterClaimed &&
    options.onClaimCredits !== undefined
  const todayUsdMicros = summary?.todayUsdMicros ?? 0
  const todayTokensRaw = summary?.todayTokens ?? 0
  const activeRuns = summary?.activeRuns ?? 0
  const todaySpend = formatUsdSpend(todayUsdMicros)
  const todayTokens = formatCompactTokens(todayTokensRaw)
  const topQuotas = summary && Array.isArray(summary.providers)
    ? highestProviderWindow(summary.providers)
    : []
  const hasTodayActivity = todayTokensRaw > 0 || todayUsdMicros > 0 || activeRuns > 0
  const primaryLabel =
    creditsMicros > 0
      ? expiryText && expiryText !== "Expired"
        ? `${formatUsdCredits(creditsMicros)} · ${expiryText}`
        : `${formatUsdCredits(creditsMicros)} cr`
      : expiryText === "Expired"
        ? "$0.00 · Expired"
        : todaySpend

  return h.div
    .attrs({
      "data-slot": "usage-strip",
      "data-testid": "usage-strip"
    })
    .class("oa-usage-strip")
    .children(
      showClaimCta
        ? Button(h, {
            color: "primary",
            variant: "solid",
            size: "xs",
            block: true,
            className: "mb-1.5 justify-center font-medium",
            attrs: { "data-testid": "usage-strip-claim-btn" },
            onClick: options.onClaimCredits!,
            children: `Claim $${STARTER_CREDIT_DOLLARS} of credits`
          })
        : null,
      h.div.class("flex items-center justify-between gap-1").children(
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "2xs",
          className: "min-w-0 flex-1 justify-between px-1.5 text-left",
          attrs: {
            "data-testid": "usage-strip-open-btn",
            title: "Open usage & credits"
          },
          onClick: options.onOpenDetails,
          children: [
            h.span.class("inline-flex min-w-0 items-center gap-1.5 truncate").children(
              Icon(h, { name: "activity", size: 11, className: "shrink-0 text-secondary" }),
              h.span
                .class("truncate font-mono text-[11px] font-medium text-primary tabular-nums")
                .attrs({ "data-testid": "usage-strip-credits" })
                .children(primaryLabel)
            ),
            h.span
              .class("oa-usage-ctx-chip font-mono tabular-nums")
              .attrs({
                "data-testid": "usage-strip-ctx",
                "data-tone": ctxTone
              })
              .children(`ctx ${ctxPct}%`)
          ]
        }),
        options.onRefresh
          ? Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "2xs",
            uniform: true,
            attrs: {
              "aria-label": "Refresh usage",
              title: "Refresh usage",
              "data-testid": "usage-strip-refresh"
            },
            onClick: options.onRefresh,
            children: Icon(h, { name: "refresh", size: 10 })
          })
          : null
      ),

      hasTodayActivity
        ? h.div
          .class("flex items-center justify-between gap-2 px-1.5 text-[10px] leading-tight text-secondary tabular-nums")
          .attrs({ "data-testid": "usage-strip-today" })
          .children(
            h.span.class("truncate").children(
              todayTokensRaw > 0 ? `${todayTokens} tok · ${todaySpend}` : todaySpend
            ),
            activeRuns > 0
              ? h.span.class("shrink-0 font-mono text-primary").children(`${activeRuns} live`)
              : null
          )
        : null,

      topQuotas.length > 0
        ? h.div
          .class("flex flex-col gap-1 px-1.5 pt-0.5")
          .attrs({ "data-testid": "usage-strip-providers" })
          .children(
            ...topQuotas.map((q) => {
              const tone = quotaToneForPct(q.usedPct)
              return h.div
                .key(q.id)
                .class("flex flex-col gap-0.5")
                .attrs({ "data-quota-tone": tone })
                .children(
                  h.div.class("flex items-center justify-between gap-1 text-[10px] leading-none text-secondary").children(
                    h.span.class("truncate").children(q.label),
                    h.span.class("shrink-0 font-mono tabular-nums").children(
                      q.resetText ? `${q.usedPct}% · ${q.resetText}` : `${q.usedPct}%`
                    )
                  ),
                  h.div.class("oa-usage-bar-track").children(
                    h.div
                      .class("oa-usage-bar-fill")
                      .attrs({ "data-tone": tone })
                      .style({ width: `${Math.max(4, q.usedPct)}%` })
                  )
                )
            })
          )
        : null
    )
}
