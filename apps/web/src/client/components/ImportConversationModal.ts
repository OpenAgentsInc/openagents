import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import {
  previewConversationImport,
  type DetectedImportFormat
} from "@openagentsinc/shared/atif-conversation-import.ts"
import { Alert, Badge, Button, Dialog, Input, Switch, Textarea } from "@openagentsinc/ui/primitives"

export const ImportConversationModalProps = Schema.Struct({
  open: Schema.Boolean,
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  projectId: Schema.optional(Schema.NullOr(Schema.String))
})
export type ImportConversationModalProps = typeof ImportConversationModalProps.Type

export const ImportConversationModalModel = Schema.Struct({
  rawText: Schema.String,
  fileName: Schema.String,
  title: Schema.String,
  redact: Schema.Boolean,
  submitting: Schema.Boolean,
  error: Schema.String
})
export type ImportConversationModalModel = typeof ImportConversationModalModel.Type

const ImportSubmitAck = UiSchema.TaggedEnum({
  Ok: {
    conversationId: Schema.String,
    title: Schema.String,
    importedTurns: Schema.Number,
    importedMessages: Schema.Number
  },
  Failed: {
    message: Schema.String
  }
})
type ImportSubmitAck = typeof ImportSubmitAck.Type

export const ImportConversationModalMessage = UiSchema.TaggedEnum({
  EditedText: { value: Schema.String },
  PickedFile: {},
  LoadedFile: { fileName: Schema.String, content: Schema.String },
  EditedTitle: { value: Schema.String },
  ToggledRedact: { checked: Schema.Boolean },
  ClickedImport: {},
  SettledImport: { result: ImportSubmitAck },
  ClickedClose: {}
})
export type ImportConversationModalMessage = typeof ImportConversationModalMessage.Type

export const ImportConversationModalEvent = UiSchema.TaggedEnum({
  RequestedClose: {},
  ImportedConversation: {
    id: Schema.String,
    title: Schema.String
  }
})
export type ImportConversationModalEvent = typeof ImportConversationModalEvent.Type

const SubmitImportCommand = Command.make(
  "import/SubmitConversation",
  {
    args: {
      content: Schema.String,
      title: Schema.String,
      redact: Schema.Boolean,
      teamId: Schema.NullOr(Schema.String),
      projectId: Schema.NullOr(Schema.String)
    },
    mode: "queue"
  },
  ({ content, title, redact, teamId, projectId }) =>
    Effect.promise(async (): Promise<ImportSubmitAck> => {
      try {
        const res = await fetch("/api/v1/conversations/import", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({
            content,
            redact,
            archiveTrace: true,
            ...(title.trim().length > 0 ? { title: title.trim() } : {}),
            ...(teamId ? { teamId } : {}),
            ...(projectId ? { projectId } : {})
          })
        })
        const raw = await res.text()
        let parsed: Record<string, unknown> | null = null
        try {
          const decoded: unknown = JSON.parse(raw)
          if (typeof decoded === "object" && decoded !== null && !Array.isArray(decoded)) {
            parsed = decoded as Record<string, unknown>
          }
        } catch {
          parsed = null
        }
        if (!res.ok) {
          const msg =
            (typeof parsed?.["error"] === "string" && parsed["error"]) ||
            raw.slice(0, 220) ||
            `Import failed (HTTP ${res.status})`
          return ImportSubmitAck.Failed({ message: msg })
        }
        const conv =
          parsed && typeof parsed["conversation"] === "object" && parsed["conversation"] !== null
            ? (parsed["conversation"] as Record<string, unknown>)
            : null
        const conversationId = typeof conv?.["id"] === "string" ? conv["id"] : ""
        const convTitle =
          typeof conv?.["title"] === "string" && conv["title"].trim().length > 0
            ? conv["title"]
            : title.trim() || "Imported conversation"
        if (conversationId.length === 0) {
          return ImportSubmitAck.Failed({ message: "Server did not return a conversation id." })
        }
        return ImportSubmitAck.Ok({
          conversationId,
          title: convTitle,
          importedTurns: typeof parsed?.["importedTurns"] === "number" ? parsed["importedTurns"] : 0,
          importedMessages:
            typeof parsed?.["importedMessages"] === "number" ? parsed["importedMessages"] : 0
        })
      } catch (err) {
        return ImportSubmitAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const PickAndReadFileCommand = Command.make(
  "import/PickAndReadFile",
  {
    args: {},
    mode: "switch"
  },
  () =>
    Effect.promise(
      () =>
        new Promise<ImportConversationModalMessage>((resolve) => {
          if (typeof document === "undefined") {
            resolve(ImportConversationModalMessage.LoadedFile({ fileName: "", content: "" }))
            return
          }
          const input = document.createElement("input")
          input.type = "file"
          input.accept = ".jsonl,.json,.ajr,.txt,application/json,text/plain"
          input.onchange = async () => {
            try {
              const file = input.files?.[0]
              if (!file) {
                resolve(ImportConversationModalMessage.LoadedFile({ fileName: "", content: "" }))
                return
              }
              const content = await file.text()
              resolve(ImportConversationModalMessage.LoadedFile({ fileName: file.name, content }))
            } catch {
              resolve(ImportConversationModalMessage.LoadedFile({ fileName: "", content: "" }))
            }
          }
          input.click()
        })
    )
)

const formatLabel = (fmt: DetectedImportFormat): string => {
  switch (fmt) {
    case "atif_jsonl":
      return "ATIF-v1.8 JSONL"
    case "atif_json":
      return "ATIF-v1.8 JSON"
    case "claude_jsonl":
      return "Claude Code JSONL"
    case "codex_jsonl":
      return "Codex JSONL"
    case "antigravity_jsonl":
      return "Antigravity Transcript"
    case "openagents_json":
      return "OpenAgents Snapshot"
    case "messages_json":
      return "Messages JSON"
  }
}

export const ImportConversationModal = Html.component({
  name: "ImportConversationModal",
  props: ImportConversationModalProps,
  model: ImportConversationModalModel,
  message: ImportConversationModalMessage,
  events: ImportConversationModalEvent
}).make({
  init: () => ({
    rawText: "",
    fileName: "",
    title: "",
    redact: true,
    submitting: false,
    error: ""
  }),

  update: {
    EditedText: ($, { value }) => $.evolve({ rawText: value, error: "" }),
    PickedFile: ($) => $.run(PickAndReadFileCommand.make({})),
    LoadedFile: ($, { fileName, content }) =>
      content.length > 0
        ? $.evolve({
            fileName,
            rawText: content,
            error: ""
          })
        : $.model,
    EditedTitle: ($, { value }) => $.evolve({ title: value }),
    ToggledRedact: ($, { checked }) => $.evolve({ redact: checked }),
    ClickedClose: ($) =>
      $.evolve({
        rawText: "",
        fileName: "",
        title: "",
        submitting: false,
        error: ""
      }).emit(ImportConversationModalEvent.RequestedClose()),
    ClickedImport: ($) => {
      if ($.model.submitting || $.model.rawText.trim().length === 0) return $.model
      return $.evolve({ submitting: true, error: "" }).run(
        Command.map(
          SubmitImportCommand.make({
            content: $.model.rawText,
            title: $.model.title,
            redact: $.model.redact,
            teamId: $.props.teamId ?? null,
            projectId: $.props.projectId ?? null
          }),
          (result) => ImportConversationModalMessage.SettledImport({ result })
        )
      )
    },
    SettledImport: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({
            rawText: "",
            fileName: "",
            title: "",
            submitting: false,
            error: ""
          }).emit(
            ImportConversationModalEvent.ImportedConversation({
              id: result.conversationId,
              title: result.title
            })
          )
        : $.evolve({
            submitting: false,
            error: result.message
          })
  },

  view: (h, model) => {
    const props = h.props
    const hasText = model.rawText.trim().length > 0
    const preview =
      props.open && hasText ? previewConversationImport(model.rawText, { title: model.title }) : null

    return Dialog(h, {
      open: props.open,
      title: "Import Conversation",
      description:
        "Import an ATIF-v1.8, Claude Code, Codex, Antigravity, or JSON conversation into Convex and continue it in OpenAgents Cloud.",
      size: "md",
      testId: "import-conversation-modal",
      onClose: ImportConversationModalMessage.ClickedClose(),
      children: h.div.class("flex flex-col gap-3").children(
        h.div.class("flex items-center justify-between gap-2").children(
          Button(h, {
            variant: "outline",
            color: "secondary",
            size: "sm",
            attrs: { "data-testid": "import-conversation-file-btn" },
            onClick: ImportConversationModalMessage.PickedFile(),
            children:
              model.fileName.length > 0
                ? `File: ${model.fileName}`
                : "Choose .atif.jsonl / .jsonl / .json file…"
          })
        ),

        Textarea(h, {
          value: model.rawText,
          rows: 8,
          placeholder:
            'Paste ATIF-v1.8 JSONL, Claude Code .jsonl, Codex .jsonl, Antigravity transcript.jsonl, or {"messages": [...]} JSON…',
          attrs: { "data-testid": "import-conversation-textarea" },
          onInput: (value) => ImportConversationModalMessage.EditedText({ value })
        }),

        preview && preview.ok
          ? h.div
              .class("flex flex-wrap items-center gap-2 rounded-md border border-border-subtle bg-surface-subtle px-3 py-2 text-xs")
              .attrs({ "data-testid": "import-conversation-preview" })
              .children(
                Badge(h, { variant: "soft", color: "info", children: formatLabel(preview.detectedFormat) }),
                Badge(h, {
                  variant: "outline",
                  color: "secondary",
                  children: `${preview.turnCount} turn${preview.turnCount === 1 ? "" : "s"} · ${preview.messageCount} msg${preview.messageCount === 1 ? "" : "s"}`
                }),
                preview.model.length > 0
                  ? Badge(h, { variant: "outline", color: "secondary", children: preview.model })
                  : null
              )
          : preview && !preview.ok
            ? Alert(h, {
                color: "warning",
                title: "Format preview",
                description: preview.message
              })
            : null,

        Input(h, {
          value: model.title,
          placeholder: preview && preview.ok ? `Title (default: ${preview.title})` : "Optional title override",
          attrs: { "data-testid": "import-conversation-title-input" },
          onInput: (value) => ImportConversationModalMessage.EditedTitle({ value })
        }),

        h.div.class("flex items-center justify-between gap-2 pt-1").children(
          h.span.class("text-xs text-secondary").children("Redact API keys, tokens, and home paths before import"),
          Switch(h, {
            checked: model.redact,
            ariaLabel: "Redact secrets before import",
            testId: "import-conversation-redact-switch",
            onCheckedChange: (checked) => ImportConversationModalMessage.ToggledRedact({ checked })
          })
        ),

        model.error.length > 0
          ? h.div.attrs({ "data-testid": "import-conversation-error" }).children(
              Alert(h, {
                color: "danger",
                title: "Import failed",
                description: model.error
              })
            )
          : null,

        h.div.class("flex justify-end gap-2 pt-2").children(
          Button(h, {
            variant: "ghost",
            color: "secondary",
            attrs: { "data-testid": "import-conversation-cancel-btn" },
            onClick: ImportConversationModalMessage.ClickedClose(),
            children: "Cancel"
          }),
          Button(h, {
            variant: "solid",
            color: "primary",
            disabled: !hasText || model.submitting || (preview !== null && !preview.ok),
            attrs: { "data-testid": "import-conversation-submit-btn" },
            onClick: ImportConversationModalMessage.ClickedImport(),
            children: model.submitting ? "Importing…" : "Import & Continue in Cloud"
          })
        )
      )
    })
  }
})
