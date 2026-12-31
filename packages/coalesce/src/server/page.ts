/**
 * `CoalescePage` Layer-2 SSR & `X-Coalesce` Visit Wrapper (`@openagentsinc/coalesce/server/page`).
 *
 * Wraps `EffusePage` from `@openagentsinc/server-core/server` with Coalesce's canonical protocol settings:
 * `{ scriptId: "__COALESCE_PAGE__", headerPrefix: "X-Coalesce", defaultTheme: "psionic" }`.
 */
import {
  type DeferredPropDescriptor,
  type EffuseColorTheme,
  EffusePage,
  type EffusePageDefinition,
  type EffusePageProtocolOptions,
  type EffusePageServerEnvelope,
  type EffuseResponse,
  type LazyPropDescriptor,
  PageRenderError,
  type RenderEffusePageOptions,
  renderEffusePageResponse,
  type RequestContext,
  type SharedPropsDefinition
} from "@openagentsinc/server-core/server"
import { Effect, type Schema } from "effect"

export const COALESCE_PAGE_PROTOCOL: EffusePageProtocolOptions = {
  scriptId: "__COALESCE_PAGE__",
  headerPrefix: "X-Coalesce",
  defaultTheme: "psionic"
} as const

export type CoalescePageServerEnvelope = EffusePageServerEnvelope
export type RenderCoalescePageOptions<
  S extends Schema.Constraint = Schema.Constraint,
  Msg = never
> = RenderEffusePageOptions<S, Msg>

export interface CoalescePageDefinition<
  S extends Schema.Constraint = Schema.Constraint,
  Msg = never
> extends Omit<EffusePageDefinition<S, Msg>, "_kind"> {
  readonly _kind: "CoalescePageDefinition"
}

export function renderCoalescePageResponse<S extends Schema.Constraint, Msg = never>(
  ctx: RequestContext,
  options: RenderCoalescePageOptions<S, Msg>,
  rawProps: S["Type"] & Readonly<Record<string, unknown>>
): Effect.Effect<EffuseResponse, PageRenderError, S["DecodingServices"]> {
  return renderEffusePageResponse(
    ctx,
    {
      ...options,
      protocol: options.protocol ?? COALESCE_PAGE_PROTOCOL
    },
    rawProps
  )
}

export const CoalescePage = {
  lazy: EffusePage.lazy as <A, E = never, R = never>(
    evaluate: () => Effect.Effect<A, E, R>
  ) => LazyPropDescriptor<A, E, R>,

  defer: EffusePage.defer as <A, E = never, R = never>(
    evaluate: () => Effect.Effect<A, E, R>,
    group?: string
  ) => DeferredPropDescriptor<A, E, R>,

  extra: EffusePage.extra,

  share: EffusePage.share as <S extends Schema.Constraint, R = never>(
    schema: S,
    resolve: (ctx: RequestContext) => Effect.Effect<S["Type"], unknown, R>
  ) => SharedPropsDefinition<S, R>,

  shared: EffusePage.shared as <S extends Schema.Constraint, R = never>(
    schema: S,
    resolve: (ctx: RequestContext) => Effect.Effect<S["Type"], unknown, R>
  ) => SharedPropsDefinition<S, R>,

  define: <S extends Schema.Constraint, Msg = never>(
    options: RenderCoalescePageOptions<S, Msg>
  ): CoalescePageDefinition<S, Msg> => {
    const protocol: EffusePageProtocolOptions = options.protocol ?? COALESCE_PAGE_PROTOCOL
    const effusePage = EffusePage.define<S, Msg>({
      ...options,
      theme: options.theme as EffuseColorTheme | undefined,
      protocol
    })

    return {
      ...effusePage,
      _kind: "CoalescePageDefinition",
      render: effusePage.render
    }
  }
} as const
