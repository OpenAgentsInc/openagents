import { Effect } from "effect"
import {
  BentoCard,
  BentoCodeWindow,
  BentoDeviceFrame,
  BentoFeedPreview,
  BentoMetricSpark,
  BentoNodeCluster
} from "./BentoCard.ts"
import { BentoGrid } from "./BentoGrid.ts"
import { InlinePair } from "./InlinePair.ts"
import { control, defineStories } from "./library/story.ts"

const apiLines = [
  "import { Effect } from \"effect\"",
  "import { Session } from \"@openagentsinc/agent\"",
  "",
  "export const stream = Session.run({",
  "  model: \"auto\",",
  "  sandbox: \"isolated\"",
  "}).pipe(Effect.scoped)"
] as const

export default defineStories({
  group: "Patterns",
  title: "BentoGrid",
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-radius-card",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-info"
  ],
  args: {
    preset: control.select(
      [
        "three-column",
        "two-row-asymmetric",
        "three-row-asymmetric",
        "two-row-three-col",
        "feature-split",
        "spotlight",
        "quad",
        "dense-metrics"
      ],
      "three-column"
    ),
    gap: control.select(["tight", "default", "relaxed"], "default"),
    tone: control.select(["surface-1", "surface-0"], "surface-1"),
    align: control.select(["start", "center"], "center"),
    showHeader: control.boolean(true),
    selectedIndex: control.number(0, { min: 0, max: 5, step: 1 })
  },
  render: (h, args) => {
    const header = args.showHeader
      ? { eyebrow: "Ship faster", heading: "Built for autonomous work", align: args.align }
      : {}

    if (args.preset === "three-row-asymmetric") {
      return BentoGrid(h, {
        preset: "three-row-asymmetric",
        gap: args.gap,
        ...header,
        testId: "bento-grid",
        children: [
          BentoCard(h, {
            key: "projects",
            eyebrow: "Projects",
            title: "Shared workspaces",
            summary: "Repos, memory, canvases.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoFeedPreview(h, {
              items: [
                { label: "Work graph", detail: "Specs and PRs", meta: "active", ring: { state: "semantic", tone: "ok" } },
                { label: "Memory", detail: "Scoped RAG", meta: "indexed", ring: { state: "semantic", tone: "ok" } }
              ]
            })
          }),
          BentoCard(h, {
            key: "teams",
            eyebrow: "Teams",
            title: "Slack agents",
            summary: "Shared vaults, approvals.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoNodeCluster(h, {
              centerIcon: "users",
              nodes: [
                { label: "Slack", icon: "message-square" },
                { label: "Vault", icon: "lock" }
              ]
            })
          }),
          BentoCard(h, {
            key: "clients",
            eyebrow: "Clients",
            title: "Every device",
            summary: "Approve on phone.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoDeviceFrame(h, {
              header: "prj_core",
              rows: [{ label: "Checks", value: "42/42", ring: { state: "semantic", tone: "ok" } }]
            })
          }),
          BentoCard(h, {
            key: "workspace",
            eyebrow: "Workspace",
            title: "Cloud sandboxes",
            summary: "Isolated parallel runs.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoCodeWindow(h, {
              tabs: [{ name: "workspace.ts", active: true }],
              lines: ["await project.sessions.spawn({ env: \"cloud-sandbox\" })"]
            })
          }),
          BentoCard(h, {
            key: "models",
            eyebrow: "Models",
            title: "Open weights",
            summary: "Local or cloud.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoFeedPreview(h, {
              items: [{ label: "Psionic Qwen 4 Abliterated", detail: "1M context", meta: "live", ring: { state: "semantic", tone: "ok" } }]
            })
          }),
          BentoCard(h, {
            key: "security",
            eyebrow: "Security",
            title: "Zero retention",
            summary: "Confidential GPUs.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoNodeCluster(h, {
              centerIcon: "shield",
              nodes: [
                { label: "Local", icon: "laptop" },
                { label: "Cloud", icon: "cloud" }
              ]
            })
          })
        ]
      })
    }

    if (args.preset === "two-row-asymmetric") {
      return BentoGrid(h, {
        preset: "two-row-asymmetric",
        gap: args.gap,
        ...header,
        testId: "bento-grid",
        children: [
          BentoCard(h, {
            key: "releases",
            eyebrow: "Releases",
            title: "Push to deploy",
            summary: "Verified merges roll out without manual scripts.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoFeedPreview(h, {
              items: [
                { label: "web", detail: "darklit bento", meta: "1m", ring: { state: "semantic", tone: "ok" } },
                { label: "desktop", detail: "signed dmg", meta: "9m", ring: { state: "semantic", tone: "ok" } },
                { label: "worker", detail: "canary sync", meta: "live", ring: { state: "working" } }
              ]
            })
          }),
          BentoCard(h, {
            key: "integrations",
            eyebrow: "Integrations",
            title: "Connect tools",
            summary: "Wire repositories, issues, and hooks once.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoNodeCluster(h, {
              centerIcon: "plug",
              nodes: [
                { label: "Git", icon: "git-branch" },
                { label: "CLI", icon: "terminal" },
                { label: "Cloud", icon: "cloud" },
                { label: "DB", icon: "database" }
              ]
            })
          }),
          BentoCard(h, {
            key: "security",
            eyebrow: "Security",
            title: "Scoped access",
            summary: "Least-privilege keys with local approval gates.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoNodeCluster(h, {
              centerIcon: "shield",
              nodes: [
                { label: "Keys", icon: "key" },
                { label: "Policy", icon: "lock" },
                { label: "Audit", ring: { state: "semantic", tone: "ok" } },
                { label: "Alert", ring: { state: "semantic", tone: "warn" } }
              ]
            })
          }),
          BentoCard(h, {
            key: "performance",
            eyebrow: "Performance",
            title: "Fast builds",
            summary: "Parallel checks keep feedback under seconds.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoMetricSpark(h, {
              points: [28, 42, 46, 61, 74, 83, 96],
              kind: "bars",
              tone: "ok",
              labels: ["p50 12ms", "p95 28ms", "p99 44ms"]
            })
          })
        ]
      })
    }

    if (args.preset === "two-row-three-col" || args.preset === "feature-split") {
      return BentoGrid(h, {
        preset: args.preset,
        gap: args.gap,
        ...header,
        testId: "bento-grid",
        children: [
          BentoCard(h, {
            key: "perf",
            eyebrow: "Performance",
            title: "Fast builds",
            summary: "Incremental typecheck and test pipelines.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoMetricSpark(h, {
              points: [18, 30, 44, 52, 70, 86, 94],
              tone: "ok",
              labels: ["00h", "08h", "16h", "Now"]
            })
          }),
          BentoCard(h, {
            key: "rel",
            eyebrow: "Releases",
            title: "Push to ship",
            summary: "Zero-downtime rollouts across targets.",
            tone: args.tone,
            mediaPosition: "top",
            media: BentoFeedPreview(h, {
              items: [
                { label: "v2.4", detail: "desktop + web", meta: "now", ring: { state: "semantic", tone: "ok" } },
                { label: "v2.3", detail: "voice stage", meta: "2h", ring: { state: "idle" } }
              ]
            })
          }),
          BentoCard(h, {
            key: "speed",
            eyebrow: "Speed",
            title: "Keyboard first",
            tone: args.tone,
            metric: { value: "14 ms", delta: "p95", tone: "ok" }
          }),
          BentoCard(h, {
            key: "tools",
            eyebrow: "Integrations",
            title: "Open protocols",
            tone: args.tone,
            metric: { value: "24", delta: "connectors", tone: "info" }
          }),
          BentoCard(h, {
            key: "network",
            eyebrow: "Network",
            title: "Edge routing",
            tone: args.tone,
            metric: { value: "99.98%", delta: "uptime", tone: "ok" }
          })
        ]
      })
    }

    if (args.preset === "spotlight") {
      return BentoGrid(h, {
        preset: "spotlight",
        gap: args.gap,
        ...header,
        testId: "bento-grid",
        children: [
          BentoCard(h, {
            key: "hero",
            eyebrow: "Runtime",
            title: "Typed agent graph",
            summary: "Inspect every tool call, branch, and diff live.",
            icon: "cpu",
            tone: args.tone,
            padding: "spacious",
            mediaPosition: "inset",
            media: BentoCodeWindow(h, {
              tabs: [
                { name: "runtime.ts", active: true },
                { name: "policy.ts" }
              ],
              lines: apiLines
            })
          }),
          BentoCard(h, {
            key: "side-top",
            eyebrow: "Throughput",
            title: "Active sessions",
            metric: { value: "1,284", delta: "+14%", tone: "ok" },
            tone: args.tone,
            media: BentoMetricSpark(h, {
              points: [32, 48, 44, 64, 72, 85, 92],
              tone: "ok"
            })
          }),
          BentoCard(h, {
            key: "side-bottom",
            eyebrow: "Guardrails",
            title: "Policy checks",
            ring: { state: "semantic", tone: "info" },
            tone: args.tone,
            media: BentoFeedPreview(h, {
              items: [
                { label: "auth", detail: "verified", meta: "ok", ring: { state: "semantic", tone: "ok" } },
                { label: "sandbox", detail: "scoped", meta: "ok", ring: { state: "semantic", tone: "ok" } }
              ]
            })
          })
        ]
      })
    }

    if (args.preset === "quad") {
      return BentoGrid(h, {
        preset: "quad",
        gap: args.gap,
        ...header,
        testId: "bento-grid",
        children: [
          BentoCard(h, {
            key: "q1",
            eyebrow: "Threads",
            title: "Live streams",
            summary: "Watch plans and edits land in order.",
            ring: { state: "working" },
            tone: args.tone,
            media: BentoFeedPreview(h, {
              items: [
                { label: "plan", detail: "4 steps", meta: "done", ring: { state: "semantic", tone: "ok" } },
                { label: "build", detail: "compiling", meta: "run", ring: { state: "working" } }
              ]
            })
          }),
          BentoCard(h, {
            key: "q2",
            eyebrow: "Metrics",
            title: "Zero regressions",
            metric: { value: "100%", delta: "passing", tone: "ok" },
            tone: args.tone,
            media: BentoMetricSpark(h, { points: [60, 68, 74, 80, 88, 94, 100], kind: "bars", tone: "ok" })
          }),
          BentoCard(h, {
            key: "q3",
            eyebrow: "Topology",
            title: "Multi-agent mesh",
            icon: "rings",
            tone: args.tone,
            media: BentoNodeCluster(h, {
              centerIcon: "openagents",
              nodes: [
                { label: "Plan", ring: { state: "semantic", tone: "ok" } },
                { label: "Code", ring: { state: "working" } },
                { label: "Test", ring: { state: "semantic", tone: "info" } },
                { label: "Ship", ring: { state: "idle" } }
              ]
            })
          }),
          BentoCard(h, {
            key: "q4",
            eyebrow: "API",
            title: "Effect SDK",
            icon: "code",
            tone: args.tone,
            media: BentoCodeWindow(h, {
              tabs: [{ name: "sdk.ts", active: true }],
              lines: apiLines.slice(0, 5)
            })
          })
        ]
      })
    }

    if (args.preset === "dense-metrics") {
      return BentoGrid(h, {
        preset: "dense-metrics",
        gap: args.gap,
        ...header,
        testId: "bento-grid",
        children: [
          BentoCard(h, {
            key: "m1",
            eyebrow: "Latency",
            title: "Edge p95",
            metric: { value: "14 ms", delta: "-18%", tone: "ok" },
            padding: "compact",
            tone: args.tone,
            footer: InlinePair(h, { primary: "Region", muted: "US" })
          }),
          BentoCard(h, {
            key: "m2",
            eyebrow: "Uptime",
            title: "Gateway",
            metric: { value: "99.98%", delta: "30d", tone: "ok" },
            padding: "compact",
            tone: args.tone,
            footer: InlinePair(h, { primary: "State", muted: "Nominal" })
          }),
          BentoCard(h, {
            key: "m3",
            eyebrow: "Queue",
            title: "Workers",
            metric: { value: "42", delta: "active", tone: "info" },
            padding: "compact",
            tone: args.tone,
            footer: InlinePair(h, { primary: "Idle", muted: "6" })
          }),
          BentoCard(h, {
            key: "m4",
            eyebrow: "Spend",
            title: "Today",
            metric: { value: "$18.40", delta: "budget", tone: "warn" },
            padding: "compact",
            tone: args.tone,
            footer: InlinePair(h, { primary: "Cap", muted: "$50" })
          }),
          BentoCard(h, {
            key: "m5",
            eyebrow: "Throughput",
            title: "Completed turns",
            metric: { value: "8,420", delta: "+22%", tone: "ok" },
            colSpan: 2,
            corners: "bl",
            padding: "compact",
            tone: args.tone,
            media: BentoMetricSpark(h, { points: [30, 44, 52, 48, 70, 82, 95], tone: "ok" })
          }),
          BentoCard(h, {
            key: "m6",
            eyebrow: "Errors",
            title: "Retry rate",
            metric: { value: "0.12%", delta: "-0.04%", tone: "alert" },
            colSpan: 2,
            corners: "br",
            padding: "compact",
            tone: args.tone,
            media: BentoMetricSpark(h, { points: [28, 22, 19, 15, 14, 10, 8], kind: "bars", tone: "alert" })
          })
        ]
      })
    }

    // Default: Tailwind Plus #1 Three-Column Asymmetric Bento Grid
    return BentoGrid(h, {
      preset: "three-column",
      gap: args.gap,
      ...header,
      testId: "bento-grid",
      children: [
        BentoCard(h, {
          key: "mobile",
          title: "Mobile ready",
          summary: "Review runs and approve edits from your phone.",
          tone: args.tone,
          align: "start",
          media: BentoDeviceFrame(h, {
            header: "OpenAgents",
            ring: { state: "working" },
            rows: [
              { label: "Check UI", value: "pass", ring: { state: "semantic", tone: "ok" } },
              { label: "Run suite", value: "2.4s", ring: { state: "semantic", tone: "ok" } },
              { label: "Ship build", value: "live", ring: { state: "working" } },
              { label: "Sync docs", value: "queued", ring: { state: "idle" } }
            ],
            footerLabel: "Ask anything"
          })
        }),
        BentoCard(h, {
          key: "performance",
          title: "Performance",
          summary: "Sub-second checks on every edit.",
          tone: args.tone,
          metric: { value: "14 ms", delta: "-32%", tone: "ok" },
          media: BentoMetricSpark(h, {
            points: [24, 38, 32, 56, 68, 84, 94],
            tone: "ok",
            labels: ["00h", "12h", "Now"]
          })
        }),
        BentoCard(h, {
          key: "security",
          title: "Security",
          summary: "Isolated sandboxes with local keys.",
          tone: args.tone,
          media: BentoNodeCluster(h, {
            centerIcon: "shield",
            nodes: [
              { label: "Keys", icon: "key" },
              { label: "Scope", icon: "lock" },
              { label: "Verified", ring: { state: "semantic", tone: "ok" } },
              { label: "Audit", ring: { state: "semantic", tone: "info" } }
            ]
          })
        }),
        BentoCard(h, {
          key: "api",
          title: "Powerful APIs",
          summary: "Typed Effect services for custom agent flows.",
          tone: args.tone,
          mediaPosition: "inset",
          media: BentoCodeWindow(h, {
            tabs: [
              { name: "Session.ts", active: true },
              { name: "App.ts" }
            ],
            lines: apiLines
          })
        })
      ]
    })
  },
  stories: {
    ThreeColumn: {
      args: { preset: "three-column", align: "center" },
      play: ({ play, Locator }) => play.expect(Locator.testId("bento-grid")).toExist()
    },
    TwoRowAsymmetric: {
      args: { preset: "two-row-asymmetric", align: "start" },
      play: ({ play, Locator }) => play.expect(Locator.text("Push to deploy")).toExist()
    },
    ThreeRowAsymmetric: {
      args: { preset: "three-row-asymmetric", align: "start" },
      play: ({ play, Locator }) => play.expect(Locator.text("Shared workspaces")).toExist()
    },
    TwoRowThreeCol: {
      args: { preset: "two-row-three-col", align: "start" },
      play: ({ play, Locator }) => play.expect(Locator.text("Edge routing")).toExist()
    },
    Spotlight: {
      args: { preset: "spotlight", align: "start" },
      play: ({ play, Locator }) => play.expect(Locator.text("Typed agent graph")).toExist()
    },
    FeatureSplit: {
      args: { preset: "feature-split", align: "start" }
    },
    Quad: {
      args: { preset: "quad", align: "start" }
    },
    DenseMetrics: {
      args: { preset: "dense-metrics", align: "start" },
      play: ({ play, Locator }) => play.expect(Locator.text("$18.40")).toExist()
    },
    CustomSpans: {
      render: (h, args) =>
        BentoGrid(h, {
          preset: "custom",
          columns: 6,
          maxWidth: "wide",
          gap: args.gap,
          eyebrow: "Composable",
          heading: "Custom column spans",
          testId: "bento-custom",
          children: [
            BentoCard(h, {
              key: "c1",
              title: "Hero span",
              colSpan: 3,
              rowSpan: 2,
              corners: "left",
              tone: args.tone,
              media: BentoNodeCluster(h, {
                centerIcon: "openagents",
                nodes: [
                  { label: "A", ring: { state: "semantic", tone: "ok" } },
                  { label: "B", ring: { state: "working" } },
                  { label: "C", ring: { state: "semantic", tone: "info" } },
                  { label: "D", ring: { state: "idle" } },
                  { label: "E", ring: { state: "idle" } },
                  { label: "F", ring: { state: "idle" } }
                ]
              })
            }),
            BentoCard(h, {
              key: "c2",
              title: "Top wide",
              colSpan: 3,
              rowSpan: 1,
              corners: "tr",
              tone: args.tone,
              metric: { value: "6 cols", delta: "track" }
            }),
            BentoCard(h, {
              key: "c3",
              title: "Cell one",
              colSpan: 1,
              tone: args.tone
            }),
            BentoCard(h, {
              key: "c4",
              title: "Cell two",
              colSpan: 2,
              corners: "br",
              tone: args.tone
            }),
            BentoCard(h, {
              key: "c5",
              title: "Full strip",
              colSpan: 6,
              corners: "bottom",
              padding: "compact",
              tone: args.tone,
              action: { label: "Inspect", href: "/library" }
            })
          ]
        }),
      budget: { words: 24 },
      play: ({ play, Locator }) => play.expect(Locator.testId("bento-custom")).toExist()
    },
    InteractiveSelection: {
      render: (h, args, ctx) => {
        const tiles = [
          { title: "Build", eyebrow: "Step", metric: "1.4s" },
          { title: "Verify", eyebrow: "Step", metric: "2.8s" },
          { title: "Package", eyebrow: "Step", metric: "4.1s" },
          { title: "Release", eyebrow: "Step", metric: "0.9s" }
        ] as const
        return BentoGrid(h, {
          preset: "quad",
          maxWidth: "narrow",
          gap: args.gap,
          testId: "bento-interactive",
          children: tiles.map((tile, index) =>
            BentoCard(h, {
              key: tile.title,
              eyebrow: tile.eyebrow,
              title: tile.title,
              metric: { value: tile.metric, tone: args.selectedIndex === index ? "ok" : undefined },
              tone: args.tone,
              selected: args.selectedIndex === index,
              onPress: ctx.set("selectedIndex", index),
              testId: `bento-tile-${index}`
            })
          )
        })
      },
      budget: { words: 16 },
      play: ({ play, Locator }) =>
        play.click(Locator.testId("bento-tile-2")).pipe(
          Effect.andThen(play.expect(Locator.testId("bento-tile-2")).toHaveAttribute("data-selected", "true"))
        )
    },
    Matrix: {
      matrix: { gap: ["tight", "relaxed"], tone: "*" },
      render: (h, args) =>
        BentoGrid(h, {
          preset: "quad",
          maxWidth: "full",
          gap: args.gap,
          children: [
            BentoCard(h, { key: "a", title: "One", tone: args.tone, padding: "compact" }),
            BentoCard(h, { key: "b", title: "Two", tone: args.tone, padding: "compact" }),
            BentoCard(h, { key: "c", title: "Three", tone: args.tone, padding: "compact" }),
            BentoCard(h, { key: "d", title: "Four", tone: args.tone, padding: "compact" })
          ]
        }),
      budget: { words: 8 }
    }
  },
  budget: { words: 45 }
})
