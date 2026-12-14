import type { Html } from "effect/ui/html"
import { AuthProviderDivider } from "./AuthScreen.ts"
import { Button, CopyButton } from "./Button.ts"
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
  "confidential/psionic-qwen4",
  "psionic-qwen4",
  "inkling-2-mini-64k",
  "google/gemini-4-neon"
] as const
export type SimpleDec14ModelId = (typeof simpleDec14Models)[number]

export const simpleDec14TopUpPresets = [10, 25, 50, 100] as const
export type SimpleDec14TopUpPreset = (typeof simpleDec14TopUpPresets)[number]

export const SIMPLE_DEC14_BASE_URL = "https://openagents.com/api/v1"
export const SIMPLE_DEC14_MINTED_SECRET = "oa_live_7f9a3c2e8b1d4a6f0e5c9a2b8d4e1f7a3c9e"

interface CloudModelSpec {
  readonly id: SimpleDec14ModelId
  readonly rate: string
}

const CLOUD_MODELS: ReadonlyArray<CloudModelSpec> = [
  { id: "confidential/psionic-qwen4", rate: "$0.50/1M" },
  { id: "psionic-qwen4", rate: "$0.50/1M" },
  { id: "inkling-2-mini-64k", rate: "$0.25/1M" },
  { id: "google/gemini-4-neon", rate: "$2.50/1M" }
]

interface MockApiKey {
  readonly id: string
  readonly name: string
  readonly prefix: string
}

const ACTIVE_MOCK_KEYS: ReadonlyArray<MockApiKey> = [
  { id: "prod", name: "Production", prefix: "oa_live_9f2a…4c1e" },
  { id: "staging", name: "Staging", prefix: "oa_live_3b8d…7e09" }
]

const CREATED_MOCK_KEY: MockApiKey = {
  id: "minted",
  name: "Production",
  prefix: "oa_live_7f9a…3c9e"
}

const DOC_LINKS = [
  { label: "Docs", href: "/docs" },
  { label: "Models", href: "/models" },
  { label: "AGENTS.md", href: "/AGENTS.md" },
  { label: "skill.md", href: "/skill.md" }
] as const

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
  readonly keyPrefix?: string | undefined
  readonly onSelectStage: (stage: SimpleDec14Stage) => Msg
  readonly onSelectPath: (path: SimpleDec14Path) => Msg
  readonly onToggleAlreadyClaimed: (claimed: boolean) => Msg
  readonly onSelectLanguage: (lang: SimpleDec14Language) => Msg
  readonly onSelectModel: (model: SimpleDec14ModelId) => Msg
  readonly onToggleAddFunds: (open: boolean) => Msg
  readonly onSelectTopUpUsd: (amount: SimpleDec14TopUpPreset) => Msg
  readonly onChangeCustomTopUp: (value: string) => Msg
  readonly onSubmitTopUp: (amount: number) => Msg
  readonly onChangeEmail: (value: string) => Msg
  readonly onChangeCode: (value: string) => Msg
  readonly onToggleCreateKey: (open: boolean) => Msg
  readonly onChangeNewKeyName: (value: string) => Msg
  readonly onSubmitCreateKey: Msg
  readonly onDismissMintedKey: Msg
  readonly onRevokeProd: Msg
  readonly onRevokeStaging: Msg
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

  const balanceText = isAlreadyClaimedGate
    ? "$0.00"
    : isActive
      ? "$4.82"
      : "$5.00"

  const parsedCustom = options.customTopUpDraft.trim().length > 0
    ? Math.trunc(Number(options.customTopUpDraft.trim()))
    : null
  const effectiveTopUpUsd =
    parsedCustom !== null && Number.isFinite(parsedCustom) && parsedCustom >= 5
      ? parsedCustom
      : options.selectedTopUpUsd

  const visibleKeys: ReadonlyArray<MockApiKey> = isActive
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

  const snippet = buildQuickstartSnippet(
    options.language,
    options.selectedModel,
    isKeyCreated ? SIMPLE_DEC14_MINTED_SECRET : null
  )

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

  const unauthedColumn = h.section
    .class("oa-s14-col")
    .attrs({ "aria-label": "Log in", "data-testid": "s14-unauthed-col" })
    .children(
      h.div.class("oa-s14-section-head").children(
        h.h1.class("oa-s14-title").children(
          options.stage === "email-code" ? "Check inbox" : "Log in"
        ),
        h.span.class("oa-s14-status-inline").children(
          RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
          h.span.class("oa-s14-muted").children("$5.00 credit")
        )
      ),
      options.stage === "email-code"
        ? h.div.class("oa-s14-stack").attrs({ "data-testid": "s14-email-code-form" }).children(
            Input(h, {
              value: options.codeDraft,
              placeholder: "6-digit code",
              type: "text",
              name: "code",
              variant: "outline",
              size: "lg",
              ariaLabel: "6-digit verification code",
              testId: "s14-code-input",
              attrs: { inputmode: "numeric", maxlength: "6" },
              onInput: options.onChangeCode
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "lg",
              block: true,
              attrs: { "data-testid": "s14-verify-code-btn" },
              onClick: options.onSelectStage("link-gate"),
              children: "Verify code"
            }),
            h.div.class("oa-s14-inline-aux").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                attrs: { "data-testid": "s14-change-email-btn" },
                onClick: options.onSelectStage("login"),
                children: "Change email"
              })
            )
          )
        : h.div.class("oa-s14-stack").attrs({ "data-testid": "s14-login-form" }).children(
            h.div.class("oa-s14-oauth-grid").children(
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "lg",
                block: true,
                attrs: {
                  "aria-label": "Log in with Google",
                  "data-testid": "s14-login-google"
                },
                onClick: options.onSelectStage("console-empty"),
                children: [
                  GoogleMark(h, { className: "oa-s14-provider-mark" }),
                  h.span("Google")
                ]
              }),
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "lg",
                block: true,
                attrs: {
                  "aria-label": "Log in with Apple",
                  "data-testid": "s14-login-apple"
                },
                onClick: options.onSelectStage("console-empty"),
                children: [
                  AppleMark(h, { className: "oa-s14-provider-mark" }),
                  h.span("Apple")
                ]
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
              ariaLabel: "Email address",
              testId: "s14-email-input",
              onInput: options.onChangeEmail
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "lg",
              block: true,
              attrs: { "data-testid": "s14-login-email-btn" },
              onClick: options.onSelectStage("email-code"),
              children: "Log in"
            }),
            h.p
              .class("oa-s14-rule-note")
              .attrs({ "data-testid": "s14-credit-rule" })
              .children("Email login links GitHub, Google, or Apple for $5.00.")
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
      h.p.class("oa-s14-rule-note").children("Link GitHub, Google, or Apple."),
      h.div.class("oa-s14-stack").children(
        Button(h, {
          color: "primary",
          variant: "solid",
          size: "lg",
          block: true,
          attrs: {
            "aria-label": "Link GitHub account",
            "data-testid": "s14-link-github"
          },
          onClick: options.onSelectStage("console-empty"),
          children: [Icon(h, { name: "git-branch", size: 16 }), h.span("GitHub")]
        }),
        h.div.class("oa-s14-oauth-grid").children(
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "lg",
            block: true,
            attrs: {
              "aria-label": "Link Google account",
              "data-testid": "s14-link-google"
            },
            onClick: options.onSelectStage("console-empty"),
            children: [
              GoogleMark(h, { className: "oa-s14-provider-mark" }),
              h.span("Google")
            ]
          }),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "lg",
            block: true,
            attrs: {
              "aria-label": "Link Apple account",
              "data-testid": "s14-link-apple"
            },
            onClick: options.onSelectStage("console-empty"),
            children: [
              AppleMark(h, { className: "oa-s14-provider-mark" }),
              h.span("Apple")
            ]
          })
        )
      ),
      h.div.class("oa-s14-rule"),
      h.div.class("oa-s14-locked-keys").children(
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
                    children: [Icon(h, { name: "plus", size: 14 }), h.span("Create API key")]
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
                            attrs: { "data-testid": "s14-submit-key-btn" },
                            onClick: options.onSubmitCreateKey,
                            children: "Create"
                          }),
                          Button(h, {
                            variant: "ghost",
                            color: "secondary",
                            size: "sm",
                            attrs: { "data-testid": "s14-cancel-key-btn" },
                            onClick: options.onToggleCreateKey(false),
                            children: "Cancel"
                          })
                        )
                      )
                  : null,

                isKeyCreated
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
                            h.span.class("oa-console-label").children(
                              options.newKeyName.trim().length > 0
                                ? options.newKeyName.trim()
                                : "Production"
                            ),
                            h.span.class("oa-s14-muted").children("Shown once")
                          ),
                          h.div.class("oa-console-inline-actions").children(
                            CopyButton(h, {
                              key: `${keyPrefix}-copy-minted`,
                              props: {
                                copyValue: SIMPLE_DEC14_MINTED_SECRET,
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
                          .children(SIMPLE_DEC14_MINTED_SECRET)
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
                            attrs: { "data-testid": `s14-revoke-${entry.id}` },
                            onClick:
                              entry.id === "staging"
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

  const integrateColumn = h.section
    .class("oa-s14-col oa-s14-col-integrate")
    .attrs({ "aria-label": "Integrate", "data-testid": "s14-integrate-col" })
    .children(
      // Base URL
      h.div.class("oa-s14-block").attrs({ "data-testid": "s14-endpoint-section" }).children(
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
      ),

      // Live cloud models ONLY
      h.div.class("oa-s14-block").attrs({ "data-testid": "s14-models-section" }).children(
        h.span.class("oa-s14-section-label").children("Models"),
        RowList(h, {
          label: "Cloud models",
          testId: "s14-models-list",
          children: CLOUD_MODELS.map((model) => {
            const selected = options.selectedModel === model.id
            return Row(h, {
              key: model.id,
              size: "nav",
              selected,
              ring: selected
                ? { state: "semantic", tone: "ok", size: 10 }
                : { state: "idle", size: 10 },
              pair: { primary: model.id, muted: model.rate, separator: "·" },
              onSelect: options.onSelectModel(model.id),
              testId: `s14-model-${model.id.replace(/[^a-z0-9]+/g, "-")}`
            })
          })
        })
      ),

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

  return h.div
    .class("oa-s14-shell")
    .attrs({
      "data-testid": "simple-dec14-launch",
      "data-stage": options.stage,
      "data-auth": isUnauthed ? "unauthed" : "authed"
    })
    .children(
      flowBar,
      h.div.class("oa-s14-container").children(
        topBar,
        h.div.class("oa-s14-grid").children(
          isUnauthed ? unauthedColumn : authedColumn,
          integrateColumn
        )
      )
    )
}
