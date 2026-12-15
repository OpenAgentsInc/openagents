import "./styles.css"
import { Command, Subscription, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Effect, Layer, Queue, Schema, Stream } from "effect"
import { renderTranscript } from "@openagentsinc/ui/ai"
import {
  Button,
  InlinePair,
  Input,
  RingGlyph,
  Row,
  RowList
} from "@openagentsinc/ui"
import type { ChatMessage, InferenceStats } from "@openagentsinc/shared/wire.ts"
import type {
  InspectorChatDetail,
  InspectorChatSummary,
  InspectorOverview
} from "./data.ts"

const InspectorProps = Schema.Struct({})

const InspectorModel = Schema.Struct({
  chats: Schema.Any,
  selectedId: Schema.NullOr(Schema.String),
  detail: Schema.Any,
  overview: Schema.Any,
  filter: Schema.String,
  tab: Schema.Literals(["chat", "system"])
})

const InspectorMsg = UiSchema.TaggedEnum({
  Loaded: {
    chats: Schema.Any,
    overview: Schema.Any,
    detail: Schema.Any
  },
  SelectChat: { id: Schema.String },
  SetFilter: { value: Schema.String },
  SetTab: { tab: Schema.Literals(["chat", "system"]) },
  Noop: {}
})
type InspectorMsg = typeof InspectorMsg.Type

function fmtAgo(ms: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (sec < 5) return "now"
  if (sec < 60) return `${sec}s`
  if (sec < 3600) return `${Math.floor(sec / 60)}m`
  return `${Math.floor(sec / 3600)}h`
}

function shortWords(raw: string, maxWords = 4): string {
  const words = raw.trim().replace(/\s+/g, " ").split(" ").filter(Boolean)
  if (words.length <= maxWords) return words.join(" ") || "Session"
  return `${words.slice(0, maxWords).join(" ")}…`
}

async function fetchInspectorBundle(selectedId: string | null): Promise<{
  chats: ReadonlyArray<InspectorChatSummary>
  overview: InspectorOverview | null
  detail: InspectorChatDetail | null
}> {
  const [chatsRes, ovRes] = await Promise.all([
    fetch("/api/chats"),
    fetch("/api/overview")
  ])
  const chats: ReadonlyArray<InspectorChatSummary> = chatsRes.ok
    ? ((await chatsRes.json()) as ReadonlyArray<InspectorChatSummary>)
    : []
  const overview: InspectorOverview | null = ovRes.ok
    ? ((await ovRes.json()) as InspectorOverview)
    : null
  const targetId = selectedId ?? chats[0]?.id ?? null
  let detail: InspectorChatDetail | null = null
  if (targetId) {
    const detRes = await fetch(`/api/chat?id=${encodeURIComponent(targetId)}`)
    if (detRes.ok) detail = (await detRes.json()) as InspectorChatDetail
  }
  return { chats, overview, detail }
}

const FetchBundleCmd = Command.make(
  "inspector/FetchBundle",
  { args: { selectedId: Schema.NullOr(Schema.String) }, mode: "switch" },
  ({ selectedId }) =>
    Effect.promise(async () => {
      try {
        const bundle = await fetchInspectorBundle(selectedId)
        return InspectorMsg.Loaded(bundle)
      } catch {
        return InspectorMsg.Noop()
      }
    })
)

const makePollSubscription = (selectedId: string | null) =>
  Subscription.make(
    `inspector/Poll:${selectedId ?? "default"}`,
    Stream.callback<InspectorMsg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          window.setInterval(() => {
            void fetchInspectorBundle(selectedId)
              .then((bundle) => {
                Queue.offerUnsafe(queue, InspectorMsg.Loaded(bundle))
              })
              .catch(() => {})
          }, 1500)
        ),
        (id) => Effect.sync(() => window.clearInterval(id))
      )
    )
  )

const InspectorApp = Html.component({
  name: "PsionicLocalChatsInspector",
  props: InspectorProps,
  model: InspectorModel,
  message: InspectorMsg,
  restore: false
}).make({
  init: ($) =>
    $.set({
      chats: [],
      selectedId: null,
      detail: null,
      overview: null,
      filter: "",
      tab: "chat" as const
    }).run(FetchBundleCmd.make({ selectedId: null })),

  subscriptions: ({ model }) => [makePollSubscription(model.selectedId)],

  update: {
    Loaded: ($, { chats, overview, detail }) => {
      const list = chats as ReadonlyArray<InspectorChatSummary>
      const det = detail as InspectorChatDetail | null
      const selectedId = $.model.selectedId ?? det?.id ?? list[0]?.id ?? null
      return $.evolve({
        chats: list,
        overview,
        detail: det,
        selectedId
      })
    },
    SelectChat: ($, { id }) =>
      $.evolve({ selectedId: id, tab: "chat" as const }).run(
        FetchBundleCmd.make({ selectedId: id })
      ),
    SetFilter: ($, { value }) => $.evolve({ filter: value }),
    SetTab: ($, { tab }) => $.evolve({ tab }),
    Noop: ($) => $.model
  },

  view: (h, model) => {
    const chats = (model.chats ?? []) as ReadonlyArray<InspectorChatSummary>
    const detail = (model.detail ?? null) as InspectorChatDetail | null
    const overview = (model.overview ?? null) as InspectorOverview | null
    const q = model.filter.trim().toLowerCase()
    const filteredChats = chats.filter(
      (c) =>
        q.length === 0 ||
        `${c.title} ${c.modelLabel} ${c.cwd}`.toLowerCase().includes(q)
    )
    const pq4a = overview?.pq4a ?? null
    const procCount = overview?.processes.length ?? 0

    const sidebarRows = filteredChats.map((c) => {
      const meta = c.lastTokPerSec
        ? `${c.modelLabel} · ${c.lastTokPerSec} tok/s`
        : `${c.modelLabel} · ${fmtAgo(c.updatedAtMs)}`
      return Row(h, {
        label: shortWords(c.title, 4),
        pair: {
          primary: shortWords(c.title, 4),
          muted: meta
        },
        ring: {
          state: c.active ? "running" : "idle",
          size: 9
        },
        selected: c.id === model.selectedId,
        onClick: InspectorMsg.SelectChat({ id: c.id })
      })
    })

    const rsi = detail?.rsiLoop
    const rsiStrip =
      rsi !== undefined
        ? h.div
            .class("psi-inspector-rsi-strip")
            .children(
              h.div
                .class("flex items-center gap-2.5")
                .children(
                  RingGlyph(h, {
                    state: rsi["status"] === "active" ? "running" : "semantic",
                    tone: rsi["status"] === "complete" ? "ok" : "warn",
                    size: 10
                  }),
                  InlinePair(h, {
                    primary: `RSI ${String(rsi["status"] ?? "active")}`,
                    muted:
                      typeof rsi["baselineScoreBps"] === "number" &&
                      typeof rsi["championScoreBps"] === "number"
                        ? `${(Number(rsi["baselineScoreBps"]) / 100).toFixed(1)}→${(Number(rsi["championScoreBps"]) / 100).toFixed(1)} tok/s`
                        : "Measuring baseline"
                  })
                ),
              h.span
                .class("text-xs text-muted-foreground")
                .children(
                  `${String(rsi["promotionsCount"] ?? 0)} promoted · ${String(rsi["rollbacksCount"] ?? 0)} rolled back`
                )
            )
        : null

    const mainContent =
      model.tab === "system"
        ? h.div
            .class("psi-inspector-thread-wrap")
            .children(
              h.div
                .class("psi-inspector-thread-inner space-y-6")
                .children(
                  RowList(h, {
                    label: "Local Runtime",
                    children: [
                      Row(h, {
                        label: "PQ4A Metal",
                        pair: {
                          primary: "PQ4A Metal",
                          muted: pq4a
                            ? `Ready · draft_k=${String(pq4a["draft_k"] ?? 7)}`
                            : "Busy or offline"
                        },
                        ring: { state: pq4a ? "semantic" : "idle", tone: "ok", size: 10 }
                      }),
                      Row(h, {
                        label: "Local Processes",
                        pair: {
                          primary: "Local Processes",
                          muted: `${procCount} running`
                        }
                      }),
                      Row(h, {
                        label: "RSI Loops",
                        pair: {
                          primary: "RSI Loops",
                          muted: `${overview?.rsiLoops.length ?? 0} saved`
                        }
                      }),
                      Row(h, {
                        label: "ATIF Exports",
                        pair: {
                          primary: "ATIF Exports",
                          muted: `${overview?.exportsCount ?? 0} files`
                        }
                      })
                    ]
                  }),
                  RowList(h, {
                    label: "Active Processes",
                    children: (overview?.processes ?? []).map((p) =>
                      Row(h, {
                        label: `PID ${p.pid}`,
                        pair: {
                          primary: `PID ${p.pid}`,
                          muted: `${p.cpu}% CPU · ${p.command.slice(0, 64)}`
                        }
                      })
                    )
                  })
                )
            )
        : h.div
            .class("psi-inspector-thread-wrap")
            .children(
              rsiStrip,
              h.div
                .class("psi-inspector-thread-inner")
                .children(
                  renderTranscript<InspectorMsg>(
                    h,
                    (detail?.messages ?? []) as ReadonlyArray<ChatMessage>,
                    {
                      sessionId: detail?.id,
                      running: detail?.active === true,
                      theme: "dark",
                      modelLabel: detail?.modelLabel,
                      providerLabel: detail?.providerLabel,
                      lastStats: (detail?.lastStats ?? null) as InferenceStats | null,
                      activityLogMode: "show_all"
                    }
                  )
                )
            )

    return h.div
      .class("psi-inspector-shell")
      .children(
        h.aside
          .class("psi-inspector-sidebar")
          .children(
            h.div
              .class("psi-inspector-brand")
              .children(
                h.div
                  .class("flex items-center gap-2")
                  .children(
                    RingGlyph(h, { state: "running", size: 10 }),
                    h.span.class("font-semibold text-sm").children("Local Chats")
                  ),
                h.span
                  .class("text-xs text-muted-foreground")
                  .children(`${chats.length} threads`)
              ),
            h.div
              .class("psi-inspector-search")
              .children(
                Input(h, {
                  value: model.filter,
                  placeholder: "Filter local chats…",
                  onInput: (value: string) => InspectorMsg.SetFilter({ value })
                })
              ),
            h.div
              .class("psi-inspector-list")
              .children(
                RowList(h, {
                  label: "Local Sessions",
                  dividers: false,
                  children: sidebarRows
                })
              )
          ),
        h.main
          .class("psi-inspector-main")
          .children(
            h.header
              .class("psi-inspector-topbar")
              .children(
                h.div
                  .class("min-w-0")
                  .children(
                    InlinePair(h, {
                      primary: detail ? shortWords(detail.title, 4) : "Local Chats",
                      muted: detail
                        ? `${detail.modelLabel} · ${detail.providerLabel}`
                        : "Live Inspector"
                    })
                  ),
                h.div
                  .class("flex items-center gap-2")
                  .children(
                    Button(h, {
                      children: "Transcript",
                      color: "secondary",
                      variant: model.tab === "chat" ? "soft" : "ghost",
                      size: "sm",
                      onClick: InspectorMsg.SetTab({ tab: "chat" })
                    }),
                    Button(h, {
                      children: "System",
                      color: "secondary",
                      variant: model.tab === "system" ? "soft" : "ghost",
                      size: "sm",
                      onClick: InspectorMsg.SetTab({ tab: "system" })
                    })
                  )
              ),
            mainContent
          )
      )
  }
})

const Main = Layer.effectDiscard(
  Effect.gen(function* () {
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    yield* BrowserHost.mountEffect(InspectorApp, {}, rootEl)
  })
)

Effect.runFork(Layer.launch(Main) as Effect.Effect<never, never, never>)
