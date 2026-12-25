/**
 * Compile-Time Checked Localization (`I18n`), Plural Rules, RTL Directionality,
 * and Strictly USD-Denominated Credit Formatting (`#15085`, `docs/localization.md`).
 */
import { Context, Layer } from "effect"

export type TextDirection = "ltr" | "rtl"

const RTL_PRIMARY_SUBTAGS: ReadonlySet<string> = new Set([
  "ar",
  "dv",
  "fa",
  "he",
  "iw",
  "ku",
  "ps",
  "sd",
  "ug",
  "ur",
  "yi"
])

export function resolveLocaleDirection(locale: string): TextDirection {
  const primary = locale.trim().toLowerCase().split(/[-_]/)[0] ?? "en"
  return RTL_PRIMARY_SUBTAGS.has(primary) ? "rtl" : "ltr"
}

export function formatUsdCents(cents: number): string {
  const safeCents = Number.isFinite(cents) ? Math.round(cents) : 0
  const negative = safeCents < 0
  const abs = Math.abs(safeCents)
  const dollars = Math.floor(abs / 100)
  const rem = String(abs % 100).padStart(2, "0")
  const withCommas = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `${negative ? "-" : ""}$${withCommas}.${rem}`
}

export interface PluralForms<Params extends Readonly<Record<string, unknown>> = { readonly count: number }> {
  readonly _kind: "CoalescePluralForms"
  readonly zero?: string | ((params: Params & { readonly count: number }) => string) | undefined
  readonly one?: string | ((params: Params & { readonly count: number }) => string) | undefined
  readonly two?: string | ((params: Params & { readonly count: number }) => string) | undefined
  readonly few?: string | ((params: Params & { readonly count: number }) => string) | undefined
  readonly many?: string | ((params: Params & { readonly count: number }) => string) | undefined
  readonly other: string | ((params: Params & { readonly count: number }) => string)
}

export type CatalogEntryValue =
  | string
  | ((params: never) => string)
  | PluralForms<Readonly<Record<string, unknown>>>

export interface MessageCatalog<
  Entries extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>
> {
  readonly locale: string
  readonly entries: Entries
}

export type TranslationEntriesFor<Source extends Readonly<Record<string, unknown>>> = {
  readonly [K in keyof Source]?: Source[K] extends PluralForms<infer P>
    ? PluralForms<P>
    : Source[K] extends (params: infer P) => string
      ? (params: P) => string
      : string
}

export const Catalog = {
  plural: <Params extends Readonly<Record<string, unknown>> = { readonly count: number }>(
    forms: Omit<PluralForms<Params>, "_kind">
  ): PluralForms<Params> => ({
    _kind: "CoalescePluralForms",
    ...forms
  }),

  defineSource: <const Entries extends Readonly<Record<string, unknown>>>(
    locale: string,
    entries: Entries
  ): MessageCatalog<Entries> => ({
    locale: locale.trim() || "en",
    entries
  }),

  defineTranslation: <
    Source extends Readonly<Record<string, unknown>>,
    const Overrides extends TranslationEntriesFor<Source>
  >(
    locale: string,
    _source: MessageCatalog<Source>,
    entries: Overrides
  ): MessageCatalog<Source> => ({
    locale: locale.trim() || "en",
    entries: entries as unknown as Source
  })
} as const

export interface LocalizationConfig {
  readonly defaultLocale: string
  readonly fallbackLocale?: string | undefined
  readonly supportedLocales?: ReadonlyArray<string> | undefined
  readonly catalogs: ReadonlyArray<MessageCatalog<Readonly<Record<string, unknown>>>>
}

export function negotiateLocale(options: {
  readonly routeLocale?: string | undefined
  readonly cookieLocale?: string | undefined
  readonly userLocale?: string | undefined
  readonly acceptLanguage?: string | undefined
  readonly supportedLocales: ReadonlyArray<string>
  readonly defaultLocale: string
}): string {
  const supportedLower = new Map<string, string>()
  for (const loc of options.supportedLocales) {
    const clean = loc.trim()
    if (clean.length > 0) {
      supportedLower.set(clean.toLowerCase(), clean)
      const primary = clean.toLowerCase().split(/[-_]/)[0]
      if (primary && !supportedLower.has(primary)) {
        supportedLower.set(primary, clean)
      }
    }
  }

  const matchCandidate = (raw: string | undefined): string | undefined => {
    if (!raw) return undefined
    const clean = raw.trim().toLowerCase()
    if (clean.length === 0) return undefined
    const exact = supportedLower.get(clean)
    if (exact !== undefined) return exact
    const primary = clean.split(/[-_]/)[0]
    return primary ? supportedLower.get(primary) : undefined
  }

  const fromRoute = matchCandidate(options.routeLocale)
  if (fromRoute !== undefined) return fromRoute

  const fromUser = matchCandidate(options.userLocale)
  if (fromUser !== undefined) return fromUser

  const fromCookie = matchCandidate(options.cookieLocale)
  if (fromCookie !== undefined) return fromCookie

  if (options.acceptLanguage && options.acceptLanguage.trim().length > 0) {
    const weighted: Array<{ readonly tag: string; readonly q: number; readonly order: number }> = []
    const parts = options.acceptLanguage.split(",")
    for (let i = 0; i < parts.length; i++) {
      const part = (parts[i] ?? "").trim()
      if (part.length === 0) continue
      const [tagRaw, ...params] = part.split(";")
      const tag = (tagRaw ?? "").trim()
      if (tag.length === 0 || tag === "*") continue
      let q = 1
      for (const p of params) {
        const trimmed = p.trim()
        if (trimmed.startsWith("q=")) {
          const parsed = Number(trimmed.slice(2))
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
            q = parsed
          }
        }
      }
      if (q > 0) {
        weighted.push({ tag, q, order: i })
      }
    }
    weighted.sort((a, b) => (b.q !== a.q ? b.q - a.q : a.order - b.order))
    for (const item of weighted) {
      const matched = matchCandidate(item.tag)
      if (matched !== undefined) return matched
    }
  }

  return options.defaultLocale
}

function isPluralForms(value: unknown): value is PluralForms<Readonly<Record<string, unknown>>> {
  return (
    typeof value === "object" &&
    value !== null &&
    "_kind" in value &&
    value._kind === "CoalescePluralForms"
  )
}

export type CatalogStringKeys<Entries> = {
  [K in keyof Entries]: Entries[K] extends string ? K : never
}[keyof Entries] &
  string

export type CatalogFnKeys<Entries> = {
  [K in keyof Entries]: Entries[K] extends (params: infer _P) => string ? K : never
}[keyof Entries] &
  string

export type CatalogPluralKeys<Entries> = {
  [K in keyof Entries]: Entries[K] extends PluralForms<infer _P> ? K : never
}[keyof Entries] &
  string

export interface LocalizationApi {
  readonly locale: string
  readonly direction: TextDirection
  readonly supportedLocales: ReadonlyArray<string>
  readonly formatUsdCents: (cents: number) => string
  readonly t: {
    <Entries extends Readonly<Record<string, unknown>>, K extends CatalogStringKeys<Entries>>(
      catalog: MessageCatalog<Entries>,
      key: K
    ): string
    <
      Entries extends Readonly<Record<string, unknown>>,
      K extends CatalogFnKeys<Entries>
    >(
      catalog: MessageCatalog<Entries>,
      key: K,
      params: Entries[K] extends (p: infer P) => string ? P : never
    ): string
  }
  readonly tPlural: <
    Entries extends Readonly<Record<string, unknown>>,
    K extends CatalogPluralKeys<Entries>
  >(
    catalog: MessageCatalog<Entries>,
    key: K,
    count: number,
    extraParams?: Readonly<Record<string, unknown>> | undefined
  ) => string
  readonly forLocale: (locale: string) => LocalizationApi
}

function buildLocalizationApi(config: LocalizationConfig, activeLocale: string): LocalizationApi {
  const catalogByLocale = new Map<string, Readonly<Record<string, unknown>>>()
  const supportedSet = new Set<string>()
  for (const cat of config.catalogs) {
    catalogByLocale.set(cat.locale.toLowerCase(), cat.entries)
    supportedSet.add(cat.locale)
  }
  if (config.supportedLocales) {
    for (const loc of config.supportedLocales) {
      supportedSet.add(loc)
    }
  }
  supportedSet.add(config.defaultLocale)
  const supportedLocales = [...supportedSet]
  const fallbackLocale = (config.fallbackLocale ?? config.defaultLocale).toLowerCase()
  const normalizedActive = activeLocale.trim() || config.defaultLocale
  const pluralRules = new Intl.PluralRules(normalizedActive)

  const lookupEntry = (
    sourceCatalog: MessageCatalog<Readonly<Record<string, unknown>>>,
    key: string
  ): unknown => {
    const activeEntries = catalogByLocale.get(normalizedActive.toLowerCase())
    if (activeEntries && Object.hasOwn(activeEntries, key) && activeEntries[key] !== undefined) {
      return activeEntries[key]
    }
    const primary = normalizedActive.toLowerCase().split(/[-_]/)[0]
    if (primary) {
      const primaryEntries = catalogByLocale.get(primary)
      if (primaryEntries && Object.hasOwn(primaryEntries, key) && primaryEntries[key] !== undefined) {
        return primaryEntries[key]
      }
    }
    const fbEntries = catalogByLocale.get(fallbackLocale)
    if (fbEntries && Object.hasOwn(fbEntries, key) && fbEntries[key] !== undefined) {
      return fbEntries[key]
    }
    return sourceCatalog.entries[key]
  }

  const tImpl = (
    catalog: MessageCatalog<Readonly<Record<string, unknown>>>,
    key: string,
    params?: unknown
  ): string => {
    const entry = lookupEntry(catalog, key)
    if (typeof entry === "string") return entry
    if (typeof entry === "function") {
      return String((entry as (p: unknown) => string)(params))
    }
    return key
  }

  const tPluralImpl = (
    catalog: MessageCatalog<Readonly<Record<string, unknown>>>,
    key: string,
    count: number,
    extraParams?: Readonly<Record<string, unknown>>
  ): string => {
    const entry = lookupEntry(catalog, key)
    if (!isPluralForms(entry)) {
      return typeof entry === "string" ? entry : key
    }
    const mergedParams = { ...(extraParams ?? {}), count }
    let chosen: string | ((p: Readonly<Record<string, unknown>> & { readonly count: number }) => string) | undefined
    if (count === 0 && entry.zero !== undefined) {
      chosen = entry.zero
    } else {
      const category = pluralRules.select(count)
      if (category === "zero" && entry.zero !== undefined) chosen = entry.zero
      else if (category === "one" && entry.one !== undefined) chosen = entry.one
      else if (category === "two" && entry.two !== undefined) chosen = entry.two
      else if (category === "few" && entry.few !== undefined) chosen = entry.few
      else if (category === "many" && entry.many !== undefined) chosen = entry.many
      else chosen = entry.other
    }
    return typeof chosen === "function" ? chosen(mergedParams) : chosen
  }

  return {
    locale: normalizedActive,
    direction: resolveLocaleDirection(normalizedActive),
    supportedLocales,
    formatUsdCents,
    t: tImpl as LocalizationApi["t"],
    tPlural: tPluralImpl,
    forLocale: (nextLocale: string) => buildLocalizationApi(config, nextLocale)
  }
}

export class Localization extends Context.Service<Localization, LocalizationApi>()(
  "@openagentsinc/coalesce/server/Localization"
) {
  static readonly config = (cfg: LocalizationConfig): LocalizationConfig => cfg

  static readonly layer = (
    cfg?: LocalizationConfig | undefined,
    initialLocale?: string | undefined
  ): Layer.Layer<Localization> => {
    const resolvedConfig: LocalizationConfig = cfg ?? {
      defaultLocale: "en",
      fallbackLocale: "en",
      catalogs: []
    }
    return Layer.succeed(
      Localization,
      Localization.of(buildLocalizationApi(resolvedConfig, initialLocale ?? resolvedConfig.defaultLocale))
    )
  }
}
