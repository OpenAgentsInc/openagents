// Firm reason: 6 (Approved @openagentsinc/ui Darklit semantic search widget over Personal, Project, and Team/Org context stores, #14492).
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button, Input } from "@openagentsinc/ui/primitives"

const ContextHitItem = Schema.Struct({
  id: Schema.String,
  scope: Schema.String,
  sourceLabel: Schema.String,
  snippet: Schema.String
})
type ContextHitItem = typeof ContextHitItem.Type

export const ProjectKnowledgeSearchHostProps = Schema.Struct({
  projectId: Schema.String
})
export type ProjectKnowledgeSearchHostProps = typeof ProjectKnowledgeSearchHostProps.Type

const ProjectKnowledgeSearchModel = Schema.Struct({
  query: Schema.String,
  searching: Schema.Boolean,
  searched: Schema.Boolean,
  hits: Schema.Array(ContextHitItem),
  error: Schema.NullOr(Schema.String)
})

const ProjectKnowledgeSearchMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  SubmittedSearch: {},
  SettledSearch: {
    hits: Schema.Array(ContextHitItem),
    error: Schema.NullOr(Schema.String)
  }
})

const RunKnowledgeSearchCommand = Command.make(
  "openagents/RunProjectKnowledgeSearch",
  {
    args: { projectId: Schema.String, query: Schema.String },
    mode: "switch"
  },
  ({ projectId, query }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/context/select`,
          {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ query, limit: 8 })
          }
        )
        if (!res.ok) {
          return ProjectKnowledgeSearchMessage.SettledSearch({
            hits: [],
            error: `Search failed (${res.status}).`
          })
        }
        const json = (await res.json().catch(() => ({}))) as {
          readonly selected?: ReadonlyArray<Record<string, unknown>>
          readonly chunks?: ReadonlyArray<Record<string, unknown>>
        }
        const rawList = json.selected ?? json.chunks ?? []
        const hits: Array<ContextHitItem> = rawList.slice(0, 8).map((item, idx) => ({
          id: typeof item["chunkId"] === "string" ? item["chunkId"] : `hit_${idx}`,
          scope: typeof item["scope"] === "string" ? item["scope"] : "project",
          sourceLabel:
            typeof item["sourceTitle"] === "string"
              ? item["sourceTitle"]
              : typeof item["sourcePath"] === "string"
                ? item["sourcePath"]
                : "Context",
          snippet:
            typeof item["text"] === "string"
              ? item["text"].slice(0, 220)
              : typeof item["snippet"] === "string"
                ? item["snippet"].slice(0, 220)
                : ""
        }))
        return ProjectKnowledgeSearchMessage.SettledSearch({ hits, error: null })
      } catch (err) {
        return ProjectKnowledgeSearchMessage.SettledSearch({
          hits: [],
          error: err instanceof Error ? err.message : "Search failed."
        })
      }
    })
)

export const ProjectKnowledgeSearchHost = Html.component({
  name: "ProjectKnowledgeSearchHost",
  props: ProjectKnowledgeSearchHostProps,
  model: ProjectKnowledgeSearchModel,
  message: ProjectKnowledgeSearchMessage,
  restore: false
}).make({
  init: () => ({
    query: "",
    searching: false,
    searched: false,
    hits: [],
    error: null
  }),

  update: {
    UpdatedQuery: ($, { value }) => $.evolve({ query: value }),

    SubmittedSearch: ($) => {
      const q = $.model.query.trim()
      if (q.length === 0 || $.model.searching) return $.model
      return $.evolve({ searching: true, error: null }).run(
        RunKnowledgeSearchCommand.make({ projectId: $.props.projectId, query: q })
      )
    },

    SettledSearch: ($, { error, hits }) =>
      $.evolve({ searching: false, searched: true, hits, error })
  },

  view: (h, model) =>
    h.div
      .attrs({ "data-testid": "project-knowledge-search" })
      .class("flex flex-col gap-2")
      .children(
        h.span.class("text-xs font-medium text-secondary").children("Search Knowledge"),
        h.div.class("flex items-center gap-1.5").children(
          h.div.class("min-w-0 flex-1").children(
            Input(h, {
              value: model.query,
              placeholder: "Search personal, project & team context…",
              size: "xs",
              ariaLabel: "Search project and team knowledge",
              testId: "knowledge-search-input",
              onInput: (value) => ProjectKnowledgeSearchMessage.UpdatedQuery({ value })
            })
          ),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            loading: model.searching,
            disabled: model.searching || model.query.trim().length === 0,
            attrs: { "data-testid": "knowledge-search-btn" },
            onClick: ProjectKnowledgeSearchMessage.SubmittedSearch(),
            children: Icon(h, { name: "search", size: 14 })
          })
        ),
        model.error ? Alert(h, { color: "danger", variant: "soft", description: model.error }) : null,
        model.hits.length > 0
          ? h.div.class("flex flex-col gap-1.5").children(
              ...model.hits.map((hit) =>
                h.div
                  .key(hit.id)
                  .attrs({ "data-testid": `knowledge-hit-${hit.id}` })
                  .class("flex flex-col gap-1 rounded-lg border border-subtle bg-surface-tertiary p-2.5 text-xs")
                  .children(
                    h.div.class("flex items-center justify-between gap-2").children(
                      h.span.class("truncate font-medium text-primary").children(hit.sourceLabel),
                      Badge(h, {
                        color: "secondary",
                        variant: "soft",
                        size: "sm",
                        children: hit.scope
                      })
                    ),
                    h.p.class("line-clamp-2 text-secondary").children(hit.snippet)
                  )
              )
            )
          : model.searched && !model.searching
            ? h.p.class("text-xs text-tertiary").children("No matching context chunks.")
            : null
      )
})
