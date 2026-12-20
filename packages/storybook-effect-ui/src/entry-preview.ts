import type { ArgTypesEnhancer } from "storybook/internal/types"
import { render, renderToCanvas } from "./render.ts"
import { effectSchemaArgTypesEnhancer } from "./schemaArgTypes.ts"
import type { EffectUiRenderer } from "./types.ts"

export { render, renderToCanvas }

export const parameters = {
  renderer: "effect-ui"
}

export const argTypesEnhancers: Array<ArgTypesEnhancer<EffectUiRenderer>> = [
  effectSchemaArgTypesEnhancer
]
