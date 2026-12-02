import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "../Icon.ts"
import type { UiSlot } from "../types.ts"

/* ============================================================================
 * 1. Quick-Entry Spotlight Card (ported from OpenDesktop quick.tsx)
 * ========================================================================== */

export type QuickEntryMode = "chat" | "code"

export interface DesktopQuickEntryOptions<Msg> {
  readonly prompt: string
  readonly mode: QuickEntryMode
  readonly lastSubmitted?: string | null | undefined
  readonly onInput: (value: string) => Msg
  readonly onToggleMode: () => Msg
  readonly onSubmit: () => Msg
  readonly onClear: () => Msg
}

export const DesktopQuickEntry = <Msg>(
  h: Html.H<Msg>,
  options: DesktopQuickEntryOptions<Msg>
) =>
  h.div.class("dk-spotlight").attrs({ "data-testid": "dk-quick-entry", "data-mode": options.mode }).children(
    h.div.class("flex items-center justify-between gap-2").children(
      h.div.class("flex items-center gap-2").children(
        h.span.class("dk-working-mark"),
        h.span.class("text-xs font-semibold").children("Quick Entry"),
        h.button
          .class("dk-pill dk-pill-accent dk-focus-ring")
          .attrs({
            type: "button",
            "data-testid": "dk-quick-mode-toggle"
          })
          .on("click", () => options.onToggleMode())
          .children(
            Icon(h, { name: options.mode === "code" ? "code" : "message-square", size: 11 }),
            h.span(options.mode === "code" ? "Code mode" : "Chat mode")
          )
      ),
      h.span.class("text-[11px] opacity-65").children("Press Tab to switch mode")
    ),
    h.input
      .class("dk-spotlight-input")
      .attrs({
        type: "text",
        placeholder:
          options.mode === "code"
            ? "Describe a code task in the active repo..."
            : "Ask anything across your desktop workspace...",
        "aria-label": "Quick entry prompt",
        "data-testid": "dk-quick-input"
      })
      .value(options.prompt)
      .on("input", ({ value }) => options.onInput(value))
      .on("keydown", (evt) => {
        if (evt.key === "Tab") {
          return options.onToggleMode()
        }
        if (evt.key === "Enter" && options.prompt.trim().length > 0) {
          return options.onSubmit()
        }
        if (evt.key === "Escape") {
          return options.onClear()
        }
        return undefined
      }),
    h.div.class("flex flex-wrap items-center justify-between gap-2 border-t pt-2.5").attrs({
      style: "border-color: var(--dk-border-subtle)"
    }).children(
      h.div.class("flex items-center gap-2 text-[11px] opacity-75").children(
        h.span.class("inline-flex items-center gap-1").children(h.span.class("dk-kbd").children("Tab"), h.span("Mode")),
        h.span.class("inline-flex items-center gap-1").children(h.span.class("dk-kbd").children("↵"), h.span("Send")),
        h.span.class("inline-flex items-center gap-1").children(h.span.class("dk-kbd").children("Esc"), h.span("Clear"))
      ),
      h.button
        .class("dk-btn dk-btn-accent dk-focus-ring")
        .attrs({
          type: "button",
          disabled: options.prompt.trim().length === 0 ? "" : undefined,
          "data-testid": "dk-quick-submit"
        })
        .on("click", () => options.onSubmit())
        .children(Icon(h, { name: "send", size: 12 }), h.span("Launch"))
    ),
    options.lastSubmitted !== undefined && options.lastSubmitted !== null
      ? h.div
          .key("quick-last-submitted")
          .class("text-xs opacity-75")
          .attrs({ "data-testid": "dk-quick-last" })
          .children(`Last launched: ${options.lastSubmitted}`)
      : null
  )

/* ============================================================================
 * 2. Command Palette (ported from OpenDesktop CommandPalette.tsx)
 * ========================================================================== */

export interface DesktopCommandItem {
  readonly id: string
  readonly group: "Actions" | "Threads" | "Outline"
  readonly label: string
  readonly subtitle?: string | undefined
  readonly shortcut?: string | undefined
  readonly icon: IconName
}

export interface DesktopCommandPaletteOptions<Msg> {
  readonly query: string
  readonly selectedIndex: number
  readonly items: ReadonlyArray<DesktopCommandItem>
  readonly lastTriggered?: string | null | undefined
  readonly onQueryChange: (query: string) => Msg
  readonly onMoveSelection: (nextIndex: number) => Msg
  readonly onSelect: (item: DesktopCommandItem) => Msg
}

export const DesktopCommandPalette = <Msg>(
  h: Html.H<Msg>,
  options: DesktopCommandPaletteOptions<Msg>
) => {
  const q = options.query.trim().toLowerCase()
  const filtered =
    q.length === 0
      ? options.items
      : options.items.filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            item.group.toLowerCase().includes(q) ||
            (item.subtitle?.toLowerCase().includes(q) ?? false)
        )
  const clampedIndex = filtered.length === 0 ? 0 : Math.min(options.selectedIndex, filtered.length - 1)
  const groups: ReadonlyArray<DesktopCommandItem["group"]> = ["Actions", "Threads", "Outline"]

  return h.div.class("dk-palette").attrs({ "data-testid": "dk-command-palette" }).children(
    h.div.class("dk-palette-head").children(
      Icon(h, { name: "search", size: 15 }),
      h.input
        .class("dk-palette-input")
        .attrs({
          type: "text",
          placeholder: "Search commands, threads, or outline headings...",
          "aria-label": "Command palette search",
          "data-testid": "dk-palette-input"
        })
        .value(options.query)
        .on("input", ({ value }) => options.onQueryChange(value))
        .on("keydown", (evt) => {
          if (filtered.length === 0) return undefined
          if (evt.key === "ArrowDown") {
            return options.onMoveSelection((clampedIndex + 1) % filtered.length)
          }
          if (evt.key === "ArrowUp") {
            return options.onMoveSelection((clampedIndex - 1 + filtered.length) % filtered.length)
          }
          if (evt.key === "Enter") {
            const target = filtered[clampedIndex]
            return target !== undefined ? options.onSelect(target) : undefined
          }
          return undefined
        }),
      h.span.class("dk-kbd").children("⌘K")
    ),
    h.div.class("dk-palette-list").attrs({ role: "listbox", "data-testid": "dk-palette-list" }).children(
      filtered.length === 0
        ? h.div.key("palette-empty").class("px-3 py-6 text-center text-xs opacity-65").children(
            `No matching commands for "${options.query}"`
          )
        : groups.flatMap((group) => {
            const groupItems = filtered.filter((item) => item.group === group)
            if (groupItems.length === 0) return []
            return [
              h.div.key(`pg-${group}`).class("dk-palette-group").children(group),
              ...groupItems.map((item) => {
                const flatIdx = filtered.indexOf(item)
                return h.button
                  .key(`pi-${item.id}`)
                  .class("dk-palette-row dk-focus-ring")
                  .attrs({
                    type: "button",
                    role: "option",
                    "aria-selected": flatIdx === clampedIndex ? "true" : "false",
                    "data-selected": flatIdx === clampedIndex ? "true" : "false",
                    "data-testid": `dk-palette-item-${item.id}`
                  })
                  .on("click", () => options.onSelect(item))
                  .children(
                    h.span.class("inline-flex items-center gap-2 min-w-0").children(
                      Icon(h, { name: item.icon, size: 13 }),
                      h.span.class("truncate font-medium").children(item.label),
                      item.subtitle !== undefined
                        ? h.span.class("truncate text-xs opacity-60").children(item.subtitle)
                        : null
                    ),
                    item.shortcut !== undefined
                      ? h.span.key(`sc-${item.id}`).class("dk-kbd shrink-0").children(item.shortcut)
                      : null
                  )
              })
            ]
          })
    ),
    options.lastTriggered !== undefined && options.lastTriggered !== null
      ? h.div
          .key("palette-last")
          .class("border-t px-3.5 py-2 text-xs opacity-75")
          .attrs({
            style: "border-color: var(--dk-border-subtle)",
            "data-testid": "dk-palette-last"
          })
          .children(`Executed: ${options.lastTriggered}`)
      : null
  )
}

/* ============================================================================
 * 3. Find-in-Page Bar (ported from OpenDesktop FindBar.tsx)
 * ========================================================================== */

export interface DesktopFindBarOptions<Msg> {
  readonly query: string
  readonly activeIndex: number
  readonly sampleText: string
  readonly onQueryChange: (query: string) => Msg
  readonly onPrev: () => Msg
  readonly onNext: () => Msg
  readonly onClear: () => Msg
}

export const countFindMatches = (sampleText: string, query: string): number => {
  const q = query.trim().toLowerCase()
  if (q.length === 0) return 0
  const haystack = sampleText.toLowerCase()
  let count = 0
  let pos = 0
  while (pos <= haystack.length - q.length) {
    const found = haystack.indexOf(q, pos)
    if (found === -1) break
    count += 1
    pos = found + q.length
  }
  return count
}

export const DesktopFindBar = <Msg>(
  h: Html.H<Msg>,
  options: DesktopFindBarOptions<Msg>
) => {
  const total = countFindMatches(options.sampleText, options.query)
  const active = total === 0 ? 0 : ((options.activeIndex % total) + total) % total + 1

  // Render highlighted segments cleanly
  const segments: Array<UiSlot<Msg>> = []
  const q = options.query.trim()
  if (q.length === 0 || total === 0) {
    segments.push(h.span.key("seg-plain").children(options.sampleText))
  } else {
    const lower = options.sampleText.toLowerCase()
    const needle = q.toLowerCase()
    let cursor = 0
    let matchIdx = 0
    while (cursor < options.sampleText.length) {
      const hit = lower.indexOf(needle, cursor)
      if (hit === -1) {
        segments.push(h.span.key(`tail-${cursor}`).children(options.sampleText.slice(cursor)))
        break
      }
      if (hit > cursor) {
        segments.push(h.span.key(`pre-${cursor}`).children(options.sampleText.slice(cursor, hit)))
      }
      matchIdx += 1
      segments.push(
        h.mark
          .key(`hit-${matchIdx}`)
          .class(matchIdx === active ? "dk-find-mark dk-find-mark--active" : "dk-find-mark")
          .children(options.sampleText.slice(hit, hit + q.length))
      )
      cursor = hit + q.length
    }
  }

  return h.div.class("flex flex-col gap-3").attrs({ "data-testid": "dk-findbar-wrap" }).children(
    h.div.class("dk-findbar").children(
      Icon(h, { name: "search", size: 14 }),
      h.input
        .class("dk-findbar-input dk-focus-ring")
        .attrs({
          type: "text",
          placeholder: "Find in conversation...",
          "aria-label": "Find in conversation",
          "data-testid": "dk-find-input"
        })
        .value(options.query)
        .on("input", ({ value }) => options.onQueryChange(value))
        .on("keydown", (evt) => {
          if (evt.key === "Enter") {
            return evt.shift ? options.onPrev() : options.onNext()
          }
          if (evt.key === "Escape") {
            return options.onClear()
          }
          return undefined
        }),
      h.span
        .class(total === 0 && q.length > 0 ? "dk-pill dk-pill-danger" : "dk-pill")
        .attrs({ "data-testid": "dk-find-count" })
        .children(`${active} / ${total}`),
      h.button
        .class("dk-btn dk-btn-ghost dk-btn-icon dk-focus-ring")
        .attrs({
          type: "button",
          "aria-label": "Previous match",
          disabled: total === 0 ? "" : undefined,
          "data-testid": "dk-find-prev"
        })
        .on("click", () => options.onPrev())
        .children(Icon(h, { name: "arrow-up", size: 13 })),
      h.button
        .class("dk-btn dk-btn-ghost dk-btn-icon dk-focus-ring")
        .attrs({
          type: "button",
          "aria-label": "Next match",
          disabled: total === 0 ? "" : undefined,
          "data-testid": "dk-find-next"
        })
        .on("click", () => options.onNext())
        .children(Icon(h, { name: "arrow-down", size: 13 })),
      h.button
        .class("dk-btn dk-btn-ghost dk-btn-icon dk-focus-ring")
        .attrs({ type: "button", "aria-label": "Clear find", "data-testid": "dk-find-clear" })
        .on("click", () => options.onClear())
        .children(Icon(h, { name: "x", size: 13 }))
    ),
    h.div
      .class("dk-mcp-card text-xs leading-relaxed")
      .attrs({ "data-testid": "dk-find-preview" })
      .children(...segments)
  )
}

/* ============================================================================
 * 4. Approval & AskUserQuestion Dock (ported from Desktop spec)
 * ========================================================================== */

export type ApprovalDecision = "pending" | "denied" | "once" | "session"

export interface DesktopApprovalDockOptions<Msg> {
  readonly toolName: string
  readonly command: string
  readonly cwd: string
  readonly risk: "low" | "medium" | "high"
  readonly decision: ApprovalDecision
  readonly questionTitle: string
  readonly questionOptions: ReadonlyArray<{ readonly id: string; readonly label: string; readonly hint: string }>
  readonly pickedOptionId: string | null
  readonly onDecide: (decision: ApprovalDecision) => Msg
  readonly onPickOption: (id: string) => Msg
}

export const DesktopApprovalDock = <Msg>(
  h: Html.H<Msg>,
  options: DesktopApprovalDockOptions<Msg>
) =>
  h.div.class("grid gap-4 md:grid-cols-2").attrs({ "data-testid": "dk-approval-grid" }).children(
    // Tool Execution Approval Card
    h.section.class("dk-approval-card").attrs({ "data-testid": "dk-approval-card" }).children(
      h.header.class("dk-approval-head").children(
        h.div.class("flex items-center gap-2").children(
          Icon(h, { name: "shield", size: 15 }),
          h.span.class("text-xs font-semibold").children(`Allow ${options.toolName}?`)
        ),
        h.span
          .class(
            options.risk === "high"
              ? "dk-pill dk-pill-danger"
              : options.risk === "medium"
                ? "dk-pill dk-pill-warning"
                : "dk-pill dk-pill-success"
          )
          .children(`${options.risk} risk`)
      ),
      h.div.class("dk-approval-body").children(
        h.div.class("flex items-center gap-2 text-[11px] opacity-75").children(
          Icon(h, { name: "folder", size: 12 }),
          h.span.class("font-mono").children(options.cwd)
        ),
        h.pre.class("dk-tool-pre").children(options.command),
        options.decision === "pending"
          ? h.div.key("app-actions").class("flex flex-wrap items-center justify-end gap-2 pt-1").children(
              h.button
                .class("dk-btn dk-btn-danger dk-focus-ring")
                .attrs({ type: "button", "data-testid": "dk-approve-deny" })
                .on("click", () => options.onDecide("denied"))
                .children("Deny"),
              h.button
                .class("dk-btn dk-focus-ring")
                .attrs({ type: "button", "data-testid": "dk-approve-once" })
                .on("click", () => options.onDecide("once"))
                .children("Allow once"),
              h.button
                .class("dk-btn dk-btn-accent dk-focus-ring")
                .attrs({ type: "button", "data-testid": "dk-approve-session" })
                .on("click", () => options.onDecide("session"))
                .children("Allow for session")
            )
          : h.div
              .key("app-resolved")
              .class("flex items-center justify-between gap-2 pt-1")
              .attrs({ "data-testid": "dk-approval-status" })
              .children(
                h.span
                  .class(options.decision === "denied" ? "dk-pill dk-pill-danger" : "dk-pill dk-pill-success")
                  .children(
                    options.decision === "denied"
                      ? "Denied by user"
                      : options.decision === "once"
                        ? "Allowed once"
                        : "Allowed for this session"
                  ),
                h.button
                  .class("dk-btn dk-btn-ghost dk-focus-ring")
                  .attrs({ type: "button", "data-testid": "dk-approval-reset" })
                  .on("click", () => options.onDecide("pending"))
                  .children("Reset")
              )
      )
    ),

    // AskUserQuestion Card
    h.section.class("dk-approval-card").attrs({ "data-testid": "dk-question-card" }).children(
      h.header.class("dk-approval-head").children(
        h.div.class("flex items-center gap-2").children(
          Icon(h, { name: "sparkles", size: 15 }),
          h.span.class("text-xs font-semibold").children("Clarification Needed")
        ),
        h.span.class("dk-pill").children("Single choice")
      ),
      h.div.class("dk-approval-body").children(
        h.div.class("text-xs font-medium").children(options.questionTitle),
        h.div.class("flex flex-col gap-2").children(
          options.questionOptions.map((opt) =>
            h.button
              .key(`qopt-${opt.id}`)
              .class("dk-question-option dk-focus-ring")
              .attrs({
                type: "button",
                "data-picked": options.pickedOptionId === opt.id ? "true" : "false",
                "data-testid": `dk-question-opt-${opt.id}`
              })
              .on("click", () => options.onPickOption(opt.id))
              .children(
                h.div.class("flex flex-col gap-0.5").children(
                  h.span.class("text-xs font-semibold").children(opt.label),
                  h.span.class("text-[11px] opacity-70").children(opt.hint)
                ),
                options.pickedOptionId === opt.id
                  ? h.span.key(`picked-${opt.id}`).class("dk-pill dk-pill-accent").children("Selected")
                  : null
              )
          )
        )
      )
    )
  )
