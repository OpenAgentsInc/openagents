import type { Html } from "effect/ui/html"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { ButtonLink, CopyButton } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { RingGlyph } from "./RingGlyph.ts"

/**
 * Reusable Darklit v2 Dashboard Console Quickstart Strip (`@openagentsinc/ui`).
 *
 * Calm, compact 2-column strip rendered beneath the welcome composer on `/`:
 *   - Left: Quickstart agent/API snippet with 1-click Copy + Docs/SKILL links
 *   - Right: API key & Playground shortcuts, Mini Usage card, Plan & Credits card
 *   - Bottom: Quiet policy, pricing, status, and docs footer links
 */

export interface ConsoleHomeQuickstartOptions<Msg> {
  readonly planLabel: string
  readonly creditsMicros: number
  readonly todayTokens: number
  readonly todayUsdMicros: number
  readonly activeKeyCount?: number | undefined
  readonly quickstartSnippet?: string | undefined
  readonly testId?: string | undefined
  readonly onOpenApiKeys?: Msg | undefined
  readonly onOpenBilling?: Msg | undefined
  readonly onOpenUsage?: Msg | undefined
}

const DEFAULT_QUICKSTART_SNIPPET =
  `curl https://openagents.com/api/v1/chat/completions \\\n` +
  `  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\\n` +
  `  -H "Content-Type: application/json" \\\n` +
  `  -d '{"model":"openagents/pq4a-confidential","messages":[{"role":"user","content":"Hello"}]}'`

const formatCompact = (n: number): string => {
  const safe = Number.isFinite(n) && n > 0 ? Math.round(n) : 0
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(1)}M`
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1)}k`
  return String(safe)
}

export const ConsoleHomeQuickstart = <Msg>(
  h: Html.H<Msg>,
  options: ConsoleHomeQuickstartOptions<Msg>
) => {
  const snippet = options.quickstartSnippet ?? DEFAULT_QUICKSTART_SNIPPET
  const creditsText = formatUsdCredits(options.creditsMicros)
  const spendText = formatUsdCredits(options.todayUsdMicros)
  const hasUsage = options.todayTokens > 0 || options.todayUsdMicros > 0

  return h.section
    .class("oa-console-quickstart")
    .attrs({
      "aria-label": "Console quickstart",
      "data-testid": options.testId ?? "console-home-quickstart"
    })
    .children(
      h.div.class("oa-console-qs-grid").children(
        // Left: API & Agent Quickstart card
        h.div.class("oa-console-card oa-console-qs-code-card").children(
          h.div.class("oa-console-card-head").children(
            h.h2.class("oa-console-card-title").children("Quickstart"),
            h.a
              .class("oa-console-inline-link")
              .attrs({ href: "/docs/api", "data-native-nav": "true" })
              .children(h.span("Agent setup"), Icon(h, { name: "arrow-up-right", size: 14 }))
          ),
          h.div.class("oa-console-qs-snippet-wrap").children(
            h.pre.class("oa-console-qs-pre").children(h.code(snippet)),
            h.div.class("oa-console-qs-copy").children(
              CopyButton(h, {
                key: "qs-copy-snippet",
                props: {
                  copyValue: snippet,
                  label: "Copy cURL",
                  copiedLabel: "Copied",
                  size: "xs",
                  variant: "solid",
                  color: "primary",
                  testId: "qs-copy-curl"
                }
              })
            )
          ),
          h.div.class("oa-console-qs-skill-row").children(
            h.span.class("oa-console-status-cell oa-console-muted-meta").children(
              Icon(h, { name: "file-code", size: 14 }),
              h.span("/v1 & MCP")
            ),
            h.a
              .class("oa-console-inline-link")
              .attrs({ href: "/docs/mcp", "data-native-nav": "true" })
              .children("View")
          )
        ),

        // Right: Quick tiles + Mini usage + Plan & credits
        h.div.class("oa-console-qs-side").children(
          h.div.class("oa-console-qs-tiles").children(
            h.a
              .class("oa-console-qs-tile")
              .attrs({ href: "/settings/api-keys", "data-testid": "qs-link-apikeys" })
              .children(
                Icon(h, { name: "key", size: 16 }),
                h.span.class("oa-console-label").children("API keys"),
                options.activeKeyCount !== undefined
                  ? h.span.class("oa-console-muted-meta").children(String(options.activeKeyCount))
                  : null
              ),
            h.a
              .class("oa-console-qs-tile")
              .attrs({ href: "/playground", "data-testid": "qs-link-playground" })
              .children(
                Icon(h, { name: "terminal", size: 16 }),
                h.span.class("oa-console-label").children("Playground")
              )
          ),

          h.div.class("oa-console-card oa-console-qs-mini").children(
            h.div.class("oa-console-card-head").children(
              h.span.class("oa-console-card-title").children("Usage"),
              h.a
                .class("oa-console-inline-link")
                .attrs({ href: "/settings/usage", "data-testid": "qs-link-usage" })
                .children("View")
            ),
            hasUsage
              ? h.div.class("oa-console-qs-usage-stat").children(
                  h.span.class("oa-console-qs-stat-num").children(spendText),
                  h.span.class("oa-console-muted-meta").children(
                    `${formatCompact(options.todayTokens)} tokens today`
                  )
                )
              : h.div.class("oa-console-qs-usage-empty").children(
                  Icon(h, { name: "gauge", size: 16 }),
                  h.span.class("oa-console-muted-meta").children("No usage today")
                )
          ),

          h.div.class("oa-console-card oa-console-qs-mini").children(
            h.div.class("oa-console-card-head").children(
              h.span.class("oa-console-status-cell").children(
                RingGlyph(h, {
                  state: "semantic",
                  tone: options.creditsMicros > 0 ? "ok" : "warn",
                  size: 10,
                  decorative: true
                }),
                h.span.class("oa-console-card-title").children(options.planLabel)
              ),
              ButtonLink(h, {
                href: "/settings/billing",
                variant: "outline",
                color: "secondary",
                size: "xs",
                attrs: { "data-testid": "qs-add-funds" },
                children: "Add funds"
              })
            ),
            h.div.class("oa-console-qs-usage-stat").children(
              h.span
                .class("oa-console-qs-stat-num")
                .attrs({ "data-testid": "qs-balance" })
                .children(creditsText),
              h.span.class("oa-console-muted-meta").children("Available credits")
            )
          )
        )
      ),

      h.div.class("oa-console-qs-footer").children(
        h.a
          .class("oa-console-qs-foot-link")
          .attrs({ href: "/privacy", "data-native-nav": "true" })
          .children(Icon(h, { name: "lock", size: 14 }), h.span("Data policy")),
        h.a
          .class("oa-console-qs-foot-link")
          .attrs({ href: "/pricing", "data-native-nav": "true" })
          .children(Icon(h, { name: "credit-card", size: 14 }), h.span("Pricing")),
        h.a
          .class("oa-console-qs-foot-link")
          .attrs({ href: "/status" })
          .children(Icon(h, { name: "activity", size: 14 }), h.span("Status")),
        h.a
          .class("oa-console-qs-foot-link")
          .attrs({ href: "/docs", "data-native-nav": "true" })
          .children(Icon(h, { name: "file-text", size: 14 }), h.span("Docs"))
      )
    )
}
