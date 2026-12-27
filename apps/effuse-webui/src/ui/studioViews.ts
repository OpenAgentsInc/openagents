/**
 * Open WebUI Studio & Control-Plane Views in Darklit v2:
 * - Notes (Live Split Markdown Editor + Rendered Preview)
 * - Canvas (Interactive Dot-Grid SVG Node & Edge Graph + AI-as-Peer Live Merge)
 * - Artifacts (Full-Width Split Code + Closed-CSP Double-Iframe Preview + KV State)
 * - Automations & Durable Timers (Code-first 0-token jobs + One-shot Timers)
 * - Channels (Live Multi-User WebSocket Rooms with @assistant)
 * - Connections (OpenAgents Cloud API Key + Live Model Sync + Ollama / OpenAI-compatible)
 * - Session (Web Crypto ECDSA P-256 + HTTP 428 + Replay Kill-Switch)
 */
import type { Html } from "effect/ui/html"
import { renderRichMarkdown } from "./markdown.ts"
import { renderRing } from "./threadView.ts"
import type { WebuiModel, WebuiMsg } from "./types.ts"

export function renderNotesView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Notes"),
        h.div.class("ew-toolbar-group").children(
          h.button.class("ew-btn").attr("type", "button").on("click", { _tag: "NewNote" }).children("+ New note"),
          h.button.class("ew-btn ew-btn-primary").attr("type", "button").on("click", { _tag: "SaveNote" }).children("Save")
        )
      ),
      h.div.class("ew-note-tabs").children(
        ...model.notes.map((n) =>
          h.button
            .key(n.id)
            .class(n.id === model.selectedNoteId ? "ew-mini-btn ew-mini-active" : "ew-mini-btn")
            .attr("type", "button")
            .on("click", { _tag: "SelectNote", id: n.id })
            .children(`${n.title} · v${n.version}`)
        )
      ),
      h.div.class("ew-field").children(
        h.input
          .class("ew-input")
          .attrs({ type: "text", placeholder: "Note title" })
          .value(model.noteTitleDraft)
          .on("input", (ev) => ({ _tag: "SetNoteDraft", field: "title", value: ev.value }))
      ),
      h.div.class("ew-split").children(
        h.div.class("ew-card").children(
          h.span.class("ew-label").children("Markdown"),
          h.textarea
            .class("ew-textarea ew-textarea-tall")
            .value(model.noteMarkdownDraft)
            .on("input", (ev) => ({ _tag: "SetNoteDraft", field: "markdown", value: ev.value }))
        ),
        h.div.class("ew-card").children(
          h.span.class("ew-label").children("Live Preview"),
          renderRichMarkdown(h, model.noteMarkdownDraft)
        )
      )
    )
  )
}

export function renderCanvasView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  const board = model.canvases.find((c) => c.id === model.selectedCanvasId) ?? model.canvases[0] ?? null
  const nodes = board?.nodes ?? []
  const edges = board?.edges ?? []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const selectedNode = nodes.find((n) => n.id === model.selectedCanvasNodeId) ?? nodes[0] ?? null

  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children(board?.title ?? "Canvas"),
        h.span.class("ew-inline-pair").children(
          h.span.class("ew-key").children(`${nodes.length} nodes`),
          h.span.class("ew-val").children(`${edges.length} edges · v${board?.version ?? 1}`)
        )
      ),
      h.div.class("ew-canvas-board").children(
        h.svg
          .class("ew-canvas-svg")
          .attrs({ viewBox: "0 0 880 390", role: "img", "aria-label": "Workspace graph" })
          .children(
            ...edges.map((e) => {
              const a = byId.get(e.from)
              const b = byId.get(e.to)
              if (!a || !b) return h.g.key(e.id)
              const sameCol = Math.abs(a.x - b.x) < 40
              const x1 = sameCol ? a.x + 100 : a.x < b.x ? a.x + 200 : a.x
              const y1 = sameCol ? (a.y < b.y ? a.y + 64 : a.y) : a.y + 32
              const x2 = sameCol ? b.x + 100 : a.x < b.x ? b.x : b.x + 200
              const y2 = sameCol ? (a.y < b.y ? b.y : b.y + 64) : b.y + 32
              const mx = (x1 + x2) / 2
              return h.g.key(e.id).children(
                h.path.attrs({
                  d: sameCol ? `M ${x1} ${y1} L ${x2} ${y2}` : `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`,
                  fill: "none",
                  stroke: "var(--oa-hairline-strong)",
                  "stroke-width": "1.25"
                }),
                h.svgText
                  .attrs({
                    x: String(sameCol ? mx + 8 : mx),
                    y: String((y1 + y2) / 2 - (sameCol ? 0 : 8)),
                    fill: "var(--oa-ink-muted)",
                    "font-size": "11",
                    "text-anchor": sameCol ? "start" : "middle"
                  })
                  .children(e.label)
              )
            }),
            ...nodes.map((n) => {
              const isSel = n.id === selectedNode?.id
              const stroke =
                n.kind === "agent"
                  ? "var(--oa-sem-info)"
                  : n.kind === "data"
                    ? "var(--oa-sem-ok)"
                    : n.kind === "note"
                      ? "var(--oa-sem-warn)"
                      : "var(--oa-ink-primary)"
              return h.g
                .key(n.id)
                .class("ew-canvas-node")
                .on("click", { _tag: "SelectCanvasNode", nodeId: n.id })
                .children(
                  h.rect.attrs({
                    x: String(n.x),
                    y: String(n.y),
                    width: "200",
                    height: "64",
                    rx: "12",
                    fill: isSel ? "var(--oa-surface-2)" : "var(--oa-surface-1)",
                    stroke: isSel ? "var(--oa-ink-primary)" : "var(--oa-hairline)",
                    "stroke-width": "1"
                  }),
                  h.circle.attrs({
                    cx: String(n.x + 16),
                    cy: String(n.y + 22),
                    r: "4.5",
                    fill: "none",
                    stroke,
                    "stroke-width": "1.5"
                  }),
                  h.svgText
                    .attrs({
                      x: String(n.x + 28),
                      y: String(n.y + 26),
                      fill: "var(--oa-ink-primary)",
                      "font-size": "13",
                      "font-weight": "500"
                    })
                    .children(n.label.slice(0, 22)),
                  h.svgText
                    .attrs({
                      x: String(n.x + 14),
                      y: String(n.y + 47),
                      fill: "var(--oa-ink-muted)",
                      "font-size": "11"
                    })
                    .children(n.body.slice(0, 28))
                )
            })
          )
      ),
      h.div.class("ew-split").children(
        selectedNode
          ? h.div.class("ew-card").children(
              h.span.class("ew-inline-pair").children(
                renderRing(h, "info", selectedNode.kind),
                h.span.class("ew-key").children(selectedNode.label),
                h.span.class("ew-val").children(selectedNode.kind)
              ),
              h.p.class("ew-md-p").children(selectedNode.body)
            )
          : h.div.class("ew-card").children("Select a node"),
        h.form
          .class("ew-card")
          .on("submit", { _tag: "AddCanvasNode" }, { preventDefault: true })
          .children(
            h.h2.class("ew-subhead").children("Merge Node"),
            h.div.class("ew-inline-form").children(
              h.input
                .class("ew-input")
                .attrs({ type: "text", placeholder: "Node title" })
                .value(model.canvasNodeLabelDraft)
                .on("input", (ev) => ({ _tag: "SetCanvasDraft", field: "label", value: ev.value })),
              h.input
                .class("ew-input")
                .attrs({ type: "text", placeholder: "Details" })
                .value(model.canvasNodeBodyDraft)
                .on("input", (ev) => ({ _tag: "SetCanvasDraft", field: "body", value: ev.value })),
              h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Add")
            )
          )
      )
    )
  )
}

export function renderArtifactsView(
  h: Html.H<WebuiMsg>,
  model: WebuiModel,
  renderArtifactIframe: (h: Html.H<WebuiMsg>, model: WebuiModel, title: string) => unknown
) {
  const selected = model.artifacts.find((a) => a.id === model.selectedArtifactId) ?? model.artifacts[0] ?? null

  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Artifacts"),
        h.div.class("ew-toolbar-group").children(
          ...(["split", "preview", "code"] as const).map((mode) =>
            h.button
              .key(mode)
              .class(model.artifactSplitMode === mode ? "ew-mini-btn ew-mini-active" : "ew-mini-btn")
              .attr("type", "button")
              .on("click", { _tag: "SetArtifactSplitMode", mode })
              .children(mode === "split" ? "Split" : mode === "preview" ? "Preview" : "Code")
          )
        )
      ),
      h.div.class("ew-note-tabs").children(
        ...model.artifacts.map((art) =>
          h.button
            .key(art.id)
            .class(art.id === selected?.id ? "ew-mini-btn ew-mini-active" : "ew-mini-btn")
            .attr("type", "button")
            .on("click", { _tag: "SelectArtifact", artifactId: art.id })
            .children(`${art.title} · v${art.version}`)
        )
      ),
      h.div
        .class(model.artifactSplitMode === "split" ? "ew-split" : "ew-stack-16")
        .children(
          model.artifactSplitMode !== "code"
            ? h.div.class("ew-card").children(
                h.div.class("ew-section-head").children(
                  h.h2.class("ew-subhead").children(selected ? selected.title : "Preview"),
                  selected
                    ? h.span.class("ew-inline-pair").children(
                        h.span.class("ew-key").children(`v${selected.version}`),
                        h.span.class("ew-val").children(selected.sha256.slice(0, 10))
                      )
                    : h.span.children("")
                ),
                model.artifactViewUrl
                  ? (renderArtifactIframe(h, model, selected?.title ?? "Artifact preview") as ReturnType<Html.H<WebuiMsg>["iframe"]["children"]>)
                  : h.button
                      .class("ew-btn ew-btn-primary")
                      .attr("type", "button")
                      .on(
                        "click",
                        selected
                          ? ({ _tag: "SelectArtifact", artifactId: selected.id } satisfies WebuiMsg)
                          : ({ _tag: "SetView", view: "artifacts" } satisfies WebuiMsg)
                      )
                      .children("Load preview"),
                selected
                  ? h.pre.class("ew-code").children(`state: ${selected.stateJson}`)
                  : h.span.children("")
              )
            : h.span.class("sr-only").children(""),

          model.artifactSplitMode !== "preview"
            ? h.form
                .class("ew-card")
                .on("submit", { _tag: "SaveArtifact" }, { preventDefault: true })
                .children(
                  h.h2.class("ew-subhead").children("Artifact Source"),
                  h.div.class("ew-inline-form").children(
                    h.input
                      .class("ew-input ew-input-mono")
                      .attrs({ type: "text", placeholder: "slug" })
                      .value(model.artifactSlugDraft)
                      .on("input", (ev) => ({ _tag: "SetArtifactDraft", field: "slug", value: ev.value })),
                    h.input
                      .class("ew-input")
                      .attrs({ type: "text", placeholder: "Title" })
                      .value(model.artifactTitleDraft)
                      .on("input", (ev) => ({ _tag: "SetArtifactDraft", field: "title", value: ev.value }))
                  ),
                  h.textarea
                    .class("ew-textarea ew-textarea-tall")
                    .value(model.artifactHtmlDraft)
                    .on("input", (ev) => ({ _tag: "SetArtifactDraft", field: "html", value: ev.value })),
                  h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Save & reload")
                )
            : h.span.class("sr-only").children("")
        )
    )
  )
}

export function renderAutomationsView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Automations"),
        h.span.class("ew-inline-pair").children(
          h.span.class("ew-key").children(`${model.automations.length} jobs`),
          h.span.class("ew-val").children(`${model.timers.length} timers`)
        )
      ),
      h.div.class("ew-split").children(
        h.div.class("ew-stack-16").children(
          ...model.automations.map((auto) =>
            h.div.key(auto.id).class("ew-card").children(
              h.div.class("ew-section-head").children(
                h.span.class("ew-inline-pair").children(
                  renderRing(
                    h,
                    model.autoRunningId === auto.id
                      ? "working"
                      : auto.lastStatus === "silent"
                        ? "ok"
                        : auto.lastStatus === "escalated"
                          ? "info"
                          : auto.lastStatus === "error"
                            ? "alert"
                            : "idle",
                    auto.lastStatus
                  ),
                  h.span.class("ew-key").children(auto.name),
                  h.span.class("ew-val").children(auto.schedule)
                ),
                h.button
                  .class("ew-btn")
                  .attr("type", "button")
                  .on("click", { _tag: "RunAutomation", id: auto.id })
                  .children("Run now")
              ),
              h.div.class("ew-inline-pair").children(
                h.span.class("ew-key").children(auto.lastStatus),
                h.span.class("ew-val").children(`${auto.lastTokens} tokens · ${auto.runCount} runs`)
              ),
              h.pre.class("ew-code").children(auto.lastOutput || auto.stateJson)
            )
          ),
          h.div.class("ew-card").children(
            h.h2.class("ew-subhead").children("One-Shot Timers"),
            h.form
              .class("ew-inline-form")
              .on("submit", { _tag: "CreateTimer" }, { preventDefault: true })
              .children(
                h.input
                  .class("ew-input")
                  .attrs({ type: "text", placeholder: "Reminder label" })
                  .value(model.timerLabelDraft)
                  .on("input", (ev) => ({ _tag: "SetTimerDraft", field: "label", value: ev.value })),
                h.input
                  .class("ew-input ew-input-mono ew-input-compact")
                  .attrs({ type: "text", placeholder: "60" })
                  .value(model.timerDelayDraft)
                  .on("input", (ev) => ({ _tag: "SetTimerDraft", field: "delay", value: ev.value })),
                h.button.class("ew-btn").attr("type", "submit").children("Schedule")
              ),
            h.div.class("ew-row-list").children(
              ...model.timers.map((t) =>
                h.div.key(t.id).class("ew-row").children(
                  renderRing(h, t.status === "pending" ? "warn" : "ok", t.status),
                  h.span.class("ew-inline-pair").children(
                    h.span.class("ew-key").children(t.label),
                    h.span.class("ew-val").children(t.dueAtIso.slice(11, 19) + "Z")
                  )
                )
              )
            )
          )
        ),

        h.form
          .class("ew-card")
          .on("submit", { _tag: "SaveAutomation" }, { preventDefault: true })
          .children(
            h.h2.class("ew-subhead").children("New Automation"),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Name"),
              h.input
                .class("ew-input")
                .attr("type", "text")
                .value(model.autoNameDraft)
                .on("input", (ev) => ({ _tag: "SetAutomationDraft", field: "name", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Schedule"),
              h.input
                .class("ew-input ew-input-mono")
                .attr("type", "text")
                .value(model.autoScheduleDraft)
                .on("input", (ev) => ({ _tag: "SetAutomationDraft", field: "schedule", value: ev.value }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Script"),
              h.textarea
                .class("ew-textarea")
                .value(model.autoScriptDraft)
                .on("input", (ev) => ({ _tag: "SetAutomationDraft", field: "script", value: ev.value }))
            ),
            h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Create job")
          )
      )
    )
  )
}

export function renderChannelsView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  const activeChannel = model.channels.find((c) => c.id === model.selectedChannelId) ?? model.channels[0] ?? null
  return h.div.class("ew-thread-wrap").children(
    h.div.class("ew-thread-toolbar").children(
      h.div.class("ew-toolbar-group").children(
        ...model.channels.map((ch) =>
          h.button
            .key(ch.id)
            .class(ch.id === activeChannel?.id ? "ew-mini-btn ew-mini-active" : "ew-mini-btn")
            .attr("type", "button")
            .on("click", { _tag: "SelectChannel", channelId: ch.id })
            .children(ch.name)
        )
      ),
      h.span.class("ew-val").children(activeChannel?.description ?? "")
    ),
    h.div.class("ew-scroll").children(
      h.div.class("ew-measure").children(
        ...model.channelMessages.map((m) =>
          h.article.key(m.id).class("ew-msg").children(
            h.div.class("ew-msg-head").children(
              renderRing(h, m.role === "assistant" ? "ok" : "active", m.author),
              h.span.class("ew-msg-role").children(m.author),
              h.span.children(m.createdAtIso.slice(11, 19) + "Z")
            ),
            renderRichMarkdown(h, m.content)
          )
        )
      )
    ),
    h.div.class("ew-composer-dock").children(
      h.form
        .class("ew-composer-pill")
        .on("submit", { _tag: "SendChannelMessage" }, { preventDefault: true })
        .children(
          h.input
            .class("ew-composer-input")
            .attrs({
              type: "text",
              placeholder: `Message ${activeChannel?.name ?? "#general"} · mention @assistant`
            })
            .value(model.channelDraft)
            .on("input", (ev) => ({ _tag: "SetChannelDraft", value: ev.value })),
          h.button.class("ew-send-btn").attr("type", "submit").attr("aria-label", "Send").children("↑")
        )
    )
  )
}

export function renderConnectionsView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  const c = model.connections
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Connections"),
        h.span.class("ew-status-line").children(
          renderRing(h, c.openagentsKeyConfigured ? "ok" : "warn", "API"),
          h.span.children(c.openagentsKeyConfigured ? "Cloud active" : "Offline sim")
        )
      ),
      h.form
        .class("ew-card")
        .on("submit", { _tag: "SaveConnections" }, { preventDefault: true })
        .children(
          h.h2.class("ew-subhead").children("OpenAgents Cloud API"),
          h.div.class("ew-inline-pair").children(
            h.span.class("ew-key").children("Current key"),
            h.span.class("ew-val").children(c.openagentsKeyMasked)
          ),
          h.div.class("ew-field").children(
            h.label.class("ew-label").children("API Base URL"),
            h.input
              .class("ew-input ew-input-mono")
              .attr("type", "text")
              .value(model.connOaBaseDraft)
              .on("input", (ev) => ({ _tag: "SetConnectionDraft", field: "oaBase", value: ev.value }))
          ),
          h.div.class("ew-field").children(
            h.label.class("ew-label").children("OpenAgents API Key (oa_...)"),
            h.input
              .class("ew-input ew-input-mono")
              .attrs({ type: "password", placeholder: "Paste oa_... key to enable live Gemini / PQ4A SSE" })
              .value(model.connOaKeyDraft)
              .on("input", (ev) => ({ _tag: "SetConnectionDraft", field: "oaKey", value: ev.value }))
          ),
          h.h2.class("ew-subhead").children("Local / OpenAI-Compatible"),
          h.div.class("ew-field").children(
            h.label.class("ew-label").children("Ollama Base URL"),
            h.input
              .class("ew-input ew-input-mono")
              .attrs({ type: "text", placeholder: "http://127.0.0.1:11434" })
              .value(model.connOllamaBaseDraft)
              .on("input", (ev) => ({ _tag: "SetConnectionDraft", field: "ollamaBase", value: ev.value }))
          ),
          h.div.class("ew-field").children(
            h.label.class("ew-label").children("Custom OpenAI-Compatible URL"),
            h.input
              .class("ew-input ew-input-mono")
              .attrs({ type: "text", placeholder: "https://.../v1" })
              .value(model.connCustomBaseDraft)
              .on("input", (ev) => ({ _tag: "SetConnectionDraft", field: "customBase", value: ev.value }))
          ),
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Deferred tool search"),
              h.span.class("ew-val").children(c.deferredToolSearch ? "On" : "Off")
            ),
            h.button
              .class("ew-mini-btn")
              .attr("type", "button")
              .on("click", { _tag: "ToggleDeferredToolSearch" })
              .children("Toggle")
          ),
          h.div.class("ew-inline-wrap").children(
            h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Save connections"),
            h.button.class("ew-btn").attr("type", "button").on("click", { _tag: "SyncLiveModels" }).children("Sync models")
          )
        )
    )
  )
}

export function renderSessionView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  const s = model.session
  const ringState = s.status === "revoked" ? "alert" : s.bound ? "ok" : s.authenticated ? "warn" : "idle"
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Session"),
        h.span.class("ew-status-line").children(
          renderRing(h, ringState, s.status),
          h.span.children(s.bound ? "Bound" : s.status === "revoked" ? "Revoked" : s.authenticated ? "Unbound" : "Logged out")
        )
      ),
      h.div.class("ew-card").children(
        h.div.class("ew-row-list").children(
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Device key"),
              h.span.class("ew-val").children(s.deviceKeyFingerprint ?? "Not bound")
            )
          ),
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Rotations"),
              h.span.class("ew-val").children(String(s.rotationCount))
            )
          ),
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Replays blocked"),
              h.span.class("ew-val").children(String(s.replayBlockedCount))
            )
          ),
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Permissions"),
              h.span.class("ew-val").children(model.permissionMode === "allow-all" ? "Allow all" : "Ask")
            )
          ),
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Credits"),
              h.span.class("ew-val").children(model.creditBalanceFormatted)
            )
          )
        ),
        model.sessionNotice
          ? h.div.class("ew-status-line").children(model.sessionNotice)
          : h.span.class("sr-only").children(""),
        h.div.class("ew-inline-wrap").children(
          !s.authenticated
            ? h.button.class("ew-btn ew-btn-primary").attr("type", "button").on("click", { _tag: "LoginSession" }).children("Log in")
            : h.button.class("ew-btn").attr("type", "button").on("click", { _tag: "LogoutSession" }).children("Log out"),
          h.button
            .class(s.authenticated && !s.bound ? "ew-btn ew-btn-primary" : "ew-btn")
            .attr("type", "button")
            .on("click", { _tag: "BindDeviceKey" })
            .children("Bind device"),
          h.button.class("ew-btn").attr("type", "button").on("click", { _tag: "RotateSessionToken" }).children("Rotate token"),
          h.button.class("ew-btn ew-btn-danger").attr("type", "button").on("click", { _tag: "SimulateReplayAttack" }).children("Test replay")
        )
      )
    )
  )
}
