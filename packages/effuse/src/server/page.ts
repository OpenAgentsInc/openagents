/**
 * React-Free `EffusePage` SSR + `X-Effuse: true` Client Visits on `effect/ui/html` (`0` React bytes!)
 * (`@openagentsinc/effuse/server/page`).
 *
 * Supports optional `protocol?: { scriptId?: string; headerPrefix?: string; defaultTheme?: EffuseColorTheme }`
 * so Layer 2 (`CoalescePage`) can reuse `EffusePage.define` / `renderEffusePageResponse` without duplication.
 */
import { Effect, Option, Result, Schema } from "effect"
import type { View } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import {
  type EffuseColorTheme,
  escapeHtmlText,
  isAdmittedColorTheme
} from "./errorRenderer.js"
import { Localization } from "./lang.js"
import {
  type EffusePageProtocolSettings,
  EffuseResponse,
  type RequestContext,
  type ViteManifestChunk
} from "./middleware.js"

export type EffusePageProtocolOptions = EffusePageProtocolSettings

export class PageRenderError extends Schema.TaggedError<PageRenderError>()(
  "PageRenderError",
  {
    component: Schema.String,
    code: Schema.Literals(["invalid_props", "forbidden_theme"]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface LazyPropDescriptor<A = unknown, E = unknown, R = never> {
  readonly _kind: "EffuseLazyProp"
  readonly evaluate: () => Effect.Effect<A, E, R>
}

export interface DeferredPropDescriptor<A = unknown, E = unknown, R = never> {
  readonly _kind: "EffuseDeferredProp"
  readonly group: string
  readonly evaluate: () => Effect.Effect<A, E, R>
}

function isLazyPropDescriptor(val: unknown): val is LazyPropDescriptor<unknown, unknown, unknown> {
  return (
    typeof val === "object" &&
    val !== null &&
    "_kind" in val &&
    val._kind === "EffuseLazyProp"
  )
}

function isDeferredPropDescriptor(
  val: unknown
): val is DeferredPropDescriptor<unknown, unknown, unknown> {
  return (
    typeof val === "object" &&
    val !== null &&
    "_kind" in val &&
    val._kind === "EffuseDeferredProp"
  )
}

/**
 * Serializes a JSON page envelope safely for embedding inside `<script type="application/json">`.
 * Escapes `<`, `>`, `&`, `\u2028`, and `\u2029` so `</script>` or `<!--` XSS is impossible!
 */
export function serializeSafePageJson(envelope: unknown): string {
  const raw = JSON.stringify(envelope)
  return raw
    .replace(/&/g, "\\u0026")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}

/**
 * Resolves Vite Plus (`.vite/manifest.json`) entry stylesheets, modulepreload links, and `<script type="module">` tags.
 */
export function resolveViteManifestTags(
  manifest: Readonly<Record<string, ViteManifestChunk>> | undefined,
  entryKey?: string | undefined,
  assetBaseUrl = "/"
): string {
  if (!manifest) return ""
  const cleanBase = assetBaseUrl.endsWith("/") ? assetBaseUrl : `${assetBaseUrl}/`
  const prefixAsset = (file: string): string =>
    file.startsWith("/") || file.startsWith("http://") || file.startsWith("https://")
      ? file
      : `${cleanBase}${file.replace(/^\/+/, "")}`

  let entry: ViteManifestChunk | undefined
  if (entryKey && manifest[entryKey]) {
    entry = manifest[entryKey]
  } else {
    for (const chunk of Object.values(manifest)) {
      if (chunk.isEntry) {
        entry = chunk
        break
      }
    }
  }
  if (!entry) return ""

  const cssFiles = new Set<string>()
  const preloadFiles = new Set<string>()
  const visited = new Set<string>()

  const collectImports = (chunk: ViteManifestChunk): void => {
    for (const css of chunk.css ?? []) {
      cssFiles.add(css)
    }
    for (const impKey of chunk.imports ?? []) {
      if (visited.has(impKey)) continue
      visited.add(impKey)
      const sub = manifest[impKey]
      if (sub) {
        preloadFiles.add(sub.file)
        collectImports(sub)
      }
    }
  }
  collectImports(entry)

  const tags: Array<string> = []
  for (const css of cssFiles) {
    tags.push(`  <link rel="stylesheet" href="${escapeHtmlText(prefixAsset(css))}">`)
  }
  for (const pre of preloadFiles) {
    tags.push(`  <link rel="modulepreload" href="${escapeHtmlText(prefixAsset(pre))}">`)
  }
  tags.push(`  <script type="module" src="${escapeHtmlText(prefixAsset(entry.file))}"></script>`)
  return tags.join("\n")
}

export interface SharedPropsDefinition<S extends Schema.Constraint = Schema.Constraint, R = never> {
  readonly _kind: "EffuseSharedProps"
  readonly schema: S
  readonly resolve: (ctx: RequestContext) => Effect.Effect<S["Type"], unknown, R>
}

export function defineSharedProps<S extends Schema.Constraint, R = never>(
  schema: S,
  resolve: (ctx: RequestContext) => Effect.Effect<S["Type"], unknown, R>
): SharedPropsDefinition<S, R> {
  return {
    _kind: "EffuseSharedProps",
    schema,
    resolve
  }
}

export interface EffusePageServerEnvelope {
  readonly component: string
  readonly props: Readonly<Record<string, unknown>>
  readonly url: string
  readonly version: string
  readonly deferredProps?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
}

export interface RenderEffusePageOptions<
  S extends Schema.Constraint = Schema.Constraint,
  Msg = never
> {
  readonly component: string
  readonly theme?: EffuseColorTheme | undefined
  readonly title?: string | ((props: S["Type"]) => string) | undefined
  readonly entry?: string | undefined
  readonly protocol?: EffusePageProtocolOptions | undefined
  readonly propsSchema: S
  readonly render: (h: Html.H<Msg>, props: S["Type"]) => View.Content<Msg>
}

export interface EffusePageDefinition<
  S extends Schema.Constraint = Schema.Constraint,
  Msg = never
> {
  readonly _kind: "EffusePageDefinition"
  readonly component: string
  readonly theme?: EffuseColorTheme | undefined
  readonly title?: string | ((props: S["Type"]) => string) | undefined
  readonly entry?: string | undefined
  readonly protocol?: EffusePageProtocolOptions | undefined
  readonly propsSchema: S
  readonly renderView: (h: Html.H<Msg>, props: S["Type"]) => View.Content<Msg>
  readonly render: (
    ctx: RequestContext,
    rawProps: S["Type"] & Readonly<Record<string, unknown>>
  ) => Effect.Effect<EffuseResponse, PageRenderError, S["DecodingServices"]>
}

function parseCommaHeaderSet(raw: string | undefined): ReadonlySet<string> | null {
  if (!raw || raw.trim().length === 0) return null
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return items.length > 0 ? new Set(items) : null
}

/**
 * Renders an `EffusePage` response (either full HTML5 SSR or JSON protocol visit envelope),
 * honoring `options.protocol` (`scriptId`, `headerPrefix`, `defaultTheme`) so Layer 2
 * `CoalescePage` can pass `{ scriptId: "__COALESCE_PAGE__", headerPrefix: "X-Coalesce", defaultTheme: "psionic" }`.
 */
export function renderEffusePageResponse<S extends Schema.Constraint, Msg = never>(
  ctx: RequestContext,
  options: RenderEffusePageOptions<S, Msg>,
  rawProps: S["Type"] & Readonly<Record<string, unknown>>
): Effect.Effect<EffuseResponse, PageRenderError, S["DecodingServices"]> {
  return Effect.gen(function* () {
    const protocol = options.protocol ?? ctx.pageProtocol
    const scriptId = protocol?.scriptId ?? "__EFFUSE_PAGE__"
    const headerPrefix = protocol?.headerPrefix ?? "X-Effuse"
    const lowerPrefix = headerPrefix.toLowerCase()
    const configuredTheme = options.theme ?? protocol?.defaultTheme ?? ctx.defaultTheme

    if (!isAdmittedColorTheme(configuredTheme)) {
      return yield* new PageRenderError({
        component: options.component,
        code: "forbidden_theme",
        message: `Forbidden or unsupported theme "${String(configuredTheme)}". Allowed themes: psionic, darklit, arcade.`
      })
    }

    const isProtocolVisit =
      ctx.request.header(lowerPrefix)?.toLowerCase() === "true" ||
      (lowerPrefix === "x-effuse" && ctx.request.isEffuseVisit())
    const clientVersion = ctx.request.header(`${lowerPrefix}-version`)
    const method = ctx.request.method.toUpperCase()

    // Asset version mismatch -> 409 Conflict + `${headerPrefix}-Location` forced reload!
    if (
      isProtocolVisit &&
      (method === "GET" || method === "HEAD") &&
      clientVersion !== undefined &&
      clientVersion !== ctx.assetVersion
    ) {
      return new EffuseResponse({
        statusCode: 409,
        headers: {
          [`${headerPrefix}-Location`]: ctx.request.url,
          Vary: headerPrefix
        },
        bodyPayload: ""
      })
    }

    const basePropsInput: Record<string, unknown> = {}
    const lazyEntries: Array<readonly [string, LazyPropDescriptor<unknown, unknown, unknown>]> = []
    const deferredEntries: Array<
      readonly [string, DeferredPropDescriptor<unknown, unknown, unknown>]
    > = []

    for (const [k, v] of Object.entries(rawProps as Readonly<Record<string, unknown>>)) {
      if (isLazyPropDescriptor(v)) {
        lazyEntries.push([k, v])
      } else if (isDeferredPropDescriptor(v)) {
        deferredEntries.push([k, v])
      } else {
        basePropsInput[k] = v
      }
    }

    const decodedBaseRes = yield* Effect.result(
      Schema.decodeEffect(options.propsSchema)(basePropsInput as S["Encoded"])
    )
    if (Result.isFailure(decodedBaseRes)) {
      return yield* new PageRenderError({
        component: options.component,
        code: "invalid_props",
        message: `Page "${options.component}" props failed schema validation.`,
        cause: decodedBaseRes.failure
      })
    }
    const validatedBaseProps = decodedBaseRes.success

    const partialComponent = ctx.request.header(`${lowerPrefix}-partial-component`)
    const isMatchingPartial = partialComponent === options.component
    const onlyKeys = isMatchingPartial
      ? parseCommaHeaderSet(ctx.request.header(`${lowerPrefix}-partial-data`))
      : null
    const exceptKeys = isMatchingPartial
      ? parseCommaHeaderSet(ctx.request.header(`${lowerPrefix}-partial-except`))
      : null

    const shouldIncludeKey = (key: string): boolean => {
      if (exceptKeys !== null && exceptKeys.has(key)) return false
      if (onlyKeys !== null) return onlyKeys.has(key)
      return true
    }

    const assembledProps: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(ctx.sharedProps)) {
      if (shouldIncludeKey(k)) {
        assembledProps[k] = v
      }
    }
    for (const [k, v] of Object.entries(validatedBaseProps as Readonly<Record<string, unknown>>)) {
      if (shouldIncludeKey(k)) {
        assembledProps[k] = v
      }
    }

    // Lazy props evaluate ONLY when explicitly requested in `${headerPrefix}-Partial-Data`
    for (const [k, desc] of lazyEntries) {
      if (onlyKeys !== null && onlyKeys.has(k) && !(exceptKeys?.has(k) ?? false)) {
        assembledProps[k] = yield* desc.evaluate() as Effect.Effect<unknown, PageRenderError>
      }
    }

    // Deferred props: advertised on initial load; evaluated when requested via partial reload!
    const deferredGroups: Record<string, Array<string>> = {}
    for (const [k, desc] of deferredEntries) {
      if (isMatchingPartial && onlyKeys !== null) {
        if (onlyKeys.has(k) && !(exceptKeys?.has(k) ?? false)) {
          assembledProps[k] = yield* desc.evaluate() as Effect.Effect<unknown, PageRenderError>
        }
      } else {
        const grp = deferredGroups[desc.group] ?? []
        grp.push(k)
        deferredGroups[desc.group] = grp
      }
    }

    const urlObj = new URL(ctx.request.url, "http://localhost")
    const relativeUrl = `${urlObj.pathname}${urlObj.search}`
    const hasDeferred = Object.keys(deferredGroups).length > 0
    const envelope: EffusePageServerEnvelope = {
      component: options.component,
      props: assembledProps,
      url: relativeUrl,
      version: ctx.assetVersion,
      ...(hasDeferred ? { deferredProps: deferredGroups } : {})
    }

    if (isProtocolVisit) {
      return EffuseResponse.json(envelope, {
        status: 200,
        headers: {
          [headerPrefix]: "true",
          Vary: headerPrefix
        }
      })
    }

    // Initial Full-Document HTML5 SSR via `effect/ui/html` (`0` React bytes!)
    const safeComponentId = options.component.replace(/[^A-Za-z0-9_-]/g, "_") || "EffuseRoot"
    const RootComponent = Html.component({
      name: safeComponentId,
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) =>
        options.render(
          h as unknown as Html.H<Msg>,
          validatedBaseProps
        ) as unknown as View.Content<never>
    })

    const ssrRendered = yield* HtmlServer.renderToHtml(RootComponent, {})
    const i18nOpt = yield* Effect.serviceOption(Localization)
    const htmlLang = Option.isSome(i18nOpt) ? i18nOpt.value.locale : "en"
    const htmlDir = Option.isSome(i18nOpt) ? i18nOpt.value.direction : undefined
    const pageTitle =
      typeof options.title === "function"
        ? options.title(validatedBaseProps)
        : (options.title ?? options.component)
    const viteTags = resolveViteManifestTags(ctx.viteManifest, options.entry)
    const safeJsonPayload = serializeSafePageJson(envelope)
    const dataAttrSlug =
      headerPrefix
        .replace(/^x-/i, "")
        .replace(/[^A-Za-z0-9_-]/g, "")
        .toLowerCase() || "effuse"

    const dirAttr = htmlDir !== undefined ? ` dir="${escapeHtmlText(htmlDir)}"` : ""
    const fullHtml = [
      "<!doctype html>",
      `<html lang="${escapeHtmlText(htmlLang)}"${dirAttr} data-theme="dark" data-color-theme="${configuredTheme}">`,
      "<head>",
      '  <meta charset="utf-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1">',
      `  <title>${escapeHtmlText(pageTitle)}</title>`,
      "  <style>",
      '    :root { --oa-bg: #000000; --oa-fg: #f5f5f7; --oa-font-sans: "Psionic Sans"; --oa-font-mono: "Psionic Mono"; }',
      "    body { margin: 0; background: var(--oa-bg); color: var(--oa-fg); font-family: var(--oa-font-sans); }",
      "  </style>",
      viteTags,
      "</head>",
      "<body>",
      `  <div id="app" data-${dataAttrSlug}-component="${escapeHtmlText(options.component)}">${ssrRendered.html}</div>`,
      `  <script id="${escapeHtmlText(scriptId)}" type="application/json">${safeJsonPayload}</script>`,
      "</body>",
      "</html>"
    ]
      .filter((line) => line.length > 0)
      .join("\n")

    return EffuseResponse.html(fullHtml, {
      status: 200,
      headers: {
        Vary: headerPrefix
      }
    })
  })
}

export const EffusePage = {
  lazy: <A, E = never, R = never>(
    evaluate: () => Effect.Effect<A, E, R>
  ): LazyPropDescriptor<A, E, R> => ({
    _kind: "EffuseLazyProp",
    evaluate
  }),

  defer: <A, E = never, R = never>(
    evaluate: () => Effect.Effect<A, E, R>,
    group = "default"
  ): DeferredPropDescriptor<A, E, R> => ({
    _kind: "EffuseDeferredProp",
    group,
    evaluate
  }),

  extra: <const Extra extends Readonly<Record<string, unknown>>>(extra: Extra): Extra => extra,

  share: defineSharedProps,
  shared: defineSharedProps,

  define: <S extends Schema.Constraint, Msg = never>(
    options: RenderEffusePageOptions<S, Msg>
  ): EffusePageDefinition<S, Msg> => {
    const renderBound = Effect.fn(`EffusePage.render(${options.component})`)(function* (
      ctx: RequestContext,
      rawProps: S["Type"] & Readonly<Record<string, unknown>>
    ) {
      return yield* renderEffusePageResponse(ctx, options, rawProps)
    })

    return {
      _kind: "EffusePageDefinition",
      component: options.component,
      theme: options.theme,
      title: options.title,
      entry: options.entry,
      protocol: options.protocol,
      propsSchema: options.propsSchema,
      renderView: options.render,
      render: renderBound
    }
  }
} as const
