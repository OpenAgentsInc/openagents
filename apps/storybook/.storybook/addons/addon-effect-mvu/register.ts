import {
  EFFECT_UI_CHANNELS,
  type EffectActionLoggedPayload,
  type EffectEmittedEventPayload,
  type EffectMvuSnapshotPayload,
  type EffectSlowPhasePayload,
  type EffectWireBatchPayload,
  type EffectWireEntrySummary
} from "@openagentsinc/storybook-effect-ui/events"
import * as React from "react"
import { STORY_CHANGED } from "storybook/internal/core-events"
import { addons, types, useChannel, useStorybookState } from "storybook/internal/manager-api"
import { renderRingSvg, safeJsonStringify } from "../shared-ui.ts"

const ADDON_ID = "openagents/effect-mvu"
const PANEL_ID = `${ADDON_ID}/panel`
const MAX_TIMELINE_ENTRIES = 60

interface TimelineItem {
  readonly id: string
  readonly kind: "wire" | "event" | "action"
  readonly label: string
  readonly detail: string
  readonly ts: number
}

const summarizeWireEntry = (entry: EffectWireEntrySummary): TimelineItem => {
  const target = entry.component ?? entry.path ?? "root"
  const msgTag =
    typeof entry.message === "object" &&
    entry.message !== null &&
    typeof (entry.message as { readonly _tag?: unknown })._tag === "string"
      ? ` -> ${(entry.message as { readonly _tag: string })._tag}`
      : ""

  return {
    id: `wire-${entry.seq}-${entry.at}`,
    kind: "wire",
    label: `${entry.tag} (${target}${msgTag})`,
    detail: entry.message !== undefined ? safeJsonStringify(entry.message) : "",
    ts: entry.at
  }
}

const EffectMvuPanel: React.FC = () => {
  const state = useStorybookState()
  const activeStoryId = state.storyId

  const [snapshot, setSnapshot] = React.useState<EffectMvuSnapshotPayload | null>(null)
  const [timeline, setTimeline] = React.useState<ReadonlyArray<TimelineItem>>([])
  const [slowPhases, setSlowPhases] = React.useState<ReadonlyArray<EffectSlowPhasePayload>>([])

  const emit = useChannel({
    [STORY_CHANGED]: () => {
      setTimeline([])
      setSlowPhases([])
    },
    [EFFECT_UI_CHANNELS.SNAPSHOT]: (payload: EffectMvuSnapshotPayload) => {
      if (!activeStoryId || payload.storyId === activeStoryId) {
        setSnapshot(payload)
      }
    },
    [EFFECT_UI_CHANNELS.WIRE_BATCH]: (payload: EffectWireBatchPayload) => {
      if (activeStoryId && payload.storyId !== activeStoryId) return
      const mapped = payload.entries
        .filter((e) => e.component !== "StorybookEffectBridge")
        .map(summarizeWireEntry)
      if (mapped.length > 0) {
        setTimeline((prev) => [...mapped.reverse(), ...prev].slice(0, MAX_TIMELINE_ENTRIES))
      }
      setSnapshot((prev) =>
        prev === null
          ? null
          : {
              ...prev,
              componentModels: payload.componentModels,
              ts: payload.ts
            }
      )
    },
    [EFFECT_UI_CHANNELS.EVENT]: (payload: EffectEmittedEventPayload) => {
      if (activeStoryId && payload.storyId !== activeStoryId) return
      const item: TimelineItem = {
        id: `evt-${payload.ts}-${Math.random().toString(36).slice(2, 7)}`,
        kind: "event",
        label: "Emitted event",
        detail: safeJsonStringify(payload.event),
        ts: payload.ts
      }
      setTimeline((prev) => [item, ...prev].slice(0, MAX_TIMELINE_ENTRIES))
    },
    [EFFECT_UI_CHANNELS.ACTION]: (payload: EffectActionLoggedPayload) => {
      if (activeStoryId && payload.storyId !== activeStoryId) return
      const item: TimelineItem = {
        id: `act-${payload.ts}-${Math.random().toString(36).slice(2, 7)}`,
        kind: "action",
        label: `Action: ${payload.name}`,
        detail: payload.detail,
        ts: payload.ts
      }
      setTimeline((prev) => [item, ...prev].slice(0, MAX_TIMELINE_ENTRIES))
    },
    [EFFECT_UI_CHANNELS.SLOW_PHASE]: (payload: EffectSlowPhasePayload) => {
      if (activeStoryId && payload.storyId !== activeStoryId) return
      setSlowPhases((prev) => [payload, ...prev].slice(0, 25))
    }
  })

  React.useEffect(() => {
    emit(EFFECT_UI_CHANNELS.REQUEST_SNAPSHOT)
  }, [activeStoryId, emit])

  const models = snapshot?.componentModels ?? []
  const slowCount = slowPhases.length

  return React.createElement(
    "div",
    {
      className: "oa-mgr-panel",
      "data-testid": "oa-effect-mvu-panel"
    },
    React.createElement(
      "section",
      { className: "oa-mgr-card", "data-testid": "oa-effect-mvu-models" },
      React.createElement(
        "div",
        { className: "oa-mgr-card-header" },
        React.createElement(
          "span",
          { className: "oa-mgr-inline-pair" },
          renderRingSvg(models.length > 0 ? "ok" : "active", "Mounted"),
          React.createElement("span", { className: "oa-mgr-primary" }, "Model")
        ),
        React.createElement(
          "span",
          { className: "oa-mgr-muted", "data-testid": "oa-effect-prop-updates" },
          snapshot ? `setProps ${snapshot.propUpdates}` : "Idle"
        )
      ),
      models.length > 0
        ? models.map((entry) =>
            React.createElement(
              "div",
              { key: `${entry.instance}-${entry.path}`, style: { marginBottom: "8px" } },
              React.createElement(
                "div",
                { className: "oa-mgr-row" },
                React.createElement("span", { className: "oa-mgr-primary" }, entry.component),
                React.createElement("span", { className: "oa-mgr-mono-value" }, entry.path)
              ),
              React.createElement(
                "pre",
                { className: "oa-mgr-code" },
                safeJsonStringify(entry.model)
              )
            )
          )
        : React.createElement(
            "pre",
            { className: "oa-mgr-code" },
            snapshot
              ? safeJsonStringify({
                  mode: "stateless-view",
                  args: snapshot.args
                })
              : "{}"
          )
    ),
    React.createElement(
      "section",
      { className: "oa-mgr-card", "data-testid": "oa-effect-mvu-messages" },
      React.createElement(
        "div",
        { className: "oa-mgr-card-header" },
        React.createElement(
          "span",
          { className: "oa-mgr-inline-pair" },
          renderRingSvg(timeline.length > 0 ? "info" : "idle", "Messages"),
          React.createElement("span", { className: "oa-mgr-primary" }, "Messages")
        ),
        React.createElement("span", { className: "oa-mgr-muted" }, String(timeline.length))
      ),
      timeline.length === 0
        ? React.createElement("div", { className: "oa-mgr-muted" }, "No messages")
        : React.createElement(
            "ul",
            { className: "oa-mgr-list" },
            timeline.map((item) =>
              React.createElement(
                "li",
                { key: item.id, className: "oa-mgr-row" },
                React.createElement("span", { className: "oa-mgr-primary" }, item.label),
                item.detail
                  ? React.createElement(
                      "span",
                      { className: "oa-mgr-mono-value" },
                      item.detail.slice(0, 80)
                    )
                  : null
              )
            )
          )
    ),
    React.createElement(
      "section",
      { className: "oa-mgr-card", "data-testid": "oa-effect-mvu-slow-phases" },
      React.createElement(
        "div",
        { className: "oa-mgr-card-header" },
        React.createElement(
          "span",
          { className: "oa-mgr-inline-pair" },
          renderRingSvg(slowCount === 0 ? "ok" : "warn", slowCount === 0 ? "Within frame budget" : "Slow phase"),
          React.createElement("span", { className: "oa-mgr-primary" }, "Phases")
        ),
        React.createElement(
          "span",
          { className: "oa-mgr-muted" },
          slowCount === 0 ? "4ms / 16ms ok" : `${slowCount} slow`
        )
      ),
      slowCount === 0
        ? React.createElement("div", { className: "oa-mgr-muted" }, "0 slow phases")
        : React.createElement(
            "ul",
            { className: "oa-mgr-list" },
            slowPhases.map((slow, index) =>
              React.createElement(
                "li",
                { key: `${slow.ts}-${index}`, className: "oa-mgr-row" },
                React.createElement(
                  "span",
                  { className: "oa-mgr-primary" },
                  `${slow.phase}${slow.component ? ` (${slow.component})` : ""}`
                ),
                React.createElement(
                  "span",
                  { className: "oa-mgr-mono-value" },
                  `${slow.durationMs.toFixed(1)}ms / ${slow.budgetMs}ms`
                )
              )
            )
          )
    )
  )
}

export const registerEffectMvuAddon = (): void => {
  addons.register(ADDON_ID, () => {
    addons.add(PANEL_ID, {
      type: types.PANEL,
      title: "Effect MVU",
      render: ({ active }) => (active ? React.createElement(EffectMvuPanel) : null)
    })
  })
}
