import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  apiKeyIds,
  apiModelIds,
  ApiPlatformScreen,
  apiPlatformTabs,
  creditPresets,
  keyScopes
} from "./screens/apiPlatform.ts"

/**
 * AI API Platform mockup: selling inference models with token pricing,
 * purchasing USD credits with auto-reload, and registering or revoking API keys.
 */
export default defineStories({
  group: "Screens",
  title: "ApiPlatform",
  status: "draft",
  layout: "fill",
  args: {
    tab: control.select(apiPlatformTabs, "inference"),
    selectedModel: control.select(apiModelIds, "psionic-qwen4"),
    selectedKey: control.select(apiKeyIds, "prod-inference"),
    creditAmount: control.select(creditPresets, "25"),
    autoReload: control.boolean(true),
    creatingKey: control.boolean(false),
    newKeyName: control.text("Worker fleet"),
    newKeyScope: control.select(keyScopes, "inference"),
    newKeyCap: control.text("$100.00"),
    mintedKey: control.boolean(false),
    revokedSelected: control.boolean(false)
  },
  render: (h, args, ctx) =>
    ApiPlatformScreen(h, ctx, {
      tab: args.tab,
      selectedModel: args.selectedModel,
      selectedKey: args.selectedKey,
      creditAmount: args.creditAmount,
      autoReload: args.autoReload,
      creatingKey: args.creatingKey,
      newKeyName: args.newKeyName,
      newKeyScope: args.newKeyScope,
      newKeyCap: args.newKeyCap,
      mintedKey: args.mintedKey,
      revokedSelected: args.revokedSelected,
      onTab: (tab) => ctx.set("tab", tab),
      onSelectModel: (id) => ctx.set("selectedModel", id),
      onSelectKey: (id) => ctx.set("selectedKey", id),
      onCreditAmount: (amount) => ctx.set("creditAmount", amount),
      onAutoReload: (enabled) => ctx.set("autoReload", enabled),
      onStartCreateKey: () =>
        args.tab === "keys" ? ctx.set("creatingKey", true) : ctx.set("tab", "keys"),
      onCancelCreateKey: () => ctx.set("creatingKey", false),
      onNewKeyName: (value) => ctx.set("newKeyName", value),
      onNewKeyScope: (scope) => ctx.set("newKeyScope", scope),
      onNewKeyCap: (value) => ctx.set("newKeyCap", value),
      onMintKey: () => ctx.set("mintedKey", true),
      onRevokeKey: () => ctx.set("revokedSelected", true)
    }),
  stories: {
    Inference: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("api-model-psionic-qwen4")).toHaveAttribute("data-selected", "true")
          yield* play.expect(Locator.testId("api-curl-snippet")).toExist()
        })
    },
    Credits: {
      args: { tab: "credits", creditAmount: "100" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("api-credit-balance")).toExist()
          yield* play.click(Locator.testId("api-buy-credits"))
          yield* play.expect(Locator.testId("library-story")).toHaveAttribute(
            "data-last-action",
            "Purchased $100"
          )
        })
    },
    ApiKeys: {
      args: { tab: "keys", selectedKey: "prod-inference" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("api-keys-list")).toExist()
          yield* play.click(Locator.testId("api-revoke-key"))
          yield* play.expect(Locator.testId("api-key-revoked-alert")).toExist()
        })
    },
    CreateKey: {
      args: { tab: "keys", creatingKey: true, mintedKey: true },
      play: ({ play, Locator }) => play.expect(Locator.testId("api-minted-secret")).toExist()
    },
    RevokeKey: {
      args: { tab: "keys", selectedKey: "prod-inference", revokedSelected: true },
      play: ({ play, Locator }) => play.expect(Locator.testId("api-key-revoked-alert")).toExist()
    }
  }
})
