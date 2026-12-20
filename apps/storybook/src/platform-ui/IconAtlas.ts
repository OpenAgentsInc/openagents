import { Effect, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { IconName, iconPathData, type IconName as CoreIconName } from "@openagentsinc/ui"

export const ATLAS_CATEGORIES = [
  "All",
  "IDE & Code",
  "Git & Terminal",
  "Connectors & MCP",
  "File Types",
  "Media & Voice",
  "Layout & Chrome",
  "Arrows & Status"
] as const

export type AtlasCategory = (typeof ATLAS_CATEGORIES)[number]
export type AtlasDomainCategory = Exclude<AtlasCategory, "All">

export interface AtlasIconEntry {
  readonly name: string
  readonly category: AtlasDomainCategory
  readonly source: "core" | "atlas-extended"
  readonly paths: ReadonlyArray<string>
  readonly keywords: ReadonlyArray<string>
}

const CORE_CATEGORY_MAP: Partial<Record<CoreIconName, AtlasDomainCategory>> = {
  // IDE & Code
  code: "IDE & Code",
  sparkles: "IDE & Code",
  search: "IDE & Code",
  filter: "IDE & Code",
  command: "IDE & Code",
  brain: "IDE & Code",
  "square-pen": "IDE & Code",
  pencil: "IDE & Code",
  wrench: "IDE & Code",
  cpu: "IDE & Code",
  crosshair: "IDE & Code",
  keyboard: "IDE & Code",
  copy: "IDE & Code",
  trash: "IDE & Code",
  save: "IDE & Code",
  eye: "IDE & Code",
  "eye-off": "IDE & Code",
  bookmark: "IDE & Code",
  quote: "IDE & Code",

  // Git & Terminal
  terminal: "Git & Terminal",
  "git-branch": "Git & Terminal",
  "git-diff": "Git & Terminal",
  "git-commit": "Git & Terminal",
  "git-pull-request": "Git & Terminal",
  "git-fork": "Git & Terminal",
  diff: "Git & Terminal",
  rail: "Git & Terminal",
  repeat: "Git & Terminal",
  "undo-2": "Git & Terminal",
  "rotate-ccw": "Git & Terminal",
  "rotate-cw": "Git & Terminal",
  refresh: "Git & Terminal",

  // Connectors & MCP
  plug: "Connectors & MCP",
  database: "Connectors & MCP",
  cloud: "Connectors & MCP",
  globe: "Connectors & MCP",
  key: "Connectors & MCP",
  lock: "Connectors & MCP",
  shield: "Connectors & MCP",
  bot: "Connectors & MCP",
  user: "Connectors & MCP",
  users: "Connectors & MCP",
  "user-plus": "Connectors & MCP",
  rings: "Connectors & MCP",
  openagents: "Connectors & MCP",
  "credit-card": "Connectors & MCP",
  briefcase: "Connectors & MCP",
  box: "Connectors & MCP",
  send: "Connectors & MCP",
  "external-link": "Connectors & MCP",

  // File Types
  "file-text": "File Types",
  "file-code": "File Types",
  "file-spreadsheet": "File Types",
  folder: "File Types",
  "folder-plus": "File Types",
  archive: "File Types",
  paperclip: "File Types",
  table: "File Types",
  upload: "File Types",
  download: "File Types",
  inbox: "File Types",

  // Media & Voice
  mic: "Media & Voice",
  "mic-off": "Media & Voice",
  "volume-2": "Media & Voice",
  "volume-x": "Media & Voice",
  radio: "Media & Voice",
  "audio-lines": "Media & Voice",
  image: "Media & Voice",
  camera: "Media & Voice",
  play: "Media & Voice",
  stop: "Media & Voice",
  "picture-in-picture": "Media & Voice",
  sun: "Media & Voice",
  moon: "Media & Voice",
  palette: "Media & Voice",

  // Layout & Chrome
  "panel-left": "Layout & Chrome",
  "panel-right": "Layout & Chrome",
  columns: "Layout & Chrome",
  rows: "Layout & Chrome",
  layers: "Layout & Chrome",
  sliders: "Layout & Chrome",
  menu: "Layout & Chrome",
  settings: "Layout & Chrome",
  home: "Layout & Chrome",
  "more-horizontal": "Layout & Chrome",
  "maximize-2": "Layout & Chrome",
  "minimize-2": "Layout & Chrome",
  monitor: "Layout & Chrome",
  laptop: "Layout & Chrome",
  tablet: "Layout & Chrome",
  smartphone: "Layout & Chrome",
  "grid-dots": "Layout & Chrome",
  square: "Layout & Chrome",
  "square-check": "Layout & Chrome",
  hand: "Layout & Chrome",
  "mouse-pointer": "Layout & Chrome",
  pin: "Layout & Chrome",
  calendar: "Layout & Chrome"
}

const EXTENDED_ATLAS_GLYPHS: ReadonlyArray<AtlasIconEntry> = [
  // IDE & Code extended
  {
    name: "ast-tree",
    category: "IDE & Code",
    source: "atlas-extended",
    paths: ["M6 5h4v4H6z", "M14 10h4v4h-4z", "M14 17h4v4h-4z", "M8 9v10h6", "M8 12h6"],
    keywords: ["syntax", "tree", "compiler", "symbol"]
  },
  {
    name: "breakpoint-dot",
    category: "IDE & Code",
    source: "atlas-extended",
    paths: ["M12 12m-6 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0", "M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"],
    keywords: ["debugger", "lldb", "halt"]
  },
  {
    name: "regex-match",
    category: "IDE & Code",
    source: "atlas-extended",
    paths: ["M4 18h4", "M12 6v12", "M7 9l10 6", "M17 9L7 15"],
    keywords: ["pattern", "grep", "ripgrep"]
  },
  {
    name: "brace-brackets",
    category: "IDE & Code",
    source: "atlas-extended",
    paths: [
      "M8 4H6a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h2",
      "M16 4h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-2"
    ],
    keywords: ["json", "object", "block"]
  },
  {
    name: "variable-symbol",
    category: "IDE & Code",
    source: "atlas-extended",
    paths: ["M5 7l4 10l4 -10", "M15 11l4 6", "M19 11l-4 6"],
    keywords: ["symbol", "lsp", "token"]
  },

  // Git & Terminal extended
  {
    name: "git-worktree",
    category: "Git & Terminal",
    source: "atlas-extended",
    paths: ["M4 20h16", "M7 20V9l5 -5l5 5v11", "M12 9v11", "M9 13h6"],
    keywords: ["worktree", "branch", "isolated"]
  },
  {
    name: "git-merge",
    category: "Git & Terminal",
    source: "atlas-extended",
    paths: [
      "M6 6m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0",
      "M18 18m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0",
      "M6 18m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0",
      "M6 8.5v7",
      "M6 8.5c0 5 4 9.5 9.5 9.5"
    ],
    keywords: ["merge", "land", "branch"]
  },
  {
    name: "git-stash",
    category: "Git & Terminal",
    source: "atlas-extended",
    paths: ["M4 7h16", "M6 7v11a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7", "M9 12h6", "M12 9v6"],
    keywords: ["stash", "patch", "shelf"]
  },
  {
    name: "pty-prompt",
    category: "Git & Terminal",
    source: "atlas-extended",
    paths: ["M3 5h18v14H3z", "M7 10l3 2.5L7 15", "M12 15h5"],
    keywords: ["shell", "zsh", "pty", "ghostty"]
  },
  {
    name: "tmux-panes",
    category: "Git & Terminal",
    source: "atlas-extended",
    paths: ["M3 4h18v16H3z", "M12 4v16", "M12 12h9"],
    keywords: ["multiplexer", "pane", "split"]
  },

  // Connectors & MCP extended
  {
    name: "mcp-server",
    category: "Connectors & MCP",
    source: "atlas-extended",
    paths: ["M4 5h16v5H4z", "M4 14h16v5H4z", "M7 7.5h.01", "M7 16.5h.01", "M12 10v4"],
    keywords: ["mcp", "protocol", "tool-server"]
  },
  {
    name: "webhook-bolt",
    category: "Connectors & MCP",
    source: "atlas-extended",
    paths: [
      "M12 4a4 4 0 0 1 3.5 6l-3.5 6",
      "M6 16a4 4 0 1 1 4 -6.9",
      "M18 16a4 4 0 1 1 -4 6.9"
    ],
    keywords: ["callback", "event", "http"]
  },
  {
    name: "ipc-socket",
    category: "Connectors & MCP",
    source: "atlas-extended",
    paths: ["M4 12h5", "M15 12h5", "M9 8v8a3 3 0 0 0 6 0V8z"],
    keywords: ["unix", "rpc", "pipe"]
  },
  {
    name: "seatbelt-cage",
    category: "Connectors & MCP",
    source: "atlas-extended",
    paths: ["M12 3l8 3v6c0 5.2-3.4 8.4-8 9c-4.6-.6-8-3.8-8-9V6z", "M9 12l2 2l4-4"],
    keywords: ["sandbox", "mac", "policy"]
  },
  {
    name: "noise-tunnel",
    category: "Connectors & MCP",
    source: "atlas-extended",
    paths: [
      "M3 12a9 5 0 1 0 18 0a9 5 0 1 0 -18 0",
      "M7 12a5 2.8 0 1 0 10 0a5 2.8 0 1 0 -10 0"
    ],
    keywords: ["crypto", "curve25519", "wire"]
  },
  {
    name: "oauth-badge",
    category: "Connectors & MCP",
    source: "atlas-extended",
    paths: ["M12 2l3 3h4v4l3 3l-3 3v4h-4l-3 3l-3-3H5v-4l-3-3l3-3V5h4z", "M9 12l2 2l4-4"],
    keywords: ["auth", "token", "verified"]
  },

  // File Types extended
  {
    name: "file-ts",
    category: "File Types",
    source: "atlas-extended",
    paths: [
      "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
      "M14 2v6h6",
      "M7 13h4",
      "M9 13v5",
      "M16.5 13.5h-2.5v2h2.5v2.5h-2.5"
    ],
    keywords: ["typescript", "tsx", "module"]
  },
  {
    name: "file-rs",
    category: "File Types",
    source: "atlas-extended",
    paths: [
      "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
      "M14 2v6h6",
      "M8 18v-5h2.5a1.5 1.5 0 0 1 0 3H8",
      "M10.5 16l2 2",
      "M16.5 13.5h-2.5v2h2.5v2.5h-2.5"
    ],
    keywords: ["rust", "cargo", "crate"]
  },
  {
    name: "file-json",
    category: "File Types",
    source: "atlas-extended",
    paths: [
      "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
      "M14 2v6h6",
      "M9.5 12.5H8v5h1.5",
      "M14.5 12.5H16v5h-1.5"
    ],
    keywords: ["schema", "atif", "config"]
  },
  {
    name: "file-md",
    category: "File Types",
    source: "atlas-extended",
    paths: [
      "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
      "M14 2v6h6",
      "M7.5 17v-4l2 2l2-2v4",
      "M15.5 13v4",
      "M14 15.5l1.5 1.5l1.5-1.5"
    ],
    keywords: ["markdown", "mdx", "docs"]
  },
  {
    name: "file-toml",
    category: "File Types",
    source: "atlas-extended",
    paths: [
      "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
      "M14 2v6h6",
      "M8 12h8",
      "M8 16h5"
    ],
    keywords: ["cargo", "manifest", "settings"]
  },
  {
    name: "file-sql",
    category: "File Types",
    source: "atlas-extended",
    paths: [
      "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
      "M14 2v6h6",
      "M12 13m-3.5 0a3.5 1.4 0 1 0 7 0a3.5 1.4 0 1 0 -7 0",
      "M8.5 13v3.5c0 .8 1.6 1.4 3.5 1.4s3.5-.6 3.5-1.4V13"
    ],
    keywords: ["sqlite", "query", "migration"]
  },
  {
    name: "file-wasm",
    category: "File Types",
    source: "atlas-extended",
    paths: [
      "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
      "M14 2v6h6",
      "M8 13l1.5 4.5L11 14l1.5 3.5L14 13"
    ],
    keywords: ["binary", "webassembly", "module"]
  },
  {
    name: "file-diff",
    category: "File Types",
    source: "atlas-extended",
    paths: [
      "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
      "M14 2v6h6",
      "M12 11v4",
      "M10 13h4",
      "M10 18h4"
    ],
    keywords: ["patch", "hunk", "changes"]
  },

  // Media & Voice extended
  {
    name: "media-pause",
    category: "Media & Voice",
    source: "atlas-extended",
    paths: ["M7 5h3v14H7z", "M14 5h3v14h-3z"],
    keywords: ["pause", "playback", "hold"]
  },
  {
    name: "media-record",
    category: "Media & Voice",
    source: "atlas-extended",
    paths: ["M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0 -16 0", "M12 12m-3.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0"],
    keywords: ["record", "capture", "voice"]
  },
  {
    name: "media-skip-forward",
    category: "Media & Voice",
    source: "atlas-extended",
    paths: ["M5 5l10 7l-10 7z", "M19 5v14"],
    keywords: ["next", "step", "frame"]
  },
  {
    name: "voice-waveform-ring",
    category: "Media & Voice",
    source: "atlas-extended",
    paths: [
      "M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
      "M8 12v2",
      "M12 8v8",
      "M16 10v4"
    ],
    keywords: ["ptt", "realtime", "audio"]
  },

  // Layout & Chrome extended
  {
    name: "dock-bottom",
    category: "Layout & Chrome",
    source: "atlas-extended",
    paths: ["M3 4h18v16H3z", "M3 15h18"],
    keywords: ["terminal-dock", "drawer", "panel"]
  },
  {
    name: "window-traffic",
    category: "Layout & Chrome",
    source: "atlas-extended",
    paths: ["M3 5h18v14H3z", "M3 9h18", "M6 7h.01", "M9 7h.01", "M12 7h.01"],
    keywords: ["macos", "chrome", "titlebar"]
  },
  {
    name: "split-three-col",
    category: "Layout & Chrome",
    source: "atlas-extended",
    paths: ["M3 4h18v16H3z", "M9 4v16", "M15 4v16"],
    keywords: ["workbench", "tri-pane", "columns"]
  },
  {
    name: "floating-hud",
    category: "Layout & Chrome",
    source: "atlas-extended",
    paths: ["M4 6h16v12H4z", "M8 14h8", "M9 10h6"],
    keywords: ["overlay", "palette", "hud"]
  },

  // Arrows & Status extended
  {
    name: "pulse-verified",
    category: "Arrows & Status",
    source: "atlas-extended",
    paths: ["M3 12h4l2-5l4 10l2-5h6"],
    keywords: ["health", "heartbeat", "telemetry"]
  },
  {
    name: "corner-up-right",
    category: "Arrows & Status",
    source: "atlas-extended",
    paths: ["M15 14l5-5l-5-5", "M4 20v-7a4 4 0 0 1 4-4h12"],
    keywords: ["forward", "reply", "jump"]
  }
]

export const ALL_ATLAS_ICONS: ReadonlyArray<AtlasIconEntry> = [
  ...IconName.literals.map((name): AtlasIconEntry => ({
    name,
    category: CORE_CATEGORY_MAP[name] ?? "Arrows & Status",
    source: "core",
    paths: iconPathData(name),
    keywords: name.split("-")
  })),
  ...EXTENDED_ATLAS_GLYPHS
]

export const IconAtlasProps = Schema.Struct({
  initialCategory: Schema.Literals([
    "All",
    "IDE & Code",
    "Git & Terminal",
    "Connectors & MCP",
    "File Types",
    "Media & Voice",
    "Layout & Chrome",
    "Arrows & Status"
  ]),
  pairedCategory: Schema.Literals([
    "none",
    "IDE & Code",
    "Git & Terminal",
    "Connectors & MCP",
    "File Types",
    "Media & Voice",
    "Layout & Chrome",
    "Arrows & Status"
  ]),
  iconSize: Schema.Literals([14, 16, 20, 24]),
  strokeWidth: Schema.Number,
  initialQuery: Schema.String
})
export type IconAtlasProps = typeof IconAtlasProps.Type

const IconAtlasModel = Schema.Struct({
  category: Schema.Literals([
    "All",
    "IDE & Code",
    "Git & Terminal",
    "Connectors & MCP",
    "File Types",
    "Media & Voice",
    "Layout & Chrome",
    "Arrows & Status"
  ]),
  pairedCategory: Schema.Literals([
    "none",
    "IDE & Code",
    "Git & Terminal",
    "Connectors & MCP",
    "File Types",
    "Media & Voice",
    "Layout & Chrome",
    "Arrows & Status"
  ]),
  query: Schema.String,
  iconSize: Schema.Number,
  strokeWidth: Schema.Number,
  selectedName: Schema.String,
  copiedKind: Schema.NullOr(Schema.Literals(["import", "svg"])),
  syncedPropsKey: Schema.String
})

const IconAtlasMessage = UiSchema.TaggedEnum({
  SyncedProps: { propsKey: Schema.String },
  SelectedCategory: {
    category: Schema.Literals([
      "All",
      "IDE & Code",
      "Git & Terminal",
      "Connectors & MCP",
      "File Types",
      "Media & Voice",
      "Layout & Chrome",
      "Arrows & Status"
    ])
  },
  UpdatedQuery: { value: Schema.String },
  SelectedSize: { size: Schema.Number },
  SelectedStrokeWidth: { strokeWidth: Schema.Number },
  SelectedGlyph: { name: Schema.String },
  CopiedSnippet: { kind: Schema.Literals(["import", "svg"]), text: Schema.String },
  ResetCopied: {}
})

const CopyAtlasSnippetCmd = Command.make(
  "icon-atlas/CopySnippet",
  { args: { text: Schema.String }, mode: "switch" },
  ({ text }) =>
    Effect.gen(function* () {
      yield* Effect.sync(() => {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(text).catch(() => {})
        }
      })
      yield* Effect.sleep("1300 millis")
      return IconAtlasMessage.ResetCopied()
    })
)

const renderAtlasSvg = <Msg>(
  h: Html.H<Msg>,
  paths: ReadonlyArray<string>,
  size: number,
  strokeWidth: number
) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: String(size),
      height: String(size),
      fill: "none",
      stroke: "currentColor",
      "stroke-width": String(strokeWidth),
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(...paths.map((d, idx) => h.path.key(String(idx)).attr("d", d)))

const buildSvgMarkup = (entry: AtlasIconEntry, size: number, strokeWidth: number): string => {
  const pathLines = entry.paths.map((d) => `  <path d="${d}" />`).join("\n")
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">\n${pathLines}\n</svg>`
}

const buildImportSnippet = (entry: AtlasIconEntry, size: number): string =>
  entry.source === "core"
    ? `import { Icon } from "@openagentsinc/ui"\n\nIcon(h, { name: "${entry.name}", size: ${size} })`
    : `// Extended Platform Atlas glyph (${entry.category})\nrenderAtlasSvg(h, ${JSON.stringify(entry.paths)}, ${size}, 1.5)`

const makePropsKey = (p: IconAtlasProps): string =>
  `${p.initialCategory}|${p.pairedCategory}|${p.iconSize}|${p.strokeWidth}|${p.initialQuery}`

export const IconAtlasShowcase = Html.component({
  name: "IconAtlasShowcase",
  props: IconAtlasProps,
  model: IconAtlasModel,
  message: IconAtlasMessage,
  restore: false
}).make({
  init: ($) => ({
    category: $.props.initialCategory,
    pairedCategory: $.props.pairedCategory,
    query: $.props.initialQuery,
    iconSize: $.props.iconSize,
    strokeWidth: $.props.strokeWidth,
    selectedName: "openagents",
    copiedKind: null,
    syncedPropsKey: makePropsKey($.props)
  }),
  subscriptions: ({ model, props }) => {
    const nextKey = makePropsKey(props)
    if (nextKey === model.syncedPropsKey) return []
    return [
      Subscription.make("icon-atlas/sync-props", [nextKey], ([k]) =>
        Stream.succeed(IconAtlasMessage.SyncedProps({ propsKey: k }))
      )
    ]
  },
  update: {
    SyncedProps: ($, { propsKey }) =>
      $.evolve({
        category: $.props.initialCategory,
        pairedCategory: $.props.pairedCategory,
        query: $.props.initialQuery,
        iconSize: $.props.iconSize,
        strokeWidth: $.props.strokeWidth,
        syncedPropsKey: propsKey
      }),
    SelectedCategory: ($, { category }) =>
      $.evolve({ category, pairedCategory: "none" }),
    UpdatedQuery: ($, { value }) => $.evolve({ query: value }),
    SelectedSize: ($, { size }) => $.evolve({ iconSize: size }),
    SelectedStrokeWidth: ($, { strokeWidth }) => $.evolve({ strokeWidth }),
    SelectedGlyph: ($, { name }) => $.evolve({ selectedName: name, copiedKind: null }),
    CopiedSnippet: ($, { kind, text }) =>
      $.evolve({ copiedKind: kind }).run(CopyAtlasSnippetCmd.make({ text })),
    ResetCopied: ($) => $.evolve({ copiedKind: null })
  },
  view: (h, model) => {
    const q = model.query.trim().toLowerCase()
    const filtered = ALL_ATLAS_ICONS.filter((entry) => {
      const catMatch =
        model.category === "All" ||
        entry.category === model.category ||
        (model.pairedCategory !== "none" && entry.category === model.pairedCategory)
      if (!catMatch) return false
      if (q.length === 0) return true
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q) ||
        entry.keywords.some((kw) => kw.toLowerCase().includes(q))
      )
    })

    const selectedEntry =
      ALL_ATLAS_ICONS.find((e) => e.name === model.selectedName) ??
      filtered[0] ??
      ALL_ATLAS_ICONS[0]!

    const importSnippet = buildImportSnippet(selectedEntry, model.iconSize)
    const svgMarkup = buildSvgMarkup(selectedEntry, model.iconSize, model.strokeWidth)

    return h.div
      .class("w-full max-w-[1080px] mx-auto flex flex-col gap-4 text-[13px] text-[#a1a1a6]")
      .attrs({ "data-testid": "icon-atlas-showcase" })
      .children(
        // Top Controls & Search Bar
        h.div
          .class(
            "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
          )
          .children(
            h.div.class("flex flex-wrap items-center justify-between gap-3").children(
              h.div.class("flex items-center gap-2.5").children(
                h.span.class("text-[#f4f4f6] font-semibold text-[14px]").children("Platform Vector Icon Atlas"),
                h.span
                  .class(
                    "rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300"
                  )
                  .children(`${filtered.length} / ${ALL_ATLAS_ICONS.length} stroke SVGs`)
              ),

              // Size & Stroke Controls
              h.div.class("flex flex-wrap items-center gap-2").children(
                h.div
                  .class(
                    "inline-flex items-center rounded-lg border border-[rgba(255,255,255,0.08)] bg-[#000000] p-0.5 gap-0.5"
                  )
                  .children(
                    ...([14, 16, 20, 24] as const).map((sz) =>
                      h.button
                        .key(String(sz))
                        .class(
                          model.iconSize === sz
                            ? "rounded-md bg-[#18181b] px-2 py-0.5 font-mono text-[11px] text-[#f4f4f6] cursor-pointer"
                            : "rounded-md px-2 py-0.5 font-mono text-[11px] text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                        )
                        .attrs({ type: "button" })
                        .on("click", () => IconAtlasMessage.SelectedSize({ size: sz }))
                        .children(`${sz}px`)
                    )
                  ),
                h.div
                  .class(
                    "inline-flex items-center rounded-lg border border-[rgba(255,255,255,0.08)] bg-[#000000] p-0.5 gap-0.5"
                  )
                  .children(
                    ...([1.25, 1.5, 1.75, 2] as const).map((sw) =>
                      h.button
                        .key(String(sw))
                        .class(
                          model.strokeWidth === sw
                            ? "rounded-md bg-[#18181b] px-2 py-0.5 font-mono text-[11px] text-emerald-300 cursor-pointer"
                            : "rounded-md px-2 py-0.5 font-mono text-[11px] text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                        )
                        .attrs({ type: "button" })
                        .on("click", () =>
                          IconAtlasMessage.SelectedStrokeWidth({ strokeWidth: sw })
                        )
                        .children(`${sw}w`)
                    )
                  )
              )
            ),

            // Search Input
            h.div
              .class(
                "flex items-center gap-2 rounded-xl border border-[rgba(255,255,255,0.1)] bg-[#000000] px-3 py-2 focus-within:border-[rgba(255,255,255,0.24)]"
              )
              .children(
                renderAtlasSvg(h, iconPathData("search"), 15, 1.5),
                h.input
                  .class(
                    "min-w-0 flex-1 bg-transparent font-mono text-[12.5px] text-[#f4f4f6] outline-none placeholder:text-[#71717a]"
                  )
                  .attrs({
                    type: "text",
                    placeholder:
                      "Search 160 glyphs by name, category, or tag (e.g. git, mcp, file-rs, seatbelt, audio)…",
                    "aria-label": "Search icons"
                  })
                  .value(model.query)
                  .on("input", ({ value }) => IconAtlasMessage.UpdatedQuery({ value })),
                model.query.length > 0
                  ? h.button
                      .class("text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer")
                      .attrs({ type: "button", "aria-label": "Clear search" })
                      .on("click", () => IconAtlasMessage.UpdatedQuery({ value: "" }))
                      .children(renderAtlasSvg(h, iconPathData("x"), 14, 1.5))
                  : null
              ),

            // Category Tabs
            h.div.class("flex flex-wrap items-center gap-1.5").children(
              ...ATLAS_CATEGORIES.map((cat) => {
                const count =
                  cat === "All"
                    ? ALL_ATLAS_ICONS.length
                    : ALL_ATLAS_ICONS.filter((i) => i.category === cat).length
                const active =
                  model.category === cat ||
                  (model.pairedCategory !== "none" && model.pairedCategory === cat)
                return h.button
                  .key(cat)
                  .class(
                    active
                      ? "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.18)] bg-[#18181b] px-2.5 py-1 text-[12px] font-medium text-[#f4f4f6] cursor-pointer"
                      : "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#0e0e11] px-2.5 py-1 text-[12px] text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                  )
                  .attrs({ type: "button" })
                  .on("click", () => IconAtlasMessage.SelectedCategory({ category: cat }))
                  .children(
                    h.span(cat),
                    h.span
                      .class("font-mono text-[10.5px] text-[#71717a]")
                      .children(String(count))
                  )
              })
            )
          ),

        // Main Split: Icon Grid + Click-to-Inspect Drawer
        h.div.class("grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-4 items-start").children(
          // Left: Crisp Vector Grid
          filtered.length === 0
            ? h.div
                .class(
                  "rounded-xl border border-dashed border-[rgba(255,255,255,0.08)] bg-[#09090b] p-8 text-center font-mono text-[12px] text-[#71717a]"
                )
                .children(`No glyphs matching “${model.query}”.`)
            : h.div
                .class(
                  "grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 xl:grid-cols-7 gap-2 rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-3"
                )
                .attrs({ "data-testid": "icon-atlas-grid" })
                .children(
                  ...filtered.map((entry) => {
                    const isSelected = selectedEntry.name === entry.name
                    return h.button
                      .key(entry.name)
                      .class(
                        isSelected
                          ? "flex flex-col items-center justify-center gap-2 rounded-lg border border-emerald-400/50 bg-[#18181b] px-2 py-3 text-[#f4f4f6] cursor-pointer"
                          : "flex flex-col items-center justify-center gap-2 rounded-lg border border-[rgba(255,255,255,0.05)] bg-[#000000] px-2 py-3 text-[#c4c4cc] hover:border-[rgba(255,255,255,0.16)] hover:bg-[#0e0e11] hover:text-[#f4f4f6] cursor-pointer"
                      )
                      .attrs({
                        type: "button",
                        title: `${entry.name} (${entry.category})`,
                        "data-icon-name": entry.name
                      })
                      .on("click", () => IconAtlasMessage.SelectedGlyph({ name: entry.name }))
                      .children(
                        renderAtlasSvg(h, entry.paths, model.iconSize, model.strokeWidth),
                        h.span
                          .class("w-full truncate text-center font-mono text-[10px] text-[#8a8a93]")
                          .children(entry.name)
                      )
                  })
                ),

          // Right: Click-to-Inspect SVG & Import Snippet Drawer
          h.div
            .class(
              "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3 lg:sticky lg:top-4"
            )
            .attrs({ "data-testid": "icon-inspector-drawer" })
            .children(
              h.div.class("flex items-center justify-between").children(
                h.span
                  .class("font-mono text-[12.5px] font-semibold text-[#f4f4f6]")
                  .children(selectedEntry.name),
                h.span
                  .class(
                    selectedEntry.source === "core"
                      ? "rounded bg-sky-400/15 px-2 py-0.5 font-mono text-[10px] text-sky-300"
                      : "rounded bg-violet-400/15 px-2 py-0.5 font-mono text-[10px] text-violet-300"
                  )
                  .children(selectedEntry.source === "core" ? "@openagentsinc/ui" : "atlas-24x24")
              ),

              // 24x24 Pixel-Grid Preview Canvas + Multi-Size Strip
              h.div
                .class(
                  "flex items-center justify-between rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#000000] p-4"
                )
                .children(
                  h.div
                    .class(
                      "flex h-16 w-16 items-center justify-center rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#0e0e11] text-[#f4f4f6]"
                    )
                    .children(renderAtlasSvg(h, selectedEntry.paths, 36, model.strokeWidth)),
                  h.div.class("flex items-end gap-3 text-[#e4e4e7]").children(
                    ...([14, 16, 20, 24] as const).map((sz) =>
                      h.div.key(String(sz)).class("flex flex-col items-center gap-1").children(
                        renderAtlasSvg(h, selectedEntry.paths, sz, model.strokeWidth),
                        h.span.class("font-mono text-[9.5px] text-[#71717a]").children(`${sz}`)
                      )
                    )
                  )
                ),

              h.div.class("flex flex-wrap gap-1").children(
                h.span
                  .class(
                    "rounded bg-[#18181b] px-2 py-0.5 font-mono text-[10.5px] text-[#c4c4cc] border border-[rgba(255,255,255,0.06)]"
                  )
                  .children(selectedEntry.category),
                ...selectedEntry.keywords.map((kw) =>
                  h.span
                    .key(kw)
                    .class("rounded bg-[#000000] px-1.5 py-0.5 font-mono text-[10px] text-[#71717a]")
                    .children(`#${kw}`)
                )
              ),

              // Import Snippet
              h.div.class("flex flex-col gap-1.5").children(
                h.div.class("flex items-center justify-between").children(
                  h.span
                    .class("font-mono text-[10.5px] uppercase tracking-wider text-[#71717a]")
                    .children("Effect UI Snippet"),
                  h.button
                    .class(
                      "rounded border border-[rgba(255,255,255,0.12)] bg-[#18181b] px-2 py-0.5 font-mono text-[10.5px] text-[#f4f4f6] cursor-pointer"
                    )
                    .attrs({ type: "button" })
                    .on("click", () =>
                      IconAtlasMessage.CopiedSnippet({
                        kind: "import",
                        text: importSnippet
                      })
                    )
                    .children(model.copiedKind === "import" ? "Copied!" : "Copy Import")
                ),
                h.pre
                  .class(
                    "overflow-x-auto rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#000000] p-2.5 font-mono text-[11px] leading-relaxed text-[#c4c4cc]"
                  )
                  .children(importSnippet)
              ),

              // Raw SVG Markup
              h.div.class("flex flex-col gap-1.5").children(
                h.div.class("flex items-center justify-between").children(
                  h.span
                    .class("font-mono text-[10.5px] uppercase tracking-wider text-[#71717a]")
                    .children(`SVG (24×24 · stroke ${model.strokeWidth})`),
                  h.button
                    .class(
                      "rounded border border-[rgba(255,255,255,0.12)] bg-[#18181b] px-2 py-0.5 font-mono text-[10.5px] text-[#f4f4f6] cursor-pointer"
                    )
                    .attrs({ type: "button" })
                    .on("click", () =>
                      IconAtlasMessage.CopiedSnippet({
                        kind: "svg",
                        text: svgMarkup
                      })
                    )
                    .children(model.copiedKind === "svg" ? "Copied!" : "Copy SVG")
                ),
                h.pre
                  .class(
                    "max-h-[150px] overflow-auto rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#000000] p-2.5 font-mono text-[10.5px] leading-relaxed text-[#8a8a93]"
                  )
                  .children(svgMarkup)
              )
            )
        )
      )
  }
})
