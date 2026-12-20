import { setProjectAnnotations as originalSetProjectAnnotations } from "storybook/internal/preview-api"
import type {
  NamedOrDefaultProjectAnnotations,
  NormalizedProjectAnnotations
} from "storybook/internal/types"
import * as effectUiAnnotations from "./entry-preview.ts"
import type { EffectUiRenderer } from "./types.ts"

export function setProjectAnnotations(
  projectAnnotations:
    | NamedOrDefaultProjectAnnotations<EffectUiRenderer>
    | Array<NamedOrDefaultProjectAnnotations<EffectUiRenderer>>
): NormalizedProjectAnnotations<EffectUiRenderer> {
  const list = Array.isArray(projectAnnotations) ? projectAnnotations : [projectAnnotations]
  return originalSetProjectAnnotations<EffectUiRenderer>([
    effectUiAnnotations,
    ...list
  ])
}
