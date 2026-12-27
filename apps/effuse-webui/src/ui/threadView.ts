/**
 * Darklit v2 Thread View — Full Open WebUI-Class Chat Workspace
 *
 * Includes:
 * - Multi-model Side-by-Side Arena Comparison (`+ Compare` second model!)
 * - Normalized `parent_id` Branching Tree (`‹ 1 / 2 ›`, Edit & Branch, Regenerate, Fork Chat)
 * - Collapsible Reasoning / Thinking traces (`Thought`)
 * - Hairline Tool Execution Timeline Rail (`oa-rail`)
 * - Context Token Meter + One-Click Warm-Cache Compaction + Markdown Export
 * - Slash `/` Prompt & Command Popover + `#` Knowledge & `$` Skill quick-attach chips
 * - Toggleable Right-Side Chat Controls Drawer (System Prompt, Temperature, Max Tokens, Pin, Delete)
 */
import type { Html } from "effect/ui/html"
import type { ChatMessage } from "../shared/schemas.ts"
import { renderRichMarkdown } from "./markdown.ts"
import type { WebuiModel, WebuiMsg } from "./types.ts"

export function renderRing(
  h: Html.H<WebuiMsg>,
  state: "idle" | "active" | "working" | "ok" | "alert" | "warn" | "info",
  label: string
) {
  return h.span.class("oa-ring").attrs({ "data-state": state, "aria-label": label })
}

interface ThreadTurn {
  readonly user: ChatMessage
  readonly userSiblings: ReadonlyArray<ChatMessage>
  readonly userIndex: number
  readonly parentKey: string
  readonly assistants: ReadonlyArray<ChatMessage>
  readonly assistantIndex: number
  readonly isArenaPair: boolean
}

function buildActiveTurns(model: WebuiModel): ReadonlyArray<ThreadTurn> {
  const msgs = model.messages
  if (msgs.length === 0) return []
  const childrenByParent = new Map<string, Array<ChatMessage>>()
  for (const m of msgs) {
    const key = m.parentId ?? "__root__"
    let list = childrenByParent.get(key)
    if (!list) {
      list = []
      childrenByParent.set(key, list)
    }
    list.push(m)
  }

  const turns: Array<ThreadTurn> = []
  let parentKey = "__root__"
  const visited = new Set<string>()

  while (true) {
    const candidates = (childrenByParent.get(parentKey) ?? []).filter((m) => !visited.has(m.id))
    if (candidates.length === 0) break

    const userCandidates = candidates.filter((m) => m.role === "user")
    if (userCandidates.length > 0) {
      const chosenIdx = Math.min(
        userCandidates.length - 1,
        Math.max(0, model.activeBranchByParent[parentKey] ?? userCandidates.length - 1)
      )
      const userMsg = userCandidates[chosenIdx]!
      visited.add(userMsg.id)
      const replies = (childrenByParent.get(userMsg.id) ?? []).filter((m) => m.role !== "user")
      for (const r of replies) visited.add(r.id)

      // Detect Multi-Model Arena pair (2+ replies with distinct modelIds for the same user prompt)
      const distinctModels = new Set(replies.map((r) => r.modelId))
      const isArenaPair = replies.length >= 2 && distinctModels.size >= 2
      const aIdx = Math.min(
        Math.max(0, replies.length - 1),
        Math.max(0, model.activeBranchByParent[userMsg.id] ?? replies.length - 1)
      )
      turns.push({
        user: userMsg,
        userSiblings: userCandidates,
        userIndex: chosenIdx,
        parentKey,
        assistants: replies,
        assistantIndex: aIdx,
        isArenaPair
      })

      const nextAnchor = replies[aIdx] ?? userMsg
      parentKey = nextAnchor.id
    } else {
      // Standalone compaction checkpoint or assistant message
      const nextMsg = candidates[candidates.length - 1]!
      visited.add(nextMsg.id)
      turns.push({
        user: nextMsg,
        userSiblings: [nextMsg],
        userIndex: 0,
        parentKey,
        assistants: [],
        assistantIndex: 0,
        isArenaPair: false
      })
      parentKey = nextMsg.id
    }
  }
  return turns
}

function renderAssistantCard(
  h: Html.H<WebuiMsg>,
  model: WebuiModel,
  msg: ChatMessage,
  turn: ThreadTurn,
  isArenaCard: boolean
) {
  const reasoningOpen = model.expandedReasoningIds.includes(msg.id)
  const showBranchNav = !isArenaCard && turn.assistants.length > 1

  return h.div
    .key(msg.id)
    .class(isArenaCard ? "ew-arena-card" : "ew-msg")
    .children(
      h.div.class("ew-msg-head").children(
        renderRing(
          h,
          msg.status === "streaming" ? "working" : msg.status === "error" ? "alert" : msg.isCompaction ? "info" : "ok",
          msg.modelId
        ),
        h.span.class("ew-msg-role").children(msg.isCompaction ? "Compaction" : "Assistant"),
        h.span.class("ew-val-mono").children(msg.modelId),
        msg.usage.outputTokens > 0
          ? h.span.children(`${msg.usage.outputTokens} tok${msg.usage.cachedInputTokens > 0 ? ` · ${msg.usage.cachedInputTokens} cached` : ""}`)
          : h.span.children(""),
        showBranchNav
          ? h.span.class("ew-branch-nav").children(
              h.button
                .class("ew-mini-btn")
                .attr("type", "button")
                .on("click", {
                  _tag: "SwitchBranch",
                  parentKey: turn.user.id,
                  index: Math.max(0, turn.assistantIndex - 1)
                })
                .children("‹"),
              h.span.children(`${turn.assistantIndex + 1}/${turn.assistants.length}`),
              h.button
                .class("ew-mini-btn")
                .attr("type", "button")
                .on("click", {
                  _tag: "SwitchBranch",
                  parentKey: turn.user.id,
                  index: Math.min(turn.assistants.length - 1, turn.assistantIndex + 1)
                })
                .children("›")
            )
          : h.span.class("sr-only").children("")
      ),

      // Collapsible Reasoning / Thinking Trace
      msg.reasoning.length > 0
        ? h.div.class("ew-reasoning").children(
            h.button
              .class("ew-reasoning-toggle")
              .attr("type", "button")
              .on("click", { _tag: "ToggleReasoning", messageId: msg.id })
              .children(
                renderRing(h, "info", "Thought"),
                h.span.children(reasoningOpen ? "Hide thought" : "Thought")
              ),
            reasoningOpen
              ? h.div.class("ew-reasoning-body").children(msg.reasoning)
              : h.span.class("sr-only").children("")
          )
        : h.span.class("sr-only").children(""),

      // Hairline Tool Execution Timeline Rail
      msg.steps.length > 0
        ? h.div.class("ew-rail").children(
            ...msg.steps.map((step) =>
              h.div.key(step.id).class("ew-rail-step").children(
                renderRing(h, step.status, step.name),
                h.span.class("ew-step-name").children(step.name),
                h.span.class("ew-step-arg").children(step.argsPreview),
                h.span.class("ew-step-ms").children(`${Math.round(step.durationMs)}ms`)
              )
            )
          )
        : h.span.class("sr-only").children(""),

      renderRichMarkdown(h, msg.content),

      // Action bar: Copy, Regenerate, Fork
      !msg.isCompaction && msg.status !== "streaming"
        ? h.div.class("ew-msg-actions").children(
            h.button
              .class("ew-mini-btn")
              .attr("type", "button")
              .on("click", { _tag: "CopyText", text: msg.content })
              .children("Copy"),
            h.button
              .class("ew-mini-btn")
              .attr("type", "button")
              .on("click", { _tag: "RegenerateMessage", parentUserId: turn.user.id })
              .children("Regenerate"),
            h.button
              .class("ew-mini-btn")
              .attr("type", "button")
              .on("click", { _tag: "ForkChat", messageId: msg.id })
              .children("Fork")
          )
        : h.span.class("sr-only").children("")
    )
}

export function renderThreadView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  const activeChat = model.chats.find((c) => c.id === model.activeChatId) ?? null
  const isWorking = model.activeRunId !== null || model.messages.some((m) => m.status === "streaming")
  const turns = buildActiveTurns(model)
  const estTokens = model.messages.reduce(
    (acc, m) => acc + Math.max(m.usage.inputTokens + m.usage.outputTokens, Math.ceil(m.content.length / 4)),
    0
  )

  // Live slash `/` prompt popover
  const showSlashMenu = model.composerDraft.startsWith("/") && !model.composerDraft.includes(" ")
  const slashQuery = model.composerDraft.toLowerCase()
  const matchingPrompts = showSlashMenu
    ? model.prompts.filter((p) => p.command.toLowerCase().startsWith(slashQuery))
    : []

  // Live `#` knowledge attach popover
  const showHashMenu = /(?:^|\s)#[^\s]*$/.test(model.composerDraft)
  // Live `$` skill attach popover
  const showSkillMenu = /(?:^|\s)\$[^\s]*$/.test(model.composerDraft)

  // Thread sub-header toolbar: Model Picker + Arena Compare + Token Meter + Compact + Controls
  const toolbar = h.div.class("ew-thread-toolbar").children(
    h.div.class("ew-toolbar-group").children(
      h.select
        .class("ew-value-chip")
        .attr("aria-label", "Primary model")
        .value(model.selectedModelId)
        .on("change", (ev) => ({ _tag: "SelectModel", modelId: ev.value }))
        .children(
          ...model.models.map((m) =>
            h.option.key(m.id).attr("value", m.id).children(`${m.label} (${m.pricingHint})`)
          )
        ),
      model.compareModelId !== null
        ? h.div.class("ew-toolbar-group").children(
            h.span.class("ew-val").children("vs"),
            h.select
              .class("ew-value-chip")
              .attr("aria-label", "Compare model")
              .value(model.compareModelId)
              .on("change", (ev) => ({ _tag: "SelectCompareModel", modelId: ev.value }))
              .children(
                ...model.models.map((m) => h.option.key(`cmp-${m.id}`).attr("value", m.id).children(m.label))
              ),
            h.button
              .class("ew-mini-btn")
              .attr("type", "button")
              .on("click", { _tag: "SelectCompareModel", modelId: null })
              .children("×")
          )
        : h.button
            .class("ew-mini-btn")
            .attr("type", "button")
            .on("click", { _tag: "SelectCompareModel", modelId: "openagents/pq4a-confidential" })
            .children("+ Compare")
    ),
    h.div.class("ew-toolbar-group").children(
      h.span.class("ew-val").children(`~${estTokens} tok`),
      activeChat
        ? h.button
            .class("ew-mini-btn")
            .attr("type", "button")
            .on("click", { _tag: "CompactChat" })
            .children("Compact")
        : h.span.class("sr-only").children(""),
      activeChat
        ? h.a
            .class("ew-mini-btn")
            .attrs({ href: `/api/chats/${activeChat.id}/export`, download: `${activeChat.id}.md` })
            .children("Export")
        : h.span.class("sr-only").children(""),
      h.button
        .class(model.temporaryChat ? "ew-mini-btn ew-mini-active" : "ew-mini-btn")
        .attr("type", "button")
        .on("click", { _tag: "ToggleTemporaryChat" })
        .children("Temp"),
      h.button
        .class(model.controlsDrawerOpen ? "ew-mini-btn ew-mini-active" : "ew-mini-btn")
        .attr("type", "button")
        .on("click", { _tag: "ToggleControlsDrawer" })
        .children("Controls")
    )
  )

  const composer = h.div.class("ew-composer-dock").children(
    h.div.class("ew-composer-stack").children(
      // Popovers for /, #, $
      matchingPrompts.length > 0
        ? h.div.class("ew-popover").children(
            ...matchingPrompts.map((p) =>
              h.button
                .key(p.id)
                .class("ew-popover-row")
                .attr("type", "button")
                .on("click", { _tag: "InsertPromptTemplate", content: p.content })
                .children(
                  h.span.class("ew-key").children(p.command),
                  h.span.class("ew-val").children(p.title)
                )
            )
          )
        : showHashMenu
          ? h.div.class("ew-popover").children(
              ...model.knowledgeDocs.map((d) =>
                h.button
                  .key(d.id)
                  .class("ew-popover-row")
                  .attr("type", "button")
                  .on("click", {
                    _tag: "AddAttachment",
                    item: { kind: "knowledge", name: d.title, ref: d.path }
                  })
                  .children(
                    h.span.class("ew-key").children(`#${d.title}`),
                    h.span.class("ew-val").children(d.path)
                  )
              )
            )
          : showSkillMenu
            ? h.div.class("ew-popover").children(
                ...model.skills.map((s) =>
                  h.button
                    .key(s.id)
                    .class("ew-popover-row")
                    .attr("type", "button")
                    .on("click", {
                      _tag: "AddAttachment",
                      item: { kind: "skill", name: s.name, ref: s.slug }
                    })
                    .children(
                      h.span.class("ew-key").children(`$${s.slug}`),
                      h.span.class("ew-val").children(s.summary)
                    )
                )
              )
            : h.span.class("sr-only").children(""),

      // Attached context chips
      model.composerAttachments.length > 0
        ? h.div.class("ew-attach-bar").children(
            ...model.composerAttachments.map((att, idx) =>
              h.span.key(`${att.ref}-${idx}`).class("ew-attach-chip").children(
                h.span.children(`${att.kind === "knowledge" ? "#" : att.kind === "skill" ? "$" : ""}${att.name}`),
                h.button
                  .class("ew-attach-x")
                  .attr("type", "button")
                  .on("click", { _tag: "RemoveAttachment", index: idx })
                  .children("×")
              )
            )
          )
        : h.span.class("sr-only").children(""),

      h.form
        .class("ew-composer-pill")
        .on("submit", { _tag: "SendPrompt" }, { preventDefault: true })
        .children(
          h.input
            .class("ew-composer-input")
            .attrs({
              type: "text",
              placeholder: "Ask anything · / prompt · # doc · $ skill",
              "aria-label": "Message input"
            })
            .value(model.composerDraft)
            .on("input", (ev) => ({ _tag: "SetComposerDraft", value: ev.value })),
          isWorking && model.activeRunId
            ? h.button
                .class("ew-btn")
                .attr("type", "button")
                .on("click", { _tag: "CancelRun" })
                .children("Stop")
            : h.button
                .class("ew-send-btn")
                .attrs({
                  type: "submit",
                  "aria-label": "Send",
                  ...(model.composerDraft.trim().length === 0 ? { disabled: "" } : {})
                })
                .children("↑")
        )
    )
  )

  // Right-side Chat Controls Drawer (Layer 1)
  const controlsDrawer = model.controlsDrawerOpen
    ? h.aside.class("ew-controls-drawer").attr("aria-label", "Chat controls").children(
        h.div.class("ew-section-head").children(
          h.h2.class("ew-subhead").children("Controls"),
          h.button
            .class("ew-mini-btn")
            .attr("type", "button")
            .on("click", { _tag: "ToggleControlsDrawer" })
            .children("Close")
        ),
        h.div.class("ew-field").children(
          h.label.class("ew-label").children("System prompt"),
          h.textarea
            .class("ew-textarea")
            .value(model.chatSystemPromptDraft)
            .on("input", (ev) => ({ _tag: "SetChatControlDraft", field: "systemPrompt", value: ev.value }))
        ),
        h.div.class("ew-field").children(
          h.label.class("ew-label").children("Temperature"),
          h.input
            .class("ew-input ew-input-mono")
            .attr("type", "text")
            .value(model.chatTempDraft)
            .on("input", (ev) => ({ _tag: "SetChatControlDraft", field: "temperature", value: ev.value }))
        ),
        h.div.class("ew-field").children(
          h.label.class("ew-label").children("Max tokens"),
          h.input
            .class("ew-input ew-input-mono")
            .attr("type", "text")
            .value(model.chatMaxTokensDraft)
            .on("input", (ev) => ({ _tag: "SetChatControlDraft", field: "maxTokens", value: ev.value }))
        ),
        h.button
          .class("ew-btn ew-btn-primary")
          .attr("type", "button")
          .on("click", { _tag: "SaveChatControls" })
          .children("Apply params"),
        activeChat
          ? h.div.class("ew-inline-wrap").children(
              h.button
                .class("ew-btn")
                .attr("type", "button")
                .on("click", { _tag: "TogglePinChat", chatId: activeChat.id, pinned: !activeChat.pinned })
                .children(activeChat.pinned ? "Unpin" : "Pin chat"),
              h.button
                .class("ew-btn ew-btn-danger")
                .attr("type", "button")
                .on("click", { _tag: "DeleteChat", chatId: activeChat.id })
                .children("Delete")
            )
          : h.span.class("sr-only").children("")
      )
    : h.span.class("sr-only").children("")

  // Main message body or Empty Presence Orb + Prompt Starters
  const mainBody =
    turns.length === 0
      ? h.div.class("ew-empty-stage").children(
          h.div.class("ew-orb").attr("data-working", isWorking ? "true" : "false"),
          h.h1.class("ew-empty-title").children("Effuse Workspace"),
          h.div.class("ew-starter-row").children(
            ...model.prompts.slice(0, 4).map((p) =>
              h.button
                .key(p.id)
                .class("ew-starter-chip")
                .attr("type", "button")
                .on("click", { _tag: "InsertPromptTemplate", content: p.content })
                .children(
                  h.span.class("ew-key").children(p.command),
                  h.span.class("ew-val").children(p.title)
                )
            )
          )
        )
      : h.div.class("ew-scroll").children(
          h.div.class(model.compareModelId ? "ew-measure-wide" : "ew-measure").children(
            ...turns.map((turn) => {
              if (turn.user.role !== "user") {
                return renderAssistantCard(h, model, turn.user, turn, false)
              }
              const isEditing = model.editingMessageId === turn.user.id
              return h.div.key(turn.user.id).class("ew-turn").children(
                // User message
                h.article.class("ew-msg").children(
                  h.div.class("ew-msg-head").children(
                    renderRing(h, "active", "You"),
                    h.span.class("ew-msg-role").children("You"),
                    turn.userSiblings.length > 1
                      ? h.span.class("ew-branch-nav").children(
                          h.button
                            .class("ew-mini-btn")
                            .attr("type", "button")
                            .on("click", {
                              _tag: "SwitchBranch",
                              parentKey: turn.parentKey,
                              index: Math.max(0, turn.userIndex - 1)
                            })
                            .children("‹"),
                          h.span.children(`${turn.userIndex + 1}/${turn.userSiblings.length}`),
                          h.button
                            .class("ew-mini-btn")
                            .attr("type", "button")
                            .on("click", {
                              _tag: "SwitchBranch",
                              parentKey: turn.parentKey,
                              index: Math.min(turn.userSiblings.length - 1, turn.userIndex + 1)
                            })
                            .children("›")
                        )
                      : h.span.class("sr-only").children(""),
                    ...turn.user.attachments.map((att, ai) =>
                      h.span.key(`att-${ai}`).class("ew-attach-chip").children(att.name)
                    )
                  ),
                  isEditing
                    ? h.form
                        .class("ew-stack-12")
                        .on(
                          "submit",
                          { _tag: "SubmitEditBranch", parentId: turn.user.parentId },
                          { preventDefault: true }
                        )
                        .children(
                          h.textarea
                            .class("ew-textarea")
                            .value(model.editingDraft)
                            .on("input", (ev) => ({ _tag: "SetEditingDraft", value: ev.value })),
                          h.div.class("ew-inline-wrap").children(
                            h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Branch"),
                            h.button
                              .class("ew-btn")
                              .attr("type", "button")
                              .on("click", { _tag: "CancelEditMessage" })
                              .children("Cancel")
                          )
                        )
                    : h.div.class("ew-msg-user-body").children(turn.user.content),
                  !isEditing
                    ? h.div.class("ew-msg-actions").children(
                        h.button
                          .class("ew-mini-btn")
                          .attr("type", "button")
                          .on("click", {
                            _tag: "StartEditMessage",
                            messageId: turn.user.id,
                            content: turn.user.content
                          })
                          .children("Edit"),
                        h.button
                          .class("ew-mini-btn")
                          .attr("type", "button")
                          .on("click", { _tag: "CopyText", text: turn.user.content })
                          .children("Copy")
                      )
                    : h.span.class("sr-only").children("")
                ),

                // Assistant reply (single or side-by-side Arena comparison!)
                turn.isArenaPair
                  ? h.div.class("ew-arena-grid").children(
                      ...turn.assistants.slice(-2).map((asst) => renderAssistantCard(h, model, asst, turn, true))
                    )
                  : turn.assistants[turn.assistantIndex]
                    ? renderAssistantCard(h, model, turn.assistants[turn.assistantIndex]!, turn, false)
                    : h.span.class("sr-only").children("")
              )
            })
          )
        )

  return h.div.class("ew-thread-shell").children(
    h.div.class("ew-thread-wrap").children(toolbar, mainBody, composer),
    controlsDrawer
  )
}
