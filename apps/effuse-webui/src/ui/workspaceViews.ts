/**
 * Open WebUI Workspace Views in Darklit v2:
 * - Models (Custom Model Presets with base model, system prompt, temp, attached docs/tools)
 * - Knowledge (kb_exec Read-Only POSIX Shell + Precognitive Document Editor + 4-Tier Memory)
 * - Prompts (/command Templates with {{variable}} support)
 * - Skills ($skill Progressive Disclosure virtual file packages)
 * - Tools (Default-ON Sandboxed JS Workspace Tools + Valves JSON + Live Test Runner)
 */
import type { Html } from "effect/ui/html"
import { renderRing } from "./threadView.ts"
import type { WebuiModel, WebuiMsg } from "./types.ts"

export function renderModelsView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Models"),
        h.button
          .class("ew-btn")
          .attr("type", "button")
          .on("click", { _tag: "SyncLiveModels" })
          .children("Sync catalog")
      ),
      h.div.class("ew-split").children(
        h.div.class("ew-stack-16").children(
          ...model.modelPresets.map((p) =>
            h.div.key(p.id).class("ew-card").children(
              h.div.class("ew-section-head").children(
                h.span.class("ew-inline-pair").children(
                  renderRing(h, "ok", p.name),
                  h.span.class("ew-key").children(p.name),
                  h.span.class("ew-val").children(p.baseModelId)
                ),
                h.button
                  .class("ew-mini-btn")
                  .attr("type", "button")
                  .on("click", { _tag: "SelectModel", modelId: `preset:${p.slug}` })
                  .children("Use")
              ),
              h.pre.class("ew-code").children(p.systemPrompt),
              h.div.class("ew-inline-pair").children(
                h.span.class("ew-key").children(`temp ${p.temperature}`),
                h.span.class("ew-val").children(`${p.enabledTools.length} tools · ${p.skillSlugs.length} skills`)
              )
            )
          )
        ),
        h.form
          .class("ew-card")
          .on("submit", { _tag: "SaveModelPreset" }, { preventDefault: true })
          .children(
            h.h2.class("ew-subhead").children("New Preset"),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Slug"),
              h.input
                .class("ew-input ew-input-mono")
                .attr("type", "text")
                .value(model.presetSlugDraft)
                .on("input", (ev) => ({ _tag: "SetPresetDraft", field: "slug", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Name"),
              h.input
                .class("ew-input")
                .attr("type", "text")
                .value(model.presetNameDraft)
                .on("input", (ev) => ({ _tag: "SetPresetDraft", field: "name", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Base model"),
              h.select
                .class("ew-select")
                .value(model.presetBaseDraft)
                .on("change", (ev) => ({ _tag: "SetPresetDraft", field: "base", value: ev.value }))
                .children(
                  ...model.models
                    .filter((m) => !m.isPreset)
                    .map((m) => h.option.key(`base-${m.id}`).attr("value", m.id).children(m.label))
                )
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("System prompt"),
              h.textarea
                .class("ew-textarea")
                .value(model.presetSystemDraft)
                .on("input", (ev) => ({ _tag: "SetPresetDraft", field: "system", value: ev.value }))
            ),
            h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Save preset")
          )
      )
    )
  )
}

export function renderKnowledgeView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Knowledge"),
        h.span.class("ew-inline-pair").children(
          h.span.class("ew-key").children(`${model.knowledgeDocs.length} files`),
          h.span.class("ew-val").children(`${model.memories.length} memories`)
        )
      ),
      h.div.class("ew-split").children(
        h.div.class("ew-card").children(
          h.h2.class("ew-subhead").children("POSIX Shell"),
          h.form
            .class("ew-inline-form")
            .on("submit", { _tag: "RunKbExec" }, { preventDefault: true })
            .children(
              h.input
                .class("ew-input ew-input-mono")
                .attrs({
                  type: "text",
                  placeholder: "grep -i replay /runbooks",
                  "aria-label": "kb_exec command"
                })
                .value(model.kbCommand)
                .on("input", (ev) => ({ _tag: "SetKbCommand", value: ev.value })),
              h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Run")
            ),
          h.pre.class("ew-code").children(
            model.kbOutput
              ? model.kbOutput.ok
                ? model.kbOutput.stdout || "(empty)"
                : `error: ${model.kbOutput.stderr}`
              : "Run ls, tree, cat, grep, find, wc, stat, sed, or | pipes."
          ),
          h.div.class("ew-row-list").children(
            ...model.knowledgeDocs.map((doc) =>
              h.div.key(doc.id).class("ew-row").children(
                renderRing(h, "ok", doc.title),
                h.span.class("ew-inline-pair").children(
                  h.span.class("ew-key").children(doc.path),
                  h.span.class("ew-val").children(`${doc.bytes} B`)
                )
              )
            )
          )
        ),

        h.div.class("ew-stack-20").children(
          h.form
            .class("ew-card")
            .on("submit", { _tag: "SaveKnowledgeDoc" }, { preventDefault: true })
            .children(
              h.div.class("ew-section-head").children(
                h.h2.class("ew-subhead").children("Add Document"),
                h.span
                  .class(model.docPrecogError ? "ew-error-text" : "ew-ok-text")
                  .children(model.docPrecogError ?? model.docPrecogStatus)
              ),
              h.div.class("ew-field").children(
                h.label.class("ew-label").children("Path"),
                h.input
                  .class("ew-input ew-input-mono")
                  .attr("type", "text")
                  .value(model.docPathDraft)
                  .on("input", (ev) => ({ _tag: "SetDocDraft", field: "path", value: ev.value }))
              ),
              h.div.class("ew-field").children(
                h.label.class("ew-label").children("Title"),
                h.input
                  .class("ew-input")
                  .attr("type", "text")
                  .value(model.docTitleDraft)
                  .on("input", (ev) => ({ _tag: "SetDocDraft", field: "title", value: ev.value }))
              ),
              h.div.class("ew-field").children(
                h.label.class("ew-label").children("Content"),
                h.textarea
                  .class("ew-textarea")
                  .value(model.docContentDraft)
                  .on("input", (ev) => ({ _tag: "SetDocDraft", field: "content", value: ev.value }))
              ),
              h.button.class("ew-btn").attr("type", "submit").children("Save file")
            ),

          h.div.class("ew-card").children(
            h.h2.class("ew-subhead").children("Memory Paths"),
            h.div.class("ew-row-list").children(
              ...model.memories.map((m) =>
                h.div.key(m.id).class("ew-row").children(
                  renderRing(h, "info", m.path),
                  h.span.class("ew-inline-pair").children(
                    h.span.class("ew-key").children(m.path),
                    h.span.class("ew-val").children(m.content)
                  )
                )
              )
            ),
            h.form
              .class("ew-inline-form")
              .on("submit", { _tag: "SaveMemory" }, { preventDefault: true })
              .children(
                h.input
                  .class("ew-input ew-input-mono ew-input-compact")
                  .attrs({ type: "text", placeholder: "/workspace/topic" })
                  .value(model.memPathDraft)
                  .on("input", (ev) => ({ _tag: "SetMemDraft", field: "path", value: ev.value })),
                h.input
                  .class("ew-input")
                  .attrs({ type: "text", placeholder: "Remember a fact" })
                  .value(model.memContentDraft)
                  .on("input", (ev) => ({ _tag: "SetMemDraft", field: "content", value: ev.value })),
                h.button.class("ew-btn").attr("type", "submit").children("Add")
              )
          )
        )
      )
    )
  )
}

export function renderPromptsView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Prompts"),
        h.span.class("ew-val").children(`${model.prompts.length} slash commands`)
      ),
      h.div.class("ew-split").children(
        h.div.class("ew-stack-16").children(
          ...model.prompts.map((p) =>
            h.div.key(p.id).class("ew-card").children(
              h.div.class("ew-section-head").children(
                h.span.class("ew-inline-pair").children(
                  renderRing(h, "info", p.command),
                  h.span.class("ew-key").children(p.command),
                  h.span.class("ew-val").children(p.title)
                ),
                h.button
                  .class("ew-mini-btn")
                  .attr("type", "button")
                  .on("click", { _tag: "InsertPromptTemplate", content: p.content })
                  .children("Use")
              ),
              h.pre.class("ew-code").children(p.content)
            )
          )
        ),
        h.form
          .class("ew-card")
          .on("submit", { _tag: "SavePrompt" }, { preventDefault: true })
          .children(
            h.h2.class("ew-subhead").children("New Prompt"),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Command"),
              h.input
                .class("ew-input ew-input-mono")
                .attr("type", "text")
                .value(model.promptCmdDraft)
                .on("input", (ev) => ({ _tag: "SetPromptDraft", field: "command", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Title"),
              h.input
                .class("ew-input")
                .attr("type", "text")
                .value(model.promptTitleDraft)
                .on("input", (ev) => ({ _tag: "SetPromptDraft", field: "title", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Template"),
              h.textarea
                .class("ew-textarea")
                .value(model.promptBodyDraft)
                .on("input", (ev) => ({ _tag: "SetPromptDraft", field: "content", value: ev.value }))
            ),
            h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Save prompt")
          )
      )
    )
  )
}

export function renderSkillsView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  const selected = model.skills.find((s) => s.id === model.selectedSkillId) ?? model.skills[0] ?? null
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Skills"),
        h.span.class("ew-val").children(`${model.skills.length} packages`)
      ),
      h.div.class("ew-split").children(
        h.div.class("ew-stack-16").children(
          h.div.class("ew-card").children(
            h.div.class("ew-row-list").children(
              ...model.skills.map((s) =>
                h.button
                  .key(s.id)
                  .class("ew-row")
                  .attr("type", "button")
                  .on("click", { _tag: "SelectSkill", id: s.id })
                  .children(
                    renderRing(h, s.id === selected?.id ? "active" : "idle", s.name),
                    h.span.class("ew-inline-pair").children(
                      h.span.class("ew-key").children(`$${s.slug}`),
                      h.span.class("ew-val").children(s.summary)
                    )
                  )
              )
            )
          ),
          selected
            ? h.div.class("ew-card").children(
                h.h2.class("ew-subhead").children(selected.name),
                ...selected.files.map((f) =>
                  h.div.key(f.path).class("ew-stack-12").children(
                    h.span.class("ew-label").children(f.path),
                    h.pre.class("ew-code").children(f.content)
                  )
                )
              )
            : h.span.class("sr-only").children("")
        ),
        h.form
          .class("ew-card")
          .on("submit", { _tag: "SaveSkill" }, { preventDefault: true })
          .children(
            h.h2.class("ew-subhead").children("New Skill"),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Slug"),
              h.input
                .class("ew-input ew-input-mono")
                .attr("type", "text")
                .value(model.skillSlugDraft)
                .on("input", (ev) => ({ _tag: "SetSkillDraft", field: "slug", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Name"),
              h.input
                .class("ew-input")
                .attr("type", "text")
                .value(model.skillNameDraft)
                .on("input", (ev) => ({ _tag: "SetSkillDraft", field: "name", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Summary"),
              h.input
                .class("ew-input")
                .attr("type", "text")
                .value(model.skillSummaryDraft)
                .on("input", (ev) => ({ _tag: "SetSkillDraft", field: "summary", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("SKILL.md"),
              h.textarea
                .class("ew-textarea")
                .value(model.skillContentDraft)
                .on("input", (ev) => ({ _tag: "SetSkillDraft", field: "content", value: ev.value }))
            ),
            h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Save skill")
          )
      )
    )
  )
}

export function renderToolsView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Workspace Tools"),
        h.span.class("ew-inline-pair").children(
          h.span.class("ew-key").children(`${model.workspaceTools.length} tools`),
          h.span.class("ew-val").children("VM sandboxed")
        )
      ),
      h.div.class("ew-split").children(
        h.div.class("ew-stack-16").children(
          h.div.class("ew-card").children(
            h.h2.class("ew-subhead").children("Installed"),
            h.div.class("ew-row-list").children(
              ...model.workspaceTools.map((t) =>
                h.button
                  .key(t.id)
                  .class("ew-row")
                  .attr("type", "button")
                  .on("click", { _tag: "SelectWorkspaceTool", slug: t.slug })
                  .children(
                    renderRing(h, t.slug === model.selectedToolSlug ? "active" : "ok", t.name),
                    h.span.class("ew-inline-pair").children(
                      h.span.class("ew-key").children(t.slug),
                      h.span.class("ew-val").children(`v${t.version} · ${t.description}`)
                    )
                  )
              )
            )
          ),
          h.div.class("ew-card").children(
            h.div.class("ew-section-head").children(
              h.h2.class("ew-subhead").children("Sandbox Test"),
              h.button
                .class("ew-btn ew-btn-primary")
                .attr("type", "button")
                .on("click", { _tag: "RunWorkspaceToolTest" })
                .children("Run test")
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Arguments JSON"),
              h.input
                .class("ew-input ew-input-mono")
                .attr("type", "text")
                .value(model.toolTestArgsDraft)
                .on("input", (ev) => ({ _tag: "SetToolDraft", field: "testArgs", value: ev.value }))
            ),
            h.pre.class("ew-code").children(model.toolTestOutput ?? "Click Run test to execute in locked node:vm sandbox.")
          )
        ),

        h.form
          .class("ew-card")
          .on("submit", { _tag: "SaveWorkspaceTool" }, { preventDefault: true })
          .children(
            h.h2.class("ew-subhead").children("Tool Editor"),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Slug"),
              h.input
                .class("ew-input ew-input-mono")
                .attr("type", "text")
                .value(model.toolSlugDraft)
                .on("input", (ev) => ({ _tag: "SetToolDraft", field: "slug", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Name"),
              h.input
                .class("ew-input")
                .attr("type", "text")
                .value(model.toolNameDraft)
                .on("input", (ev) => ({ _tag: "SetToolDraft", field: "name", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Description"),
              h.input
                .class("ew-input")
                .attr("type", "text")
                .value(model.toolDescDraft)
                .on("input", (ev) => ({ _tag: "SetToolDraft", field: "desc", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Script (args, valves, log)"),
              h.textarea
                .class("ew-textarea")
                .value(model.toolScriptDraft)
                .on("input", (ev) => ({ _tag: "SetToolDraft", field: "script", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Valves JSON"),
              h.input
                .class("ew-input ew-input-mono")
                .attr("type", "text")
                .value(model.toolValvesDraft)
                .on("input", (ev) => ({ _tag: "SetToolDraft", field: "valves", value: ev.value }))
            ),
            h.button.class("ew-btn").attr("type", "submit").children("Save tool")
          )
      )
    )
  )
}
