import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { ChatInfoSidebar } from "./ChatInfoSidebar.ts"

const samplePatch = [
  "@@ -12,4 +12,6 @@",
  " export const sum = (a: number, b: number) => {",
  "-  return a + b",
  "+  const total = a + b",
  "+  return total",
  " }"
].join("\n")

export default defineStories({
  group: "Screens",
  title: "ChatInfoSidebar",
  covers: ["ChatInfoSidebar"],
  spec: "2026-12-08-ui-simplification-audit.md",
  status: "stable",
  tokens: [
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline-subtle",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-alert"
  ],
  args: {
    mode: control.select(["general", "coding", "preview"], "coding")
  },
  render: (h, args, ctx) => {
    if (args.mode === "general") {
      return ChatInfoSidebar(h, {
        key: `${ctx.key}-general`,
        context: {
          contextPct: 14,
          outputTokens: 640,
          modelLabel: "Agent Q"
        },
        connectors: [
          {
            id: "gd",
            name: "Google Drive",
            provider: "google_drive",
            connected: true,
            onSelect: ctx.action("Connector", "google_drive")
          }
        ],
        connectorsOpen: true,
        onToggleConnectors: ctx.action("Toggle", "connectors")
      })
    }

    return ChatInfoSidebar(h, {
      key: `${ctx.key}-${args.mode}`,
      scope: {
        projectId: "proj_1",
        projectName: "OpenAgents",
        onOpenProject: ctx.action("Project", "proj_1"),
        repoSlug: "OpenAgentsInc/openagents",
        branchName: "main",
        environmentName: "Local",
        executionTarget: "desktop",
        statusLabel: "Ready"
      },
      context: {
        contextPct: 38,
        outputTokens: 2400,
        modelLabel: "Agent Q"
      },
      activeWork: [
        {
          id: "sub_1",
          kind: "subchat",
          title: "Audit tests",
          status: "running",
          elapsed: "12s",
          onSelect: ctx.action("Work", "sub_1")
        }
      ],
      files: [
        {
          id: "f1",
          name: "sum.ts",
          path: "src/sum.ts",
          kind: "code",
          source: "diff",
          additions: 2,
          deletions: 1,
          onSelect: ctx.action("File", "src/sum.ts")
        }
      ],
      changes: {
        additions: 2,
        deletions: 1,
        changedFileCount: 1
      },
      ...(args.mode === "preview"
        ? {
            preview: {
              path: "src/sum.ts",
              name: "sum.ts",
              mode: "diff" as const,
              additions: 2,
              deletions: 1,
              patch: samplePatch,
              onClose: ctx.action("Close", "preview"),
              onSwitchMode: ctx.action("Switch", "file")
            }
          }
        : {}),
      connectors: [
        {
          id: "gh",
          name: "GitHub",
          provider: "github",
          connected: true,
          onSelect: ctx.action("Connector", "github")
        }
      ],
      connectorsOpen: true,
      onToggleConnectors: ctx.action("Toggle", "connectors")
    })
  },
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("chat-info-sidebar")).toExist()
          yield* play.expect(Locator.text("OpenAgentsInc/openagents")).toExist()
          yield* play.expect(Locator.text("Audit tests")).toExist()
          yield* play.expect(Locator.text("sum.ts")).toExist()
        })
    },
    GeneralNonCoding: {
      args: { mode: "general" },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("chat-info-sidebar")).toExist()
          yield* play.expect(Locator.text("No repository")).toBeAbsent()
          yield* play.expect(Locator.text("No changes")).toBeAbsent()
          yield* play.expect(Locator.testId("chat-info-active-work")).toBeAbsent()
          yield* play.expect(Locator.testId("right-sidebar-outputs")).toBeAbsent()
        })
    },
    InlineDiffPreview: {
      args: { mode: "preview" },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("chat-info-inline-preview")).toExist()
          yield* play.expect(Locator.testId("chat-info-diff-lines")).toExist()
        })
    }
  },
  budget: { words: 60 }
})
