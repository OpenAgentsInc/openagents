/**
 * Issue `#15127` (`M6`) — React-Free Coalesce `HostedOnboardingSheet` (`#15083`).
 *
 * Client-safe surface (`0` `node:*` imports, `0` `@openagentsinc/coalesce/server` bytes)
 * paired with `CoalescePage.define` (`__COALESCE_PAGE__` + `X-Coalesce`, `defaultTheme: "psionic"`).
 * Strictly USD credits only (`$5.00`), `"Log in"` (never `"Sign in"`), `0` hex literals,
 * `0` raw HTML controls, and explicit `loading: boolean` on every submit/async `Button`.
 */
import {
  COALESCE_HEADER,
  COALESCE_PAGE_SCRIPT_ID,
  buildCoalesceVisitHeaders,
  fetchCoalescePageVisit,
  readEmbeddedCoalescePage
} from "@openagentsinc/coalesce"
import {
  Advanced,
  Button,
  CodeBlock,
  InlinePair,
  Input,
  InspectorCard,
  RingGlyph,
  Row,
  RowList,
  ThemeSwitcher,
  UiColorThemeId,
  WordSwitcher,
  applyColorTheme
} from "@openagentsinc/ui"
import { AppleMark, GoogleMark } from "@openagentsinc/ui/icons"
import { Option, Schema } from "effect"
import { Html } from "effect/ui/html"

export {
  COALESCE_HEADER,
  COALESCE_PAGE_SCRIPT_ID,
  buildCoalesceVisitHeaders,
  fetchCoalescePageVisit,
  readEmbeddedCoalescePage
}

export const HostedOnboardingPathSchema = Schema.Literals(["cloud", "machine"])
export type HostedOnboardingPath = typeof HostedOnboardingPathSchema.Type

export const HostedOnboardingPropsSchema = Schema.Struct({
  activeTheme: UiColorThemeId,
  selectedPath: HostedOnboardingPathSchema,
  emailDraft: Schema.String,
  pairCodeDraft: Schema.String,
  submittingGoogle: Schema.Boolean,
  submittingApple: Schema.Boolean,
  submittingEmail: Schema.Boolean,
  submittingPair: Schema.Boolean,
  starterCreditLabel: Schema.String,
  pairCommand: Schema.String,
  verificationUri: Schema.String,
  pairedHostName: Schema.NullOr(Schema.String),
  savedUsdLabel: Schema.NullOr(Schema.String),
  cloudMirrorEnabled: Schema.Boolean,
  byokVaultConfigured: Schema.Boolean,
  advancedOpen: Schema.Boolean,
  errorMessage: Schema.NullOr(Schema.String)
})
export type HostedOnboardingProps = typeof HostedOnboardingPropsSchema.Type

export const DEFAULT_HOSTED_ONBOARDING_PROPS: HostedOnboardingProps = {
  activeTheme: "psionic",
  selectedPath: "cloud",
  emailDraft: "",
  pairCodeDraft: "",
  submittingGoogle: false,
  submittingApple: false,
  submittingEmail: false,
  submittingPair: false,
  starterCreditLabel: "$5.00 free credits",
  pairCommand: "psionic-code pair",
  verificationUri: "/activate",
  pairedHostName: null,
  savedUsdLabel: null,
  cloudMirrorEnabled: false,
  byokVaultConfigured: false,
  advancedOpen: false,
  errorMessage: null
}

export type HostedOnboardingMsg =
  | { readonly _tag: "ThemeChanged"; readonly theme: UiColorThemeId }
  | { readonly _tag: "PathSelected"; readonly path: HostedOnboardingPath }
  | { readonly _tag: "EmailChanged"; readonly value: string }
  | { readonly _tag: "PairCodeChanged"; readonly value: string }
  | { readonly _tag: "ClickedGoogle" }
  | { readonly _tag: "ClickedApple" }
  | { readonly _tag: "SubmittedEmail" }
  | { readonly _tag: "SubmittedPairCode" }
  | { readonly _tag: "ToggledCloudMirror"; readonly enabled: boolean }
  | { readonly _tag: "ToggledAdvanced"; readonly open: boolean }
  | { readonly _tag: "SkippedOnboarding" }

export const HostedOnboardingMsgSchema = Schema.Union([
  Schema.TaggedStruct("ThemeChanged", { theme: UiColorThemeId }),
  Schema.TaggedStruct("PathSelected", { path: HostedOnboardingPathSchema }),
  Schema.TaggedStruct("EmailChanged", { value: Schema.String }),
  Schema.TaggedStruct("PairCodeChanged", { value: Schema.String }),
  Schema.TaggedStruct("ClickedGoogle", {}),
  Schema.TaggedStruct("ClickedApple", {}),
  Schema.TaggedStruct("SubmittedEmail", {}),
  Schema.TaggedStruct("SubmittedPairCode", {}),
  Schema.TaggedStruct("ToggledCloudMirror", { enabled: Schema.Boolean }),
  Schema.TaggedStruct("ToggledAdvanced", { open: Schema.Boolean }),
  Schema.TaggedStruct("SkippedOnboarding", {})
])

export interface HostedOnboardingActionBindings<Msg> {
  readonly onThemeChange: (theme: UiColorThemeId) => Msg
  readonly onSelectPath: (path: HostedOnboardingPath) => Msg
  readonly onEmailInput: (value: string) => Msg
  readonly onPairCodeInput: (value: string) => Msg
  readonly onClickGoogle: Msg
  readonly onClickApple: Msg
  readonly onSubmitEmail: Msg
  readonly onSubmitPairCode: Msg
  readonly onToggleCloudMirror?: ((enabled: boolean) => Msg) | undefined
  readonly onToggleAdvanced: (open: boolean) => Msg
  readonly onSkip?: Msg | undefined
  readonly authGateTestIds?: boolean | undefined
}

export const renderHostedOnboardingSheet = <Msg>(
  h: Html.H<Msg>,
  props: HostedOnboardingProps,
  actions: HostedOnboardingActionBindings<Msg>
) => {
  const anyBusy =
    props.submittingGoogle ||
    props.submittingApple ||
    props.submittingEmail ||
    props.submittingPair

  return h.section
    .class(
      "oa-page oa-hosted-onboarding-page oa-hosted-onboarding-sheet mx-auto flex w-full max-w-[540px] flex-col gap-5 px-6 py-8"
    )
    .attrs({
      "data-color-theme": props.activeTheme,
      "data-testid": "coalesce-hosted-onboarding"
    })
    .children(
      h.header.class("oa-hosted-onboarding-header flex items-center justify-between gap-4").children(
        h.div.class("oa-hosted-onboarding-brand flex items-center gap-3").children(
          RingGlyph(h, { state: "mark", size: 14, label: "OpenAgents" }),
          h.h1
            .class(
              "oa-hosted-onboarding-title text-[20px] leading-[26px] font-medium text-[var(--oa-ink-primary)]"
            )
            .attrs({ "data-testid": "hosted-onboarding-title" })
            .children("Get started")
        ),
        h.div.class("oa-hosted-onboarding-meta flex items-center gap-3").children(
          props.savedUsdLabel
            ? InlinePair(h, {
                primary: props.savedUsdLabel,
                muted: "Local GPU",
                separator: " · ",
                testId: "hosted-onboarding-saved-pill"
              })
            : InlinePair(h, {
                primary: "Starter",
                muted: "$5.00",
                separator: " · "
              }),
          ThemeSwitcher(h, {
            key: "hosted-onboarding-theme",
            value: props.activeTheme,
            size: "sm",
            syncDocument: true,
            persist: true,
            label: "Color theme",
            testId: "hosted-onboarding-theme-switcher",
            onChange: actions.onThemeChange
          })
        )
      ),
      WordSwitcher(h, {
        key: "hosted-onboarding-path",
        label: "Setup mode",
        value: props.selectedPath,
        words: [
          { value: "cloud", word: "Cloud" },
          { value: "machine", word: "Machine" }
        ],
        testId: "hosted-onboarding-switcher",
        onSelect: actions.onSelectPath
      }),
      props.errorMessage
        ? h.div
            .class(
              "oa-hosted-onboarding-alert flex items-center gap-2 text-[13px] text-[var(--oa-ink-primary)]"
            )
            .attrs({ role: "alert", "data-testid": "hosted-onboarding-error" })
            .children(
              RingGlyph(h, { state: "semantic", tone: "alert", size: 12, decorative: true }),
              h.span.children(props.errorMessage)
            )
        : null,
      props.selectedPath === "cloud"
        ? h.div
            .key("hosted-onboarding-pane-cloud")
            .class("oa-hosted-onboarding-pane flex flex-col gap-4")
            .attrs({ "data-testid": "hosted-onboarding-cloud-pane" })
            .children(
              InspectorCard(h, {
                name: "OpenAgents Cloud",
                ring: { state: "semantic", tone: "ok" },
                bullets: [
                  props.starterCreditLabel,
                  "Persistent cloud agents",
                  "Frontier models"
                ],
                summary: "Log in with Google, Apple, or email.",
                action: {
                  label: "Log in",
                  onPress: actions.onClickGoogle,
                  testId: "hosted-onboarding-cloud-cta"
                },
                testId: "hosted-onboarding-cloud-card"
              }),
              h.div.class("oa-hosted-onboarding-oauth-grid grid grid-cols-2 gap-2").children(
                Button(h, {
                  variant: "outline",
                  color: "secondary",
                  size: "md",
                  block: true,
                  disabled: anyBusy,
                  loading: props.submittingGoogle,
                  onClick: actions.onClickGoogle,
                  attrs: {
                    "data-testid": actions.authGateTestIds
                      ? "login-oauth-google"
                      : "hosted-onboarding-google-btn"
                  },
                  children: [GoogleMark(h).attrs({ width: "16", height: "16" }), h.span("Google")]
                }),
                Button(h, {
                  variant: "outline",
                  color: "secondary",
                  size: "md",
                  block: true,
                  disabled: anyBusy,
                  loading: props.submittingApple,
                  onClick: actions.onClickApple,
                  attrs: {
                    "data-testid": actions.authGateTestIds
                      ? "login-oauth-apple"
                      : "hosted-onboarding-apple-btn"
                  },
                  children: [AppleMark(h).attrs({ width: "16", height: "16" }), h.span("Apple")]
                })
              ),
              h.form
                .class("oa-hosted-onboarding-form flex items-center gap-2")
                .attrs({
                  method: "post",
                  action: "/api/auth/magic/start",
                  "data-testid": "hosted-onboarding-email-form"
                })
                .on("submit", () => actions.onSubmitEmail, { preventDefault: true })
                .children(
                  Input(h, {
                    type: "email",
                    name: "email",
                    value: props.emailDraft,
                    placeholder: "Email address",
                    ariaLabel: "Email address",
                    disabled: anyBusy,
                    testId: actions.authGateTestIds
                      ? "login-email-input"
                      : "hosted-onboarding-email-input",
                    size: "md",
                    onInput: actions.onEmailInput
                  }),
                  Button(h, {
                    type: actions.authGateTestIds ? "button" : "submit",
                    variant: "solid",
                    color: "primary",
                    size: "md",
                    disabled: anyBusy,
                    loading: props.submittingEmail,
                    onClick: actions.onSubmitEmail,
                    attrs: {
                      "data-testid": actions.authGateTestIds
                        ? "login-submit-email"
                        : "hosted-onboarding-email-submit"
                    },
                    children: actions.authGateTestIds ? "Continue" : "Log in"
                  })
                )
            )
        : h.div
            .key("hosted-onboarding-pane-machine")
            .class("oa-hosted-onboarding-pane flex flex-col gap-4")
            .attrs({ "data-testid": "hosted-onboarding-machine-pane" })
            .children(
              InspectorCard(h, {
                name: "Connect your machine",
                ring: props.pairedHostName
                  ? { state: "semantic", tone: "ok" }
                  : { state: "active" },
                bullets: [
                  "One-line pair command",
                  "Device code or QR",
                  "Remote GPU setup"
                ],
                summary: props.pairedHostName
                  ? `Connected to ${props.pairedHostName}.`
                  : "Run psionic-code pair on your workstation.",
                testId: "hosted-onboarding-machine-card"
              }),
              CodeBlock(h, {
                code: props.pairCommand,
                keyPrefix: "hosted-onboarding-pair",
                showCopyButton: true,
                testId: "hosted-onboarding-pair-cmd"
              }),
              h.form
                .class("oa-hosted-onboarding-form flex items-center gap-2")
                .attrs({
                  method: "post",
                  action: "/api/desktop/pair/approve",
                  "data-testid": "hosted-onboarding-pair-form"
                })
                .on("submit", () => actions.onSubmitPairCode, { preventDefault: true })
                .children(
                  Input(h, {
                    type: "text",
                    name: "code",
                    value: props.pairCodeDraft,
                    placeholder: "Enter pair code",
                    ariaLabel: "Pair code",
                    disabled: anyBusy,
                    testId: "hosted-onboarding-pair-input",
                    size: "md",
                    onInput: actions.onPairCodeInput
                  }),
                  Button(h, {
                    type: actions.authGateTestIds ? "button" : "submit",
                    variant: "solid",
                    color: "primary",
                    size: "md",
                    disabled: anyBusy,
                    loading: props.submittingPair,
                    onClick: actions.onSubmitPairCode,
                    attrs: { "data-testid": "hosted-onboarding-pair-submit" },
                    children: "Pair machine"
                  })
                )
            ),
      Advanced(h, {
        open: props.advancedOpen,
        testId: "hosted-onboarding-advanced",
        onOpenChange: actions.onToggleAdvanced,
        children: RowList(h, {
          label: "Sync and keys",
          dividers: true,
          children: [
            Row(h, {
              key: "cloud-mirror",
              size: "settings",
              ring: props.cloudMirrorEnabled
                ? { state: "semantic", tone: "ok" }
                : { state: "idle" },
              pair: {
                primary: "Cloud mirror",
                muted: props.cloudMirrorEnabled ? "Enabled" : "Off",
                separator: " · "
              },
              ...(actions.onToggleCloudMirror
                ? { onSelect: actions.onToggleCloudMirror(!props.cloudMirrorEnabled) }
                : {}),
              testId: "hosted-onboarding-mirror-row"
            }),
            Row(h, {
              key: "byok-vault",
              size: "settings",
              ring: props.byokVaultConfigured
                ? { state: "semantic", tone: "ok" }
                : { state: "idle" },
              pair: {
                primary: "Browser vault",
                muted: props.byokVaultConfigured ? "Client encrypted" : "Ready",
                separator: " · "
              },
              testId: "hosted-onboarding-vault-row"
            })
          ]
        })
      }),
      actions.onSkip
        ? h.div.class("oa-hosted-onboarding-footer flex justify-end").children(
            Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "sm",
              onClick: actions.onSkip,
              attrs: { "data-testid": "hosted-onboarding-skip-btn" },
              children: "Choose later"
            })
          )
        : null
    )
}

export const renderHostedOnboardingCoalesceView = <Msg extends HostedOnboardingMsg>(
  h: Html.H<Msg>,
  props: HostedOnboardingProps
) =>
  renderHostedOnboardingSheet(h, props, {
    onThemeChange: (theme) => ({ _tag: "ThemeChanged", theme }) as Msg,
    onSelectPath: (path) => ({ _tag: "PathSelected", path }) as Msg,
    onEmailInput: (value) => ({ _tag: "EmailChanged", value }) as Msg,
    onPairCodeInput: (value) => ({ _tag: "PairCodeChanged", value }) as Msg,
    onClickGoogle: ({ _tag: "ClickedGoogle" }) as Msg,
    onClickApple: ({ _tag: "ClickedApple" }) as Msg,
    onSubmitEmail: ({ _tag: "SubmittedEmail" }) as Msg,
    onSubmitPairCode: ({ _tag: "SubmittedPairCode" }) as Msg,
    onToggleCloudMirror: (enabled) => ({ _tag: "ToggledCloudMirror", enabled }) as Msg,
    onToggleAdvanced: (open) => ({ _tag: "ToggledAdvanced", open }) as Msg,
    onSkip: ({ _tag: "SkippedOnboarding" }) as Msg
  })

export const HostedOnboardingSheet = Html.component({
  name: "HostedOnboardingSheet",
  props: Schema.Struct({
    initialTheme: Schema.optional(UiColorThemeId),
    initialPath: Schema.optional(HostedOnboardingPathSchema)
  }),
  model: HostedOnboardingPropsSchema,
  message: HostedOnboardingMsgSchema
}).make({
  init: ({ props }) => {
    const embedded =
      typeof document !== "undefined" ? readEmbeddedCoalescePage(document) : Option.none()
    if (Option.isSome(embedded)) {
      const decoded = Schema.decodeUnknownOption(HostedOnboardingPropsSchema)(
        embedded.value.props
      )
      if (Option.isSome(decoded)) {
        return decoded.value
      }
    }
    return {
      ...DEFAULT_HOSTED_ONBOARDING_PROPS,
      activeTheme: props.initialTheme ?? "psionic",
      selectedPath: props.initialPath ?? "cloud"
    }
  },
  update: {
    ThemeChanged: ($, msg) => {
      applyColorTheme(msg.theme, { persist: true })
      return $.evolve({ activeTheme: msg.theme })
    },
    PathSelected: ($, msg) => $.evolve({ selectedPath: msg.path }),
    EmailChanged: ($, msg) => $.evolve({ emailDraft: msg.value, errorMessage: null }),
    PairCodeChanged: ($, msg) => $.evolve({ pairCodeDraft: msg.value, errorMessage: null }),
    ClickedGoogle: ($) => $.evolve({ submittingGoogle: true, errorMessage: null }),
    ClickedApple: ($) => $.evolve({ submittingApple: true, errorMessage: null }),
    SubmittedEmail: ($) => $.evolve({ submittingEmail: true, errorMessage: null }),
    SubmittedPairCode: ($) => $.evolve({ submittingPair: true, errorMessage: null }),
    ToggledCloudMirror: ($, msg) => $.evolve({ cloudMirrorEnabled: msg.enabled }),
    ToggledAdvanced: ($, msg) => $.evolve({ advancedOpen: msg.open }),
    SkippedOnboarding: ($) => $.evolve({ errorMessage: null })
  },
  view: (h, model) => renderHostedOnboardingCoalesceView(h, model)
})
