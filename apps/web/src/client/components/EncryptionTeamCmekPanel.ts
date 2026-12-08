import type { Html } from "effect/ui/html"
import { Button, Input, Select } from "@openagentsinc/ui/primitives"
import { SettingsNote, SettingsRow, SettingsSection } from "@openagentsinc/ui/workbench"

export interface EncryptionTeamCmekViewState {
  readonly teamId: string
  readonly cmekActive: boolean
  readonly cmekKeyId: string | null
  readonly cmekStatus: string | null
  readonly activeKeyEpoch: number | null
  readonly kmsProviderDraft: "gcp_kms" | "aws_kms"
  readonly kmsUriDraft: string
  readonly serviceAccountDraft: string
  readonly busyAction: string | null
}

export interface EncryptionTeamCmekCallbacks<Msg> {
  readonly onPickKmsProvider: (provider: "gcp_kms" | "aws_kms") => Msg
  readonly onChangeKmsUri: (value: string) => Msg
  readonly onChangeServiceAccount: (value: string) => Msg
  readonly onVerifyAndActivateCmek: Msg
  readonly onEvictCachedKeys: Msg
}

const KMS_PROVIDER_ITEMS = [
  { value: "gcp_kms", label: "GCP Cloud KMS" },
  { value: "aws_kms", label: "AWS KMS" }
]

export const renderTeamCmekSection = <Msg>(
  h: Html.H<Msg>,
  state: EncryptionTeamCmekViewState,
  cb: EncryptionTeamCmekCallbacks<Msg>
) => {
  const busy = state.busyAction !== null

  return SettingsSection(h, {
    key: "team-enterprise-cmek-section",
    title: "CMEK",
    testId: "team-cmek-section",
    rows: [
      SettingsRow(h, {
        key: "team-cmek-status-row",
        testId: "team-cmek-status-row",
        icon: "shield",
        label: "Key",
        hint: {
          id: "team-cmek-status-hint",
          sentence:
            "Wraps Pro Cloud chats, sandboxes, traces, and memories with KMS."
        },
        control: h.div.class("flex flex-wrap items-center gap-2").children(
          h.span
            .attrs({ "data-testid": "team-cmek-status-badge" })
            .class("oa-inline-pair-muted tabular-nums")
            .children(
              state.cmekActive
                ? `Active (${state.cmekKeyId ?? "CMEK"})${
                    state.activeKeyEpoch !== null ? ` · Epoch ${state.activeKeyEpoch}` : ""
                  }`
                : "Managed KMS"
            ),
          state.cmekActive
            ? Button(h, {
                color: "danger",
                variant: "outline",
                size: "xs",
                disabled: busy,
                loading: state.busyAction === "evict_cmek",
                attrs: { "data-testid": "team-cmek-evict-btn" },
                onClick: cb.onEvictCachedKeys,
                children: state.busyAction === "evict_cmek" ? "…" : "Evict"
              })
            : null
        )
      }),
      SettingsRow(h, {
        key: "team-cmek-provider-row",
        testId: "team-cmek-provider-row",
        label: "Provider",
        control: Select(h, {
          key: "team-cmek-provider-select",
          props: {
            value: state.kmsProviderDraft,
            items: KMS_PROVIDER_ITEMS,
            size: "sm",
            disabled: busy,
            ariaLabel: "Enterprise KMS provider",
            testId: "team-cmek-provider-select"
          },
          onEmit: {
            Picked: ({ value }) =>
              cb.onPickKmsProvider(value === "aws_kms" ? "aws_kms" : "gcp_kms")
          }
        })
      })
    ],
    after: [
      h.div
        .class(
          "flex flex-col gap-2.5 rounded-xl border border-subtle bg-surface-secondary p-3.5 text-xs text-secondary"
        )
        .children(
          h.div.class("flex flex-col gap-1").children(
            h.span.class("font-medium text-primary").children("URI"),
            Input(h, {
              value: state.kmsUriDraft,
              placeholder:
                state.kmsProviderDraft === "aws_kms"
                  ? "arn:aws:kms:us-east-1:123456789012:key/..."
                  : "projects/my-org/locations/us-central1/keyRings/oa-byok/cryptoKeys/team-kek",
              size: "sm",
              disabled: busy,
              ariaLabel: "Cloud KMS key resource URI",
              testId: "team-cmek-uri-input",
              onInput: cb.onChangeKmsUri
            })
          ),
          h.div.class("flex flex-col gap-1").children(
            h.span
              .class("font-medium text-primary")
              .children("Principal"),
            Input(h, {
              value: state.serviceAccountDraft,
              placeholder: "oa-cmek-wrap@my-org.iam.gserviceaccount.com",
              size: "sm",
              disabled: busy,
              ariaLabel: "Delegated service account email",
              testId: "team-cmek-sa-input",
              onInput: cb.onChangeServiceAccount
            })
          ),
          h.div.class("flex flex-wrap items-center justify-between gap-2 pt-1").children(
            h.span
              .class("text-xs text-tertiary")
              .children("423 fail-closed."),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "sm",
              disabled: busy || state.kmsUriDraft.trim().length === 0,
              loading: state.busyAction === "activate_cmek",
              attrs: { "data-testid": "team-cmek-activate-btn" },
              onClick: cb.onVerifyAndActivateCmek,
              children: state.busyAction === "activate_cmek" ? "…" : "Activate"
            })
          )
        ),
      state.cmekStatus === "disabled" || state.cmekStatus === "unreachable"
        ? SettingsNote(h, {
            text: `CMEK ${state.cmekStatus}; Pro Cloud records return HTTP 423 Locked.`,
            testId: "team-cmek-locked-note"
          })
        : null
    ]
  })
}
