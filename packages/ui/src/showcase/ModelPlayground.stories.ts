import { defineStories } from "../library/story.ts"
import { ModelPlayground } from "./ModelPlayground.ts"

const STORY_PROPS = {
  orgLabel: "Personal workspace",
  title: "Playground",
  ephemeralNote: "Chats are not stored.",
  emptyHeading: "Test OpenAgents models.",
  composerPlaceholder: "Start typing...",
  footerNote: "Interactive UI preview · Responses are simulated locally.",
  defaultSystemPrompt: "You are a concise, technically accurate AI assistant on OpenAgents.",
  navItems: [
    { label: "Playground", href: "/playground", icon: "terminal", active: true, section: "Consume" },
    { label: "Forge", href: "/mesh/forge", icon: "sparkles", section: "Consume" },
    { label: "API Keys", href: "/mesh/api", icon: "key", section: "Consume" },
    { label: "Credits", href: "/mesh/credits", icon: "credit-card", section: "Consume" },
    { label: "Swarm", href: "/mesh/network", icon: "rings", section: "Supply" },
    { label: "Earn", href: "/mesh/earn", icon: "activity", section: "Supply" }
  ],
  bottomLinks: [
    { label: "Chat", href: "/chat", icon: "message-square" },
    { label: "Models", href: "/models", icon: "layers" },
    { label: "Docs", href: "/docs", icon: "file-text", native: true }
  ],
  starters: [
    { label: "Audit SQL injection", icon: "shield", prompt: "Audit parameterized vs interpolated SQL queries." },
    { label: "Show me clean code", icon: "code", prompt: "Write a TypeScript exponential backoff helper." },
    { label: "Explain Intel TDX", icon: "cpu", prompt: "How does Intel TDX protect prompts?" }
  ],
  models: [
    {
      id: "openagents/pq4a-confidential",
      name: "Psionic Qwen 4 Abliterated",
      source: "base" as const,
      provider: "OpenAgents Confidential Cloud",
      subtitle: "OpenAgents · 1M · Intel TDX + H100 CC",
      context: "1M",
      price: "$0.35 / $1.20",
      inputs: "Text · Image",
      speed: "111.6 tok/s",
      supportsReasoning: true
    },
    {
      id: "inkling-2-mini",
      name: "Inkling 2 Mini",
      source: "base" as const,
      provider: "Local 26.4B MoE",
      subtitle: "Local · 128K · $0.00",
      context: "128K",
      price: "$0.00 local",
      inputs: "Text",
      speed: "84.0 tok/s",
      supportsReasoning: true
    },
    {
      id: "qwen4-35b-a3b-q4km",
      name: "Qwen4 35B-A3B (Q4_K_M)",
      source: "checkpoint" as const,
      provider: "Psionic GGUF Checkpoint",
      subtitle: "32.9 GB · 256K kv_q8",
      context: "256K",
      price: "$0.00 local",
      inputs: "Text · Image",
      speed: "60.5 tok/s",
      supportsReasoning: true
    }
  ]
}

export default defineStories({
  group: "Screens",
  title: "ModelPlayground",
  covers: ["ModelPlayground"],
  status: "draft",
  tokens: ["--oa-void", "--oa-surface-0", "--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-ink-muted"],
  layout: "fill",
  args: {},
  render: (h, _args, ctx) =>
    ModelPlayground(h, {
      key: `${ctx.key}-playground`,
      props: STORY_PROPS
    }),
  stories: {
    Default: {}
  }
})
