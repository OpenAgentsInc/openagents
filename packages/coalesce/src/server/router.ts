/**
 * Resource-Oriented `CoalesceRouter`, Deterministic Dispatch Tree, Boot-Time Conflict Detection,
 * Automatic `405` + `Allow` & `OPTIONS 200`, Pre-Middleware Health Probes, and Tenant-Isolated
 * Scoped Route-Model Binding (`#15085`, `docs/routing.md`).
 */
import { Effect, Option, Schema } from "effect"
import {
  type CoalesceResponse,
  type MiddlewareRef,
  type RequestContext
} from "./middleware.js"
import type { SharedPropsDefinition } from "./page.js"

export type HttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "OPTIONS"
  | "HEAD"

export class RouteModelNotFoundError extends Schema.TaggedError<RouteModelNotFoundError>()(
  "ModelNotFoundError",
  {
    param: Schema.String,
    message: Schema.String
  }
) {}

export type RouteHandlerOutput<E = unknown, R = unknown> =
  | CoalesceResponse
  | Effect.Effect<CoalesceResponse, E, R>

export type RouteHandler<E = unknown, R = unknown> = (
  ctx: RequestContext
) => RouteHandlerOutput<E, R>

export type ResourceActionName =
  | "index"
  | "create"
  | "store"
  | "show"
  | "edit"
  | "update"
  | "destroy"

export interface ResourceHandler<E = unknown, R = unknown> {
  readonly index?: RouteHandler<E, R> | undefined
  readonly create?: RouteHandler<E, R> | undefined
  readonly store?: RouteHandler<E, R> | undefined
  readonly show?: RouteHandler<E, R> | undefined
  readonly edit?: RouteHandler<E, R> | undefined
  readonly update?: RouteHandler<E, R> | undefined
  readonly destroy?: RouteHandler<E, R> | undefined
}

export const ResourceHandler = {
  make: <const H extends ResourceHandler<unknown, unknown>>(handlers: H): H => handlers
} as const

export interface RouteOptions {
  readonly name?: string | undefined
  readonly middleware?: ReadonlyArray<MiddlewareRef> | undefined
  readonly maxBodyBytes?: number | undefined
}

export interface ScopedModelBindingContext {
  readonly paramName: string
  readonly bindingKey: string
  readonly rawValue: string
  readonly parentParam?: string | undefined
  readonly parentModel?: unknown
  readonly ctx: RequestContext
}

export type ScopedModelBindingResolver<Model = unknown, E = unknown, R = never> = (
  info: ScopedModelBindingContext
) => Effect.Effect<Model | Option.Option<Model> | null | undefined, E, R>

export interface ResourceOptions {
  readonly only?: ReadonlyArray<ResourceActionName> | undefined
  readonly except?: ReadonlyArray<ResourceActionName> | undefined
  readonly paramName?: string | undefined
  readonly middleware?:
    | ReadonlyArray<MiddlewareRef>
    | Partial<Record<ResourceActionName, ReadonlyArray<MiddlewareRef>>>
    | undefined
  readonly bindings?: Readonly<Record<string, ScopedModelBindingResolver>> | undefined
}

export interface RouteGroupOptions {
  readonly prefix?: string | undefined
  readonly middleware?: ReadonlyArray<MiddlewareRef> | undefined
  readonly namePrefix?: string | undefined
}

interface ParsedSegment {
  readonly kind: "static" | "param"
  readonly raw: string
  readonly paramName: string
  readonly bindingKey: string
}

export interface CompiledRouteEntry {
  readonly method: HttpMethod
  readonly pattern: string
  readonly canonicalPattern: string
  readonly segments: ReadonlyArray<ParsedSegment>
  readonly middleware: ReadonlyArray<MiddlewareRef>
  readonly sharedProps: ReadonlyArray<SharedPropsDefinition<Schema.Constraint, unknown>>
  readonly name?: string | undefined
  readonly handlerName: string
  readonly maxBodyBytes?: number | undefined
  readonly inlineBindings: Readonly<Record<string, ScopedModelBindingResolver>>
  readonly handler: RouteHandler<unknown, unknown>
}

export interface StaticMountEntry {
  readonly urlPrefix: string
  readonly rootDir: string
}

export interface RouteSummary {
  readonly method: HttpMethod
  readonly pattern: string
  readonly name?: string | undefined
  readonly handler: string
  readonly middleware: ReadonlyArray<string>
}

export interface RouterConflictIssue {
  readonly path: string
  readonly code: "route_conflict" | "invalid_route_pattern" | "unknown_middleware"
  readonly message: string
}

const IRREGULAR_SINGULARS: Readonly<Record<string, string>> = {
  people: "person",
  children: "child",
  men: "man",
  women: "woman",
  analyses: "analysis",
  statuses: "status",
  indices: "index",
  matrices: "matrix",
  vertices: "vertex",
  series: "series",
  species: "species"
}

export function singularizeResourceSegment(pluralSegment: string): string {
  const clean = pluralSegment.trim().replace(/[^A-Za-z0-9_]/g, "")
  if (clean.length === 0) return "id"
  const lower = clean.toLowerCase()
  const irregular = IRREGULAR_SINGULARS[lower]
  if (irregular !== undefined) return irregular
  if (lower.endsWith("ies") && clean.length > 3) {
    return `${clean.slice(0, -3)}y`
  }
  if (
    (lower.endsWith("ses") ||
      lower.endsWith("xes") ||
      lower.endsWith("zes") ||
      lower.endsWith("ches") ||
      lower.endsWith("shes")) &&
    clean.length > 3
  ) {
    return clean.slice(0, -2)
  }
  if (lower.endsWith("s") && !lower.endsWith("ss") && clean.length > 1) {
    return clean.slice(0, -1)
  }
  return clean
}

export function normalizeRoutePattern(prefix: string, subPath: string): string {
  const combined = `${prefix}/${subPath}`.replace(/\/+/g, "/")
  if (combined === "/" || combined.length === 0) return "/"
  const trimmed = combined.endsWith("/") ? combined.slice(0, -1) : combined
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`
}

function parsePatternSegments(pattern: string): {
  readonly ok: boolean
  readonly segments: ReadonlyArray<ParsedSegment>
  readonly canonicalPattern: string
} {
  if (pattern === "/") {
    return { ok: true, segments: [], canonicalPattern: "/" }
  }
  const rawParts = pattern.slice(1).split("/")
  const segments: Array<ParsedSegment> = []
  const canonicalParts: Array<string> = []
  const seenParamNames = new Set<string>()

  for (const part of rawParts) {
    if (part.length === 0) {
      return { ok: false, segments: [], canonicalPattern: pattern }
    }
    if (part.startsWith("{") && part.endsWith("}")) {
      const inner = part.slice(1, -1).trim()
      if (inner.length === 0) {
        return { ok: false, segments: [], canonicalPattern: pattern }
      }
      const colonIdx = inner.indexOf(":")
      const paramName = colonIdx >= 0 ? inner.slice(0, colonIdx).trim() : inner
      const bindingKey = colonIdx >= 0 ? inner.slice(colonIdx + 1).trim() : "id"
      if (
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(paramName) ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(bindingKey) ||
        seenParamNames.has(paramName)
      ) {
        return { ok: false, segments: [], canonicalPattern: pattern }
      }
      seenParamNames.add(paramName)
      segments.push({
        kind: "param",
        raw: part,
        paramName,
        bindingKey
      })
      canonicalParts.push("{param}")
    } else if (part.includes("{") || part.includes("}")) {
      return { ok: false, segments: [], canonicalPattern: pattern }
    } else {
      segments.push({
        kind: "static",
        raw: part,
        paramName: "",
        bindingKey: ""
      })
      canonicalParts.push(part)
    }
  }

  return {
    ok: true,
    segments,
    canonicalPattern: `/${canonicalParts.join("/")}`
  }
}

function middlewareRefLabel(ref: MiddlewareRef): string {
  return typeof ref === "string" ? ref : ref.name
}

export type RouterDispatchResult =
  | {
      readonly kind: "health"
      readonly path: string
    }
  | {
      readonly kind: "static"
      readonly mount: StaticMountEntry
    }
  | {
      readonly kind: "matched"
      readonly route: CompiledRouteEntry
      readonly params: Readonly<Record<string, string>>
      readonly paramOrder: ReadonlyArray<{ readonly paramName: string; readonly bindingKey: string }>
      readonly isHeadFallback: boolean
    }
  | {
      readonly kind: "options_auto"
      readonly allowHeader: string
      readonly sampleMiddleware: ReadonlyArray<MiddlewareRef>
    }
  | {
      readonly kind: "method_not_allowed"
      readonly allowHeader: string
    }
  | {
      readonly kind: "not_found"
    }

export interface CoalesceRouter {
  readonly get: <E = unknown, R = unknown>(
    path: string,
    handler: RouteHandler<E, R>,
    options?: RouteOptions | undefined
  ) => CoalesceRouter
  readonly post: <E = unknown, R = unknown>(
    path: string,
    handler: RouteHandler<E, R>,
    options?: RouteOptions | undefined
  ) => CoalesceRouter
  readonly put: <E = unknown, R = unknown>(
    path: string,
    handler: RouteHandler<E, R>,
    options?: RouteOptions | undefined
  ) => CoalesceRouter
  readonly patch: <E = unknown, R = unknown>(
    path: string,
    handler: RouteHandler<E, R>,
    options?: RouteOptions | undefined
  ) => CoalesceRouter
  readonly delete: <E = unknown, R = unknown>(
    path: string,
    handler: RouteHandler<E, R>,
    options?: RouteOptions | undefined
  ) => CoalesceRouter
  readonly options: <E = unknown, R = unknown>(
    path: string,
    handler: RouteHandler<E, R>,
    options?: RouteOptions | undefined
  ) => CoalesceRouter
  readonly head: <E = unknown, R = unknown>(
    path: string,
    handler: RouteHandler<E, R>,
    options?: RouteOptions | undefined
  ) => CoalesceRouter
  readonly resource: <E = unknown, R = unknown>(
    basePath: string,
    handler: ResourceHandler<E, R>,
    options?: ResourceOptions | undefined
  ) => CoalesceRouter
  readonly apiResource: <E = unknown, R = unknown>(
    basePath: string,
    handler: ResourceHandler<E, R>,
    options?: ResourceOptions | undefined
  ) => CoalesceRouter
  readonly prefix: (prefixPath: string, register: (scoped: CoalesceRouter) => void) => CoalesceRouter
  readonly group: (
    options: RouteGroupOptions,
    register: (scoped: CoalesceRouter) => void
  ) => CoalesceRouter
  readonly share: <S extends Schema.Constraint, R = never>(
    shared: SharedPropsDefinition<S, R>
  ) => CoalesceRouter
  readonly bind: <Model = unknown, E = unknown, R = never>(
    paramName: string,
    resolver: (rawValue: string, bindingKey: string, ctx: RequestContext) => Effect.Effect<Model | Option.Option<Model> | null | undefined, E, R>
  ) => CoalesceRouter
  readonly bindScoped: <Model = unknown, E = unknown, R = never>(
    paramName: string,
    resolver: ScopedModelBindingResolver<Model, E, R>
  ) => CoalesceRouter
  readonly static: (urlPrefix: string, rootDir: string) => CoalesceRouter
  readonly health: (path?: string | undefined) => CoalesceRouter
}

export interface CompiledRouterState {
  readonly router: CoalesceRouter
  readonly routes: ReadonlyArray<CompiledRouteEntry>
  readonly healthPaths: ReadonlySet<string>
  readonly staticMounts: ReadonlyArray<StaticMountEntry>
  readonly bindings: ReadonlyMap<string, ScopedModelBindingResolver>
  readonly issues: ReadonlyArray<RouterConflictIssue>
  readonly match: (method: string, rawPathname: string) => RouterDispatchResult
  readonly listRoutes: () => ReadonlyArray<RouteSummary>
  readonly resolveScopedBindings: (
    route: CompiledRouteEntry,
    params: Readonly<Record<string, string>>,
    paramOrder: ReadonlyArray<{ readonly paramName: string; readonly bindingKey: string }>,
    ctx: RequestContext
  ) => Effect.Effect<Readonly<Record<string, unknown>>, RouteModelNotFoundError>
}

interface RouterScopeContext {
  readonly prefix: string
  readonly namePrefix: string
  readonly middleware: ReadonlyArray<MiddlewareRef>
  readonly sharedProps: ReadonlyArray<SharedPropsDefinition<Schema.Constraint, unknown>>
}

function readModelField(model: object, fieldName: string): unknown {
  if (!Object.hasOwn(model, fieldName)) return undefined
  return (model as Readonly<Record<string, unknown>>)[fieldName]
}

function parentMatchesChildRecord(
  parentParam: string,
  parentModel: unknown,
  childModel: unknown
): boolean {
  if (typeof parentModel !== "object" || parentModel === null) return true
  if (typeof childModel !== "object" || childModel === null) return true

  const parentId = readModelField(parentModel, "id")
  if (parentId !== undefined) {
    const camelFk = `${parentParam}Id`
    const snakeFk = `${parentParam}_id`
    const childFk =
      readModelField(childModel, camelFk) ?? readModelField(childModel, snakeFk)
    if (childFk !== undefined && childFk !== parentId) {
      return false
    }
  }

  const parentTenant =
    readModelField(parentModel, "tenantId") ??
    readModelField(parentModel, "tenant_id") ??
    readModelField(parentModel, "accountId") ??
    readModelField(parentModel, "account_id")
  const childTenant =
    readModelField(childModel, "tenantId") ??
    readModelField(childModel, "tenant_id") ??
    readModelField(childModel, "accountId") ??
    readModelField(childModel, "account_id")
  if (parentTenant !== undefined && childTenant !== undefined && parentTenant !== childTenant) {
    return false
  }

  return true
}

export function createRouterCompiler(): CompiledRouterState {
  const routes: Array<CompiledRouteEntry> = []
  const healthPaths = new Set<string>()
  const staticMounts: Array<StaticMountEntry> = []
  const bindings = new Map<string, ScopedModelBindingResolver>()
  const issues: Array<RouterConflictIssue> = []
  const seenMethodCanonical = new Map<string, string>()

  const addRoute = (
    scope: RouterScopeContext,
    method: HttpMethod,
    subPath: string,
    handler: RouteHandler<unknown, unknown>,
    options?: RouteOptions | undefined,
    handlerLabel?: string | undefined,
    inlineBindings?: Readonly<Record<string, ScopedModelBindingResolver>> | undefined
  ): void => {
    const pattern = normalizeRoutePattern(scope.prefix, subPath)
    const parsed = parsePatternSegments(pattern)
    if (!parsed.ok) {
      issues.push({
        path: `routes.${method} ${pattern}`,
        code: "invalid_route_pattern",
        message: `Invalid route pattern "${pattern}".`
      })
      return
    }
    const conflictKey = `${method} ${parsed.canonicalPattern}`
    const existingPattern = seenMethodCanonical.get(conflictKey)
    if (existingPattern !== undefined) {
      issues.push({
        path: `routes.${method} ${pattern}`,
        code: "route_conflict",
        message: `Conflicting route registration: "${method} ${pattern}" collides with "${method} ${existingPattern}".`
      })
      return
    }
    seenMethodCanonical.set(conflictKey, pattern)

    const mergedMiddleware = [...scope.middleware, ...(options?.middleware ?? [])]
    const fullName =
      options?.name !== undefined
        ? `${scope.namePrefix}${options.name}`
        : undefined

    routes.push({
      method,
      pattern,
      canonicalPattern: parsed.canonicalPattern,
      segments: parsed.segments,
      middleware: mergedMiddleware,
      sharedProps: scope.sharedProps,
      name: fullName,
      handlerName: handlerLabel ?? (handler.name || `${method} ${pattern}`),
      maxBodyBytes: options?.maxBodyBytes,
      inlineBindings: inlineBindings ?? {},
      handler
    })
  }

  const buildScopedRouter = (initialScope: RouterScopeContext): CoalesceRouter => {
    let currentShared = initialScope.sharedProps
    const activeScope = (): RouterScopeContext => ({
      ...initialScope,
      sharedProps: currentShared
    })

    const registerResourceImpl = <E = unknown, R = unknown>(
      basePath: string,
      handler: ResourceHandler<E, R>,
      resOpts: ResourceOptions | undefined,
      defaultActions: ReadonlyArray<ResourceActionName>
    ): CoalesceRouter => {
      const normalizedBase = normalizeRoutePattern("", basePath)
      const baseParts = normalizedBase.split("/").filter((s) => s.length > 0)
      let lastStaticNoun = "item"
      for (let i = baseParts.length - 1; i >= 0; i--) {
        const seg = baseParts[i] ?? ""
        if (!seg.startsWith("{")) {
          lastStaticNoun = seg
          break
        }
      }
      const paramName = resOpts?.paramName ?? singularizeResourceSegment(lastStaticNoun)
      const allowedSet = new Set<ResourceActionName>(
        resOpts?.only ? resOpts.only : defaultActions
      )
      for (const excluded of resOpts?.except ?? []) {
        allowedSet.delete(excluded)
      }

      const actionMiddleware = (action: ResourceActionName): ReadonlyArray<MiddlewareRef> => {
        if (!resOpts?.middleware) return []
        if (Array.isArray(resOpts.middleware)) {
          return resOpts.middleware as ReadonlyArray<MiddlewareRef>
        }
        const map = resOpts.middleware as Partial<
          Record<ResourceActionName, ReadonlyArray<MiddlewareRef>>
        >
        return map[action] ?? []
      }

      const scope = activeScope()
      const inlineBinds = resOpts?.bindings

      if (allowedSet.has("index") && handler.index) {
        addRoute(
          scope,
          "GET",
          basePath,
          handler.index as RouteHandler,
          { middleware: actionMiddleware("index") },
          `${lastStaticNoun}.index`,
          inlineBinds
        )
      }
      if (allowedSet.has("create") && handler.create) {
        addRoute(
          scope,
          "GET",
          `${basePath}/create`,
          handler.create as RouteHandler,
          { middleware: actionMiddleware("create") },
          `${lastStaticNoun}.create`,
          inlineBinds
        )
      }
      if (allowedSet.has("store") && handler.store) {
        addRoute(
          scope,
          "POST",
          basePath,
          handler.store as RouteHandler,
          { middleware: actionMiddleware("store") },
          `${lastStaticNoun}.store`,
          inlineBinds
        )
      }
      if (allowedSet.has("show") && handler.show) {
        addRoute(
          scope,
          "GET",
          `${basePath}/{${paramName}}`,
          handler.show as RouteHandler,
          { middleware: actionMiddleware("show") },
          `${lastStaticNoun}.show`,
          inlineBinds
        )
      }
      if (allowedSet.has("edit") && handler.edit) {
        addRoute(
          scope,
          "GET",
          `${basePath}/{${paramName}}/edit`,
          handler.edit as RouteHandler,
          { middleware: actionMiddleware("edit") },
          `${lastStaticNoun}.edit`,
          inlineBinds
        )
      }
      if (allowedSet.has("update") && handler.update) {
        const mw = actionMiddleware("update")
        addRoute(
          scope,
          "PUT",
          `${basePath}/{${paramName}}`,
          handler.update as RouteHandler,
          { middleware: mw },
          `${lastStaticNoun}.update`,
          inlineBinds
        )
        addRoute(
          scope,
          "PATCH",
          `${basePath}/{${paramName}}`,
          handler.update as RouteHandler,
          { middleware: mw },
          `${lastStaticNoun}.update`,
          inlineBinds
        )
      }
      if (allowedSet.has("destroy") && handler.destroy) {
        addRoute(
          scope,
          "DELETE",
          `${basePath}/{${paramName}}`,
          handler.destroy as RouteHandler,
          { middleware: actionMiddleware("destroy") },
          `${lastStaticNoun}.destroy`,
          inlineBinds
        )
      }
      return api
    }

    const api: CoalesceRouter = {
      get: (p, h, o) => {
        addRoute(activeScope(), "GET", p, h as RouteHandler, o)
        return api
      },
      post: (p, h, o) => {
        addRoute(activeScope(), "POST", p, h as RouteHandler, o)
        return api
      },
      put: (p, h, o) => {
        addRoute(activeScope(), "PUT", p, h as RouteHandler, o)
        return api
      },
      patch: (p, h, o) => {
        addRoute(activeScope(), "PATCH", p, h as RouteHandler, o)
        return api
      },
      delete: (p, h, o) => {
        addRoute(activeScope(), "DELETE", p, h as RouteHandler, o)
        return api
      },
      options: (p, h, o) => {
        addRoute(activeScope(), "OPTIONS", p, h as RouteHandler, o)
        return api
      },
      head: (p, h, o) => {
        addRoute(activeScope(), "HEAD", p, h as RouteHandler, o)
        return api
      },
      resource: (basePath, handler, resOpts) =>
        registerResourceImpl(basePath, handler, resOpts, [
          "index",
          "create",
          "store",
          "show",
          "edit",
          "update",
          "destroy"
        ]),
      apiResource: (basePath, handler, resOpts) =>
        registerResourceImpl(basePath, handler, resOpts, [
          "index",
          "store",
          "show",
          "update",
          "destroy"
        ]),
      prefix: (prefixPath, register) => {
        const curr = activeScope()
        const nested = buildScopedRouter({
          prefix: normalizeRoutePattern(curr.prefix, prefixPath),
          namePrefix: curr.namePrefix,
          middleware: curr.middleware,
          sharedProps: curr.sharedProps
        })
        register(nested)
        return api
      },
      group: (groupOpts, register) => {
        const curr = activeScope()
        const nextPrefix =
          groupOpts.prefix !== undefined
            ? normalizeRoutePattern(curr.prefix, groupOpts.prefix)
            : curr.prefix
        const nested = buildScopedRouter({
          prefix: nextPrefix,
          namePrefix: `${curr.namePrefix}${groupOpts.namePrefix ?? ""}`,
          middleware: [...curr.middleware, ...(groupOpts.middleware ?? [])],
          sharedProps: curr.sharedProps
        })
        register(nested)
        return api
      },
      share: (shared) => {
        currentShared = [
          ...currentShared,
          shared as unknown as SharedPropsDefinition<Schema.Constraint, unknown>
        ]
        return api
      },
      bind: (paramName, resolver) => {
        bindings.set(paramName, (info) =>
          resolver(info.rawValue, info.bindingKey, info.ctx) as Effect.Effect<unknown, unknown>
        )
        return api
      },
      bindScoped: (paramName, resolver) => {
        bindings.set(paramName, resolver as ScopedModelBindingResolver)
        return api
      },
      static: (urlPrefix, rootDir) => {
        const norm = normalizeRoutePattern(activeScope().prefix, urlPrefix)
        staticMounts.push({ urlPrefix: norm, rootDir })
        return api
      },
      health: (pathArg = "/up") => {
        healthPaths.add(normalizeRoutePattern("", pathArg))
        return api
      }
    }

    return api
  }

  const rootRouter = buildScopedRouter({
    prefix: "",
    namePrefix: "",
    middleware: [],
    sharedProps: []
  })

  const matchSegments = (
    routeSegments: ReadonlyArray<ParsedSegment>,
    incomingSegments: ReadonlyArray<string>
  ): {
    readonly score: number
    readonly params: Record<string, string>
    readonly paramOrder: Array<{ readonly paramName: string; readonly bindingKey: string }>
  } | null => {
    if (routeSegments.length !== incomingSegments.length) return null
    let score = 0
    const params: Record<string, string> = {}
    const paramOrder: Array<{ readonly paramName: string; readonly bindingKey: string }> = []

    for (let i = 0; i < routeSegments.length; i++) {
      const rs = routeSegments[i]
      const inc = incomingSegments[i] ?? ""
      if (!rs) return null
      if (rs.kind === "static") {
        if (rs.raw !== inc) return null
        // Static segments strictly outrank parameter segments at earlier positions!
        score += 1 << Math.max(0, 16 - i)
      } else {
        let decodedVal: string
        try {
          decodedVal = decodeURIComponent(inc)
        } catch {
          return null
        }
        if (decodedVal.length === 0) return null
        params[rs.paramName] = decodedVal
        paramOrder.push({ paramName: rs.paramName, bindingKey: rs.bindingKey })
      }
    }
    return { score, params, paramOrder }
  }

  const match = (rawMethod: string, rawPathname: string): RouterDispatchResult => {
    const method = rawMethod.toUpperCase() as HttpMethod
    const pathname = normalizeRoutePattern("", rawPathname)

    if (healthPaths.has(pathname) && (method === "GET" || method === "HEAD")) {
      return { kind: "health", path: pathname }
    }

    const incomingSegments = pathname === "/" ? [] : pathname.slice(1).split("/")
    const pathMatches: Array<{
      readonly route: CompiledRouteEntry
      readonly score: number
      readonly params: Record<string, string>
      readonly paramOrder: Array<{ readonly paramName: string; readonly bindingKey: string }>
    }> = []

    for (const r of routes) {
      const m = matchSegments(r.segments, incomingSegments)
      if (m !== null) {
        pathMatches.push({
          route: r,
          score: m.score,
          params: m.params,
          paramOrder: m.paramOrder
        })
      }
    }

    if (pathMatches.length > 0) {
      pathMatches.sort((a, b) => b.score - a.score)

      const exactMethod = pathMatches.find((m) => m.route.method === method)
      if (exactMethod) {
        return {
          kind: "matched",
          route: exactMethod.route,
          params: exactMethod.params,
          paramOrder: exactMethod.paramOrder,
          isHeadFallback: false
        }
      }

      if (method === "HEAD") {
        const getFallback = pathMatches.find((m) => m.route.method === "GET")
        if (getFallback) {
          return {
            kind: "matched",
            route: getFallback.route,
            params: getFallback.params,
            paramOrder: getFallback.paramOrder,
            isHeadFallback: true
          }
        }
      }

      const allowedMethods = new Set<string>(pathMatches.map((m) => m.route.method))
      if (allowedMethods.has("GET")) {
        allowedMethods.add("HEAD")
      }
      allowedMethods.add("OPTIONS")
      const allowHeader = [...allowedMethods].sort((a, b) => a.localeCompare(b)).join(", ")

      if (method === "OPTIONS") {
        return {
          kind: "options_auto",
          allowHeader,
          sampleMiddleware: pathMatches[0]?.route.middleware ?? []
        }
      }

      return {
        kind: "method_not_allowed",
        allowHeader
      }
    }

    for (const mount of staticMounts) {
      if (pathname === mount.urlPrefix || pathname.startsWith(`${mount.urlPrefix}/`)) {
        return { kind: "static", mount }
      }
    }

    return { kind: "not_found" }
  }

  const resolveScopedBindings: CompiledRouterState["resolveScopedBindings"] = Effect.fn(
    "Router.resolveScopedBindings"
  )(function* (route, params, paramOrder, ctx) {
    if (paramOrder.length === 0) return {}
    const resolvedModels: Record<string, unknown> = {}
    let previousParamName: string | undefined
    let previousModel: unknown

    for (const item of paramOrder) {
      const resolver =
        route.inlineBindings[item.paramName] ?? bindings.get(item.paramName)
      if (!resolver) {
        previousParamName = item.paramName
        previousModel = undefined
        continue
      }
      const rawVal = params[item.paramName] ?? ""
      const rawResolved = yield* Effect.mapError(
        resolver({
          paramName: item.paramName,
          bindingKey: item.bindingKey,
          rawValue: rawVal,
          parentParam: previousParamName,
          parentModel: previousModel,
          ctx: ctx.withModels(resolvedModels)
        }),
        () =>
          new RouteModelNotFoundError({
            param: item.paramName,
            message: "Not found."
          })
      )
      const unwrapped = Option.isOption(rawResolved)
        ? Option.getOrUndefined(rawResolved)
        : rawResolved
      if (unwrapped === null || unwrapped === undefined) {
        return yield* new RouteModelNotFoundError({
          param: item.paramName,
          message: "Not found."
        })
      }
      // Enforce parent-child / tenant ownership scoping -> 404 before handler runs!
      if (
        previousParamName !== undefined &&
        previousModel !== undefined &&
        !parentMatchesChildRecord(previousParamName, previousModel, unwrapped)
      ) {
        return yield* new RouteModelNotFoundError({
          param: item.paramName,
          message: "Not found."
        })
      }

      resolvedModels[item.paramName] = unwrapped
      previousParamName = item.paramName
      previousModel = unwrapped
    }

    return resolvedModels
  })

  return {
    router: rootRouter,
    routes,
    healthPaths,
    staticMounts,
    bindings,
    issues,
    match,
    listRoutes: () =>
      routes.map((r) => ({
        method: r.method,
        pattern: r.pattern,
        ...(r.name !== undefined ? { name: r.name } : {}),
        handler: r.handlerName,
        middleware: r.middleware.map(middlewareRefLabel)
      })),
    resolveScopedBindings
  }
}
