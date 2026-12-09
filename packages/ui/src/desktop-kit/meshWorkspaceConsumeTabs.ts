import type { Html } from "effect/ui/html"
import { ExecutionRail } from "../ExecutionRail.ts"
import {
  Button,
  CodeBlock,
  CopyButton,
  InlinePair,
  Input,
  RingGlyph,
  Row,
  RowList,
  SegmentedControl,
  Select,
  Slider,
  Textarea
} from "../primitives/index.ts"
import { SettingsSection } from "../workbench/SettingsSection.ts"
import {
  defaultCurlSnippet,
  defaultSdkSnippet,
  deriveForgeStages,
  emptyRow,
  formatMeshUsd,
  meshPrivacyTierLabel,
  type MeshForgeFilter,
  type MeshForgeMode,
  type MeshPrivacyTier,
  type MeshWorkspaceViewOptions
} from "./meshWorkspaceTypes.ts"

export const renderPlaygroundView = <Msg>(
  h: Html.H<Msg>,
  options: MeshWorkspaceViewOptions<Msg>
) => {
  const pg = options.playground
  if (pg === undefined) {
    return h.div
      .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
      .children(emptyRow(h, "mesh-playground-empty", "Playground unavailable"))
  }

  const selectedModel = pg.models.find((m) => m.value === pg.model)
  const modelLabel = selectedModel?.label ?? pg.model
  const apiBaseUrl = options.api?.baseUrl ?? "https://openagents.com/api/v1"
  const curlSnippet =
    pg.codeSnippet ??
    defaultCurlSnippet(apiBaseUrl, pg.model, pg.tier, pg.temperature, pg.maxTokens, pg.prompt)

  const isRunning = pg.running === true
  const hasError = pg.error !== null && pg.error !== undefined && pg.error.trim().length > 0
  const hasOutput = pg.output.trim().length > 0

  return h.div
    .attrs({ "data-testid": "mesh-tab-playground" })
    .style({
      maxWidth: "1080px",
      width: "100%",
      margin: "0 auto",
      padding: "24px",
      display: "flex",
      flexWrap: "wrap",
      gap: "24px",
      alignItems: "flex-start"
    })
    .children(
      h.div
        .style({
          flex: "999 1 360px",
          minWidth: "0",
          display: "flex",
          flexDirection: "column",
          gap: "16px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              flexWrap: "wrap"
            })
            .children(
              InlinePair(h, {
                primary: modelLabel,
                muted: meshPrivacyTierLabel(pg.tier),
                separator: "·",
                size: "body"
              }),
              h.div.style({ display: "flex", gap: "8px" }).children(
                Button(h, {
                  size: "sm",
                  variant: "ghost",
                  color: "secondary",
                  onClick: pg.onToggleCode,
                  attrs: { "data-testid": "mesh-playground-code-toggle" },
                  children: pg.codeOpen ? "Hide code" : "Code"
                }),
                Button(h, {
                  size: "sm",
                  variant: "solid",
                  color: "primary",
                  loading: isRunning,
                  disabled: isRunning || pg.prompt.trim().length === 0,
                  onClick: pg.onRun,
                  attrs: { "data-testid": "mesh-playground-run" },
                  children: "Run"
                })
              )
            ),
          Textarea(h, {
            value: pg.prompt,
            rows: 5,
            disabled: isRunning,
            placeholder: "Enter prompt...",
            attrs: { "aria-label": "Prompt", "data-testid": "mesh-playground-prompt" },
            onInput: pg.onPromptChange
          }),
          h.div
            .attrs({ "data-testid": "mesh-playground-output" })
            .style({
              background: "var(--oa-surface-1, #0e0e11)",
              border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
              borderRadius: "12px",
              padding: "16px",
              display: "flex",
              flexDirection: "column",
              gap: "12px"
            })
            .children(
              h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                RingGlyph(h, {
                  state: isRunning
                    ? "working"
                    : hasError
                      ? "semantic"
                      : hasOutput
                        ? "semantic"
                        : "idle",
                  tone: hasError ? "alert" : "ok",
                  size: 10,
                  decorative: true
                }),
                InlinePair(h, {
                  primary: isRunning
                    ? "Streaming"
                    : hasError
                      ? "Run failed"
                      : hasOutput
                        ? "Verified response"
                        : "Output",
                  muted: isRunning
                    ? (pg.telemetrySummary ?? "Live turn")
                    : hasError
                      ? pg.error!
                      : hasOutput
                        ? (pg.telemetrySummary ?? "Completed")
                        : "Ready",
                  separator: "·"
                })
              ),
              hasOutput
                ? h.p
                    .style({
                      margin: "0",
                      fontSize: "14px",
                      lineHeight: "22px",
                      whiteSpace: "pre-wrap",
                      color: "var(--oa-ink-body, #a1a1a6)"
                    })
                    .children(pg.output)
                : isRunning
                  ? h.div
                      .attrs({ "data-testid": "mesh-playground-skeleton" })
                      .style({
                        height: "16px",
                        width: "60%",
                        borderRadius: "8px",
                        background: "var(--oa-surface-2, #141418)"
                      })
                  : !hasError
                    ? h.span
                        .style({
                          fontSize: "13px",
                          color: "var(--oa-ink-muted, #78787e)"
                        })
                        .children("Run a prompt")
                    : null
            ),
          pg.codeOpen
            ? CodeBlock(h, {
                language: "bash",
                code: curlSnippet,
                keyPrefix: "pg-curl"
              })
            : null
        ),
      h.div
        .style({
          flex: "1 0 260px",
          minWidth: "0",
          maxWidth: "100%",
          background: "var(--oa-surface-0, #09090b)",
          border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
          borderRadius: "12px",
          padding: "16px",
          display: "flex",
          flexDirection: "column",
          gap: "16px"
        })
        .children(
          h.div.style({ display: "flex", flexDirection: "column", gap: "6px" }).children(
            h.span
              .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
              .children("Model"),
            Select(h, {
              key: "pg-model",
              props: {
                value: pg.model,
                size: "sm",
                block: true,
                ariaLabel: "Model",
                testId: "mesh-playground-model",
                items: pg.models
              },
              onEmit: pg.onModelChange
                ? { Picked: ({ value }) => pg.onModelChange!(value) }
                : undefined
            })
          ),
          h.div.style({ display: "flex", flexDirection: "column", gap: "6px" }).children(
            h.span
              .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
              .children("Privacy tier"),
            Select(h, {
              key: "pg-tier",
              props: {
                value: pg.tier,
                size: "sm",
                block: true,
                ariaLabel: "Privacy tier",
                testId: "mesh-playground-tier",
                items: [
                  { value: "auto", label: "Auto mesh" },
                  { value: "private", label: "Private fleet" },
                  { value: "hardened-os", label: "Tier 2 · Hardened OS" },
                  { value: "bare-metal", label: "Tier 3 · Bare metal" },
                  { value: "tee", label: "Tier 4 · Confidential GPU" }
                ]
              },
              onEmit: pg.onTierChange
                ? { Picked: ({ value }) => pg.onTierChange!(value as MeshPrivacyTier) }
                : undefined
            })
          ),
          Slider(h, {
            key: "pg-temp",
            label: "Temperature",
            value: pg.temperature,
            min: 0,
            max: 1.5,
            step: 0.1,
            testId: "mesh-playground-temperature",
            onChange: (value) => pg.onTemperatureChange?.(value)
          }),
          Slider(h, {
            key: "pg-max-tokens",
            label: "Max tokens",
            value: pg.maxTokens,
            min: 128,
            max: 4096,
            step: 128,
            testId: "mesh-playground-max-tokens",
            onChange: (value) => pg.onMaxTokensChange?.(value)
          })
        )
    )
}

export const renderForgeView = <Msg>(
  h: Html.H<Msg>,
  options: MeshWorkspaceViewOptions<Msg>
) => {
  const forge = options.forge
  if (forge === undefined) {
    return h.div
      .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
      .children(emptyRow(h, "mesh-forge-empty", "No forge jobs"))
  }

  const filtered =
    forge.filter === "all"
      ? forge.jobs
      : forge.filter === "running"
        ? forge.jobs.filter((j) => j.status === "running" || j.status === "queued")
        : forge.jobs.filter((j) => j.status === forge.filter)
  const selected = filtered.find((j) => j.id === forge.selectedJobId) ?? filtered[0]

  return h.div
    .attrs({ "data-testid": "mesh-tab-forge" })
    .style({
      maxWidth: "980px",
      width: "100%",
      margin: "0 auto",
      padding: "24px",
      display: "flex",
      flexDirection: "column",
      gap: "20px"
    })
    .children(
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          flexWrap: "wrap"
        })
        .children(
          SegmentedControl(h, {
            key: "forge-filter",
            value: forge.filter,
            size: "sm",
            ariaLabel: "Job status filter",
            testId: "mesh-forge-filter",
            options: [
              { value: "all", label: "All" },
              { value: "running", label: "Running" },
              { value: "done", label: "Done" },
              { value: "failed", label: "Failed" }
            ],
            onChange: (value) => forge.onFilterChange?.(value as MeshForgeFilter)
          }),
          Button(h, {
            size: "sm",
            variant: forge.newJobOpen ? "ghost" : "solid",
            color: forge.newJobOpen ? "secondary" : "primary",
            onClick: forge.onToggleNewJob,
            attrs: { "data-testid": "mesh-forge-new-toggle" },
            children: forge.newJobOpen ? "Cancel" : "New job"
          })
        ),
      forge.newJobOpen
        ? h.div
            .attrs({ "data-testid": "mesh-forge-new-form" })
            .style({
              background: "var(--oa-surface-1, #0e0e11)",
              border: "1px solid var(--oa-hairline-strong, rgba(255,255,255,0.16))",
              borderRadius: "12px",
              padding: "16px",
              display: "flex",
              alignItems: "center",
              gap: "12px",
              flexWrap: "wrap"
            })
            .children(
              h.div.style({ flex: "1", minWidth: "200px" }).children(
                Input(h, {
                  value: forge.newJobName,
                  placeholder: "Adapter name",
                  ariaLabel: "Adapter name",
                  disabled: forge.creating === true,
                  testId: "mesh-forge-new-name",
                  onInput: forge.onNewJobNameChange
                })
              ),
              forge.baseModels !== undefined &&
                forge.baseModels.length > 0 &&
                forge.newJobBaseModel !== undefined
                ? Select(h, {
                    key: "new-job-base-model",
                    props: {
                      value: forge.newJobBaseModel,
                      size: "sm",
                      ariaLabel: "Base model",
                      testId: "mesh-forge-new-base-model",
                      items: forge.baseModels
                    },
                    onEmit: forge.onNewJobBaseModelChange
                      ? { Picked: ({ value }) => forge.onNewJobBaseModelChange!(value) }
                      : undefined
                  })
                : null,
              SegmentedControl(h, {
                key: "new-job-mode",
                value: forge.newJobMode,
                size: "sm",
                ariaLabel: "Training mode",
                testId: "mesh-forge-new-mode",
                options: [
                  { value: "Surgical LoRA", label: "Surgical LoRA" },
                  { value: "JSONL Fine-Tune", label: "JSONL Fine-Tune" }
                ],
                onChange: (value) => forge.onNewJobModeChange?.(value as MeshForgeMode)
              }),
              Button(h, {
                size: "sm",
                variant: "solid",
                color: "primary",
                loading: forge.creating === true,
                onClick: forge.onCreateJob,
                attrs: { "data-testid": "mesh-forge-queue" },
                children: "Queue"
              })
            )
        : null,
      filtered.length === 0
        ? h.div
            .style({ maxWidth: "640px", width: "100%", margin: "0 auto" })
            .children(
              emptyRow(
                h,
                "mesh-forge-empty",
                forge.jobs.length === 0 ? "No forge jobs" : "No matching jobs",
                forge.jobs.length === 0 ? "Queue a LoRA or JSONL run" : "Try another filter"
              )
            )
        : h.div
            .style({
              display: "flex",
              flexWrap: "wrap",
              gap: "24px",
              alignItems: "flex-start"
            })
            .children(
              h.div.style({ flex: "1 0 300px", minWidth: "0", maxWidth: "100%" }).children(
                RowList(h, {
                  label: "Forge jobs",
                  dividers: true,
                  children: filtered.map((job) =>
                    Row(h, {
                      key: job.id,
                      size: "settings",
                      selected: selected?.id === job.id,
                      mainTestId: `mesh-forge-job-${job.id}`,
                      ring: {
                        state:
                          job.status === "running"
                            ? "working"
                            : job.status === "queued"
                              ? "idle"
                              : "semantic",
                        tone: job.status === "failed" ? "alert" : "ok",
                        size: 10,
                        decorative: true
                      },
                      pair: {
                        primary: job.name,
                        muted: `${job.mode}, ${job.created}`,
                        separator: "·"
                      },
                      onSelect: forge.onSelectJob?.(job.id)
                    })
                  )
                })
              ),
              selected !== undefined
                ? h.div
                    .attrs({ "data-testid": "mesh-forge-inspector" })
                    .style({
                      flex: "999 1 340px",
                      minWidth: "0",
                      background: "var(--oa-surface-1, #0e0e11)",
                      border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
                      borderRadius: "12px",
                      padding: "20px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "16px"
                    })
                    .children(
                      h.div
                        .style({
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "12px"
                        })
                        .children(
                          InlinePair(h, {
                            primary: selected.name,
                            muted: selected.baseModel,
                            separator: "·",
                            size: "body"
                          }),
                          forge.onTestJob !== undefined
                            ? Button(h, {
                                size: "xs",
                                variant: "ghost",
                                color: "secondary",
                                onClick: forge.onTestJob(selected.id),
                                attrs: { "data-testid": "mesh-forge-test" },
                                children: "Test"
                              })
                            : null
                        ),
                      h.div
                        .style({
                          display: "grid",
                          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                          gap: "12px",
                          paddingTop: "12px",
                          borderTop: "1px solid var(--oa-hairline-subtle, rgba(255,255,255,0.05))"
                        })
                        .children(
                          ...[
                            ["Mode", selected.mode],
                            ["Tokens", selected.tokens],
                            ["Epochs", String(selected.epochs)],
                            ["Manifest", selected.manifest]
                          ].map(([k, v]) =>
                            h.div
                              .key(k)
                              .style({ display: "flex", flexDirection: "column", gap: "2px" })
                              .children(
                                h.span
                                  .style({
                                    fontSize: "12px",
                                    color: "var(--oa-ink-muted, #78787e)"
                                  })
                                  .children(k),
                                h.span
                                  .style({
                                    fontSize: "13px",
                                    color: "var(--oa-ink-primary, #f5f5f7)",
                                    fontVariantNumeric: "tabular-nums"
                                  })
                                  .children(v)
                              )
                          )
                        ),
                      ExecutionRail(h, {
                        label: "Job stages",
                        items: deriveForgeStages(selected)
                      })
                    )
                : null
            )
    )
}

export const renderApiView = <Msg>(
  h: Html.H<Msg>,
  options: MeshWorkspaceViewOptions<Msg>
) => {
  const api = options.api
  if (api === undefined) {
    return h.div
      .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
      .children(emptyRow(h, "mesh-api-keys-empty", "No API keys"))
  }

  const activeKeys = api.keys.filter((k) => k.revoked !== true)
  const firstActiveKey = activeKeys[0]
  const primaryAction =
    api.onCreateKey !== undefined
      ? Button(h, {
          size: "sm",
          variant: "solid",
          color: "primary",
          loading: api.creatingKey === true,
          onClick: api.onCreateKey,
          attrs: { "data-testid": "mesh-api-create-key" },
          children: activeKeys.length === 0 ? "Create key" : "New key"
        })
      : api.onRotateKey !== undefined && firstActiveKey !== undefined
        ? Button(h, {
            size: "sm",
            variant: "solid",
            color: "primary",
            loading: api.rotatingKeyId === firstActiveKey.id || firstActiveKey.busy === true,
            onClick: api.onRotateKey(firstActiveKey.id),
            attrs: { "data-testid": "mesh-api-rotate-primary" },
            children: "Rotate key"
          })
        : null

  return h.div
    .attrs({ "data-testid": "mesh-tab-api" })
    .style({
      maxWidth: "640px",
      width: "100%",
      margin: "0 auto",
      padding: "32px 24px 64px",
      display: "flex",
      flexDirection: "column",
      gap: "24px"
    })
    .children(
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          flexWrap: "wrap",
          paddingBottom: "16px",
          borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
        })
        .children(
          InlinePair(h, {
            primary: "API Gateway",
            muted: "OpenAI-compatible",
            separator: "·",
            size: "body"
          }),
          primaryAction
        ),
      api.newlyMintedKey !== null && api.newlyMintedKey !== undefined
        ? h.div
            .attrs({ "data-testid": "mesh-api-new-secret" })
            .style({
              background: "var(--oa-surface-1, #0e0e11)",
              border: "1px solid var(--oa-hairline-strong, rgba(255,255,255,0.16))",
              borderRadius: "12px",
              padding: "14px 16px",
              display: "flex",
              flexDirection: "column",
              gap: "10px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "12px"
                })
                .children(
                  h.div
                    .style({ display: "flex", alignItems: "center", gap: "8px", minWidth: "0" })
                    .children(
                      RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
                      InlinePair(h, {
                        primary: api.newlyMintedKey.label ?? "Secret key created",
                        muted: "Shown once",
                        separator: "·"
                      })
                    ),
                  h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                    CopyButton(h, {
                      key: "mesh-api-copy-secret",
                      props: {
                        copyValue: api.newlyMintedKey.secret,
                        label: "Copy",
                        copiedLabel: "Copied",
                        size: "xs",
                        variant: "outline",
                        color: "secondary",
                        testId: "mesh-api-copy-secret"
                      }
                    }),
                    api.onDismissNewlyMintedKey !== undefined
                      ? Button(h, {
                          size: "xs",
                          variant: "ghost",
                          color: "secondary",
                          onClick: api.onDismissNewlyMintedKey,
                          attrs: { "data-testid": "mesh-api-dismiss-secret" },
                          children: "Dismiss"
                        })
                      : null
                  )
                ),
              h.code
                .attrs({ "data-testid": "mesh-api-new-secret-value" })
                .style({
                  fontFamily: "var(--font-mono, ui-monospace, monospace)",
                  fontSize: "12.5px",
                  lineHeight: "20px",
                  color: "var(--oa-ink-primary, #f5f5f7)",
                  wordBreak: "break-all"
                })
                .children(api.newlyMintedKey.secret)
            )
        : null,
      SettingsSection(h, {
        title: "Credentials",
        rows: [
          Row(h, {
            key: "api-base",
            size: "settings",
            pair: {
              primary: "Base URL",
              muted: api.baseUrl,
              separator: "·"
            },
            control: CopyButton(h, {
              key: "api-base-copy",
              props: {
                copyValue: api.baseUrl,
                size: "xs",
                variant: "ghost",
                color: "secondary",
                ariaLabel: "Copy base URL",
                testId: "mesh-api-copy-base-url"
              }
            })
          }),
          Row(h, {
            key: "api-tier",
            size: "settings",
            pair: {
              primary: "Minimum tier",
              muted: meshPrivacyTierLabel(api.defaultMinTier),
              separator: "·"
            },
            control:
              api.onDefaultMinTierChange !== undefined
                ? Select(h, {
                    key: "api-tier-select",
                    props: {
                      value: api.defaultMinTier,
                      size: "xs",
                      ariaLabel: "Minimum tier",
                      testId: "mesh-api-default-tier",
                      items: [
                        { value: "auto", label: "Auto" },
                        { value: "private", label: "Private" },
                        { value: "hardened-os", label: "Tier 2" },
                        { value: "bare-metal", label: "Tier 3" },
                        { value: "tee", label: "Tier 4" }
                      ]
                    },
                    onEmit: {
                      Picked: ({ value }) => api.onDefaultMinTierChange!(value as MeshPrivacyTier)
                    }
                  })
                : undefined
          })
        ]
      }),
      SettingsSection(h, {
        title: "API keys",
        rows: activeKeys.map((item) =>
          Row(h, {
            key: item.id,
            size: "settings",
            ring: { state: "semantic", tone: "ok", size: 10, decorative: true },
            pair: {
              primary: item.label,
              muted: `${item.prefix}••••`,
              separator: "·"
            },
            hint: {
              id: `hint-api-key-${item.id}`,
              sentence:
                item.lastUsedLabel !== undefined
                  ? `Last used ${item.lastUsedLabel}. ${meshPrivacyTierLabel(item.minTier)}.`
                  : `Never used. ${meshPrivacyTierLabel(item.minTier)}.`
            },
            control: h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
              api.onKeyMinTierChange !== undefined
                ? Select(h, {
                    key: `api-key-tier-${item.id}`,
                    props: {
                      value: item.minTier,
                      size: "xs",
                      ariaLabel: `${item.label} minimum tier`,
                      testId: `mesh-api-key-tier-${item.id}`,
                      items: [
                        { value: "auto", label: "Auto" },
                        { value: "private", label: "Private" },
                        { value: "hardened-os", label: "Tier 2" },
                        { value: "bare-metal", label: "Tier 3" },
                        { value: "tee", label: "Tier 4" }
                      ]
                    },
                    onEmit: {
                      Picked: ({ value }) =>
                        api.onKeyMinTierChange!(item.id, value as MeshPrivacyTier)
                    }
                  })
                : null,
              api.onRotateKey !== undefined
                ? Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    loading: api.rotatingKeyId === item.id || item.busy === true,
                    onClick: api.onRotateKey(item.id),
                    attrs: { "data-testid": `mesh-api-rotate-${item.id}` },
                    children: "Rotate"
                  })
                : null,
              api.onRevokeKey !== undefined
                ? Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "danger",
                    loading: api.revokingKeyId === item.id || item.busy === true,
                    onClick: api.onRevokeKey(item.id),
                    attrs: { "data-testid": `mesh-api-revoke-${item.id}` },
                    children: "Revoke"
                  })
                : null
            )
          })
        ),
        after:
          activeKeys.length === 0
            ? [emptyRow(h, "mesh-api-keys-empty", "No API keys", "Create a key for SDK calls")]
            : undefined
      }),
      CodeBlock(h, {
        language: "typescript",
        keyPrefix: "api-sdk",
        code: api.sdkSnippet ?? defaultSdkSnippet(api.baseUrl, api.sdkModelId, api.defaultMinTier)
      })
    )
}

export const renderCreditsView = <Msg>(
  h: Html.H<Msg>,
  options: MeshWorkspaceViewOptions<Msg>
) => {
  const credits = options.credits
  if (credits === undefined) {
    return h.div
      .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
      .children(emptyRow(h, "mesh-credits-history-empty", "No credit activity"))
  }

  const secondaryPresets = credits.topUpPresets ?? [1000]
  const anyAdding = credits.addingCents !== null && credits.addingCents !== undefined

  return h.div
    .attrs({ "data-testid": "mesh-tab-credits" })
    .style({
      maxWidth: "640px",
      width: "100%",
      margin: "0 auto",
      padding: "32px 24px 64px",
      display: "flex",
      flexDirection: "column",
      gap: "24px"
    })
    .children(
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          flexWrap: "wrap",
          paddingBottom: "16px",
          borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
        })
        .children(
          h.div.style({ display: "flex", flexDirection: "column", gap: "2px" }).children(
            h.span
              .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
              .children("Credits"),
            h.span
              .attrs({ "data-testid": "mesh-credits-balance" })
              .style({
                fontSize: "24px",
                fontWeight: "500",
                fontVariantNumeric: "tabular-nums",
                color: "var(--oa-ink-primary, #f5f5f7)"
              })
              .children(formatMeshUsd(credits.balanceCents))
          ),
          h.div.style({ display: "flex", gap: "8px", flexWrap: "wrap" }).children(
            ...secondaryPresets
              .filter((cents) => cents !== 2500)
              .map((cents) =>
                Button(h, {
                  key: `topup-${cents}`,
                  size: "sm",
                  variant: "ghost",
                  color: "secondary",
                  loading: credits.addingCents === cents,
                  disabled: anyAdding && credits.addingCents !== cents,
                  onClick: credits.onAddCredits?.(cents),
                  attrs: { "data-testid": `mesh-credits-add-${cents}` },
                  children: `+$${Math.round(cents / 100)}`
                })
              ),
            Button(h, {
              size: "sm",
              variant: "solid",
              color: "primary",
              loading: credits.addingCents === 2500,
              disabled: anyAdding && credits.addingCents !== 2500,
              onClick: credits.onAddCredits?.(2500),
              attrs: { "data-testid": "mesh-credits-add-25" },
              children: "Add $25"
            })
          )
        ),
      credits.paymentMethod !== null && credits.paymentMethod !== undefined
        ? SettingsSection(h, {
            title: "Payment method",
            rows: [
              Row(h, {
                key: "card-primary",
                size: "settings",
                pair: {
                  primary: credits.paymentMethod.label,
                  muted: credits.paymentMethod.detail,
                  separator: "·"
                }
              })
            ]
          })
        : null,
      SettingsSection(h, {
        title: "History",
        rows: credits.ledger.slice(0, 12).map((entry) =>
          Row(h, {
            key: entry.id,
            size: "settings",
            pair: {
              primary: entry.label,
              muted: `${entry.amount}, ${entry.age}`,
              separator: "·"
            },
            ...(entry.detail !== undefined && entry.detail.trim().length > 0
              ? { hint: { id: `hint-led-${entry.id}`, sentence: entry.detail } }
              : {})
          })
        ),
        after:
          credits.ledger.length === 0
            ? [emptyRow(h, "mesh-credits-history-empty", "No credit activity")]
            : undefined
      })
    )
}
