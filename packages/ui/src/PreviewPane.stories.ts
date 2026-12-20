import type { PreviewSessionSnapshot } from "@openagentsinc/shared/preview.ts"
import { PreviewMiniPlayer, PreviewPane } from "./PreviewPane.ts"
import { control, defineStories } from "./library/story.ts"

const samplePngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="

const makeSession = (controlOwner: "agent" | "human"): PreviewSessionSnapshot => ({
  id: "prev-1",
  sessionId: "sess-1",
  url: "http://localhost:5173",
  title: "Workspace app",
  status: "ready",
  canGoBack: false,
  canGoForward: false,
  viewport: {
    mode: "desktop",
    width: 1280,
    height: 800,
    rotated: false
  },
  controlOwner,
  controllerId: controlOwner === "agent" ? "agent-q" : null,
  controlGeneration: 1,
  agentCursor:
    controlOwner === "agent"
      ? {
          x: 640,
          y: 360,
          phase: "move",
          label: "Inspect header",
          sequence: 1,
          updatedAtMs: 1_766_220_000_000
        }
      : null,
  backend: "http_snapshot",
  frame: {
    dataBase64: samplePngBase64,
    mimeType: "image/png",
    width: 1280,
    height: 800,
    seq: 1,
    timestampMs: 1_766_220_000_000
  },
  consoleLogs: [],
  networkLogs: [],
  updatedAtMs: 1_766_220_000_000
})

export default defineStories({
  group: "Patterns",
  title: "PreviewPane",
  covers: ["PreviewMiniPlayer"],
  tokens: ["--oa-surface-0", "--oa-surface-1", "--oa-hairline"],
  args: {
    controlOwner: control.select(["agent", "human"], "agent"),
    hasSession: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 760px; min-height: 420px" }).children(
      PreviewPane(h, {
        key: `${ctx.key}-pane-${args.controlOwner}-${String(args.hasSession)}`,
        props: {
          sessionId: "sess-1",
          disableAutoFetch: true,
          initialServers: [
            {
              port: 5173,
              host: "localhost",
              url: "http://localhost:5173",
              pid: 4120,
              processName: "vite",
              title: "Workspace app",
              protocol: "http",
              source: "local"
            }
          ],
          initialSession: args.hasSession ? makeSession(args.controlOwner) : null,
          testId: `${ctx.key}-preview-pane`
        },
        onEmit: {
          AttachedContextChip: ({ chip }) => ctx.action("AttachedChip", chip.label),
          ToggledFloating: ({ floating }) => ctx.action("ToggledFloating", String(floating)),
          UpdatedSession: () => ctx.action("UpdatedSession")
        }
      })
    ),
  stories: {
    Default: {},
    Empty: { args: { hasSession: false } },
    MiniPlayer: {
      render: (h, args, ctx) =>
        h.div.attrs({ style: "width: 100%; max-width: 320px" }).children(
          PreviewMiniPlayer(h, {
            key: `${ctx.key}-mini`,
            props: {
              session: makeSession(args.controlOwner)
            },
            onEmit: {
              RequestedExpand: () => ctx.action("Expand"),
              RequestedClose: () => ctx.action("Close"),
              RequestedToggleControl: () =>
                ctx.set("controlOwner", args.controlOwner === "human" ? "agent" : "human")
            }
          })
        )
    }
  }
})
