import type { Html } from "effect/ui/html"
import { Advanced } from "./Advanced.ts"
import { Alert } from "./Alert.ts"
import { AuthProviderDivider } from "./AuthScreen.ts"
import { Button, ButtonLink, CopyButton } from "./Button.ts"
import { CodeBlock } from "./CodeBlock.ts"
import { Icon } from "./Icon.ts"
import { AppleMark, GoogleMark, OpenAgentsMark } from "./icons/index.ts"
import { Input } from "./Input.ts"
import { RingGlyph } from "./RingGlyph.ts"
import { Row, RowList } from "./Row.ts"
import { WordSwitcher } from "./WordSwitcher.ts"

/**
 * SIMPLEDEC14LAUNCH — Single-Page v1 API Launch Mockup (Phase 1 `/library`).
 *
 * One single unauthed view (Log in + $5 starter credit rule + live cloud
 * endpoints, models, quickstart, docs) and one single authed view (Balance +
 * inline Stripe Add funds + API keys + one-time reveal + same live cloud
 * endpoints, models, quickstart, docs, and Log out). Email-only users see an
 * inline single-step third-party link gate right inside the authed page.
 *
 * Strictly mock data only; zero live route or Convex mutations.
 */

export const simpleDec14Stages = [
  "login",
  "email-code",
  "link-gate",
  "console-empty",
  "key-created",
  "console-active"
] as const
export type SimpleDec14Stage = (typeof simpleDec14Stages)[number]

export const simpleDec14Paths = ["oauth", "email"] as const
export type SimpleDec14Path = (typeof simpleDec14Paths)[number]

export const simpleDec14Languages = ["curl", "typescript", "python"] as const
export type SimpleDec14Language = (typeof simpleDec14Languages)[number]

export const simpleDec14Models = [
  "openagents/pq4a-confidential",
  "openagents/pq4a",
  "openagents/psionic-deepseek-v41-1214-confidential",
  "openagents/psionic-deepseek-v41-1214-maya-confidential",
  "openagents/psionic-deepseek-v41-1214",
  "openagents/psionic-deepseek-v41-1214-uncensored",
  "openagents/inkling-2-mini-64k"
] as const
export type SimpleDec14ModelId = (typeof simpleDec14Models)[number]

export const simpleDec14TopUpPresets = [10, 25, 50, 100] as const
export type SimpleDec14TopUpPreset = (typeof simpleDec14TopUpPresets)[number]

export const SIMPLE_DEC14_BASE_URL = "https://openagents.com/api/v1"
export const SIMPLE_DEC14_MINTED_SECRET = "oa_live_7f9a3c2e8b1d4a6f0e5c9a2b8d4e1f7a3c9e"

interface CloudModelSpec {
  readonly id: SimpleDec14ModelId
  readonly rate?: string | undefined
}

const PRIMARY_CLOUD_MODELS: ReadonlyArray<CloudModelSpec> = [
  { id: "openagents/pq4a-confidential", rate: "$0.027/$0.162" },
  { id: "openagents/psionic-deepseek-v41-1214-confidential", rate: "$0.095/$0.38" },
  { id: "openagents/psionic-deepseek-v41-1214", rate: "$0.09/$0.36" }
]

const ADVANCED_CLOUD_MODELS: ReadonlyArray<CloudModelSpec> = [
  { id: "openagents/pq4a", rate: "$0.0216/$0.1296" },
  { id: "openagents/psionic-deepseek-v41-1214-maya-confidential", rate: "$0.092/$0.368" },
  { id: "openagents/psionic-deepseek-v41-1214-uncensored", rate: "$0.09/$0.36" },
  { id: "openagents/inkling-2-mini-64k" }
]

export interface SimpleDec14KeyItem {
  readonly id: string
  readonly name: string
  readonly prefix: string
}

const ACTIVE_MOCK_KEYS: ReadonlyArray<SimpleDec14KeyItem> = [
  { id: "prod", name: "Production", prefix: "oa_live_9f2a…4c1e" },
  { id: "staging", name: "Staging", prefix: "oa_live_3b8d…7e09" }
]

const CREATED_MOCK_KEY: SimpleDec14KeyItem = {
  id: "minted",
  name: "Production",
  prefix: "oa_live_7f9a…3c9e"
}

const DOC_LINKS = [
  { label: "Docs", href: "/docs" },
  { label: "Models", href: "/models" },
  { label: "Status", href: "/status" },
  { label: "AGENTS.md", href: "/AGENTS.md" },
  { label: "skill.md", href: "/skill.md" }
] as const

export interface SimpleDec14UsageStats {
  readonly lifetimeTokens: string
  readonly lifetimeDetail: string
  readonly todayTokens: string
  readonly todayDetail: string
  readonly lifetimeRequests: string
  readonly requestsDetail: string
  readonly throughput: string
  readonly statusDetail: string
  readonly live: boolean
}

export const DEFAULT_SIMPLE_DEC14_USAGE_STATS: SimpleDec14UsageStats = {
  lifetimeTokens: "142.8M",
  lifetimeDetail: "98.1M in · 44.7M out",
  todayTokens: "4.2M",
  todayDetail: "$14.20 billed",
  lifetimeRequests: "89,412",
  requestsDetail: "12/14 online",
  throughput: "412 tok/s",
  statusDetail: "Operational",
  live: true
}

export interface SimpleDec14ChatTurn {
  readonly id: string
  readonly role: "user" | "assistant"
  readonly content: string
  readonly reasoning?: string | undefined
  readonly model?: string | undefined
  readonly ttftMs?: number | undefined
  readonly tokensPerSec?: number | undefined
  readonly streaming?: boolean | undefined
}

export interface SimpleDec14LaunchMockupOptions<Msg> {
  readonly stage: SimpleDec14Stage
  readonly path: SimpleDec14Path
  readonly alreadyClaimed: boolean
  readonly language: SimpleDec14Language
  readonly selectedModel: SimpleDec14ModelId
  readonly addFundsOpen: boolean
  readonly selectedTopUpUsd: SimpleDec14TopUpPreset
  readonly customTopUpDraft: string
  readonly emailDraft: string
  readonly codeDraft: string
  readonly creatingKey: boolean
  readonly newKeyName: string
  readonly revokedProd: boolean
  readonly revokedStaging: boolean
  readonly showFlowBar?: boolean | undefined
  readonly usageStats?: SimpleDec14UsageStats | undefined
  readonly keys?: ReadonlyArray<SimpleDec14KeyItem> | undefined
  readonly balanceText?: string | undefined
  readonly mintedKey?: { readonly label: string; readonly secret: string } | null | undefined
  readonly oauthHrefs?: {
    readonly google: string
    readonly apple: string
    readonly github: string
  } | undefined
  readonly error?: string | null | undefined
  readonly notice?: string | null | undefined
  readonly authBusy?: boolean | undefined
  readonly keyBusy?: boolean | undefined
  readonly checkoutBusy?: boolean | undefined
  readonly revokingKeyId?: string | null | undefined
  readonly chatMessages?: ReadonlyArray<SimpleDec14ChatTurn> | undefined
  readonly chatDraft?: string | undefined
  readonly chatStreaming?: boolean | undefined
  readonly chatError?: string | null | undefined
  readonly modelsAdvancedOpen?: boolean | undefined
  readonly rootTestId?: string | undefined
  readonly keyPrefix?: string | undefined
  readonly onSelectStage: (stage: SimpleDec14Stage) => Msg
  readonly onSelectPath: (path: SimpleDec14Path) => Msg
  readonly onToggleAlreadyClaimed: (claimed: boolean) => Msg
  readonly onSelectLanguage: (lang: SimpleDec14Language) => Msg
  readonly onSelectModel: (model: SimpleDec14ModelId) => Msg
  readonly onToggleModelsAdvanced?: ((open: boolean) => Msg) | undefined
  readonly onToggleAddFunds: (open: boolean) => Msg
  readonly onSelectTopUpUsd: (amount: SimpleDec14TopUpPreset) => Msg
  readonly onChangeCustomTopUp: (value: string) => Msg
  readonly onSubmitTopUp: (amount: number) => Msg
  readonly onChangeEmail: (value: string) => Msg
  readonly onChangeCode: (value: string) => Msg
  readonly onSubmitEmail?: Msg | undefined
  readonly onSubmitCode?: Msg | undefined
  readonly onToggleCreateKey: (open: boolean) => Msg
  readonly onChangeNewKeyName: (value: string) => Msg
  readonly onSubmitCreateKey: Msg
  readonly onDismissMintedKey: Msg
  readonly onRevokeKey?: ((keyId: string) => Msg) | undefined
  readonly onRevokeProd: Msg
  readonly onRevokeStaging: Msg
  readonly onChangeChatDraft?: ((value: string) => Msg) | undefined
  readonly onSendChat?: Msg | undefined
  readonly onStopChat?: Msg | undefined
  readonly onClearChat?: Msg | undefined
  readonly onLogout: Msg
}

const buildQuickstartSnippet = (
  language: SimpleDec14Language,
  model: SimpleDec14ModelId,
  apiKeyExpr: string | null
): { readonly code: string; readonly syntax: string } => {
  if (language === "typescript") {
    const keyLine =
      apiKeyExpr !== null
        ? `  apiKey: "${apiKeyExpr}",`
        : `  apiKey: process.env.OPENAGENTS_API_KEY,`
    return {
      syntax: "typescript",
      code:
        `import OpenAI from "openai"\n\n` +
        `const client = new OpenAI({\n` +
        `  baseURL: "${SIMPLE_DEC14_BASE_URL}",\n` +
        `${keyLine}\n` +
        `})\n\n` +
        `const res = await client.chat.completions.create({\n` +
        `  model: "${model}",\n` +
        `  messages: [{ role: "user", content: "Hello" }]\n` +
        `})`
    }
  }
  if (language === "python") {
    const keyLine =
      apiKeyExpr !== null
        ? `    api_key="${apiKeyExpr}",`
        : `    api_key=os.environ["OPENAGENTS_API_KEY"],`
    return {
      syntax: "python",
      code:
        `import os\n` +
        `from openai import OpenAI\n\n` +
        `client = OpenAI(\n` +
        `    base_url="${SIMPLE_DEC14_BASE_URL}",\n` +
        `${keyLine}\n` +
        `)\n\n` +
        `res = client.chat.completions.create(\n` +
        `    model="${model}",\n` +
        `    messages=[{"role": "user", "content": "Hello"}],\n` +
        `)`
    }
  }
  const authHeader =
    apiKeyExpr !== null
      ? `Authorization: Bearer ${apiKeyExpr}`
      : `Authorization: Bearer $OPENAGENTS_API_KEY`
  return {
    syntax: "bash",
    code:
      `curl ${SIMPLE_DEC14_BASE_URL}/chat/completions \\\n` +
      `  -H "${authHeader}" \\\n` +
      `  -H "Content-Type: application/json" \\\n` +
      `  -d '{\n` +
      `    "model": "${model}",\n` +
      `    "messages": [{"role": "user", "content": "Hello"}]\n` +
      `  }'`
  }
}

const flowStepsForPath = (
  path: SimpleDec14Path
): ReadonlyArray<{ readonly stage: SimpleDec14Stage; readonly label: string }> =>
  path === "oauth"
    ? [
        { stage: "login", label: "Unauthed" },
        { stage: "console-empty", label: "Console $5" },
        { stage: "key-created", label: "Key created" },
        { stage: "console-active", label: "Active" }
      ]
    : [
        { stage: "login", label: "Unauthed" },
        { stage: "email-code", label: "6-digit code" },
        { stage: "link-gate", label: "Link gate" },
        { stage: "console-empty", label: "Console $5" },
        { stage: "key-created", label: "Key created" },
        { stage: "console-active", label: "Active" }
      ]

export const SimpleDec14LaunchMockup = <Msg>(
  h: Html.H<Msg>,
  options: SimpleDec14LaunchMockupOptions<Msg>
) => {
  const keyPrefix = options.keyPrefix ?? "s14"
  const isUnauthed = options.stage === "login" || options.stage === "email-code"
  const isBlockedGate = options.stage === "link-gate" && !options.alreadyClaimed
  const isAlreadyClaimedGate = options.stage === "link-gate" && options.alreadyClaimed
  const isKeyCreated = options.stage === "key-created"
  const isActive = options.stage === "console-active"

  const balanceText =
    options.balanceText ??
    (isAlreadyClaimedGate ? "$0.00" : isActive ? "$4.82" : "$5.00")

  const parsedCustom = options.customTopUpDraft.trim().length > 0
    ? Math.trunc(Number(options.customTopUpDraft.trim()))
    : null
  const effectiveTopUpUsd =
    parsedCustom !== null && Number.isFinite(parsedCustom) && parsedCustom >= 5
      ? parsedCustom
      : options.selectedTopUpUsd

  const visibleKeys: ReadonlyArray<SimpleDec14KeyItem> =
    options.keys !== undefined
      ? options.keys
      : isActive
        ? ACTIVE_MOCK_KEYS.filter((entry) =>
            entry.id === "prod" ? !options.revokedProd : !options.revokedStaging
          )
        : isKeyCreated
          ? (options.revokedProd
              ? []
              : [
                  {
                    ...CREATED_MOCK_KEY,
                    name: options.newKeyName.trim().length > 0 ? options.newKeyName.trim() : "Production"
                  }
                ])
          : []

  const activeMinted =
    options.mintedKey !== undefined
      ? options.mintedKey
      : isKeyCreated
        ? {
            label: options.newKeyName.trim().length > 0 ? options.newKeyName.trim() : "Production",
            secret: SIMPLE_DEC14_MINTED_SECRET
          }
        : null

  const snippet = buildQuickstartSnippet(
    options.language,
    options.selectedModel,
    activeMinted !== null ? activeMinted.secret : null
  )

  const feedbackBanner =
    options.error !== null && options.error !== undefined && options.error.trim().length > 0
      ? Alert(h, {
          color: "danger",
          variant: "soft",
          description: options.error,
          attrs: { "data-testid": "s14-error-alert" }
        })
      : options.notice !== null && options.notice !== undefined && options.notice.trim().length > 0
        ? Alert(h, {
            color: "success",
            variant: "soft",
            description: options.notice,
            attrs: { "data-testid": "s14-notice-alert" }
          })
        : null

  const flowBar =
    options.showFlowBar === true
      ? h.div
          .class("oa-s14-flow-bar")
          .attrs({
            role: "region",
            "aria-label": "Flow preview",
            "data-testid": "s14-flow-bar",
            "data-words": "skip"
          })
          .children(
            h.div.class("oa-s14-flow-group").children(
              Button(h, {
                variant: options.path === "oauth" ? "outline" : "ghost",
                color: "secondary",
                size: "xs",
                attrs: {
                  "data-selected": options.path === "oauth" ? "true" : undefined,
                  "data-testid": "s14-path-oauth"
                },
                onClick: options.onSelectPath("oauth"),
                children: "Path A · OAuth"
              }),
              Button(h, {
                variant: options.path === "email" ? "outline" : "ghost",
                color: "secondary",
                size: "xs",
                attrs: {
                  "data-selected": options.path === "email" ? "true" : undefined,
                  "data-testid": "s14-path-email"
                },
                onClick: options.onSelectPath("email"),
                children: "Path B · Email"
              })
            ),
            h.div.class("oa-s14-flow-steps").children(
              ...flowStepsForPath(options.path).map((step) =>
                Button(h, {
                  key: `step-${step.stage}`,
                  variant: options.stage === step.stage ? "outline" : "ghost",
                  color: "secondary",
                  size: "xs",
                  attrs: {
                    "data-selected": options.stage === step.stage ? "true" : undefined,
                    "data-testid": `s14-step-${step.stage}`
                  },
                  onClick: options.onSelectStage(step.stage),
                  children: step.label
                })
              )
            )
          )
      : null

  const playgroundLabel = "Playground"
  const topBar = h.header
    .class("oa-s14-topbar")
    .attrs({ "data-testid": "s14-topbar" })
    .children(
      h.div.class("oa-s14-brand").children(
        OpenAgentsMark(h, { variant: "tile", size: 28, className: "oa-s14-mark" }),
        h.span.class("oa-s14-brand-name").children("OpenAgents API")
      ),
      h.nav
        .class("oa-s14-nav")
        .attrs({ "aria-label": "Documentation and account" })
        .children(
          !isUnauthed
            ? h.a
                .key("/chat")
                .class("oa-s14-nav-link")
                .attrs({
                  href: "/chat",
                  "data-native-nav": "true",
                  "data-testid": "s14-link-chat"
                })
                .children("Chat")
            : null,
          !isUnauthed
            ? h.a
                .key("/playground")
                .class("oa-s14-nav-link")
                .attrs({
                  href: `/playground?model=${encodeURIComponent(options.selectedModel)}`,
                  "data-native-nav": "true",
                  "data-testid": "s14-link-playground"
                })
                .children(playgroundLabel)
            : null,
          ...DOC_LINKS.map((item) =>
            h.a
              .key(item.href)
              .class("oa-s14-nav-link")
              .attrs({
                href: item.href,
                "data-native-nav": "true",
                "data-testid": `s14-link-${item.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
              })
              .children(item.label)
          ),
          !isUnauthed
            ? h.span.class("oa-s14-nav-sep").attrs({ "aria-hidden": "true" })
            : null,
          !isUnauthed
            ? Button(h, {
                variant: "ghost",
                color: "secondary",
                size: "xs",
                attrs: { "data-testid": "s14-logout-btn" },
                onClick: options.onLogout,
                children: "Log out"
              })
            : null
        )
    )

  const renderProviderBtn = (spec: {
    readonly href?: string | undefined
    readonly onClick: Msg
    readonly label: string
    readonly ariaLabel: string
    readonly testId: string
    readonly primary?: boolean | undefined
    readonly mark: ReturnType<typeof GoogleMark<Msg>>
  }) => {
    const color = spec.primary ? ("primary" as const) : ("secondary" as const)
    const variant = spec.primary ? ("solid" as const) : ("outline" as const)
    const attrs = { "aria-label": spec.ariaLabel, "data-testid": spec.testId }
    const children = [spec.mark, h.span(spec.label)]
    return spec.href
      ? ButtonLink(h, { href: spec.href, native: true, color, variant, size: "lg", block: true, attrs, children })
      : Button(h, { color, variant, size: "lg", block: true, attrs, onClick: spec.onClick, children })
  }

  const loginLabel = "Log in"
  const unauthedColumn = h.section
    .class("oa-s14-col")
    .attrs({ "aria-label": loginLabel, "data-testid": "s14-unauthed-col" })
    .children(
      h.div.class("oa-s14-section-head").children(
        h.h1.class("oa-s14-title").children(
          options.stage === "email-code" ? "Check inbox" : loginLabel
        ),
        h.span.class("oa-s14-status-inline").children(
          RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
          h.span.class("oa-s14-muted").children("$5 free credit")
        )
      ),
      feedbackBanner,
      options.stage === "email-code"
        ? h.div.class("oa-s14-stack").attrs({ "data-testid": "s14-email-code-form" }).children(
            Input(h, {
              value: options.codeDraft,
              placeholder: "6-digit code",
              type: "text",
              name: "code",
              variant: "outline",
              size: "lg",
              disabled: options.authBusy === true,
              ariaLabel: "6-digit verification code",
              testId: "s14-code-input",
              attrs: { autocomplete: "one-time-code", inputmode: "numeric", maxlength: "6" },
              onInput: options.onChangeCode,
              onKeyDown: (ev) =>
                ev.key === "Enter" && !ev.composing
                  ? (options.onSubmitCode ?? options.onSelectStage("link-gate"))
                  : undefined
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "lg",
              block: true,
              loading: options.authBusy === true,
              disabled: options.authBusy === true,
              attrs: { "data-testid": "s14-verify-code-btn" },
              onClick: options.onSubmitCode ?? options.onSelectStage("link-gate"),
              children: "Verify code"
            }),
            h.div.class("oa-s14-inline-aux").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: options.authBusy === true,
                attrs: { "data-testid": "s14-change-email-btn" },
                onClick: options.onSelectStage("login"),
                children: "Change email"
              })
            )
          )
        : h.div.class("oa-s14-stack").attrs({ "data-testid": "s14-login-form" }).children(
            h.div.class("oa-s14-oauth-grid").children(
              renderProviderBtn({
                href: options.oauthHrefs?.google,
                onClick: options.onSelectStage("console-empty"),
                label: "Google",
                ariaLabel: "Log in with Google",
                testId: "s14-login-google",
                mark: GoogleMark(h, { className: "oa-s14-provider-mark" })
              }),
              renderProviderBtn({
                href: options.oauthHrefs?.apple,
                onClick: options.onSelectStage("console-empty"),
                label: "Apple",
                ariaLabel: "Log in with Apple",
                testId: "s14-login-apple",
                mark: AppleMark(h, { className: "oa-s14-provider-mark" })
              })
            ),
            AuthProviderDivider(h, "or"),
            Input(h, {
              value: options.emailDraft,
              placeholder: "you@company.com",
              type: "email",
              name: "email",
              variant: "outline",
              size: "lg",
              disabled: options.authBusy === true,
              ariaLabel: "Email address",
              testId: "s14-email-input",
              attrs: { autocomplete: "email", inputmode: "email" },
              onInput: options.onChangeEmail,
              onKeyDown: (ev) =>
                ev.key === "Enter" && !ev.composing
                  ? (options.onSubmitEmail ?? options.onSelectStage("email-code"))
                  : undefined
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "lg",
              block: true,
              loading: options.authBusy === true,
              disabled: options.authBusy === true,
              attrs: { "data-testid": "s14-login-email-btn" },
              onClick: options.onSubmitEmail ?? options.onSelectStage("email-code"),
              children: loginLabel
            }),
            h.p
              .class("oa-s14-rule-note")
              .attrs({ "data-testid": "s14-credit-rule" })
              .children("Email login requires linking GitHub, Google, or Apple for $5.")
          )
    )

  const linkGateBlock = h.div
    .class("oa-s14-block")
    .attrs({ "data-testid": "s14-link-gate" })
    .children(
      h.div.class("oa-s14-section-head").children(
        h.div.class("oa-s14-status-inline").children(
          RingGlyph(h, { state: "semantic", tone: "warn", size: 10, decorative: true }),
          h.h1.class("oa-s14-title").children("Unlock $5.00 credit")
        )
      ),
      feedbackBanner,
      h.p.class("oa-s14-rule-note").children("Link GitHub, Google, or Apple."),
      h.div.class("oa-s14-stack").children(
        renderProviderBtn({
          href: options.oauthHrefs?.github,
          onClick: options.onSelectStage("console-empty"),
          label: "GitHub",
          ariaLabel: "Link GitHub account",
          testId: "s14-link-github",
          primary: true,
          mark: Icon(h, { name: "git-branch", size: 16 })
        }),
        h.div.class("oa-s14-oauth-grid").children(
          renderProviderBtn({
            href: options.oauthHrefs?.google,
            onClick: options.onSelectStage("console-empty"),
            label: "Google",
            ariaLabel: "Link Google account",
            testId: "s14-link-google",
            mark: GoogleMark(h, { className: "oa-s14-provider-mark" })
          }),
          renderProviderBtn({
            href: options.oauthHrefs?.apple,
            onClick: options.onSelectStage("console-empty"),
            label: "Apple",
            ariaLabel: "Link Apple account",
            testId: "s14-link-apple",
            mark: AppleMark(h, { className: "oa-s14-provider-mark" })
          })
        )
      ),
      options.oauthHrefs
        ? null
        : h.div.class("oa-s14-rule"),
      options.oauthHrefs
        ? null
        : h.div.class("oa-s14-locked-keys").children(
            h.span.class("oa-s14-status-inline oa-s14-muted").children(
              RingGlyph(h, { state: "idle", size: 10, decorative: true }),
              h.span("API keys")
            ),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": "s14-toggle-already-claimed" },
              onClick: options.onToggleAlreadyClaimed(true),
              children: "Already claimed"
            })
          )
    )

  const addFundsSheet = options.addFundsOpen
    ? h.div
        .class("oa-console-inline-sheet")
        .attrs({ "data-testid": "s14-add-funds-sheet" })
        .children(
          h.div.class("oa-console-preset-row").children(
            ...simpleDec14TopUpPresets.map((amt) => {
              const selected =
                options.customTopUpDraft.trim().length === 0 && options.selectedTopUpUsd === amt
              return Button(h, {
                key: `topup-${amt}`,
                variant: selected ? "outline" : "ghost",
                color: "secondary",
                size: "xs",
                attrs: {
                  "data-selected": selected ? "true" : undefined,
                  "data-testid": `s14-preset-${amt}`
                },
                onClick: options.onSelectTopUpUsd(amt),
                children: `$${amt}`
              })
            })
          ),
          h.div.class("oa-console-inline-row").children(
            Input(h, {
              value: options.customTopUpDraft,
              placeholder: "$5–$1000",
              ariaLabel: "Custom USD amount",
              size: "sm",
              testId: "s14-custom-amount",
              onInput: options.onChangeCustomTopUp
            }),
            Button(h, {
              variant: "solid",
              color: "primary",
              size: "sm",
              loading: options.checkoutBusy === true,
              disabled: options.checkoutBusy === true,
              attrs: { "data-testid": "s14-pay-btn" },
              onClick: options.onSubmitTopUp(effectiveTopUpUsd),
              children: `Pay $${effectiveTopUpUsd}`
            })
          )
        )
    : null

  const createKeyPrimary =
    !isKeyCreated && !isActive && !isAlreadyClaimedGate && !options.addFundsOpen
  const addFundsPrimary =
    (isActive || isAlreadyClaimedGate) && !options.creatingKey && !options.addFundsOpen

  const authedColumn = h.section
    .class("oa-s14-col")
    .attrs({ "aria-label": "Account", "data-testid": "s14-authed-col" })
    .children(
      isBlockedGate
        ? linkGateBlock
        : h.div.class("oa-s14-block-stack").children(
            feedbackBanner,
            isAlreadyClaimedGate
              ? h.div
                  .class("oa-s14-claimed-line")
                  .attrs({ "data-testid": "s14-already-claimed-notice" })
                  .children(
                    RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
                    h.span("Starter credit already claimed.")
                  )
              : null,

            // Balance
            h.div
              .class("oa-s14-block")
              .attrs({ "data-testid": "s14-balance-section" })
              .children(
                h.div.class("oa-s14-section-head").children(
                  h.span.class("oa-s14-section-label").children("Balance"),
                  RingGlyph(h, {
                    state: "semantic",
                    tone: isAlreadyClaimedGate ? "warn" : "ok",
                    size: 10,
                    decorative: true
                  })
                ),
                h.div.class("oa-s14-balance-row").children(
                  h.span
                    .class("oa-console-balance-figure")
                    .attrs({ "data-testid": "s14-balance-amount" })
                    .children(balanceText),
                  Button(h, {
                    variant: addFundsPrimary ? "solid" : "outline",
                    color: addFundsPrimary ? "primary" : "secondary",
                    size: "sm",
                    attrs: { "data-testid": "s14-add-funds-btn" },
                    onClick: options.onToggleAddFunds(!options.addFundsOpen),
                    children: [Icon(h, { name: "plus", size: 14 }), h.span("Add funds")]
                  })
                ),
                addFundsSheet
              ),

            h.div.class("oa-s14-rule"),

            // API keys
            h.div
              .class("oa-s14-block")
              .attrs({ "data-testid": "s14-keys-section" })
              .children(
                h.div.class("oa-s14-section-head").children(
                  h.h2.class("oa-s14-section-label").children("API keys"),
                  Button(h, {
                    variant: createKeyPrimary ? "solid" : "outline",
                    color: createKeyPrimary ? "primary" : "secondary",
                    size: "sm",
                    attrs: { "data-testid": "s14-create-key-btn" },
                    onClick: options.creatingKey
                      ? options.onSubmitCreateKey
                      : options.onToggleCreateKey(true),
                    children: [Icon(h, { name: "plus", size: 14 }), h.span("Create key")]
                  })
                ),

                options.creatingKey
                  ? h.div
                      .class("oa-console-inline-sheet")
                      .attrs({ "data-testid": "s14-create-key-form" })
                      .children(
                        h.div.class("oa-console-inline-row").children(
                          Input(h, {
                            value: options.newKeyName,
                            placeholder: "Production",
                            ariaLabel: "API key name",
                            size: "sm",
                            testId: "s14-new-key-input",
                            onInput: options.onChangeNewKeyName
                          }),
                            Button(h, {
                              variant: "solid",
                              color: "primary",
                              size: "sm",
                              loading: options.keyBusy === true,
                              disabled: options.keyBusy === true,
                              attrs: { "data-testid": "s14-submit-key-btn" },
                              onClick: options.onSubmitCreateKey,
                              children: "Create"
                            }),
                            Button(h, {
                              variant: "ghost",
                              color: "secondary",
                              size: "sm",
                              disabled: options.keyBusy === true,
                              attrs: { "data-testid": "s14-cancel-key-btn" },
                              onClick: options.onToggleCreateKey(false),
                              children: "Cancel"
                            })
                          )
                        )
                    : null,

                activeMinted !== null
                  ? h.div
                      .class("oa-console-secret-card")
                      .attrs({ "data-testid": "s14-minted-key-card" })
                      .children(
                        h.div.class("oa-console-card-head").children(
                          h.span.class("oa-s14-status-inline").children(
                            RingGlyph(h, {
                              state: "semantic",
                              tone: "warn",
                              size: 10,
                              decorative: true
                            }),
                            h.span.class("oa-console-label").children(activeMinted.label),
                            h.span.class("oa-s14-muted").children("Shown once")
                          ),
                          h.div.class("oa-console-inline-actions").children(
                            CopyButton(h, {
                              key: `${keyPrefix}-copy-minted`,
                              props: {
                                copyValue: activeMinted.secret,
                                label: "Copy",
                                copiedLabel: "Copied",
                                size: "xs",
                                variant: "solid",
                                color: "primary",
                                testId: "s14-copy-minted-btn"
                              }
                            }),
                            Button(h, {
                              variant: "ghost",
                              color: "secondary",
                              size: "xs",
                              attrs: { "data-testid": "s14-done-minted-btn" },
                              onClick: options.onDismissMintedKey,
                              children: "Done"
                            })
                          )
                        ),
                        h.code
                          .class("oa-console-secret-code")
                          .attrs({
                            "data-testid": "s14-minted-key-value",
                            "data-words": "skip"
                          })
                          .children(activeMinted.secret)
                      )
                  : null,

                visibleKeys.length === 0
                  ? h.div
                      .class("oa-s14-empty-keys")
                      .attrs({ "data-testid": "s14-keys-empty" })
                      .children(
                        RingGlyph(h, { state: "idle", size: 10, decorative: true }),
                        h.span("No keys")
                      )
                  : RowList(h, {
                      label: "Active API keys",
                      testId: "s14-keys-list",
                      children: visibleKeys.map((entry) =>
                        Row(h, {
                          key: entry.id,
                          size: "settings",
                          ring: { state: "semantic", tone: "ok", size: 10 },
                          pair: { primary: entry.name, muted: entry.prefix, separator: "·" },
                          testId: `s14-key-row-${entry.id}`,
                          control: Button(h, {
                            variant: "ghost",
                            color: "danger",
                            size: "xs",
                            loading: options.revokingKeyId === entry.id,
                            disabled:
                              options.revokingKeyId !== null && options.revokingKeyId !== undefined,
                            attrs: { "data-testid": `s14-revoke-${entry.id}` },
                            onClick: options.onRevokeKey
                              ? options.onRevokeKey(entry.id)
                              : entry.id === "staging"
                                ? options.onRevokeStaging
                                : options.onRevokeProd,
                            children: "Revoke"
                          })
                        })
                      )
                    })
              )
          )
    )

  const endpointBlock = h.div
    .class("oa-s14-block")
    .attrs({ "data-testid": "s14-endpoint-section" })
    .children(
      h.span.class("oa-s14-section-label").children("Endpoint"),
      h.div.class("oa-s14-endpoint-row").children(
        h.code
          .class("oa-s14-endpoint-code")
          .attrs({ "data-testid": "s14-base-url", "data-words": "skip" })
          .children(SIMPLE_DEC14_BASE_URL),
        CopyButton(h, {
          key: `${keyPrefix}-copy-base`,
          props: {
            copyValue: SIMPLE_DEC14_BASE_URL,
            size: "xs",
            variant: "ghost",
            color: "secondary",
            uniform: true,
            ariaLabel: "Copy base URL",
            testId: "s14-copy-base-url"
          }
        })
      )
    )

  const renderCloudModelRow = (model: CloudModelSpec) => {
    const selected = options.selectedModel === model.id
    return Row(h, {
      key: model.id,
      size: "nav",
      selected,
      ring: selected
        ? { state: "semantic", tone: "ok", size: 10 }
        : { state: "idle", size: 10 },
      pair:
        model.rate !== undefined
          ? { primary: model.id, muted: `${model.rate}/1M`, separator: "·" }
          : { primary: model.id },
      onSelect: options.onSelectModel(model.id),
      testId: `s14-model-${model.id.replace(/[^a-z0-9]+/g, "-")}`
    })
  }

  const modelsBlock = h.div
    .class("oa-s14-block")
    .attrs({ "data-testid": "s14-models-section" })
    .children(
      h.span.class("oa-s14-section-label").children("Models"),
      RowList(h, {
        label: "Cloud models",
        testId: "s14-models-list",
        children: PRIMARY_CLOUD_MODELS.map(renderCloudModelRow)
      }),
      Advanced(h, {
        key: `${keyPrefix}-models-more`,
        label: "More",
        open: options.modelsAdvancedOpen === true,
        onOpenChange: (open) => options.onToggleModelsAdvanced?.(open),
        testId: "s14-models-more",
        children: RowList(h, {
          label: "More models",
          testId: "s14-models-more-list",
          children: ADVANCED_CLOUD_MODELS.map(renderCloudModelRow)
        })
      })
    )

  const chatMessages = options.chatMessages ?? []
  const chatDraft = options.chatDraft ?? ""
  const chatStreaming = options.chatStreaming === true
  const chatLocked = isUnauthed || isBlockedGate
  const chatError =
    options.chatError !== null && options.chatError !== undefined && options.chatError.trim().length > 0
      ? options.chatError.trim()
      : null

  const chatPlaygroundBlock = h.div
    .class("oa-s14-block")
    .attrs({ "data-testid": "s14-playground-section" })
    .children(
      h.div.class("oa-s14-section-head").children(
        h.div.class("oa-s14-status-inline").children(
          RingGlyph(h, {
            state: chatStreaming ? "working" : "semantic",
            ...(chatStreaming ? {} : { tone: "ok" as const }),
            size: 10,
            decorative: true
          }),
          !isUnauthed
            ? h.a
                .class("oa-s14-section-label")
                .attrs({
                  href: `/playground?model=${encodeURIComponent(options.selectedModel)}`,
                  "data-native-nav": "true",
                  "data-testid": "s14-open-full-playground",
                  style: "color:inherit;text-decoration:none"
                })
                .children(playgroundLabel)
            : h.span.class("oa-s14-section-label").children(playgroundLabel),
          h.span
            .class("oa-s14-muted")
            .attrs({ "data-testid": "s14-playground-model", "data-words": "skip" })
            .children(options.selectedModel)
        ),
        chatMessages.length > 0 && options.onClearChat !== undefined
          ? Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "xs",
              disabled: chatStreaming,
              attrs: { "data-testid": "s14-chat-clear-btn" },
              onClick: options.onClearChat,
              children: "Clear"
            })
          : null
      ),
      h.div
        .class("oa-s14-chat-card")
        .attrs({ "data-testid": "s14-chat-card" })
        .children(
          h.div
            .class("oa-s14-chat-log")
            .attrs({
              role: "log",
              "aria-live": "polite",
              "data-testid": "s14-chat-log",
              "data-words": "skip"
            })
            .children(
              ...(chatMessages.length === 0
                ? []
                : chatMessages.map((turn) => {
                    const isUser = turn.role === "user"
                    const metaParts: Array<string> = []
                    if (typeof turn.ttftMs === "number" && Number.isFinite(turn.ttftMs)) {
                      metaParts.push(`${Math.round(turn.ttftMs)}ms`)
                    }
                    if (
                      typeof turn.tokensPerSec === "number" &&
                      Number.isFinite(turn.tokensPerSec) &&
                      turn.tokensPerSec > 0
                    ) {
                      metaParts.push(`${Math.round(turn.tokensPerSec)} tok/s`)
                    }
                    return h.div
                      .key(turn.id)
                      .class(
                        isUser
                          ? "oa-s14-chat-turn oa-s14-chat-turn-user"
                          : "oa-s14-chat-turn oa-s14-chat-turn-assistant"
                      )
                      .attrs({ "data-testid": `s14-chat-turn-${turn.role}` })
                      .children(
                        !isUser && turn.reasoning && turn.reasoning.trim().length > 0
                          ? h.details.class("oa-s14-chat-think").children(
                              h.summary.class("oa-s14-chat-think-summary").children("Reasoning"),
                              h.div.class("oa-s14-chat-think-body").children(turn.reasoning)
                            )
                          : null,
                        h.div
                          .class(isUser ? "oa-s14-chat-bubble-user" : "oa-s14-chat-body")
                          .children(
                            turn.content.length > 0
                              ? turn.content
                              : turn.streaming === true
                                ? RingGlyph(h, { state: "working", size: 12, decorative: true })
                                : ""
                          ),
                        !isUser && metaParts.length > 0
                          ? h.div.class("oa-s14-chat-meta").children(metaParts.join(" · "))
                          : null
                      )
                  })),
              chatError !== null
                ? Alert(h, {
                    color: "danger",
                    variant: "soft",
                    description: chatError,
                    attrs: { "data-testid": "s14-chat-error" }
                  })
                : null
            ),
          h.div.class("oa-s14-chat-composer").children(
            Input(h, {
              value: chatLocked ? "" : chatDraft,
              placeholder: chatLocked ? "Log in to chat" : "Ask anything",
              type: "text",
              name: "playground-prompt",
              variant: "outline",
              size: "sm",
              disabled: chatLocked,
              ariaLabel: "Message model",
              testId: "s14-chat-input",
              onInput: chatLocked ? undefined : options.onChangeChatDraft,
              onKeyDown: (ev) =>
                !chatLocked &&
                ev.key === "Enter" &&
                !ev.shift &&
                !ev.composing &&
                !chatStreaming &&
                chatDraft.trim().length > 0
                  ? options.onSendChat
                  : undefined
            }),
            chatStreaming && options.onStopChat !== undefined
              ? Button(h, {
                  variant: "outline",
                  color: "secondary",
                  size: "sm",
                  attrs: { "data-testid": "s14-chat-stop-btn" },
                  onClick: options.onStopChat,
                  children: "Stop"
                })
              : Button(h, {
                  variant: "solid",
                  color: "primary",
                  size: "sm",
                  disabled:
                    chatLocked ||
                    chatStreaming ||
                    chatDraft.trim().length === 0 ||
                    options.onSendChat === undefined,
                  attrs: { "data-testid": "s14-chat-send-btn" },
                  onClick: options.onSendChat,
                  children: "Send"
                })
          )
        )
    )

  const leftColumn = h.div.class("oa-s14-col oa-s14-col-left").children(
    isUnauthed ? unauthedColumn : authedColumn,
    h.div.class("oa-s14-rule"),
    endpointBlock,
    modelsBlock
  )

  const integrateColumn = h.section
    .class("oa-s14-col oa-s14-col-integrate")
    .attrs({ "aria-label": "Playground and quickstart", "data-testid": "s14-integrate-col" })
    .children(
      chatPlaygroundBlock,

      // Quickstart snippet
      h.div.class("oa-s14-block").attrs({ "data-testid": "s14-quickstart-section" }).children(
        h.div.class("oa-s14-section-head").children(
          h.span.class("oa-s14-section-label").children("Quickstart"),
          WordSwitcher(h, {
            key: `${keyPrefix}-lang`,
            label: "Quickstart language",
            value: options.language,
            testId: "s14-lang-switcher",
            words: [
              { value: "curl", word: "cURL" },
              { value: "typescript", word: "TypeScript" },
              { value: "python", word: "Python" }
            ],
            onSelect: options.onSelectLanguage
          })
        ),
        h.div.attrs({ "data-words": "skip" }).children(
          CodeBlock(h, {
            code: snippet.code,
            language: snippet.syntax,
            keyPrefix: `${keyPrefix}-snippet-${options.language}`,
            testId: "s14-quickstart-code"
          })
        )
      )
    )

  const stats = options.usageStats ?? DEFAULT_SIMPLE_DEC14_USAGE_STATS
  const usageStrip = h.section
    .class("oa-s14-usage-strip")
    .attrs({
      "aria-label": "Network usage",
      "data-testid": "s14-usage-strip",
      "data-words": "skip"
    })
    .children(
      h.div.class("oa-s14-usage-cell").children(
        h.span.class("oa-s14-usage-label").children("Network tokens"),
        h.span
          .class("oa-s14-usage-value")
          .attrs({ "data-testid": "s14-usage-lifetime-tokens" })
          .children(stats.lifetimeTokens),
        h.span.class("oa-s14-usage-sub").children(stats.lifetimeDetail)
      ),
      h.div.class("oa-s14-usage-cell").children(
        h.span.class("oa-s14-usage-label").children("Today"),
        h.span
          .class("oa-s14-usage-value")
          .attrs({ "data-testid": "s14-usage-today-tokens" })
          .children(stats.todayTokens),
        h.span.class("oa-s14-usage-sub").children(stats.todayDetail)
      ),
      h.div.class("oa-s14-usage-cell").children(
        h.span.class("oa-s14-usage-label").children("Requests"),
        h.span
          .class("oa-s14-usage-value")
          .attrs({ "data-testid": "s14-usage-requests" })
          .children(stats.lifetimeRequests),
        h.span.class("oa-s14-usage-sub").children(stats.requestsDetail)
      ),
      h.a
        .class("oa-s14-usage-cell oa-s14-usage-link")
        .attrs({
          href: "/status",
          "data-native-nav": "true",
          "data-testid": "s14-usage-status-link"
        })
        .children(
          h.span.class("oa-s14-usage-label oa-s14-status-inline").children(
            RingGlyph(h, {
              state: stats.live ? "semantic" : "idle",
              ...(stats.live ? { tone: "ok" as const } : {}),
              size: 10,
              decorative: true
            }),
            h.span("Throughput")
          ),
          h.span
            .class("oa-s14-usage-value")
            .attrs({ "data-testid": "s14-usage-throughput" })
            .children(stats.throughput),
          h.span.class("oa-s14-usage-sub").children(stats.statusDetail)
        )
    )

  return h.div
    .class("oa-s14-shell")
    .attrs({
      "data-testid": options.rootTestId ?? "simple-dec14-launch",
      "data-stage": options.stage,
      "data-auth": isUnauthed ? "unauthed" : "authed"
    })
    .children(
      flowBar,
      h.div.class("oa-s14-container").children(
        topBar,
        h.div.class("oa-s14-grid").children(
          leftColumn,
          integrateColumn
        ),
        usageStrip
      )
    )
}
