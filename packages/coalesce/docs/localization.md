# Localization (`I18n`)

Coalesce's `Localization` service (`localization.ts` in `@openagentsinc/coalesce/server`) provides compile-time checked translation catalogs, plural-category formatting backed by `Inflector` and `Intl.PluralRules`, deterministic USD currency formatting, and RTL/CJK layout integration with `@openagentsinc/ui` and Tier 3 native input airlocks.

## Defining Typed Message Catalogs (`Catalog.define`)

The default locale catalog establishes the exact parameter contract (`{ name: string }`, `{ count: number }`) enforced at compile time across every secondary locale:

```ts
import { Catalog, Localization } from "@openagentsinc/coalesce/server"

export const enCatalog = Catalog.defineSource("en", {
  "auth.log_in": "Log in",
  "auth.log_out": "Log out",
  "billing.balance_summary": ({ formattedUsd }: { readonly formattedUsd: string }) =>
    `Available balance: ${formattedUsd}`,
  "workflows.active_runs": Catalog.plural({
    zero: "No active runs",
    one: ({ count }) => `${count} active run`,
    other: ({ count }) => `${count} active runs`
  })
})

export const jaCatalog = Catalog.defineTranslation("ja", enCatalog, {
  "auth.log_in": "ログイン",
  "auth.log_out": "ログアウト",
  "billing.balance_summary": ({ formattedUsd }) => `利用可能残高: ${formattedUsd}`,
  "workflows.active_runs": Catalog.plural({
    other: ({ count }) => `実行中のワークフロー ${count} 件`
  })
})

export const i18nConfig = Localization.config({
  defaultLocale: "en",
  fallbackLocale: "en",
  catalogs: [enCatalog, jaCatalog]
})
```

Notice that English authentication actions always use `"Log in"` / `"Log out"` and satisfy `@openagentsinc/ui` button word budgets (`<= 3` words).

## Locale Negotiation & Formatting USD Credits

`Localization` resolves the active request locale in deterministic priority order:
1. Explicit route parameter (`/{locale}/docs`) when admitted by `supportedLocales`.
2. Authenticated user preference or encrypted `oa_locale` cookie.
3. RFC 4647 `Accept-Language` header negotiation.
4. `defaultLocale` (`"en"`).

All monetary values in v1.0 Coalesce applications are denominated and formatted strictly in **USD credits** (`formatUsdCents`):

```ts
import { Effect } from "effect"
import { Localization } from "@openagentsinc/coalesce/server"
import { enCatalog } from "./catalogs.js"

export const renderLocalizedBillingBanner = (cents: number, activeRuns: number) =>
  Effect.gen(function* () {
    const i18n = yield* Localization
    const formattedUsd = i18n.formatUsdCents(cents) // "$10.00"

    const balanceLine = i18n.t(enCatalog, "billing.balance_summary", { formattedUsd })
    const runsLine = i18n.tPlural(enCatalog, "workflows.active_runs", activeRuns)

    return {
      locale: i18n.locale,
      dir: i18n.direction, // "ltr" | "rtl"
      loginLabel: i18n.t(enCatalog, "auth.log_in"),
      balanceLine,
      runsLine
    }
  })
```

## RTL Directionality & CJK Input Airlocks

- **SSR `dir` Attribute:** `CoalescePage` stamps `<html lang="..." dir="ltr|rtl" data-color-theme="psionic">` automatically from `i18n.locale` and `i18n.direction`, and `@openagentsinc/ui` primitives use CSS logical properties (`margin-inline-start`, `padding-inline`, `inset-inline-end`) so `Row`, `InlinePair`, and `InspectorCard` mirror cleanly in right-to-left locales (`ar`, `he`).
- **CJK IME Composition Safety:** Both standard DOM inputs and Tier 3 Pure-GPU 3D `InputAirlock` overlays (`PureGpuSceneWebHost` `imeComposingText`) preserve native UTF-16 marked-text composition (`compositionstart` / `compositionupdate` / `compositionend`) without premature form submission on `Enter`.

See [Models & Inflector](./models.md) for English singular/plural table inflection (`english.tsv`) and [Tier 3 Pure-GPU 3D Scenes](../../ui/docs/pure-gpu-3d.md) for `InputAirlock` details.
