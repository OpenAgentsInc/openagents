/**
 * Shared Storybook channel event names and payload shapes bridging the Effect UI
 * preview runtime (`render.ts`) and Manager addons (`addon-effect-mvu`,
 * `addon-darklit-lint`).
 */

export const EFFECT_UI_CHANNELS = {
  SNAPSHOT: "openagents/effect-ui/snapshot",
  WIRE_BATCH: "openagents/effect-ui/wire-batch",
  EVENT: "openagents/effect-ui/event",
  ACTION: "openagents/effect-ui/action",
  SLOW_PHASE: "openagents/effect-ui/slow-phase",
  DARKLIT_REPORT: "openagents/darklit-lint/report",
  REQUEST_SNAPSHOT: "openagents/effect-ui/request-snapshot"
} as const

export interface EffectComponentModelSnapshot {
  readonly instance: number
  readonly path: string
  readonly component: string
  readonly model: unknown
  readonly updatedAt: number
}

export interface EffectMvuSnapshotPayload {
  readonly storyId: string
  readonly rootPath: string
  readonly session: string
  readonly propUpdates: number
  readonly args: Readonly<Record<string, unknown>>
  readonly bridgeModel: unknown
  readonly componentModels: ReadonlyArray<EffectComponentModelSnapshot>
  readonly ground: string
  readonly viewport: number
  readonly reducedMotion: boolean
  readonly ts: number
}

export interface EffectWireEntrySummary {
  readonly seq: number
  readonly at: number
  readonly tag: string
  readonly component?: string | undefined
  readonly path?: string | undefined
  readonly instance?: number | undefined
  readonly message?: unknown
  readonly model?: unknown
}

export interface EffectWireBatchPayload {
  readonly storyId: string
  readonly entries: ReadonlyArray<EffectWireEntrySummary>
  readonly componentModels: ReadonlyArray<EffectComponentModelSnapshot>
  readonly ts: number
}

export interface EffectEmittedEventPayload {
  readonly storyId: string
  readonly event: unknown
  readonly ts: number
}

export interface EffectActionLoggedPayload {
  readonly storyId: string
  readonly name: string
  readonly detail: string
  readonly ts: number
}

export interface EffectSlowPhasePayload {
  readonly storyId: string
  readonly phase: "update" | "view" | "flush"
  readonly durationMs: number
  readonly budgetMs: number
  readonly component?: string | undefined
  readonly path?: string | undefined
  readonly ts: number
}

export type DarklitWordBudgetStatus = "pass" | "over-budget" | "unbounded"

export interface DarklitLintReportPayload {
  readonly storyId: string
  readonly title: string
  readonly storyName: string
  readonly words: number
  readonly budgetWords: number | null
  readonly status: DarklitWordBudgetStatus
  readonly visibleSample: string
  readonly tokens: Readonly<Record<string, string>>
  readonly declaredTokens: ReadonlyArray<string>
  readonly spec: string | null
  readonly storyStatus: string
  readonly ground: string
  readonly viewport: number
  readonly reducedMotion: boolean
  readonly ts: number
}
