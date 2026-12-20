import { ModelPicker, type ModelPickerOption } from "./ModelPicker.ts"
import { control, defineStories } from "./library/story.ts"

const sampleModels: ReadonlyArray<ModelPickerOption> = [
  {
    id: "agent-q",
    name: "Agent Q",
    providerId: "agent-q",
    providerName: "OpenAgents",
    contextLimit: 200_000,
    ready: true,
    supportsTools: true,
    supportsReasoning: true
  },
  {
    id: "google/gemini-3-flash",
    name: "Gemini 3 Flash",
    providerId: "google",
    providerName: "Google",
    contextLimit: 1_048_576,
    ready: true,
    supportsImages: true,
    supportsTools: true
  },
  {
    id: "psionic/qwen-coder",
    name: "Qwen Coder Local",
    providerId: "psionic",
    providerName: "Psionic",
    local: true,
    ready: true,
    contextLimit: 65_536,
    measuredTokPerSec: 68
  }
]

export default defineStories({
  group: "Patterns",
  title: "ModelPicker",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    open: control.boolean(false),
    selectedModel: control.select(
      ["agent-q", "google/gemini-3-flash", "psionic/qwen-coder"],
      "agent-q"
    ),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    ModelPicker(h, {
      key: `${ctx.key}-picker`,
      props: {
        open: args.open,
        selectedModel: args.selectedModel,
        models: sampleModels,
        favoriteModels: ["agent-q"],
        recentModels: ["google/gemini-3-flash"],
        disabled: args.disabled,
        showManageButton: true,
        testId: `${ctx.key}-model-picker`
      },
      onEmit: {
        RequestedOpen: () => ctx.set("open", true),
        RequestedClose: () => ctx.set("open", false),
        SelectedModel: ({ modelId }) =>
          modelId === "agent-q" ||
          modelId === "google/gemini-3-flash" ||
          modelId === "psionic/qwen-coder"
            ? ctx.set("selectedModel", modelId)
            : ctx.action("SelectedModel", modelId),
        ToggledFavorite: ({ modelId }) => ctx.action("ToggledFavorite", modelId),
        RequestedManage: () => ctx.action("RequestedManage"),
        RequestedDownloadLocal: ({ modelId }) =>
          ctx.action("RequestedDownloadLocal", modelId ?? "")
      }
    }),
  stories: {
    Default: {},
    OpenDialog: { args: { open: true } },
    LocalSelected: { args: { selectedModel: "psionic/qwen-coder" } },
    Disabled: { args: { disabled: true } }
  }
})
