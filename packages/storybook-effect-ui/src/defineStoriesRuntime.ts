import type {
  Story,
  StoryArgs,
  StoryFile,
  StoryH
} from "@openagentsinc/ui/library"
import type { StrictInputType } from "storybook/internal/types"
import { renderOaStory } from "./darklitStage.ts"
import { argTypesFromOaControls } from "./schemaArgTypes.ts"
import { formatEffectStorySnippet } from "./sourceDecorator.ts"
import { toStoryExportName } from "./storyExportName.ts"
import type { EffectStoryTarget } from "./types.ts"

export { toStoryExportName }

export interface SynthesizedCsfStory {
  readonly name: string
  readonly args: Record<string, unknown>
  readonly parameters: Readonly<Record<string, unknown>>
  readonly render: () => EffectStoryTarget<Record<string, unknown>>
}

export interface SynthesizedCsfModule {
  readonly meta: {
    readonly title: string
    readonly tags: ReadonlyArray<string>
    readonly argTypes: Readonly<Record<string, StrictInputType>>
    readonly args: Readonly<Record<string, unknown>>
    readonly parameters: Readonly<Record<string, unknown>>
  }
  readonly order: ReadonlyArray<string>
  readonly stories: Readonly<Record<string, SynthesizedCsfStory>>
}

const makeStoryTarget = (
  file: StoryFile,
  story: Story
): EffectStoryTarget<Record<string, unknown>> => ({
  kind: "view",
  identity: story,
  renderView: (h, currentArgs, viewCtx) =>
    renderOaStory(h as unknown as StoryH, file, story, currentArgs as StoryArgs, {
      key: viewCtx.storyId,
      viewport: viewCtx.viewport,
      ground: viewCtx.ground,
      reducedMotion: viewCtx.reducedMotion,
      tokens: viewCtx.tokens
    })
})

export const createCsfFromStoryFile = (file: StoryFile): SynthesizedCsfModule => {
  const argTypes = argTypesFromOaControls(file.controls)
  const defaultArgs: Record<string, unknown> = {}
  for (const [name, ctrl] of Object.entries(file.controls)) {
    defaultArgs[name] = ctrl.default
  }

  const title = `${file.group}/${file.title}`
  const metaParameters: Record<string, unknown> = {
    layout: file.layout === "fill" ? "fullscreen" : "centered",
    oaControls: file.controls,
    oaStoryFile: {
      id: file.id,
      group: file.group,
      title: file.title,
      spec: file.spec,
      status: file.status,
      tokens: file.tokens,
      layout: file.layout,
      covers: file.covers
    }
  }

  const order: Array<string> = []
  const usedExportNames = new Set<string>()
  const stories: Record<string, SynthesizedCsfStory> = {}

  file.stories.forEach((story, index) => {
    let exportName = toStoryExportName(story.name, index)
    if (usedExportNames.has(exportName)) {
      exportName = `${exportName}_${index}`
    }
    usedExportNames.add(exportName)
    order.push(exportName)

    const target = makeStoryTarget(file, story)
    const storyLayout =
      story.matrix === undefined && file.layout === "fill" ? "fullscreen" : "centered"

    stories[exportName] = {
      name: story.name,
      args: { ...story.args },
      parameters: {
        layout: storyLayout,
        ...(story.budget !== undefined ? { oaBudget: { words: story.budget } } : {}),
        ...(story.matrix !== undefined ? { oaMatrix: story.matrix } : {}),
        docs: {
          source: {
            code: formatEffectStorySnippet(file.title, story.name, story.args, false),
            language: "typescript"
          }
        }
      },
      render: () => target
    }
  })

  return {
    meta: {
      title,
      tags: ["autodocs", `status:${file.status}`],
      argTypes,
      args: defaultArgs,
      parameters: metaParameters
    },
    order,
    stories
  }
}
