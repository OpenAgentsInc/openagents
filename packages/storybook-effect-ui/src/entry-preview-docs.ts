import { SourceType } from "storybook/internal/docs-tools"
import type { DecoratorFunction } from "storybook/internal/types"
import { sourceDecorator } from "./sourceDecorator.ts"
import type { EffectUiRenderer } from "./types.ts"

export const decorators: Array<DecoratorFunction<EffectUiRenderer>> = [sourceDecorator]

export const parameters = {
  docs: {
    story: { inline: true },
    source: {
      type: SourceType.DYNAMIC,
      language: "typescript"
    }
  }
}
