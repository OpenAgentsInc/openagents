import type { Html } from "effect/ui/html"
import {
  EPISODE_289_ROUTE_DESCRIPTORS,
  type Episode289CapabilityRoute
} from "@openagentsinc/shared/test-time-capabilities.ts"
import type {
  SarahEp289KnowledgeFact,
  SarahEp289RouteReceipt,
  SarahExecutionMode,
  SarahPluginLifecycleStatus,
  SarahRsiLoopItem,
  SarahSynthesizedPluginItem
} from "@openagentsinc/shared/sarah-ep289.ts"
import { Advanced } from "../Advanced.ts"
import { InlinePair } from "../InlinePair.ts"
import { Alert, Button, ButtonLink, Input } from "../primitives/index.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { Row, RowList } from "../Row.ts"

/**
 * Darklit v2 Episode 289 Composable General Agent views for `/sarah`
 * (`@openagentsinc/ui/voice`).
 *
 * Strictly obeys Darklit v2 (`<= 35` words per inspector view, zero Layer-0
 * descriptions, RingGlyph + InlinePair + RowList, USD credits only).
 */

export function routeShortLabel(route: Episode289CapabilityRoute): string {
  switch (route) {
    case "knowledge_rag":
      return "Knowledge"
    case "coder_repos":
      return "Repositories"
    case "pro_projects":
      return "Projects"
    case "company_operator":
      return "Operators"
    case "eval_authoring":
      return "Evaluations"
    case "rsi_service":
      return "Self-improvement"
    case "registered_plugin":
      return "Plugins"
    case "missing_capability":
      return "New capability"
  }
}

function routeHintSentence(route: Episode289CapabilityRoute): string {
  switch (route) {
    case "knowledge_rag":
      return "Answers OpenAgents architecture and protocol questions."
    case "coder_repos":
      return "Inspects GitHub repositories and opens verified changes."
    case "pro_projects":
      return "Coordinates shared workspace projects and milestones."
    case "company_operator":
      return "Runs persistent colleague roles with promise tracking."
    case "eval_authoring":
      return "Builds deterministic evaluation suites and holdouts."
    case "rsi_service":
      return "Runs capped background self-improvement shifts."
    case "registered_plugin":
      return "Executes verified registry plugins."
    case "missing_capability":
      return "Drafts and tests a new plugin on demand."
  }
}

function receiptShortCost(costDisplayUsd: string): string {
  const m = costDisplayUsd.match(/\$[0-9.]+/)
  return m ? m[0] : "USD"
}

const DANGLING_TAIL_WORD_RE = /^(?:to|into|for|from|with|in|on|of|and|or|the|a|an|by|at|via)$/i

function trimWords(value: string, maxWords: number): string {
  const arrowParts = value.split(/\s*(?:->|→)\s*/).filter(Boolean)
  const preferred = arrowParts.length > 1 ? arrowParts[arrowParts.length - 1]! : value
  const tokens = preferred
    .replace(/[·|/]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, maxWords)
  while (tokens.length > 1 && DANGLING_TAIL_WORD_RE.test(tokens[tokens.length - 1]!)) {
    tokens.pop()
  }
  return tokens.join(" ")
}

function pluginStatusText(status: SarahPluginLifecycleStatus): string {
  switch (status) {
    case "registered_live":
      return "Live"
    case "evals_passed":
      return "Verified"
    case "evals_failed":
      return "Failed"
    case "drafted":
      return "Draft"
  }
}

function pluginRing(status: SarahPluginLifecycleStatus): RingGlyphOptions {
  switch (status) {
    case "registered_live":
    case "evals_passed":
      return { state: "semantic", tone: "ok" }
    case "evals_failed":
      return { state: "semantic", tone: "alert" }
    case "drafted":
      return { state: "idle" }
  }
}

function ep289FactMeta(fact: SarahEp289KnowledgeFact): {
  readonly name: string
  readonly tag: string
  readonly hint: string
} {
  switch (fact.category) {
    case "ep289_vision":
      return {
        name: "General agent",
        tag: "Episode 289",
        hint: "One composable agent across web, desktop, mobile, and CLI."
      }
    case "local_vs_cloud":
      return {
        name: "Local & Cloud",
        tag: "$0 or USD",
        hint: "Switch between offline Agent Q and routed Cloud execution."
      }
    case "dspy_jev_reanchor":
      return {
        name: "System One",
        tag: "ReAnchor",
        hint: "Fast typed decisions with cross-validated probability cutoffs."
      }
    case "test_time_plugins":
      return {
        name: "Plugins",
        tag: "Test-time",
        hint: "Drafts, sandboxes, and promotes new capabilities on the spot."
      }
    case "rsi_service":
      return {
        name: "Self-improvement",
        tag: "Sealed holdout",
        hint: "Capped autonomous shifts that promote zero-regression winners."
      }
    case "surgical_lora":
      return {
        name: "LoRA surgery",
        tag: "Adapters",
        hint: "Signed behavioral adapters verified across six gates."
      }
    case "operators":
      return {
        name: "Operators",
        tag: "Colleagues",
        hint: "Persistent teammates with role boundaries and a promise ledger."
      }
    case "mesh_and_quantum":
      return {
        name: "Mesh & Quantum",
        tag: "Network",
        hint: "Open-weight swarms, confidential tiers, and post-quantum checks."
      }
  }
}

export interface SarahEp289RouterDeckViewProps<Msg> {
  readonly executionMode: SarahExecutionMode
  readonly latestReceipt: SarahEp289RouteReceipt | null
  readonly routeHistoryCount: number
  readonly onSwitchMode: (mode: SarahExecutionMode) => Msg
  readonly onOpenTab: (tab: "plugins" | "rsi" | "knowledge" | "repo") => Msg
  readonly onDownloadBrief: () => Msg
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
      h.div
        .class("oa-sarah-card")
        .attrs({ "data-testid": "sarah-ep289-mode-card" })
        .children(
          h.div.class("oa-sarah-bar-row").children(
            h.div.class("oa-sarah-actions-row").children(
              Button(h, {
                size: "xs",
                color: props.executionMode === "local" ? "primary" : "secondary",
                variant: props.executionMode === "local" ? "solid" : "outline",
                attrs: { "data-testid": "sarah-mode-local-btn" },
                onClick: () => props.onSwitchMode("local"),
                children: "Local"
              }),
              Button(h, {
                size: "xs",
                color: props.executionMode === "cloud" ? "primary" : "secondary",
                variant: props.executionMode === "cloud" ? "solid" : "outline",
                attrs: { "data-testid": "sarah-mode-cloud-btn" },
                onClick: () => props.onSwitchMode("cloud"),
                children: "Cloud"
              })
            ),
            Button(h, {
              size: "xs",
              color: "secondary",
              variant: "ghost",
              attrs: { "data-testid": "sarah-download-brief-btn" },
              onClick: props.onDownloadBrief,
              children: "Brief"
            })
          )
        ),

      props.latestReceipt
        ? h.div
            .class("oa-sarah-card")
            .attrs({ "data-testid": "sarah-ep289-latest-receipt" })
            .children(
              h.div.class("oa-sarah-bar-row").children(
                h.span
                  .class("oa-sarah-status-pair")
                  .attrs({ "data-testid": "sarah-ep289-receipt-badge" })
                  .children(
                    RingGlyph(h, { state: "semantic", tone: "ok", decorative: true }),
                    InlinePair(h, {
                      primary: routeShortLabel(props.latestReceipt.route),
                      muted: receiptShortCost(props.latestReceipt.costDisplayUsd),
                      separator: "·"
                    })
                  ),
                props.latestReceipt.missingCapabilityDetected
                  ? Button(h, {
                      size: "xs",
                      color: "primary",
                      variant: "solid",
                      attrs: { "data-testid": "sarah-jump-plugins-btn" },
                      onClick: () => props.onOpenTab("plugins"),
                      children: "Plugins"
                    })
                  : props.latestReceipt.quantumHandoffSuggested
                    ? ButtonLink(h, {
                        href: "/quantum",
                        size: "xs",
                        color: "secondary",
                        variant: "outline",
                        attrs: {
                          "data-native-nav": "true",
                          "data-testid": "sarah-quantum-handoff-link"
                        },
                        children: "Quantum"
                      })
                    : null
              )
            )
        : null,

      h.div
        .class("oa-sarah-card-flush")
        .attrs({ "data-testid": "sarah-ep289-route-matrix" })
        .children(
          RowList(h, {
            label: "Capabilities",
            children: Object.values(EPISODE_289_ROUTE_DESCRIPTORS).map((desc) => {
              const isSelected = activeRoute === desc.route
              const shortName = routeShortLabel(desc.route)
              return Row(h, {
                key: desc.route,
                testId: `sarah-route-row-${desc.route}`,
                attrs: { "data-active": isSelected ? "true" : "false" },
                selected: isSelected,
                ring: isSelected
                  ? { state: "semantic", tone: "ok" }
                  : { state: "idle" },
                label: shortName,
                hint: {
                  id: `hint-route-${desc.route}`,
                  name: shortName,
                  sentence: routeHintSentence(desc.route)
                }
              })
            })
          })
        )
    )
}

export interface SarahEp289PluginDeckViewProps<Msg> {
  readonly pluginPromptDraft: string
  readonly positiveRuleDraft: string
  readonly negativeRuleDraft: string
  readonly sampleInputDraft: string
  readonly rulesOpen?: boolean | undefined
  readonly pluginBusy: boolean
  readonly pluginError: string | null
  readonly plugins: ReadonlyArray<SarahSynthesizedPluginItem>
  readonly onChangePluginPrompt: (value: string) => Msg
  readonly onChangePositiveRule: (value: string) => Msg
  readonly onChangeNegativeRule: (value: string) => Msg
  readonly onChangeSampleInput: (value: string) => Msg
  readonly onToggleRules?: ((open: boolean) => Msg) | undefined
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
      h.div.class("oa-sarah-card").children(
        props.pluginError
          ? Alert(h, { color: "warning", variant: "soft", description: props.pluginError })
          : null,
        h.div.class("oa-sarah-probe-input-row").children(
          h.div.class("min-w-0 flex-1").children(
            Input(h, {
              size: "sm",
              value: props.pluginPromptDraft,
              placeholder: "Meeting notes to Linear",
              ariaLabel: "Plugin capability goal",
              testId: "sarah-plugin-prompt-input",
              disabled: props.pluginBusy,
              onInput: props.onChangePluginPrompt
            })
          ),
          Button(h, {
            size: "sm",
            color: "primary",
            variant: "solid",
            loading: props.pluginBusy,
            disabled: props.pluginPromptDraft.trim().length === 0,
            attrs: { "data-testid": "sarah-plugin-draft-btn" },
            onClick: props.onDraftPlugin,
            children: "Draft"
          })
        ),
        Advanced(h, {
          key: "sarah-plugin-rules-advanced",
          open: Boolean(props.rulesOpen),
          onOpenChange: (open) => (props.onToggleRules ? props.onToggleRules(open) : undefined),
          testId: "sarah-plugin-advanced",
          children: h.div.class("flex flex-col gap-2 pt-2").children(
            Input(h, {
              size: "sm",
              value: props.positiveRuleDraft,
              placeholder: "Expected behavior",
              ariaLabel: "Plugin positive rule",
              testId: "sarah-plugin-positive-input",
              disabled: props.pluginBusy,
              onInput: props.onChangePositiveRule
            }),
            Input(h, {
              size: "sm",
              value: props.negativeRuleDraft,
              placeholder: "Excluded behavior",
              ariaLabel: "Plugin negative rule",
              testId: "sarah-plugin-negative-input",
              disabled: props.pluginBusy,
              onInput: props.onChangeNegativeRule
            })
          )
        })
      ),

      props.plugins.length > 0
        ? h.div
            .class("oa-sarah-card-flush")
            .attrs({ "data-testid": "sarah-plugin-list" })
            .children(
              RowList(h, {
                label: "Plugins",
                children: props.plugins.map((plugin) =>
                  Row(h, {
                    key: plugin.pluginId,
                    testId: `sarah-plugin-card-${plugin.slug}`,
                    attrs: { "data-plugin-status": plugin.status },
                    ring: pluginRing(plugin.status),
                    pair: {
                      primary: trimWords(plugin.title, 3),
                      muted: pluginStatusText(plugin.status),
                      separator: "·",
                      mutedTestId: `sarah-plugin-status-${plugin.slug}`
                    },
                    control:
                      plugin.status === "drafted" || plugin.status === "evals_failed"
                        ? Button(h, {
                            size: "xs",
                            color: "primary",
                            variant: "solid",
                            loading: props.pluginBusy,
                            attrs: { "data-testid": `sarah-plugin-eval-btn-${plugin.slug}` },
                            onClick: () => props.onRunEvals(plugin.pluginId),
                            children: "Test"
                          })
                        : plugin.status === "evals_passed"
                          ? Button(h, {
                              size: "xs",
                              color: "primary",
                              variant: "solid",
                              loading: props.pluginBusy,
                              attrs: { "data-testid": `sarah-plugin-promote-btn-${plugin.slug}` },
                              onClick: () => props.onPromotePlugin(plugin.pluginId),
                              children: "Promote"
                            })
                          : undefined
                  })
                )
              })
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
      h.div.class("oa-sarah-card").children(
        props.rsiError
          ? Alert(h, { color: "warning", variant: "soft", description: props.rsiError })
          : null,
        Input(h, {
          size: "sm",
          value: props.rsiGoalDraft,
          placeholder: "Improve triage accuracy",
          ariaLabel: "RSI improvement goal",
          testId: "sarah-rsi-goal-input",
          disabled: props.rsiBusy,
          onInput: props.onChangeRsiGoal
        }),
        h.div.class("oa-sarah-bar-row").children(
          h.div.class("oa-sarah-actions-row").children(
            ...RSI_CAP_PRESETS.map((cap) =>
              Button(h, {
                key: `cap-${cap}`,
                size: "xs",
                color: props.rsiCapUsd === cap ? "primary" : "secondary",
                variant: props.rsiCapUsd === cap ? "solid" : "outline",
                attrs: { "data-testid": `sarah-rsi-cap-${cap}` },
                onClick: () => props.onSelectRsiCap(cap),
                children: `$${cap}`
              })
            )
          ),
          h.div.class("oa-sarah-actions-row").children(
            Button(h, {
              size: "xs",
              color: "primary",
              variant: "solid",
              loading: props.rsiBusy,
              disabled: props.rsiGoalDraft.trim().length === 0,
              attrs: { "data-testid": "sarah-rsi-launch-btn" },
              onClick: props.onLaunchRsiLoop,
              children: "Start"
            }),
            ButtonLink(h, {
              href: "/rsi",
              size: "xs",
              color: "secondary",
              variant: "ghost",
              attrs: { "data-native-nav": "true", "data-testid": "sarah-open-rsi-page-link" },
              children: "Loops"
            })
          )
        )
      ),

      props.rsiLoops.length > 0
        ? h.div
            .class("oa-sarah-card-flush")
            .attrs({ "data-testid": "sarah-rsi-loop-list" })
            .children(
              RowList(h, {
                label: "RSI loops",
                children: props.rsiLoops.slice(0, 4).map((loop) =>
                  Row(h, {
                    key: loop.loopId,
                    testId: `sarah-rsi-card-${loop.loopId}`,
                    ring: { state: "semantic", tone: "ok" },
                    pair: {
                      primary: trimWords(loop.goal, 2),
                      muted: `${loop.baselineDisplay} to ${loop.championDisplay}`,
                      separator: "·"
                    }
                  })
                )
              })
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
      h.div.class("oa-sarah-card").children(
        Input(h, {
          size: "sm",
          value: props.kbQuery,
          placeholder: "Search topics",
          ariaLabel: "Search OpenAgents knowledge base",
          testId: "sarah-ep289-kb-input",
          onInput: props.onChangeKbQuery
        })
      ),
      h.div.class("oa-sarah-card-flush").children(
        RowList(h, {
          label: "Topics",
          children: props.facts.map((fact) => {
            const meta = ep289FactMeta(fact)
            return Row(h, {
              key: fact.id,
              testId: `sarah-ep289-fact-${fact.id}`,
              ring: { state: "idle" },
              pair: {
                primary: meta.name,
                muted: meta.tag,
                separator: "·"
              },
              hint: {
                id: `hint-ep289-${fact.id}`,
                name: meta.name,
                sentence: meta.hint
              },
              control: fact.routeHref
                ? ButtonLink(h, {
                    href: fact.routeHref,
                    size: "xs",
                    color: "secondary",
                    variant: "ghost",
                    attrs: { "data-native-nav": "true" },
                    children: "Open"
                  })
                : undefined
            })
          })
        })
      )
    )
