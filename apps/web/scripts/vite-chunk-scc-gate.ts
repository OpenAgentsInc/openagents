/**
 * Reusable Rollup / Rolldown / Vite `generateBundle` Tarjan SCC Gate (`ARC-07`, `#14950`).
 *
 * Enforces `multiChunkSccs === 0` across all emitted JavaScript chunks (`imports` +
 * `referencedFiles`) so circular chunk graphs can never introduce ESM TDZ order hazards
 * or cascading chunk invalidation in production builds.
 */

export interface EmittedBundleItemLike {
  readonly type: "chunk" | "asset"
  readonly fileName: string
  readonly imports?: ReadonlyArray<string> | undefined
  readonly dynamicImports?: ReadonlyArray<string> | undefined
  readonly referencedFiles?: ReadonlyArray<string> | undefined
}

export type EmittedBundleMapLike = Readonly<Record<string, EmittedBundleItemLike>>

export interface VerifyZeroMultiChunkSccsOptions {
  readonly includeDynamicImports?: boolean | undefined
  readonly pluginName?: string | undefined
}

export interface BundleMultiChunkSccReport {
  readonly chunkCount: number
  readonly multiChunkSccs: ReadonlyArray<ReadonlyArray<string>>
}

export interface RollupPluginContextErrorLike {
  readonly error?: ((err: string | Error) => never) | undefined
}

export interface ZeroMultiChunkSccsVitePlugin {
  readonly name: string
  readonly enforce: "post"
  readonly generateBundle: (
    this: RollupPluginContextErrorLike | void,
    outputOptions: unknown,
    bundle: EmittedBundleMapLike
  ) => void
}

const JS_CHUNK_FILENAME_RE = /\.(?:m?js|cjs)$/i

/**
 * Pure Tarjan strongly-connected-components solver returning only multi-node (`length > 1`)
 * cycles in deterministic lexicographic order.
 */
export function computeTarjanMultiNodeSccs(
  nodes: Iterable<string>,
  adjacency: ReadonlyMap<string, Iterable<string>>
): ReadonlyArray<ReadonlyArray<string>> {
  const orderedNodes = [...new Set(nodes)].sort()
  let nextIndex = 0
  const indices = new Map<string, number>()
  const lowlink = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: Array<string> = []
  const multiNodeSccs: Array<ReadonlyArray<string>> = []

  const strongConnect = (v: string): void => {
    indices.set(v, nextIndex)
    lowlink.set(v, nextIndex)
    nextIndex += 1
    stack.push(v)
    onStack.add(v)

    const neighbors = [...(adjacency.get(v) ?? [])].sort()
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w)
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!))
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!))
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: Array<string> = []
      while (stack.length > 0) {
        const w = stack.pop()!
        onStack.delete(w)
        comp.push(w)
        if (w === v) break
      }
      if (comp.length > 1) {
        multiNodeSccs.push(comp.sort())
      }
    }
  }

  for (const v of orderedNodes) {
    if (!indices.has(v)) {
      strongConnect(v)
    }
  }

  multiNodeSccs.sort((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""))
  return multiNodeSccs
}

/**
 * Inspects an emitted Rollup/Rolldown/Vite `OutputBundle` using Tarjan's algorithm over
 * JS chunk `imports` + `referencedFiles` (and optional `dynamicImports`).
 */
export function analyzeBundleMultiChunkSccs(
  bundle: EmittedBundleMapLike,
  options?: VerifyZeroMultiChunkSccsOptions
): BundleMultiChunkSccReport {
  const jsChunks: Array<EmittedBundleItemLike> = []
  const jsChunkNames = new Set<string>()

  for (const [bundleKey, entry] of Object.entries(bundle)) {
    if (!entry || entry.type !== "chunk") continue
    const fileName = entry.fileName || bundleKey
    if (!JS_CHUNK_FILENAME_RE.test(fileName)) continue
    jsChunks.push({ ...entry, fileName })
    jsChunkNames.add(fileName)
  }

  const adjacency = new Map<string, Set<string>>()
  for (const chunk of jsChunks) {
    const edges = new Set<string>()
    const candidates: Array<string> = [
      ...(chunk.imports ?? []),
      ...(chunk.referencedFiles ?? []),
      ...(options?.includeDynamicImports ? (chunk.dynamicImports ?? []) : [])
    ]
    for (const target of candidates) {
      if (target !== chunk.fileName && jsChunkNames.has(target)) {
        edges.add(target)
      }
    }
    adjacency.set(chunk.fileName, edges)
  }

  return {
    chunkCount: jsChunks.length,
    multiChunkSccs: computeTarjanMultiNodeSccs(jsChunkNames, adjacency)
  }
}

/**
 * Rollup / Rolldown / Vite plugin enforcing `multiChunkSccs === 0` in `generateBundle`.
 */
export function verifyZeroMultiChunkSccsPlugin(
  options?: VerifyZeroMultiChunkSccsOptions
): ZeroMultiChunkSccsVitePlugin {
  const name = options?.pluginName ?? "openagents:verify-zero-multi-chunk-sccs"
  return {
    name,
    enforce: "post",
    generateBundle(_outputOptions, bundle) {
      const report = analyzeBundleMultiChunkSccs(bundle, options)
      if (report.multiChunkSccs.length > 0) {
        const formatted = report.multiChunkSccs
          .map((scc) => `(${scc.join(" <-> ")})`)
          .join(", ")
        const message = `[${name}] Build failed: expected multiChunkSccs === 0 across ${report.chunkCount} emitted JS chunk(s), found ${report.multiChunkSccs.length}: ${formatted}`
        if (this && typeof this.error === "function") {
          this.error(message)
        }
        throw new Error(message)
      }
    }
  }
}
