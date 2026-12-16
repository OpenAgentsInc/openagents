import { Effect } from "effect"
import { control, defineStories } from "./library/story.ts"
import {
  SimpleDec14LaunchMockup,
  simpleDec14Languages,
  simpleDec14Models,
  simpleDec14Paths,
  simpleDec14Stages,
  simpleDec14TopUpPresets
} from "./SimpleDec14LaunchMockup.ts"

/**
 * Phase 1 `/library` mockups for SIMPLEDEC14LAUNCH:
 * one single unauthed view and one single authed view covering OAuth instant
 * $5.00 credit, email magic-code + third-party link gate, Stripe Add funds,
 * API keys with one-time reveal, cloud-only models, and quickstart snippets.
 */
export default defineStories({
  group: "Screens",
  title: "SimpleDec14Launch",
  covers: ["SimpleDec14LaunchMockup"],
  status: "draft",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline-subtle",
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-warn",
    "--oa-sem-info",
    "--oa-sem-alert"
  ],
  args: {
    stage: control.select(simpleDec14Stages, "login"),
    path: control.select(simpleDec14Paths, "oauth"),
    alreadyClaimed: control.boolean(false),
    language: control.select(simpleDec14Languages, "curl"),
    selectedModel: control.select(simpleDec14Models, "openagents/pq4a-confidential"),
    modelsAdvancedOpen: control.boolean(false),
    addFundsOpen: control.boolean(false),
    selectedTopUpUsd: control.select(simpleDec14TopUpPresets, 25),
    customTopUpDraft: control.text(""),
    emailDraft: control.text(""),
    codeDraft: control.text("482910"),
    creatingKey: control.boolean(false),
    newKeyName: control.text("Production"),
    revokedProd: control.boolean(false),
    revokedStaging: control.boolean(false),
    showFlowBar: control.boolean(false)
  },
  render: (h, args, ctx) =>
    SimpleDec14LaunchMockup(h, {
      stage: args.stage,
      path: args.path,
      alreadyClaimed: args.alreadyClaimed,
      language: args.language,
      selectedModel: args.selectedModel,
      modelsAdvancedOpen: args.modelsAdvancedOpen,
      addFundsOpen: args.addFundsOpen,
      selectedTopUpUsd: args.selectedTopUpUsd,
      customTopUpDraft: args.customTopUpDraft,
      emailDraft: args.emailDraft,
      codeDraft: args.codeDraft,
      creatingKey: args.creatingKey,
      newKeyName: args.newKeyName,
      revokedProd: args.revokedProd,
      revokedStaging: args.revokedStaging,
      showFlowBar: args.showFlowBar,
      keyPrefix: ctx.key,
      onSelectStage: (stage) => ctx.set("stage", stage),
      onSelectPath: (path) => ctx.set("path", path),
      onToggleAlreadyClaimed: (claimed) => ctx.set("alreadyClaimed", claimed),
      onSelectLanguage: (lang) => ctx.set("language", lang),
      onSelectModel: (model) => ctx.set("selectedModel", model),
      onToggleModelsAdvanced: (open) => ctx.set("modelsAdvancedOpen", open),
      onToggleAddFunds: (open) => ctx.set("addFundsOpen", open),
      onSelectTopUpUsd: (amount) => ctx.set("selectedTopUpUsd", amount),
      onChangeCustomTopUp: (value) => ctx.set("customTopUpDraft", value),
      onSubmitTopUp: (amount) => ctx.action("StripeCheckout", `$${amount}`),
      onChangeEmail: (value) => ctx.set("emailDraft", value),
      onChangeCode: (value) => ctx.set("codeDraft", value),
      onToggleCreateKey: (open) => ctx.set("creatingKey", open),
      onChangeNewKeyName: (value) => ctx.set("newKeyName", value),
      onSubmitCreateKey: ctx.set("stage", "key-created"),
      onDismissMintedKey: ctx.set("stage", "console-active"),
      onRevokeProd: ctx.set("revokedProd", true),
      onRevokeStaging: ctx.set("revokedStaging", true),
      onLogout: ctx.set("stage", "login")
    }),
  stories: {
    InteractiveFlow: {
      args: { stage: "login", path: "oauth", showFlowBar: true },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("s14-flow-bar")).toExist()
          yield* play.click(Locator.testId("s14-login-google"))
          yield* play.expect(Locator.testId("s14-balance-amount")).toHaveText("$5.00")
          yield* play.click(Locator.testId("s14-create-key-btn"))
          yield* play.click(Locator.testId("s14-submit-key-btn"))
          yield* play.expect(Locator.testId("s14-minted-key-value")).toExist()
        })
    },
    Login: {
      args: { stage: "login", showFlowBar: false },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("s14-login-google")).toExist()
          yield* play.expect(Locator.testId("s14-login-apple")).toExist()
          yield* play.expect(Locator.testId("s14-base-url")).toExist()
        })
    },
    LinkThirdPartyGate: {
      args: { stage: "link-gate", path: "email", alreadyClaimed: false, showFlowBar: false },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("s14-link-gate")).toExist()
          yield* play.expect(Locator.testId("s14-link-github")).toExist()
          yield* play.click(Locator.testId("s14-toggle-already-claimed"))
          yield* play.expect(Locator.testId("s14-already-claimed-notice")).toExist()
        })
    },
    ConsoleEmpty: {
      args: { stage: "console-empty", showFlowBar: false },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("s14-balance-amount")).toHaveText("$5.00")
          yield* play.expect(Locator.testId("s14-keys-empty")).toExist()
          yield* play.expect(Locator.testId("s14-models-list")).toExist()
        })
    },
    KeyCreated: {
      args: { stage: "key-created", showFlowBar: false },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("s14-minted-key-card")).toExist()
          yield* play.expect(Locator.testId("s14-copy-minted-btn")).toExist()
        })
    },
    ConsoleActive: {
      args: { stage: "console-active", showFlowBar: false },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("s14-balance-amount")).toHaveText("$4.82")
          yield* play.expect(Locator.testId("s14-key-row-prod")).toExist()
          yield* play.expect(Locator.testId("s14-key-row-staging")).toExist()
        })
    }
  },
  budget: { words: 45 }
})
