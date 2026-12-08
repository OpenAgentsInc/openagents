// Firm reason: 6 (Approved @openagentsinc/ui Darklit Settings host for cross-project Personal Memory and Teammate Consult Disclosure Policy, #14492).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button, Input, Switch } from "@openagentsinc/ui/primitives"

const PersonalFactItem = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  value: Schema.String
})
type PersonalFactItem = typeof PersonalFactItem.Type

const DisclosurePolicySummary = Schema.Struct({
  requireSignoffForExternal: Schema.Boolean,
  redactedFields: Schema.Array(Schema.String),
  maxRows: Schema.Number
})
type DisclosurePolicySummary = typeof DisclosurePolicySummary.Type

export const PersonalMemoryAndConsultHostProps = Schema.Struct({
  signedIn: Schema.optional(Schema.Boolean)
})
export type PersonalMemoryAndConsultHostProps = typeof PersonalMemoryAndConsultHostProps.Type

const PersonalMemoryAndConsultModel = Schema.Struct({
  loading: Schema.Boolean,
  facts: Schema.Array(PersonalFactItem),
  memoryDraft: Schema.String,
  savingMemory: Schema.Boolean,
  requireSignoff: Schema.Boolean,
  redactedFieldsText: Schema.String,
  maxRowsText: Schema.String,
  savingPolicy: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const PersonalMemoryAndConsultMessage = UiSchema.TaggedEnum({
  AutoLoad: {},
  Loaded: {
    facts: Schema.Array(PersonalFactItem),
    policy: Schema.NullOr(DisclosurePolicySummary),
    error: Schema.NullOr(Schema.String)
  },
  UpdatedMemoryDraft: { value: Schema.String },
  SubmittedRemember: {},
  ClickedForget: { key: Schema.String },
  ToggledRequireSignoff: { checked: Schema.Boolean },
  UpdatedRedactedFields: { value: Schema.String },
  UpdatedMaxRows: { value: Schema.String },
  ClickedSavePolicy: {},
  SettledMutation: {
    ok: Schema.Boolean,
    message: Schema.String,
    reload: Schema.Boolean
  }
})

const loadPersonalAndPolicy = async (): Promise<{
  readonly facts: ReadonlyArray<PersonalFactItem>
  readonly policy: DisclosurePolicySummary | null
  readonly error: string | null
}> => {
  try {
    const [memRes, polRes] = await Promise.all([
      fetch("/api/scopes/user/me/memory", { credentials: "same-origin", cache: "no-store" }),
      fetch("/api/scopes/account/me/disclosure-policy", {
        credentials: "same-origin",
        cache: "no-store"
      })
    ])
    const facts: Array<PersonalFactItem> = []
    if (memRes.ok) {
      const json = (await memRes.json().catch(() => ({}))) as {
        readonly facts?: ReadonlyArray<Record<string, unknown>>
      }
      for (const f of json.facts ?? []) {
        const key = typeof f["key"] === "string" ? f["key"] : ""
        const val = typeof f["value"] === "string" ? f["value"] : ""
        const id = typeof f["id"] === "string" ? f["id"] : key
        if (key && val) facts.push({ id, key, value: val })
      }
    }
    let policy: DisclosurePolicySummary | null = null
    if (polRes.ok) {
      const json = (await polRes.json().catch(() => ({}))) as {
        readonly policy?: Record<string, unknown>
      }
      const p = json.policy
      if (p) {
        policy = {
          requireSignoffForExternal: p["requireSignoffForExternal"] !== false,
          redactedFields: Array.isArray(p["redactedFields"])
            ? p["redactedFields"].map(String)
            : [],
          maxRows: typeof p["maxRows"] === "number" && Number.isFinite(p["maxRows"]) ? p["maxRows"] : 10
        }
      }
    }
    return { facts, policy, error: null }
  } catch (err) {
    return {
      facts: [],
      policy: null,
      error: err instanceof Error ? err.message : "Failed to load memory settings."
    }
  }
}

const LoadPersonalMemoryCommand = Command.make(
  "openagents/LoadPersonalMemoryAndPolicy",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      const out = await loadPersonalAndPolicy()
      return PersonalMemoryAndConsultMessage.Loaded({
        facts: [...out.facts],
        policy: out.policy,
        error: out.error
      })
    })
)

const MutatePersonalMemoryCommand = Command.make(
  "openagents/MutatePersonalMemory",
  {
    args: {
      op: Schema.Literals(["upsert", "forget"]),
      text: Schema.optional(Schema.String),
      key: Schema.optional(Schema.String)
    },
    mode: "queue"
  },
  ({ key, op, text }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch("/api/scopes/user/me/memory", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            op,
            ...(text ? { text } : {}),
            ...(key ? { key } : {})
          })
        })
        if (!res.ok) {
          return PersonalMemoryAndConsultMessage.SettledMutation({
            ok: false,
            message: `Memory update failed (${res.status}).`,
            reload: false
          })
        }
        return PersonalMemoryAndConsultMessage.SettledMutation({
          ok: true,
          message: op === "forget" ? "Memory forgotten." : "Saved to personal memory.",
          reload: true
        })
      } catch (err) {
        return PersonalMemoryAndConsultMessage.SettledMutation({
          ok: false,
          message: err instanceof Error ? err.message : "Memory update failed.",
          reload: false
        })
      }
    })
)

const SaveDisclosurePolicyCommand = Command.make(
  "openagents/SaveDisclosurePolicy",
  {
    args: {
      requireSignoffForExternal: Schema.Boolean,
      redactedFields: Schema.Array(Schema.String),
      maxRows: Schema.Number
    },
    mode: "queue"
  },
  ({ maxRows, redactedFields, requireSignoffForExternal }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch("/api/scopes/account/me/disclosure-policy", {
          method: "PUT",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            requireSignoffForExternal,
            redactedFields,
            maxRows
          })
        })
        if (!res.ok) {
          return PersonalMemoryAndConsultMessage.SettledMutation({
            ok: false,
            message: `Disclosure policy save failed (${res.status}).`,
            reload: false
          })
        }
        return PersonalMemoryAndConsultMessage.SettledMutation({
          ok: true,
          message: "Saved teammate consult policy.",
          reload: false
        })
      } catch (err) {
        return PersonalMemoryAndConsultMessage.SettledMutation({
          ok: false,
          message: err instanceof Error ? err.message : "Policy save failed.",
          reload: false
        })
      }
    })
)

export const PersonalMemoryAndConsultHost = Html.component({
  name: "PersonalMemoryAndConsultHost",
  props: PersonalMemoryAndConsultHostProps,
  model: PersonalMemoryAndConsultModel,
  message: PersonalMemoryAndConsultMessage,
  restore: false
}).make({
  subscriptions: ({ props }) =>
    props.signedIn === false
      ? []
      : [
          Subscription.make(
            "openagents/PersonalMemoryAndPolicyAutoLoad",
            Stream.callback<typeof PersonalMemoryAndConsultMessage.Type>((queue) =>
              Effect.sync(() => {
                Queue.offerUnsafe(queue, PersonalMemoryAndConsultMessage.AutoLoad())
              })
            )
          )
        ],

  init: () => ({
    loading: true,
    facts: [],
    memoryDraft: "",
    savingMemory: false,
    requireSignoff: true,
    redactedFieldsText: "ssn, payroll, password",
    maxRowsText: "10",
    savingPolicy: false,
    notice: null,
    error: null
  }),

  update: {
    AutoLoad: ($) => $.evolve({ loading: true }).run(LoadPersonalMemoryCommand.make({})),

    Loaded: ($, { error, facts, policy }) =>
      $.evolve({
        loading: false,
        facts,
        ...(policy
          ? {
              requireSignoff: policy.requireSignoffForExternal,
              redactedFieldsText: policy.redactedFields.join(", "),
              maxRowsText: String(policy.maxRows)
            }
          : {}),
        error
      }),

    UpdatedMemoryDraft: ($, { value }) => $.evolve({ memoryDraft: value }),

    SubmittedRemember: ($) => {
      const text = $.model.memoryDraft.trim()
      if (text.length === 0 || $.model.savingMemory) return $.model
      return $.evolve({ savingMemory: true, memoryDraft: "", error: null, notice: null }).run(
        MutatePersonalMemoryCommand.make({ op: "upsert", text })
      )
    },

    ClickedForget: ($, { key }) =>
      $.evolve({ savingMemory: true, error: null, notice: null }).run(
        MutatePersonalMemoryCommand.make({ op: "forget", key })
      ),

    ToggledRequireSignoff: ($, { checked }) => $.evolve({ requireSignoff: checked }),

    UpdatedRedactedFields: ($, { value }) => $.evolve({ redactedFieldsText: value }),

    UpdatedMaxRows: ($, { value }) => $.evolve({ maxRowsText: value }),

    ClickedSavePolicy: ($) => {
      const redactedFields = $.model.redactedFieldsText
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      const parsedRows = Number.parseInt($.model.maxRowsText, 10)
      const maxRows = Number.isFinite(parsedRows) && parsedRows > 0 ? Math.min(100, parsedRows) : 10
      return $.evolve({ savingPolicy: true, error: null, notice: null }).run(
        SaveDisclosurePolicyCommand.make({
          requireSignoffForExternal: $.model.requireSignoff,
          redactedFields,
          maxRows
        })
      )
    },

    SettledMutation: ($, { message, ok, reload }) => {
      const next = $.evolve({
        savingMemory: false,
        savingPolicy: false,
        notice: ok ? message : null,
        error: ok ? null : message
      })
      return reload ? next.run(LoadPersonalMemoryCommand.make({})) : next
    }
  },

  view: (h, model) =>
    h.div
      .attrs({ "data-testid": "personal-memory-consult-host" })
      .class("mt-6 flex flex-col gap-6 border-t border-subtle pt-6")
      .children(
        model.error ? Alert(h, { color: "danger", variant: "soft", description: model.error }) : null,
        model.notice ? Alert(h, { color: "info", variant: "soft", description: model.notice }) : null,

        // 1. Personal Memory (Cross-project)
        h.section
          .attrs({ "data-testid": "personal-memory-section" })
          .class("flex flex-col gap-3")
          .children(
            h.div.class("flex items-center justify-between gap-2").children(
              h.div.class("flex flex-col gap-0.5").children(
                h.h3.class("text-sm font-medium text-primary").children("Personal Memory"),
                h.p
                  .class("text-xs text-secondary")
                  .children(
                    "Remembered across every project and auto-hydrated into Claude Code, Codex, and Desktop sessions."
                  )
              ),
              Badge(h, {
                color: "secondary",
                variant: "soft",
                size: "sm",
                children: `${model.facts.length}`
              })
            ),
            h.div.class("flex items-center gap-2").children(
              h.div.class("min-w-0 flex-1").children(
                Input(h, {
                  value: model.memoryDraft,
                  placeholder: "Remember something across all projects…",
                  size: "sm",
                  ariaLabel: "Personal memory note",
                  testId: "personal-memory-input",
                  onInput: (value) =>
                    PersonalMemoryAndConsultMessage.UpdatedMemoryDraft({ value })
                })
              ),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                loading: model.savingMemory,
                disabled: model.savingMemory || model.memoryDraft.trim().length === 0,
                attrs: { "data-testid": "personal-memory-add-btn" },
                onClick: PersonalMemoryAndConsultMessage.SubmittedRemember(),
                children: "Remember"
              })
            ),
            model.facts.length > 0
              ? h.div.class("flex flex-col gap-1.5").children(
                  ...model.facts.map((fact) =>
                    h.div
                      .key(fact.id)
                      .attrs({ "data-testid": `personal-memory-row-${fact.key}` })
                      .class(
                        "flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2 text-xs"
                      )
                      .children(
                        h.span.class("min-w-0 flex-1 text-primary").children(fact.value),
                        Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          attrs: { "data-testid": `personal-memory-forget-${fact.key}` },
                          onClick: PersonalMemoryAndConsultMessage.ClickedForget({ key: fact.key }),
                          children: "Forget"
                        })
                      )
                  )
                )
              : h.p
                  .class("text-xs text-tertiary")
                  .children(model.loading ? "Loading personal memory…" : "No personal memories yet.")
          ),

        // 2. Teammate Consult & Disclosure Policy
        h.section
          .attrs({ "data-testid": "disclosure-policy-section" })
          .class("flex flex-col gap-3 border-t border-subtle pt-5")
          .children(
            h.div.class("flex flex-col gap-0.5").children(
              h.h3.class("text-sm font-medium text-primary").children("Teammate Consult & Redaction"),
              h.p
                .class("text-xs text-secondary")
                .children(
                  "Controls what teammates' agents (/consult @you) can read from your context and local Claude Code / OpenAgents sessions."
                )
            ),
            Switch(h, {
              checked: model.requireSignoff,
              label: "Require 1-click Inbox approval before sharing context",
              testId: "disclosure-require-signoff-toggle",
              onCheckedChange: (checked) =>
                PersonalMemoryAndConsultMessage.ToggledRequireSignoff({ checked })
            }),
            h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-3").children(
              h.div.class("sm:col-span-2").children(
                Input(h, {
                  value: model.redactedFieldsText,
                  placeholder: "Redacted fields (e.g. ssn, payroll, partnerFee)",
                  size: "sm",
                  ariaLabel: "Redacted fields",
                  testId: "disclosure-redacted-fields-input",
                  onInput: (value) =>
                    PersonalMemoryAndConsultMessage.UpdatedRedactedFields({ value })
                })
              ),
              Input(h, {
                value: model.maxRowsText,
                placeholder: "Max citations",
                size: "sm",
                ariaLabel: "Max citations per consult",
                testId: "disclosure-max-rows-input",
                onInput: (value) => PersonalMemoryAndConsultMessage.UpdatedMaxRows({ value })
              })
            ),
            h.div.class("flex justify-end").children(
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                loading: model.savingPolicy,
                attrs: { "data-testid": "disclosure-save-btn" },
                onClick: PersonalMemoryAndConsultMessage.ClickedSavePolicy(),
                children: [Icon(h, { name: "shield", size: 14 }), h.span("Save policy")]
              })
            )
          )
      )
})
