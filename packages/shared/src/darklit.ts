/**
 * Darklit colour and type values for self-contained HTML documents built in
 * this package (inline `html_render` frames, MCP App documents, decision
 * surfaces). Darklit is the only OpenAgents theme. There is no light mode.
 *
 * `@openagentsinc/ui` depends on this package, not the other way round, so the
 * values are repeated here. `packages/ui/tests/darklit-shared.test.ts` fails if
 * they differ from `DARKLIT_TOKENS` in `@openagentsinc/ui/tokens`, which is in
 * turn checked against `docs/design/tokens.limit.css`. Never type them by hand
 * anywhere else.
 */
export const DARKLIT = {
  void: "#000000",
  surface0: "#09090b",
  surface1: "#0e0e11",
  surface2: "#141418",
  surface3: "#1c1c21",
  hairlineSubtle: "rgba(255, 255, 255, 0.05)",
  hairline: "rgba(255, 255, 255, 0.08)",
  hairlineStrong: "rgba(255, 255, 255, 0.16)",
  inkPrimary: "#f5f5f7",
  inkBody: "#a1a1a6",
  inkMuted: "#78787e",
  inkFaint: "#48484d",
  inkInverse: "#09090b",
  semOk: "#4ade80",
  semAlert: "#f06458",
  semInfo: "#7aa2c4",
  semWarn: "#f59e0b",
  synKeyword: "#c4a7e7",
  synString: "#86d4a4",
  synNumber: "#e6b673",
  synType: "#7aa2c4",
  synFn: "#a9c4dc",
  synProperty: "#d4d4dc",
  synVariable: "#f0857b",
  synOperator: "#8e8e98",
  synComment: "#78787e",
  fontSans:
    '"Inter Variable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  fontMono: '"JetBrains Mono", "Commit Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  radiusControl: "8px",
  radiusCard: "12px"
} as const

/**
 * The fixed-viewport rule for a document we write in full: `html` never
 * scrolls or bounces and `body` is the one fixed, full-size scroll container
 * painted `#000000` (docs/design/DESIGN-SYSTEM.md §4.1).
 */
export const DARKLIT_FIXED_VIEWPORT_CSS =
  `html{height:100%;overflow:hidden;overscroll-behavior:none;background:${DARKLIT.void};}` +
  `body{position:fixed;inset:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:none;background:${DARKLIT.void};}`

/**
 * The rule for a frame whose content is not ours, or whose height the host
 * measures (auto-sized inline frames): keep the document's own scrolling, but
 * never bounce and never show a ground other than `#000000`.
 */
export const DARKLIT_FRAME_BACKDROP_CSS = `html{overscroll-behavior:none;background:${DARKLIT.void};}`
