import { Alert } from "../../Alert.ts"
import { Button, CopyButton } from "../../Button.ts"
import { CodeBlock } from "../../CodeBlock.ts"
import { Input } from "../../Input.ts"
import type { StoryH, StoryMessage } from "../../library/story.ts"
import { PanelHeader } from "../../PanelHeader.ts"
import type { RingGlyphOptions } from "../../RingGlyph.ts"
import { Row, RowList } from "../../Row.ts"
import { SegmentedControl } from "../../SegmentedControl.ts"
import { ShellHeader } from "../../ShellHeader.ts"
import { Switch } from "../../Switch.ts"
import { type ScreenHost, ScreenLabel, ScreenMeta, type ScreenNode, ScreenText } from "./frame.ts"

export const apiPlatformTabs = ["inference", "credits", "keys"] as const
export type ApiPlatformTab = (typeof apiPlatformTabs)[number]

export const apiModelIds = ["psionic-qwen4", "psionic-qwen4-mini", "gemini-4-neon", "psionic-vision"] as const
export type ApiModelId = (typeof apiModelIds)[number]

export const apiKeyIds = ["prod-inference", "staging-evals", "billing-export", "old-ci"] as const
export type ApiKeyId = (typeof apiKeyIds)[number]

export const creditPresets = ["10", "25", "100", "250"] as const
export type CreditPreset = (typeof creditPresets)[number]

export const keyScopes = ["inference", "read-only", "full"] as const
export type KeyScope = (typeof keyScopes)[number]

interface InferenceModel {
  readonly id: ApiModelId
  readonly name: string
  readonly inputPrice: string
  readonly outputPrice: string
  readonly context: string
  readonly speed: string
  readonly status: "live" | "scaling"
}

interface ApiKeyEntry {
  readonly id: ApiKeyId
  readonly name: string
  readonly prefix: string
  readonly scope: string
  readonly spend: string
  readonly limit: string
  readonly lastUsed: string
  readonly created: string
  readonly revoked: boolean
}

const models: ReadonlyArray<InferenceModel> = [
  {
    id: "psionic-qwen4",
    name: "Psionic Qwen 4 Abliterated",
    inputPrice: "$0.35 / 1M",
    outputPrice: "$1.20 / 1M",
    context: "256k",
    speed: "184 tok/s",
    status: "live"
  },
  {
    id: "psionic-qwen4-mini",
    name: "Psionic Qwen 4 Mini",
    inputPrice: "$0.08 / 1M",
    outputPrice: "$0.25 / 1M",
    context: "128k",
    speed: "310 tok/s",
    status: "live"
  },
  {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    inputPrice: "$1.50 / 1M",
    outputPrice: "$6.00 / 1M",
    context: "1M",
    speed: "142 tok/s",
    status: "live"
  },
  {
    id: "psionic-vision",
    name: "Psionic Vision",
    inputPrice: "$0.50 / 1M",
    outputPrice: "$1.50 / 1M",
    context: "128k",
    speed: "112 tok/s",
    status: "scaling"
  }
]

const keys: ReadonlyArray<ApiKeyEntry> = [
  {
    id: "prod-inference",
    name: "Production inference",
    prefix: "oa_live_9f2a…4c1e",
    scope: "Inference",
    spend: "$14.20",
    limit: "$200.00",
    lastUsed: "2 min ago",
    created: "Nov 12",
    revoked: false
  },
  {
    id: "staging-evals",
    name: "Staging evals",
    prefix: "oa_live_3b8d…7e09",
    scope: "Inference",
    spend: "$4.20",
    limit: "$50.00",
    lastUsed: "1 hr ago",
    created: "Nov 28",
    revoked: false
  },
  {
    id: "billing-export",
    name: "Billing export",
    prefix: "oa_live_1c04…a8b2",
    scope: "Read-only",
    spend: "$0.00",
    limit: "No cap",
    lastUsed: "4 days ago",
    created: "Oct 19",
    revoked: false
  },
  {
    id: "old-ci",
    name: "Legacy runner",
    prefix: "oa_live_7d12…0f31",
    scope: "Inference",
    spend: "$0.00",
    limit: "$25.00",
    lastUsed: "Nov 19",
    created: "Sep 04",
    revoked: true
  }
]

const usageByModel = [
  { id: "psionic-qwen4", name: "Psionic Qwen 4 Abliterated", tokens: "14.8M tokens", cost: "$11.40" },
  { id: "gemini-4-neon", name: "Gemini 4 Neon", tokens: "1.9M tokens", cost: "$5.80" },
  { id: "psionic-qwen4-mini", name: "Psionic Qwen 4 Mini", tokens: "8.2M tokens", cost: "$1.20" }
] as const

const receipts = [
  { id: "r1", date: "Dec 08", detail: "Auto-reload", amount: "$50.00" },
  { id: "r2", date: "Nov 24", detail: "Credit pack", amount: "$25.00" },
  { id: "r3", date: "Nov 03", detail: "Credit pack", amount: "$25.00" }
] as const

const modelRing = (status: InferenceModel["status"]): RingGlyphOptions =>
  status === "live"
    ? { state: "semantic", tone: "ok", label: "Live" }
    : { state: "semantic", tone: "warn", label: "Scaling" }

const keyRing = (revoked: boolean): RingGlyphOptions =>
  revoked
    ? { state: "semantic", tone: "alert", label: "Revoked" }
    : { state: "semantic", tone: "ok", label: "Active" }

const curlSnippet = (modelId: ApiModelId): string =>
  `curl https://api.openagents.com/v1/chat/completions \\\n` +
  `  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\\n` +
  `  -H "Content-Type: application/json" \\\n` +
  `  -d '{"model":"${modelId}","messages":[{"role":"user","content":"Hello"}]}'`

export interface ApiPlatformScreenOptions {
  readonly tab: ApiPlatformTab
  readonly selectedModel: ApiModelId
  readonly selectedKey: ApiKeyId
  readonly creditAmount: CreditPreset
  readonly autoReload: boolean
  readonly creatingKey: boolean
  readonly newKeyName: string
  readonly newKeyScope: KeyScope
  readonly newKeyCap: string
  readonly mintedKey: boolean
  readonly revokedSelected: boolean
  readonly onTab: (tab: ApiPlatformTab) => StoryMessage | undefined
  readonly onSelectModel: (id: ApiModelId) => StoryMessage
  readonly onSelectKey: (id: ApiKeyId) => StoryMessage
  readonly onCreditAmount: (amount: CreditPreset) => StoryMessage | undefined
  readonly onAutoReload: (enabled: boolean) => StoryMessage
  readonly onStartCreateKey: () => StoryMessage
  readonly onCancelCreateKey: () => StoryMessage
  readonly onNewKeyName: (value: string) => StoryMessage
  readonly onNewKeyScope: (scope: KeyScope) => StoryMessage | undefined
  readonly onNewKeyCap: (value: string) => StoryMessage
  readonly onMintKey: () => StoryMessage
  readonly onRevokeKey: () => StoryMessage
}

/**
 * AI API Platform mockup: selling inference, purchasing USD credits, and
 * registering or revoking API keys. All figures and keys are fixtures.
 */
export const ApiPlatformScreen = (
  h: StoryH,
  host: ScreenHost,
  options: ApiPlatformScreenOptions
) => {
  const model = models.find((entry) => entry.id === options.selectedModel) ?? models[0]!
  const key = keys.find((entry) => entry.id === options.selectedKey) ?? keys[0]!
  const keyIsRevoked = key.revoked || options.revokedSelected

  const dock = SegmentedControl(h, {
    key: `${host.key}-tabs`,
    ariaLabel: "API section",
    size: "sm",
    value: options.tab,
    testId: "api-platform-tabs",
    options: [
      { value: "inference", label: "Inference" },
      { value: "credits", label: "Credits" },
      { value: "keys", label: "API keys" }
    ],
    onChange: (value) => {
      const next = apiPlatformTabs.find((tab) => tab === value)
      return next === undefined ? undefined : options.onTab(next)
    }
  })

  const pane = (children: ReadonlyArray<ScreenNode>) =>
    h.div.class("oa-api-pane").children(...children)

  const side = (opts: {
    readonly title: string
    readonly ring?: RingGlyphOptions | undefined
    readonly onClose: StoryMessage
    readonly children: ReadonlyArray<ScreenNode>
    readonly foot: ReadonlyArray<ScreenNode>
  }) =>
    h.aside
      .class("oa-api-side")
      .attrs({ "aria-label": opts.title })
      .children(
        PanelHeader(h, { title: opts.title, ring: opts.ring, onClose: opts.onClose, level: 2 }),
        h.div.class("oa-api-side-body").children(...opts.children),
        h.div.class("oa-screen-actions").children(...opts.foot)
      )

  const inferenceView = [
    pane([
      h.div.class("oa-screen-block").children(
        ScreenLabel(h, "Models"),
        RowList(h, {
          label: "Inference models",
          className: "oa-screen-rows",
          testId: "api-models-list",
          children: models.map((entry) =>
            Row(h, {
              key: entry.id,
              ring: modelRing(entry.status),
              pair: { primary: entry.name, muted: `${entry.inputPrice} in` },
              selected: entry.id === model.id,
              onSelect: options.onSelectModel(entry.id),
              control: ScreenMeta(h, `${entry.context} · ${entry.speed}`),
              size: "settings",
              testId: `api-model-${entry.id}`
            })
          )
        })
      ),
      h.div.class("oa-screen-block").children(
        ScreenLabel(h, "Endpoint"),
        RowList(h, {
          label: "API endpoint",
          className: "oa-screen-rows",
          children: [
            Row(h, {
              key: "base-url",
              icon: "globe",
              pair: { primary: "Base URL", muted: "https://api.openagents.com/v1" },
              control: CopyButton(h, {
                key: `${host.key}-copy-base-url`,
                props: {
                  copyValue: "https://api.openagents.com/v1",
                  size: "2xs",
                  variant: "ghost",
                  color: "secondary",
                  uniform: true,
                  ariaLabel: "Copy base URL"
                }
              }),
              size: "settings",
              testId: "api-base-url"
            }),
            Row(h, {
              key: "protocol",
              icon: "code",
              pair: { primary: "Protocol", muted: "OpenAI-compatible" },
              control: ScreenMeta(h, "Streaming SSE"),
              size: "settings"
            })
          ]
        })
      )
    ]),
    side({
      title: model.name,
      ring: modelRing(model.status),
      onClose: host.action("Closed"),
      children: [
        h.div.class("oa-screen-block").children(
          ScreenLabel(h, "Pricing"),
          RowList(h, {
            label: "Model pricing",
            className: "oa-screen-rows",
            children: [
              Row(h, {
                key: "input",
                pair: { primary: "Input", muted: model.inputPrice },
                size: "settings"
              }),
              Row(h, {
                key: "output",
                pair: { primary: "Output", muted: model.outputPrice },
                size: "settings"
              }),
              Row(h, {
                key: "context",
                pair: { primary: "Context", muted: `${model.context} tokens` },
                size: "settings"
              }),
              Row(h, {
                key: "speed",
                pair: { primary: "Median speed", muted: model.speed },
                size: "settings"
              })
            ]
          })
        ),
        h.div.class("oa-screen-block").children(
          ScreenLabel(h, "Quickstart"),
          CodeBlock(h, {
            code: curlSnippet(model.id),
            language: "bash",
            keyPrefix: `${host.key}-curl-${model.id}`,
            testId: "api-curl-snippet"
          })
        )
      ],
      foot: [
        Button(h, {
          key: "get-key",
          color: "primary",
          variant: "solid",
          size: "sm",
          onClick: options.onStartCreateKey(),
          attrs: { "data-testid": "api-inference-create-key" },
          children: "Create API key"
        })
      ]
    })
  ]

  const creditsView = [
    pane([
      h.div.class("oa-screen-block").children(
        ScreenLabel(h, "Balance"),
        h.div.class("oa-screen-balance").attrs({ "data-testid": "api-credit-balance" }).children(
          h.span.class("oa-screen-balance-value").children("$42.50"),
          ScreenMeta(h, "Credits")
        ),
        RowList(h, {
          label: "Credit summary",
          className: "oa-screen-rows",
          children: [
            Row(h, {
              key: "month-spend",
              ring: { state: "semantic", tone: "ok", label: "Healthy" },
              pair: { primary: "Spent this month", muted: "$18.40" },
              control: ScreenMeta(h, "$250.00 cap"),
              size: "settings"
            }),
            Row(h, {
              key: "auto-reload",
              pair: { primary: "Auto-reload", muted: "Add $50 under $10" },
              control: Switch(h, {
                checked: options.autoReload,
                ariaLabel: "Auto-reload credits",
                testId: "api-auto-reload",
                onCheckedChange: options.onAutoReload
              }),
              size: "settings"
            })
          ]
        })
      ),
      h.div.class("oa-screen-block").children(
        ScreenLabel(h, "Purchase credits"),
        h.div.class("oa-screen-purchase").children(
          SegmentedControl(h, {
            key: `${host.key}-credit-presets`,
            ariaLabel: "Credit amount",
            size: "sm",
            value: options.creditAmount,
            testId: "api-credit-presets",
            options: creditPresets.map((amount) => ({
              value: amount,
              label: `$${amount}`
            })),
            onChange: (value) => {
              const next = creditPresets.find((entry) => entry === value)
              return next === undefined ? undefined : options.onCreditAmount(next)
            }
          }),
          Button(h, {
            key: "buy-credits",
            color: "primary",
            variant: "solid",
            size: "sm",
            onClick: host.action("Purchased", `$${options.creditAmount}`),
            attrs: { "data-testid": "api-buy-credits" },
            children: `Buy $${options.creditAmount}`
          })
        )
      ),
      h.div.class("oa-screen-block").children(
        ScreenLabel(h, "Usage"),
        RowList(h, {
          label: "Usage by model",
          className: "oa-screen-rows",
          children: usageByModel.map((item) =>
            Row(h, {
              key: item.id,
              pair: { primary: item.name, muted: item.tokens },
              control: ScreenMeta(h, item.cost),
              size: "settings"
            })
          )
        })
      )
    ]),
    side({
      title: "Billing",
      onClose: host.action("Closed"),
      children: [
        h.div.class("oa-screen-block").children(
          ScreenLabel(h, "Payment method"),
          RowList(h, {
            label: "Payment method",
            className: "oa-screen-rows",
            children: [
              Row(h, {
                key: "card",
                icon: "shield",
                pair: { primary: "Visa 4242", muted: "Expires 09/28" },
                size: "settings"
              })
            ]
          })
        ),
        h.div.class("oa-screen-block").children(
          ScreenLabel(h, "Receipts"),
          RowList(h, {
            label: "Recent receipts",
            className: "oa-screen-rows",
            children: receipts.map((receipt) =>
              Row(h, {
                key: receipt.id,
                pair: { primary: receipt.detail, muted: receipt.date },
                control: ScreenMeta(h, receipt.amount),
                size: "settings"
              })
            )
          })
        )
      ],
      foot: [
        Button(h, {
          key: "manage-card",
          color: "secondary",
          variant: "outline",
          size: "sm",
          onClick: host.action("ManageCard"),
          children: "Update card"
        })
      ]
    })
  ]

  const keysInspector = options.creatingKey
    ? side({
        title: "Register API key",
        onClose: options.onCancelCreateKey(),
        children: [
          options.mintedKey
            ? h.div.class("oa-screen-block").attrs({ "data-testid": "api-minted-key" }).children(
                Alert(h, {
                  color: "warning",
                  title: "Copy now. Shown once."
                }),
                CodeBlock(h, {
                  code: "oa_live_8c4e91a2f0b73d5e6c1a89b4d2e7f301",
                  language: "text",
                  keyPrefix: `${host.key}-minted`,
                  testId: "api-minted-secret"
                })
              )
            : null,
          h.div.class("oa-screen-block").children(
            ScreenLabel(h, "Name"),
            Input(h, {
              value: options.newKeyName,
              placeholder: "Worker fleet",
              ariaLabel: "Key name",
              size: "sm",
              testId: "api-new-key-name",
              onInput: options.onNewKeyName
            })
          ),
          h.div.class("oa-screen-block").children(
            ScreenLabel(h, "Scope"),
            SegmentedControl(h, {
              key: `${host.key}-key-scope`,
              ariaLabel: "Key scope",
              size: "sm",
              value: options.newKeyScope,
              testId: "api-new-key-scope",
              options: [
                { value: "inference", label: "Inference" },
                { value: "read-only", label: "Read-only" },
                { value: "full", label: "Full" }
              ],
              onChange: (value) => {
                const next = keyScopes.find((entry) => entry === value)
                return next === undefined ? undefined : options.onNewKeyScope(next)
              }
            })
          ),
          h.div.class("oa-screen-block").children(
            ScreenLabel(h, "Monthly limit"),
            Input(h, {
              value: options.newKeyCap,
              placeholder: "$100.00",
              ariaLabel: "Monthly limit",
              size: "sm",
              testId: "api-new-key-cap",
              onInput: options.onNewKeyCap
            })
          )
        ],
        foot: [
          Button(h, {
            key: "mint-key",
            color: "primary",
            variant: "solid",
            size: "sm",
            onClick: options.onMintKey(),
            attrs: { "data-testid": "api-register-key-submit" },
            children: options.mintedKey ? "Register another" : "Register key"
          }),
          Button(h, {
            key: "cancel-key",
            color: "secondary",
            variant: "ghost",
            size: "sm",
            onClick: options.onCancelCreateKey(),
            children: "Cancel"
          })
        ]
      })
    : side({
        title: key.name,
        ring: keyRing(keyIsRevoked),
        onClose: host.action("Closed"),
        children: [
          keyIsRevoked
            ? Alert(h, {
                color: "danger",
                title: "Key revoked. Requests fail with 401.",
                attrs: { "data-testid": "api-key-revoked-alert" }
              })
            : null,
          h.div.class("oa-screen-block").children(
            ScreenLabel(h, "Details"),
            RowList(h, {
              label: "Key details",
              className: "oa-screen-rows",
              children: [
                Row(h, {
                  key: "prefix",
                  pair: { primary: "Prefix", muted: key.prefix },
                  size: "settings"
                }),
                Row(h, {
                  key: "scope",
                  pair: { primary: "Scope", muted: key.scope },
                  size: "settings"
                }),
                Row(h, {
                  key: "spend",
                  pair: { primary: "Monthly spend", muted: `${key.spend} / ${key.limit}` },
                  size: "settings"
                }),
                Row(h, {
                  key: "last-used",
                  pair: { primary: "Last used", muted: key.lastUsed },
                  size: "settings"
                }),
                Row(h, {
                  key: "created",
                  pair: { primary: "Created", muted: key.created },
                  size: "settings"
                })
              ]
            })
          ),
          ScreenText(
            h,
            keyIsRevoked
              ? "Revoked keys stay in audit logs and cannot be restored."
              : "Revoking invalidates bearer tokens within seconds.",
            { quiet: true }
          )
        ],
        foot: keyIsRevoked
          ? [
              Button(h, {
                key: "new-key-after-revoke",
                color: "primary",
                variant: "solid",
                size: "sm",
                onClick: options.onStartCreateKey(),
                children: "Register replacement"
              })
            ]
          : [
              Button(h, {
                key: "revoke-key",
                color: "danger",
                variant: "ghost",
                size: "sm",
                onClick: options.onRevokeKey(),
                attrs: { "data-testid": "api-revoke-key" },
                children: "Revoke key"
              })
            ]
      })

  const keysView = [
    pane([
      h.div.class("oa-screen-block").children(
        h.div.class("oa-screen-block-head").children(
          ScreenLabel(h, "API keys"),
          Button(h, {
            key: "open-create-key",
            color: "primary",
            variant: "solid",
            size: "xs",
            onClick: options.onStartCreateKey(),
            attrs: { "data-testid": "api-new-key-btn" },
            children: "New key"
          })
        ),
        RowList(h, {
          label: "Registered API keys",
          className: "oa-screen-rows",
          testId: "api-keys-list",
          children: keys.map((entry) => {
            const revoked = entry.revoked || (entry.id === key.id && options.revokedSelected)
            return Row(h, {
              key: entry.id,
              ring: keyRing(revoked),
              pair: { primary: entry.name, muted: entry.prefix },
              selected: !options.creatingKey && entry.id === key.id,
              onSelect: options.onSelectKey(entry.id),
              control: ScreenMeta(h, revoked ? "Revoked" : `${entry.scope} · ${entry.lastUsed}`),
              size: "settings",
              testId: `api-key-${entry.id}`
            })
          })
        })
      )
    ]),
    keysInspector
  ]

  return h.div
    .class("oa-api-screen")
    .attrs({ "data-screen": "api-platform", "data-testid": "screen-api-platform" })
    .children(
      ShellHeader(h, {
        title: "API Platform",
        ring: { state: "semantic", tone: "ok", label: "API online" },
        dock
      }),
      h.div
        .class("oa-api-body")
        .children(
          ...(options.tab === "inference"
            ? inferenceView
            : options.tab === "credits"
              ? creditsView
              : keysView)
        )
    )
}
