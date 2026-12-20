import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Component, MessageLog, Renderer, type View } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import type { Ground, Viewport } from "@openagentsinc/ui/library"
import { applyColorTheme } from "@openagentsinc/ui/tokens"
import { UPDATE_STORY_ARGS } from "storybook/internal/core-events"
import { addons } from "storybook/internal/preview-api"
import type { ArgsStoryFn, RenderContext } from "storybook/internal/types"
import {
  countStoryWords,
  grounds,
  libraryFrameAttribute,
  libraryTokenNames,
  viewports,
  visibleText
} from "./darklitStage.ts"
import {
  type DarklitLintReportPayload,
  type DarklitWordBudgetStatus,
  EFFECT_UI_CHANNELS,
  type EffectComponentModelSnapshot,
  type EffectMvuSnapshotPayload,
  type EffectWireEntrySummary
} from "./events.ts"
import {
  BridgeMsg,
  type EffectStoryTarget,
  type EffectUiRenderer
} from "./types.ts"

const BridgeProps = Schema.Struct({
  storyId: Schema.String,
  ground: Schema.String,
  viewport: Schema.Number,
  reducedMotion: Schema.Boolean,
  layout: Schema.String,
  args: Schema.Record(Schema.String, Schema.Unknown),
  tokens: Schema.Record(Schema.String, Schema.String)
})
type BridgeProps = typeof BridgeProps.Type

const BridgeModel = Schema.Struct({
  localArgsOverlay: Schema.Record(Schema.String, Schema.Unknown),
  lastSyncedArgsRef: Schema.Unknown,
  lastAction: Schema.NullOr(Schema.String)
})
type BridgeModel = typeof BridgeModel.Type

interface ChannelLike {
  emit: (eventName: string, payload?: unknown) => void
  on?: (eventName: string, listener: (...args: Array<unknown>) => void) => void
  off?: (eventName: string, listener: (...args: Array<unknown>) => void) => void
}

const safeGetChannel = (): ChannelLike => {
  try {
    return addons.getChannel()
  } catch {
    return { emit: () => {} }
  }
}

const normalizeGround = (raw: unknown): Ground =>
  typeof raw === "string" && (grounds as ReadonlyArray<string>).includes(raw)
    ? (raw as Ground)
    : "void"

const normalizeViewport = (raw: unknown): Viewport => {
  const numeric = typeof raw === "number" ? raw : Number(raw)
  return (viewports as ReadonlyArray<number>).includes(numeric) ? (numeric as Viewport) : 1440
}

const normalizeReducedMotion = (raw: unknown): boolean =>
  raw === true || raw === "true" || raw === "reduced"

const resolveDocumentTokens = (
  extraNames: ReadonlyArray<string>,
  targetEl?: Element | null
): Record<string, string> => {
  const tokens: Record<string, string> = {}
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return tokens
  }
  const source = targetEl ?? document.documentElement
  const style = getComputedStyle(source)
  const names = new Set<string>([...libraryTokenNames, ...extraNames])
  for (const name of names) {
    if (!name.startsWith("--")) continue
    const value = style.getPropertyValue(name).trim()
    if (value !== "") {
      tokens[name] = value
    }
  }
  return tokens
}

export interface ActiveMountDiagnostics {
  readonly storyId: string
  readonly rootPath: string
  readonly session: string
  readonly mountCount: number
  readonly propUpdates: number
  readonly isClosed: () => boolean
  readonly getBridgeModel: () => BridgeModel | undefined
  readonly getComponentModels: () => ReadonlyArray<EffectComponentModelSnapshot>
  readonly sendToRoot: (msg: BridgeMsg) => void
}

interface ActiveMount {
  readonly storyId: string
  readonly targetRef: unknown
  readonly scope: Scope.Closeable
  readonly root: Renderer.Root<BridgeModel, BridgeMsg, BridgeProps>
  readonly instanceModels: Map<number, EffectComponentModelSnapshot>
  readonly channel: ChannelLike
  readonly teardown: () => Promise<void>
  mountCount: number
  propUpdates: number
  closed: boolean
  latestContext: RenderContext<EffectUiRenderer>["storyContext"]
  emitTelemetry: () => void
}

const activeMounts = new WeakMap<Element, ActiveMount>()
let totalCanvasMounts = 0

declare global {
  interface Window {
    __OA_STORYBOOK_LAST_MOUNT__?: ActiveMountDiagnostics | undefined
    __OA_STORYBOOK_TOTAL_MOUNTS__?: number | undefined
  }
}

export const getActiveMountDiagnostics = (
  canvasElement: Element
): ActiveMountDiagnostics | undefined => {
  const mount = activeMounts.get(canvasElement)
  if (mount === undefined) return undefined
  return {
    storyId: mount.storyId,
    rootPath: mount.root.path,
    session: mount.root.session,
    mountCount: mount.mountCount,
    propUpdates: mount.propUpdates,
    isClosed: () => mount.closed,
    getBridgeModel: () => mount.root.model(),
    getComponentModels: () => [...mount.instanceModels.values()],
    sendToRoot: (msg) => mount.root.send(msg)
  }
}

const publishBrowserDiagnostics = (canvasElement: Element): void => {
  if (typeof window === "undefined") return
  window.__OA_STORYBOOK_TOTAL_MOUNTS__ = totalCanvasMounts
  window.__OA_STORYBOOK_LAST_MOUNT__ = getActiveMountDiagnostics(canvasElement)
}

interface StoryFileMetaParam {
  readonly spec?: string | undefined
  readonly status?: string | undefined
  readonly tokens?: ReadonlyArray<string> | undefined
  readonly layout?: "centered" | "fill" | undefined
}

const computeDarklitReport = (
  canvasElement: Element,
  storyContext: RenderContext<EffectUiRenderer>["storyContext"],
  ground: Ground,
  viewport: Viewport,
  reducedMotion: boolean
): DarklitLintReportPayload => {
  const stageEl =
    canvasElement.querySelector("[data-testid='storybook-effect-stage']") ?? canvasElement
  const html = stageEl.innerHTML
  const words = countStoryWords(html)
  const visible = visibleText(html)
  const budgetParam = storyContext.parameters?.["oaBudget"] as
    | { readonly words?: number | undefined }
    | undefined
  const budgetWords =
    typeof budgetParam?.words === "number" && Number.isFinite(budgetParam.words)
      ? budgetParam.words
      : null

  const status: DarklitWordBudgetStatus =
    budgetWords === null ? "unbounded" : words <= budgetWords ? "pass" : "over-budget"

  const oaMeta = storyContext.parameters?.["oaStoryFile"] as StoryFileMetaParam | undefined
  const declaredTokens = oaMeta?.tokens ?? []
  const tokens = resolveDocumentTokens(declaredTokens, stageEl)

  return {
    storyId: storyContext.id,
    title: storyContext.title,
    storyName: storyContext.name,
    words,
    budgetWords,
    status,
    visibleSample: visible.length > 140 ? `${visible.slice(0, 140)}...` : visible,
    tokens,
    declaredTokens,
    spec: oaMeta?.spec ?? null,
    storyStatus: oaMeta?.status ?? "stable",
    ground,
    viewport,
    reducedMotion,
    ts: Date.now()
  }
}

const scheduleMicrotask = (fn: () => void): void => {
  if (typeof queueMicrotask === "function") {
    queueMicrotask(fn)
  } else {
    void Promise.resolve().then(fn)
  }
}

export const render: ArgsStoryFn<EffectUiRenderer> = (_args, context) => {
  const raw = context.component as unknown
  if (Component.isComponent(raw) || (typeof raw === "function" && "definition" in raw)) {
    return {
      kind: "component",
      component: raw as Component.Any
    }
  }
  if (typeof raw === "function") {
    const viewFn = raw as (
      h: Html.H<BridgeMsg>,
      options: Record<string, unknown>,
      ctx: unknown
    ) => unknown
    return {
      kind: "view",
      identity: raw,
      renderView: (h, currentArgs, viewCtx) => viewFn(h, currentArgs, viewCtx)
    }
  }
  throw new Error(
    `Story "${context.id}" must provide an effect/ui Html.component, view function, or custom render() returning EffectStoryTarget.`
  )
}

const isEffectStoryTarget = (value: unknown): value is EffectStoryTarget<Record<string, unknown>> =>
  typeof value === "object" &&
  value !== null &&
  (((value as { readonly kind?: unknown }).kind === "component" &&
    "component" in value) ||
    ((value as { readonly kind?: unknown }).kind === "view" &&
      typeof (value as { readonly renderView?: unknown }).renderView === "function"))

export async function renderToCanvas(
  {
    id,
    storyFn,
    storyContext,
    showMain,
    showException,
    forceRemount
  }: RenderContext<EffectUiRenderer>,
  canvasElement: EffectUiRenderer["canvasElement"]
): Promise<() => Promise<void>> {
  try {
    applyColorTheme("darklit", { persist: false })
  } catch {
    // Non-DOM or restricted storage environment; safe to continue.
  }

  const ground = normalizeGround(storyContext.globals?.["ground"])
  const viewport = normalizeViewport(storyContext.globals?.["viewport"])
  const reducedMotion = normalizeReducedMotion(storyContext.globals?.["reducedMotion"])

  if (typeof document !== "undefined") {
    document.documentElement.dataset["oaGround"] = ground
    document.documentElement.dataset["oaViewport"] = String(viewport)
    if (reducedMotion) {
      document.documentElement.dataset["oaReducedMotion"] = "true"
    } else {
      delete document.documentElement.dataset["oaReducedMotion"]
    }
  }

  let rawTarget: unknown
  try {
    rawTarget = storyFn()
  } catch (err) {
    showException(err instanceof Error ? err : new Error(String(err)))
    return async () => {}
  }

  if (!isEffectStoryTarget(rawTarget)) {
    showException(
      new Error(
        `Story "${id}" returned an unsupported story result. Expected an EffectStoryTarget from effectView(), effectComponent(), or defineStories().`
      )
    )
    return async () => {}
  }
  const target = rawTarget

  const oaMeta = storyContext.parameters?.["oaStoryFile"] as StoryFileMetaParam | undefined
  const layout = oaMeta?.layout ?? (storyContext.parameters?.["layout"] === "fullscreen" ? "fill" : "centered")
  const declaredTokens = oaMeta?.tokens ?? []
  const tokens = resolveDocumentTokens(declaredTokens, canvasElement)

  const existing = activeMounts.get(canvasElement)
  const targetIdentity =
    target.kind === "component"
      ? target.component
      : (target.identity ?? storyContext.unboundStoryFn)

  if (
    !forceRemount &&
    existing !== undefined &&
    !existing.closed &&
    existing.storyId === id &&
    existing.targetRef === targetIdentity
  ) {
    existing.propUpdates += 1
    existing.latestContext = storyContext
    existing.root.setProps({
      storyId: id,
      ground,
      viewport,
      reducedMotion,
      layout,
      args: { ...storyContext.args },
      tokens
    })
    showMain()
    publishBrowserDiagnostics(canvasElement)
    scheduleMicrotask(() => {
      if (!existing.closed) existing.emitTelemetry()
    })
    return existing.teardown
  }

  if (existing !== undefined) {
    await existing.teardown()
  }
  canvasElement.innerHTML = ""

  const channel = safeGetChannel()
  const instanceModels = new Map<number, EffectComponentModelSnapshot>()

  try {
    let mountRecord: ActiveMount | undefined

    const handleArgMutation = (
      model: BridgeModel,
      props: BridgeProps,
      name: string,
      value: unknown
    ): BridgeModel => {
      const baseOverlay =
        model.lastSyncedArgsRef === props.args ? model.localArgsOverlay : {}
      channel.emit(UPDATE_STORY_ARGS, {
        storyId: props.storyId,
        updatedArgs: { [name]: value }
      })
      scheduleMicrotask(() => {
        if (mountRecord !== undefined && !mountRecord.closed) {
          mountRecord.emitTelemetry()
        }
      })
      return {
        localArgsOverlay: { ...baseOverlay, [name]: value },
        lastSyncedArgsRef: props.args,
        lastAction: model.lastAction
      }
    }

    const handleActionLog = (
      model: BridgeModel,
      props: BridgeProps,
      name: string,
      detail: string
    ): BridgeModel => {
      const formatted = detail === "" ? name : `${name} ${detail}`
      channel.emit(EFFECT_UI_CHANNELS.ACTION, {
        storyId: props.storyId,
        name,
        detail,
        ts: Date.now()
      })
      return {
        ...model,
        lastAction: formatted
      }
    }

    const BridgeComponent = Html.component({
      name: "StorybookEffectBridge",
      props: BridgeProps,
      model: BridgeModel,
      message: BridgeMsg,
      restore: false
    }).make({
      init: ($) => ({
        localArgsOverlay: {},
        lastSyncedArgsRef: $.props.args,
        lastAction: null
      }),
      update: ($, msg) =>
        BridgeMsg.match(msg, {
          StoryArgChanged: ({ name, value }) =>
            $.set(handleArgMutation($.model, $.props, name, value)),
          ArgMutatedFromUi: ({ name, value }) =>
            $.set(handleArgMutation($.model, $.props, name, value)),
          StoryActionLogged: ({ name, detail }) =>
            $.set(handleActionLog($.model, $.props, name, detail)),
          ActionLogged: ({ name, detail }) =>
            $.set(handleActionLog($.model, $.props, name, detail)),
          ChildEventEmitted: ({ event }) => {
            channel.emit(EFFECT_UI_CHANNELS.EVENT, {
              storyId: $.props.storyId,
              event,
              ts: Date.now()
            })
            return $.model
          }
        }),
      view: (h, model) => {
        const mergedArgs: Record<string, unknown> =
          model.lastSyncedArgsRef === h.props.args
            ? { ...h.props.args, ...model.localArgsOverlay }
            : { ...h.props.args }

        const invokeChildComponent = target.kind === "component"
          ? (target.component as unknown as (
              helper: Html.H<BridgeMsg>,
              opts: {
                readonly key: string
                readonly props: Record<string, unknown>
              }
            ) => View.Content<BridgeMsg>)
          : undefined

        const child =
          target.kind === "component" && invokeChildComponent !== undefined
            ? invokeChildComponent(h, {
                key: `${h.props.storyId}-instance`,
                props: target.propsFromArgs ? target.propsFromArgs(mergedArgs) : mergedArgs
              })
            : (target as Extract<EffectStoryTarget<Record<string, unknown>>, { kind: "view" }>).renderView(
                h,
                mergedArgs,
                {
                  storyId: h.props.storyId,
                  viewport: normalizeViewport(h.props.viewport),
                  ground: normalizeGround(h.props.ground),
                  reducedMotion: h.props.reducedMotion,
                  tokens: h.props.tokens,
                  setArg: (name, value) => BridgeMsg.ArgMutatedFromUi({ name, value }),
                  action: (name, detail = "") => BridgeMsg.ActionLogged({ name, detail })
                }
              )

        return h.div
          .class("oa-lib-root oa-lib-frame oa-sb-frame")
          .attrs({
            [libraryFrameAttribute]: h.props.storyId,
            "data-viewport": String(h.props.viewport),
            "data-testid": "library-story",
            "data-story": h.props.storyId,
            "data-last-action": model.lastAction ?? undefined
          })
          .children(
            h.div
              .class("oa-lib-stage oa-sb-stage")
              .attrs({
                "data-testid": "storybook-effect-stage",
                "data-story-id": h.props.storyId,
                "data-ground": h.props.ground,
                "data-layout": h.props.layout,
                "data-reduced-motion": h.props.reducedMotion ? "true" : undefined
              })
              .children(child as View.Content<BridgeMsg>)
          )
      }
    })

    const scope = Effect.runSync(Scope.make())

    const perfLayer = Renderer.slowPhases({
      update: "4 millis",
      view: "16 millis",
      flush: "16 millis",
      onSlow: (slow) => {
        channel.emit(EFFECT_UI_CHANNELS.SLOW_PHASE, {
          storyId: id,
          phase: slow.phase,
          durationMs: Number(slow.duration),
          budgetMs: Number(slow.budget),
          ...(slow.phase !== "flush"
            ? { component: slow.component, path: slow.path }
            : {}),
          ts: Date.now()
        })
      }
    })

    const wireEncoder = MessageLog.makeEncoder({ onWarning: () => {} })

    const logLayer = Layer.succeed(MessageLog.MessageLog, {
      enabled: true,
      record: (rawLogEntry) => {
        try {
          const entry = wireEncoder.encode(rawLogEntry) as unknown as Record<string, unknown>
          const now = Date.now()
          const tag = typeof entry["_tag"] === "string" ? entry["_tag"] : "Unknown"
          const instance =
            typeof entry["instance"] === "number" ? entry["instance"] : undefined
          const component =
            typeof entry["component"] === "string" ? entry["component"] : undefined
          const entryPath = typeof entry["path"] === "string" ? entry["path"] : undefined

          if (
            instance !== undefined &&
            component !== undefined &&
            entryPath !== undefined &&
            component !== "StorybookEffectBridge"
          ) {
            if (tag === "Mounted" || tag === "Update") {
              instanceModels.set(instance, {
                instance,
                path: entryPath,
                component,
                model: entry["model"],
                updatedAt: now
              })
              const rawEvents = entry["events"]
              if (Array.isArray(rawEvents)) {
                for (const emittedEvent of rawEvents) {
                  channel.emit(EFFECT_UI_CHANNELS.EVENT, {
                    storyId: id,
                    event: emittedEvent,
                    ts: now
                  })
                }
              }
            } else if (tag === "Unmounted") {
              instanceModels.delete(instance)
            }
          }

          const summary: EffectWireEntrySummary = {
            seq: typeof entry["seq"] === "number" ? entry["seq"] : 0,
            at: typeof entry["at"] === "number" ? entry["at"] : now,
            tag,
            ...(component !== undefined ? { component } : {}),
            ...(entryPath !== undefined ? { path: entryPath } : {}),
            ...(instance !== undefined ? { instance } : {}),
            ...("message" in entry ? { message: entry["message"] } : {}),
            ...("model" in entry ? { model: entry["model"] } : {})
          }

          channel.emit(EFFECT_UI_CHANNELS.WIRE_BATCH, {
            storyId: id,
            entries: [summary],
            componentModels: [...instanceModels.values()],
            ts: now
          })

          if (mountRecord !== undefined && !mountRecord.closed) {
            scheduleMicrotask(() => {
              if (mountRecord !== undefined && !mountRecord.closed) {
                mountRecord.emitTelemetry()
              }
            })
          }
        } catch {
          // MessageLog.record must never throw into the Effect UI kernel.
        }
      }
    })

    const runtimeLayer = Layer.mergeAll(perfLayer, logLayer)

    const root = await Effect.runPromise(
      BrowserHost.mountEffect(
        BridgeComponent,
        {
          storyId: id,
          ground,
          viewport,
          reducedMotion,
          layout,
          args: { ...storyContext.args },
          tokens
        },
        canvasElement,
        {
          head: false,
          key: id
        }
      ).pipe(Effect.provide(runtimeLayer), Scope.provide(scope))
    )

    totalCanvasMounts += 1

    const emitTelemetry = (): void => {
      if (mountRecord === undefined || mountRecord.closed) return
      const ctx = mountRecord.latestContext
      const curGround = normalizeGround(ctx.globals?.["ground"])
      const curViewport = normalizeViewport(ctx.globals?.["viewport"])
      const curReducedMotion = normalizeReducedMotion(ctx.globals?.["reducedMotion"])

      const snapshot: EffectMvuSnapshotPayload = {
        storyId: id,
        rootPath: root.path,
        session: root.session,
        propUpdates: mountRecord.propUpdates,
        args: { ...ctx.args },
        bridgeModel: root.model(),
        componentModels: [...instanceModels.values()],
        ground: curGround,
        viewport: curViewport,
        reducedMotion: curReducedMotion,
        ts: Date.now()
      }
      channel.emit(EFFECT_UI_CHANNELS.SNAPSHOT, snapshot)

      const lintReport = computeDarklitReport(
        canvasElement,
        ctx,
        curGround,
        curViewport,
        curReducedMotion
      )
      channel.emit(EFFECT_UI_CHANNELS.DARKLIT_REPORT, lintReport)
    }

    const onSnapshotRequest = (): void => {
      emitTelemetry()
    }
    channel.on?.(EFFECT_UI_CHANNELS.REQUEST_SNAPSHOT, onSnapshotRequest)

    const teardown = async (): Promise<void> => {
      if (mountRecord === undefined || mountRecord.closed) return
      mountRecord.closed = true
      channel.off?.(EFFECT_UI_CHANNELS.REQUEST_SNAPSHOT, onSnapshotRequest)
      if (activeMounts.get(canvasElement) === mountRecord) {
        activeMounts.delete(canvasElement)
      }
      await Effect.runPromise(Scope.close(scope, Exit.void))
      canvasElement.innerHTML = ""
      publishBrowserDiagnostics(canvasElement)
    }

    const createdMount: ActiveMount = {
      storyId: id,
      targetRef: targetIdentity,
      scope,
      root,
      instanceModels,
      channel,
      teardown,
      mountCount: totalCanvasMounts,
      propUpdates: 0,
      closed: false,
      latestContext: storyContext,
      emitTelemetry
    }
    mountRecord = createdMount

    activeMounts.set(canvasElement, createdMount)
    showMain()
    publishBrowserDiagnostics(canvasElement)
    scheduleMicrotask(() => {
      emitTelemetry()
    })

    return teardown
  } catch (err) {
    showException(err instanceof Error ? err : new Error(String(err)))
    return async () => {}
  }
}
