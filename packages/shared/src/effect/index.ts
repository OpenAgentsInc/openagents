/**
 * Browser-safe Effect v4 primitives (`LayerNode`, `withoutParentSpan`,
 * `EffectFlock`, and `Teardown`) ported from `anomalyco/opencode` (MIT).
 *
 * Copyright (c) 2025 opencode — MIT License.
 */

export * as LayerNode from "./layerNode.ts"
export {
  appTags,
  makeGlobalNode,
  makeLocationNode,
  type GlobalGraph,
  type GlobalTag,
  type LocationGraph,
  type LocationTag
} from "./layerNode.ts"
export { withoutParentSpan } from "./tracing.ts"
export * as EffectFlock from "./flock.ts"
export * as Teardown from "./teardown.ts"
