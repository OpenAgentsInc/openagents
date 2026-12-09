import type { Html } from "effect/ui/html"
import {
  EPISODE_289_ROUTE_DESCRIPTORS,
  type Episode289CapabilityRoute
} from "@openagentsinc/shared/test-time-capabilities.ts"
import type {
  SarahEp289KnowledgeFact,
  SarahEp289RouteReceipt,
  SarahExecutionMode,
  SarahRsiLoopItem,
  SarahSynthesizedPluginItem
} from "@openagentsinc/shared/sarah-ep289.ts"
import { Icon } from "../icons/index.ts"
import { Alert, Button, ButtonLink, Input } from "../primitives/index.ts"

/**
 * Stateless Darklit Episode 289 Composable General Agent views for `/sarah`
 * (`@openagentsinc/ui/voice`).
 *
 * Strictly uses Darklit semantic tokens (`oa-sarah-*`), single-sentence microcopy,
 * USD-only metering (`$ USD`), and zero raw HTML controls.
 */

export interface SarahEp289RouterDeckViewProps<Msg> {
  readonly executionMode: SarahExecutionMode
  readonly latestReceipt: SarahEp289RouteReceipt | null
  readonly routeHistoryCount: number
  readonly onSwitchMode: (mode: SarahExecutionMode) => Msg
  readonly onOpenTab: (tab: "plugins" | "rsi" | "knowledge" | "repo") => Msg
  readonly onDownloadBrief: () => Msg
}

function routeAccentClass(active: boolean): string {
  return active ? "oa-sarah-sq oa-sarah-sq-ok" : "oa-sarah-sq oa-sarah-sq-ivory"
}

export const SarahEp289RouterDeckView = <Msg>(
  h: Html.H<Msg>,
  props: SarahEp289RouterDeckViewProps<Msg>
) => {
  const activeRoute: Episode289CapabilityRoute | null = props.latestReceipt?.route ?? null
  return h.div
    .class("oa-sarah-scorecard-stack")
    .attrs({ "data-testid": "sarah-ep289-router-deck" })
    .children(
      // 1. Execution Mode Switch (`Local | Cloud`)
      h.div
        .class("oa-sarah-arch-card")
        .attrs({ "data-testid": "sarah-ep289-mode-card" })
        .children(
          h.div.class("oa-sarah-arch-head").children(
            h.span.class("oa-sarah-arch-head-left").children(
              h.span.class("oa-sarah-sq oa-sarah-sq-ok"),
              h.span("OPENAGENTS · EXECUTION SWITCH")
            ),
            h.span
              .class("oa-sarah-arch-meta")
              .attrs({ "data-testid": "sarah-ep289-mode-meta" })
              .children(
                props.executionMode === "local"
                  ? "LOCAL · AGENT Q ($0.00)"
                  : "CLOUD · ONE ROUTER (USD)"
              )
          ),
          h.div.class("oa-sarah-arch-body").children(
            h.p
              .class("oa-sarah-arch-copy")
              .children(
                props.executionMode === "local"
                  ? "Agent Q runs locally on Psionic (Qwen4-35B-A3B + Olmicro) at $0.00 offline."
                  : "One Router dispatches across Cloud sandboxes, plugins, RSI loops, and enrolled hosts."
              ),
            h.div.class("oa-sarah-probe-input-row").children(
              Button(h, {
                size: "sm",
                color: props.executionMode === "local" ? "primary" : "secondary",
                variant: props.executionMode === "local" ? "solid" : "outline",
                attrs: { "data-testid": "sarah-mode-local-btn" },
                onClick: () => props.onSwitchMode("local"),
                children: "Local · Agent Q ($0.00)"
              }),
              Button(h, {
                size: "sm",
                color: props.executionMode === "cloud" ? "primary" : "secondary",
                variant: props.executionMode === "cloud" ? "solid" : "outline",
                attrs: { "data-testid": "sarah-mode-cloud-btn" },
                onClick: () => props.onSwitchMode("cloud"),
                children: "Cloud · One Router"
              }),
              Button(h, {
                size: "sm",
                color: "secondary",
                variant: "ghost",
                attrs: { "data-testid": "sarah-download-brief-btn" },
                onClick: props.onDownloadBrief,
                children: "Brief (.md)"
              })
            )
          )
        ),

      // 2. Latest `coder.route.v3` System One Receipt
      h.div
        .class("oa-sarah-arch-card")
        .attrs({ "data-testid": "sarah-ep289-latest-receipt" })
        .children(
          h.div.class("oa-sarah-arch-head").children(
            h.span.class("oa-sarah-arch-head-left").children(
              h.span.class(props.latestReceipt ? "oa-sarah-sq oa-sarah-sq-ok" : "oa-sarah-sq oa-sarah-sq-ivory"),
              h.span("SYSTEM ONE · ROUTE RECEIPT")
            ),
            h.span.class("oa-sarah-arch-meta").children(
              props.latestReceipt
                ? `${props.latestReceipt.door.toUpperCase()} · ${props.latestReceipt.latencyMs} MS`
                : `REANCHOR READY · ${props.routeHistoryCount} TURNS`
            )
          ),
          h.div.class("oa-sarah-arch-body").children(
            props.latestReceipt
              ? h.div.class("flex flex-col gap-2").children(
                  h.div.class("oa-sarah-probe-receipt-top").children(
                    h.span
                      .class("oa-sarah-probe-domain")
                      .attrs({ "data-testid": "sarah-ep289-receipt-badge" })
                      .children(props.latestReceipt.badgeLabel),
                    h.span.class("oa-sarah-mono-tag").children(
                      `CONF ${(props.latestReceipt.confidenceProb * 100).toFixed(1)}% / CUT ${(props.latestReceipt.sureThreshold * 100).toFixed(0)}%`
                    ),
                    h.span.class("oa-sarah-probe-meta").children(props.latestReceipt.costDisplayUsd)
                  ),
                  props.latestReceipt.missingCapabilityDetected
                    ? h.div.class("oa-sarah-probe-input-row").children(
                        h.span
                          .class("oa-sarah-arch-copy")
                          .children("Missing capability detected — synthesize a verified plugin."),
                        Button(h, {
                          size: "xs",
                          color: "primary",
                          variant: "solid",
                          attrs: { "data-testid": "sarah-jump-plugins-btn" },
                          onClick: () => props.onOpenTab("plugins"),
                          children: "Open Plugin Deck"
                        })
                      )
                    : null,
                  props.latestReceipt.quantumHandoffSuggested
                    ? h.div.class("oa-sarah-probe-input-row").children(
                        h.span
                          .class("oa-sarah-arch-copy")
                          .children("Dedicated Post-Quantum TLS & CBOM auditing runs at /quantum."),
                        ButtonLink(h, {
                          href: "/quantum",
                          size: "xs",
                          color: "primary",
                          variant: "outline",
                          attrs: {
                            "data-native-nav": "true",
                            "data-testid": "sarah-quantum-handoff-link"
                          },
                          children: "Open /quantum"
                        })
                      )
                    : null
                )
              : h.p
                  .class("oa-sarah-arch-copy")
                  .children(
                    "Speak or type a goal to see live System One routing and ReAnchor confidence."
                  )
          )
        ),

      // 3. Episode 289 8-Route Capability Matrix
      h.div
        .class("oa-sarah-arch-card")
        .attrs({ "data-testid": "sarah-ep289-route-matrix" })
        .children(
          h.div.class("oa-sarah-arch-head").children(
            h.span.class("oa-sarah-arch-head-left").children(
              h.span.class("oa-sarah-sq oa-sarah-sq-ivory"),
              h.span("EPISODE 289 · CAPABILITY GRAPH")
            ),
            h.span
              .class("oa-sarah-arch-meta")
              .children(`${Object.values(EPISODE_289_ROUTE_DESCRIPTORS).length} ROUTES`)
          ),
          h.div.class("oa-sarah-surface-list").children(
            ...Object.values(EPISODE_289_ROUTE_DESCRIPTORS).map((desc) => {
              const isSelected = activeRoute === desc.route
              const titleText =
                (desc as { readonly title?: string; readonly label?: string }).title ??
                (desc as { readonly label?: string }).label ??
                desc.route
              const summaryText =
                (desc as { readonly summary?: string; readonly description?: string }).summary ??
                (desc as { readonly description?: string }).description ??
                ""
              return h.div
                .key(desc.route)
                .class("oa-sarah-surface-row")
                .attrs({
                  "data-testid": `sarah-route-row-${desc.route}`,
                  "data-active": isSelected ? "true" : "false"
                })
                .children(
                  h.div.class("oa-sarah-surface-header").children(
                    h.span.class("oa-sarah-arch-head-left").children(
                      h.span.class(routeAccentClass(isSelected)),
                      h.span.class("oa-sarah-surface-title").children(titleText)
                    ),
                    h.span.class("oa-sarah-mono-tag").children(desc.route.toUpperCase())
                  ),
                  h.p.class("oa-sarah-surface-detail").children(summaryText)
                )
            })
          )
        )
    )
}

export interface SarahEp289PluginDeckViewProps<Msg> {
  readonly pluginPromptDraft: string
  readonly positiveRuleDraft: string
  readonly negativeRuleDraft: string
  readonly sampleInputDraft: string
  readonly pluginBusy: boolean
  readonly pluginError: string | null
  readonly plugins: ReadonlyArray<SarahSynthesizedPluginItem>
  readonly onChangePluginPrompt: (value: string) => Msg
  readonly onChangePositiveRule: (value: string) => Msg
  readonly onChangeNegativeRule: (value: string) => Msg
  readonly onChangeSampleInput: (value: string) => Msg
  readonly onDraftPlugin: () => Msg
  readonly onRunEvals: (pluginId: string) => Msg
  readonly onPromotePlugin: (pluginId: string) => Msg
}

export const SarahEp289PluginDeckView = <Msg>(
  h: Html.H<Msg>,
  props: SarahEp289PluginDeckViewProps<Msg>
) =>
  h.div
    .class("oa-sarah-scorecard-stack")
    .attrs({ "data-testid": "sarah-ep289-plugin-deck" })
    .children(
      h.div.class("oa-sarah-arch-card").children(
        h.div.class("oa-sarah-arch-head").children(
          h.span.class("oa-sarah-arch-head-left").children(
            h.span.class("oa-sarah-sq oa-sarah-sq-ok"),
            h.span("TEST-TIME CAPABILITIES · PLUGIN STUDIO")
          ),
          h.span.class("oa-sarah-arch-meta").children("NIP-CAP · NIP-EVAL · NIP-EXT")
        ),
        h.div.class("oa-sarah-arch-body").children(
          h.p
            .class("oa-sarah-arch-copy")
            .children(
              "Draft a missing capability, run isolated zero-FS evals, and promote verified plugins to the registry."
            ),
          props.pluginError
            ? Alert(h, { color: "warning", variant: "soft", description: props.pluginError })
            : null,
          h.div.class("flex flex-col gap-2").children(
            Input(h, {
              size: "sm",
              value: props.pluginPromptDraft,
              placeholder: "Turn my meeting notes into Linear tickets",
              ariaLabel: "Plugin capability goal",
              testId: "sarah-plugin-prompt-input",
              disabled: props.pluginBusy,
              onInput: props.onChangePluginPrompt
            }),
            Input(h, {
              size: "sm",
              value: props.positiveRuleDraft,
              placeholder: "What it SHOULD do (e.g. one ticket per action item)",
              ariaLabel: "Plugin positive rule",
              testId: "sarah-plugin-positive-input",
              disabled: props.pluginBusy,
              onInput: props.onChangePositiveRule
            }),
            Input(h, {
              size: "sm",
              value: props.negativeRuleDraft,
              placeholder: "What it SHOULD NOT do (e.g. ignore casual greetings)",
              ariaLabel: "Plugin negative rule",
              testId: "sarah-plugin-negative-input",
              disabled: props.pluginBusy,
              onInput: props.onChangeNegativeRule
            }),
            h.div.class("oa-sarah-probe-input-row").children(
              Button(h, {
                size: "sm",
                color: "primary",
                variant: "solid",
                loading: props.pluginBusy,
                disabled: props.pluginPromptDraft.trim().length === 0,
                attrs: { "data-testid": "sarah-plugin-draft-btn" },
                onClick: props.onDraftPlugin,
                children: [Icon(h, { name: "plus", size: 14 }), h.span("Draft Plugin & Evals")]
              })
            )
          )
        )
      ),

      props.plugins.length > 0
        ? h.div
            .class("oa-sarah-arch-card")
            .attrs({ "data-testid": "sarah-plugin-list" })
            .children(
              h.div.class("oa-sarah-arch-head").children(
                h.span.class("oa-sarah-arch-head-left").children(
                  h.span.class("oa-sarah-sq oa-sarah-sq-ivory"),
                  h.span("SESSION & REGISTRY PLUGINS")
                ),
                h.span.class("oa-sarah-arch-meta").children(`${props.plugins.length} TOTAL`)
              ),
              h.div.class("oa-sarah-surface-list").children(
                ...props.plugins.map((plugin) =>
                  h.div
                    .key(plugin.pluginId)
                    .class("oa-sarah-surface-row")
                    .attrs({
                      "data-testid": `sarah-plugin-card-${plugin.slug}`,
                      "data-plugin-status": plugin.status
                    })
                    .children(
                      h.div.class("oa-sarah-surface-header").children(
                        h.span.class("oa-sarah-arch-head-left").children(
                          h.span.class(
                            plugin.status === "registered_live" || plugin.status === "evals_passed"
                              ? "oa-sarah-sq oa-sarah-sq-ok"
                              : plugin.status === "evals_failed"
                                ? "oa-sarah-sq oa-sarah-sq-danger"
                                : "oa-sarah-sq oa-sarah-sq-ivory"
                          ),
                          h.span.class("oa-sarah-surface-title").children(plugin.title)
                        ),
                        h.span
                          .class("oa-sarah-mono-tag")
                          .attrs({ "data-testid": `sarah-plugin-status-${plugin.slug}` })
                          .children(plugin.status.replace("_", " ").toUpperCase())
                      ),
                      h.p
                        .class("oa-sarah-surface-detail")
                        .children(
                          `Slug: ${plugin.slug} · Evals: ${plugin.evalPassedCount}/${plugin.evalCasesCount} · Creator share: ${plugin.creatorCreditDisplayUsd}`
                        ),
                      plugin.lastOutputSummary
                        ? h.p
                            .class("oa-sarah-probe-summary")
                            .attrs({ "data-testid": `sarah-plugin-output-${plugin.slug}` })
                            .children(plugin.lastOutputSummary)
                        : null,
                      h.div.class("oa-sarah-probe-input-row").children(
                        plugin.status === "drafted" || plugin.status === "evals_failed"
                          ? Button(h, {
                              size: "xs",
                              color: "primary",
                              variant: "solid",
                              loading: props.pluginBusy,
                              attrs: { "data-testid": `sarah-plugin-eval-btn-${plugin.slug}` },
                              onClick: () => props.onRunEvals(plugin.pluginId),
                              children: "Run Sandbox Evals"
                            })
                          : null,
                        plugin.status === "evals_passed"
                          ? Button(h, {
                              size: "xs",
                              color: "primary",
                              variant: "solid",
                              loading: props.pluginBusy,
                              attrs: { "data-testid": `sarah-plugin-promote-btn-${plugin.slug}` },
                              onClick: () => props.onPromotePlugin(plugin.pluginId),
                              children: "Promote to Registry"
                            })
                          : null,
                        plugin.status === "registered_live"
                          ? h.span
                              .class("oa-sarah-mono-tag")
                              .children(
                                `NIP-EXT LIVE · ${(plugin.manifestDigestSha256 ?? "").slice(0, 12)}`
                              )
                          : null
                      )
                    )
                )
              )
            )
        : null
    )

export interface SarahEp289RsiDeckViewProps<Msg> {
  readonly rsiGoalDraft: string
  readonly rsiCapUsd: number
  readonly rsiBusy: boolean
  readonly rsiError: string | null
  readonly rsiLoops: ReadonlyArray<SarahRsiLoopItem>
  readonly onChangeRsiGoal: (value: string) => Msg
  readonly onSelectRsiCap: (capUsd: number) => Msg
  readonly onLaunchRsiLoop: () => Msg
}

const RSI_CAP_PRESETS = [10, 25, 50] as const

export const SarahEp289RsiDeckView = <Msg>(
  h: Html.H<Msg>,
  props: SarahEp289RsiDeckViewProps<Msg>
) =>
  h.div
    .class("oa-sarah-scorecard-stack")
    .attrs({ "data-testid": "sarah-ep289-rsi-deck" })
    .children(
      h.div.class("oa-sarah-arch-card").children(
        h.div.class("oa-sarah-arch-head").children(
          h.span.class("oa-sarah-arch-head-left").children(
            h.span.class("oa-sarah-sq oa-sarah-sq-ok"),
            h.span("RSI AS A SERVICE · SEALED BENCHMARKS")
          ),
          h.span.class("oa-sarah-arch-meta").children("$5.00 CHAT RESERVE FLOOR")
        ),
        h.div.class("oa-sarah-arch-body").children(
          h.p
            .class("oa-sarah-arch-copy")
            .children(
              "Seal a Train/Val/Confirm benchmark, pick a Cloud USD Credit cap, and run zero-regression shifts."
            ),
          props.rsiError
            ? Alert(h, { color: "warning", variant: "soft", description: props.rsiError })
            : null,
          Input(h, {
            size: "sm",
            value: props.rsiGoalDraft,
            placeholder: "Calibrate customer triage accuracy without false escalations",
            ariaLabel: "RSI improvement goal",
            testId: "sarah-rsi-goal-input",
            disabled: props.rsiBusy,
            onInput: props.onChangeRsiGoal
          }),
          h.div.class("oa-sarah-probe-input-row").children(
            ...RSI_CAP_PRESETS.map((cap) =>
              Button(h, {
                key: `cap-${cap}`,
                size: "xs",
                color: props.rsiCapUsd === cap ? "primary" : "secondary",
                variant: props.rsiCapUsd === cap ? "solid" : "outline",
                attrs: { "data-testid": `sarah-rsi-cap-${cap}` },
                onClick: () => props.onSelectRsiCap(cap),
                children: `$${cap} USD/mo`
              })
            ),
            Button(h, {
              size: "sm",
              color: "primary",
              variant: "solid",
              loading: props.rsiBusy,
              disabled: props.rsiGoalDraft.trim().length === 0,
              attrs: { "data-testid": "sarah-rsi-launch-btn" },
              onClick: props.onLaunchRsiLoop,
              children: "Start RSI Loop"
            }),
            ButtonLink(h, {
              href: "/rsi",
              size: "xs",
              color: "secondary",
              variant: "ghost",
              attrs: { "data-native-nav": "true", "data-testid": "sarah-open-rsi-page-link" },
              children: "Full /rsi Guide"
            })
          )
        )
      ),

      props.rsiLoops.length > 0
        ? h.div
            .class("oa-sarah-arch-card")
            .attrs({ "data-testid": "sarah-rsi-loop-list" })
            .children(
              h.div.class("oa-sarah-arch-head").children(
                h.span.class("oa-sarah-arch-head-left").children(
                  h.span.class("oa-sarah-sq oa-sarah-sq-ok"),
                  h.span("ACTIVE & DOGFOOD RSI LOOPS")
                ),
                h.span.class("oa-sarah-arch-meta").children(`${props.rsiLoops.length} LOOPS`)
              ),
              h.div.class("oa-sarah-surface-list").children(
                ...props.rsiLoops.map((loop) =>
                  h.div
                    .key(loop.loopId)
                    .class("oa-sarah-surface-row")
                    .attrs({ "data-testid": `sarah-rsi-card-${loop.loopId}` })
                    .children(
                      h.div.class("oa-sarah-surface-header").children(
                        h.span.class("oa-sarah-arch-head-left").children(
                          h.span.class("oa-sarah-sq oa-sarah-sq-ok"),
                          h.span.class("oa-sarah-surface-title").children(loop.goal)
                        ),
                        h.span.class("oa-sarah-mono-tag").children(loop.status.toUpperCase())
                      ),
                      h.p
                        .class("oa-sarah-surface-detail")
                        .children(
                          `${loop.baselineDisplay} -> ${loop.championDisplay} · $${loop.spentUsd.toFixed(2)} / $${loop.monthlyCapUsd.toFixed(2)} USD · ${loop.rescues} rescues / ${loop.regressions} regressions`
                        )
                    )
                )
              )
            )
        : null
    )

export interface SarahEp289KnowledgeViewProps<Msg> {
  readonly kbQuery: string
  readonly facts: ReadonlyArray<SarahEp289KnowledgeFact>
  readonly onChangeKbQuery: (value: string) => Msg
}

export const SarahEp289KnowledgeView = <Msg>(
  h: Html.H<Msg>,
  props: SarahEp289KnowledgeViewProps<Msg>
) =>
  h.div
    .class("oa-sarah-scorecard-stack")
    .attrs({ "data-testid": "sarah-ep289-knowledge-deck" })
    .children(
      h.div.class("oa-sarah-arch-card").children(
        h.div.class("oa-sarah-arch-head").children(
          h.span.class("oa-sarah-arch-head-left").children(
            h.span.class("oa-sarah-sq oa-sarah-sq-ivory"),
            h.span("OPENAGENTS 2026 · ARCHITECTURE DECK")
          ),
          h.span.class("oa-sarah-arch-meta").children(`${props.facts.length} TOPICS`)
        ),
        h.div.class("oa-sarah-arch-body").children(
          Input(h, {
            size: "sm",
            value: props.kbQuery,
            placeholder: "Search Episode 289, Agent Q, DSPy + Jev, ReAnchor, RSI, Mesh, /quantum...",
            ariaLabel: "Search OpenAgents knowledge base",
            testId: "sarah-ep289-kb-input",
            onInput: props.onChangeKbQuery
          })
        )
      ),
      h.div.class("oa-sarah-surface-list").children(
        ...props.facts.map((fact) =>
          h.div
            .key(fact.id)
            .class("oa-sarah-surface-row")
            .attrs({ "data-testid": `sarah-ep289-fact-${fact.id}` })
            .children(
              h.div.class("oa-sarah-surface-header").children(
                h.span.class("oa-sarah-arch-head-left").children(
                  h.span.class("oa-sarah-sq oa-sarah-sq-ok"),
                  h.span.class("oa-sarah-surface-title").children(fact.title)
                ),
                h.span.class("oa-sarah-mono-tag").children(fact.badge)
              ),
              h.p.class("oa-sarah-surface-detail").children(fact.summary),
              fact.routeHref
                ? h.div.class("oa-sarah-probe-input-row").children(
                    ButtonLink(h, {
                      href: fact.routeHref,
                      size: "xs",
                      color: "secondary",
                      variant: "outline",
                      attrs: { "data-native-nav": "true" },
                      children: `Open ${fact.routeHref}`
                    })
                  )
                : null
            )
        )
      )
    )
