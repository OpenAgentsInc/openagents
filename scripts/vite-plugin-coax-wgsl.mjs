/**
 * Vite plugin for single-source checked `.coax -> .wgsl` GPU shaders (`#15053`, `SPEC.md` §2.5).
 *
 * - Watches `packages/ui/src/gpu/shaders/*.{coax,bindings}` via `configureServer` even when Vite's
 *   root is an app subdirectory (`apps/web`, `apps/storybook`).
 * - Compiles `.coax?wgsl` imports and strictly scoped shader-dir edits via `./vendor/coax/coax/bin/coax wgsl`
 *   (never intercepting non-shader `.coax` files elsewhere in the repository).
 * - Preserves cached `uniformBytes`/entry options across HMR saves, updates `generated/<stem>.wgsl`,
 *   invalidates cached `OrbShader.ts`/`VoiceWaveformShader.ts` transforms for subsequent reloads, and
 *   broadcasts `"oa:coax-wgsl-hmr"` over Vite HMR WebSocket so mounted `<GpuCanvas>` surfaces hot-swap
 *   `GPUShaderModule` & `GPURenderPipeline` in `< 50 ms` without losing UI state.
 */
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = path.resolve(HERE, "..")

/** @type {Map<string, { wgsl: string, artifact: Record<string, unknown>, digest: string }>} */
const memoryCache = new Map()

/** @type {Map<string, Record<string, unknown>>} */
const optionsCache = new Map()

/** @type {Record<string, { stem: string, exportConst: string, uniformBytes: number, vertices: string, fragments: string }>} */
const INLINE_SHADER_TS_WRAPPERS = {
  "OrbShader.ts": {
    stem: "presence-orb",
    exportConst: "PRESENCE_ORB_WGSL",
    uniformBytes: 32,
    vertices: "orb_vs",
    fragments: "orb_fs"
  },
  "VoiceWaveformShader.ts": {
    stem: "voice-waveform",
    exportConst: "VOICE_WAVEFORM_WGSL",
    uniformBytes: 32,
    vertices: "waveform_vs",
    fragments: "waveform_fs"
  }
}

/**
 * Infers shader entry points (`*_vs`, `*_fs`, `*_cs`) from `.coax` source when not explicitly passed.
 * @param {string} source
 */
export function inferCoaxShaderEntries(source) {
  const clean = source.replace(/\/\/[^\n]*/g, "")
  const vertices = []
  const fragments = []
  const computes = []
  for (const match of clean.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*::\s*\(/gm)) {
    const name = match[1]
    if (!name) continue
    if (name.endsWith("_vs")) vertices.push(name)
    else if (name.endsWith("_fs")) fragments.push(name)
    else if (name.endsWith("_cs")) computes.push(name)
  }
  return { vertices, fragments, computes }
}

/**
 * Parses a Vite module ID like `/abs/path/presence-orb.coax?wgsl&vertices=orb_vs&fragments=orb_fs`.
 * @param {string} id
 */
export function parseCoaxWgslRequest(id) {
  const qIndex = id.indexOf("?")
  if (qIndex === -1) return null
  const filePath = id.slice(0, qIndex)
  const rawQuery = id.slice(qIndex + 1)
  if (!filePath.endsWith(".coax")) return null
  const params = new URLSearchParams(rawQuery)
  if (!params.has("wgsl")) return null
  return {
    filePath,
    vertices: params.get("vertices") ?? undefined,
    fragments: params.get("fragments") ?? undefined,
    computes: params.get("computes") ?? undefined,
    bindings: params.get("bindings") ?? undefined,
    strip: params.get("strip") ?? undefined,
    uniformBytes: params.has("uniformBytes") ? Number(params.get("uniformBytes")) : undefined
  }
}

/**
 * Compiles a `.coax` shader file into a WebGPU WGSL string + `CoaxWgslArtifact` with SHA-256 memoization.
 * @param {string} coaxFile
 * @param {{
 *   root?: string,
 *   coaxBin?: string,
 *   vertices?: string,
 *   fragments?: string,
 *   computes?: string,
 *   bindings?: string,
 *   strip?: string,
 *   uniformBytes?: number,
 *   writeGenerated?: boolean
 * }} [options]
 */
export function compileCoaxWgsl(coaxFile, options = {}) {
  const root = options.root ?? DEFAULT_ROOT
  const absCoax = path.resolve(root, coaxFile)
  const prevOpts = optionsCache.get(absCoax) ?? {}
  const definedEntries = Object.entries(options).filter(([, v]) => v !== undefined)
  const merged = { ...prevOpts, ...Object.fromEntries(definedEntries) }
  optionsCache.set(absCoax, merged)

  const coaxBin = /** @type {string} */ (merged.coaxBin ?? path.join(root, "vendor/coax/coax/bin/coax"))

  const coaxSource = fs.readFileSync(absCoax, "utf8")
  const inferred = inferCoaxShaderEntries(coaxSource)
  const vertices = /** @type {string} */ (merged.vertices ?? inferred.vertices.join(","))
  const fragments = /** @type {string} */ (merged.fragments ?? inferred.fragments.join(","))
  const computes = /** @type {string} */ (merged.computes ?? inferred.computes.join(","))
  const uniformBytes =
    typeof merged.uniformBytes === "number" && Number.isFinite(merged.uniformBytes)
      ? merged.uniformBytes
      : 32

  const stem = path.basename(absCoax, ".coax")
  const shaderDir = path.dirname(absCoax)
  const defaultBindingsPath = path.join(shaderDir, `${stem}.bindings`)
  const absBindings =
    typeof merged.bindings === "string"
      ? path.resolve(shaderDir, merged.bindings)
      : fs.existsSync(defaultBindingsPath)
        ? defaultBindingsPath
        : undefined
  const bindingsSource = absBindings && fs.existsSync(absBindings) ? fs.readFileSync(absBindings, "utf8") : ""
  const stripOpt = typeof merged.strip === "string" ? merged.strip : ""

  const hash = crypto
    .createHash("sha256")
    .update(coaxSource)
    .update("\0")
    .update(bindingsSource)
    .update("\0")
    .update(`${vertices}|${fragments}|${computes}|${stripOpt}|${uniformBytes}`)
    .digest("hex")

  const cached = memoryCache.get(absCoax)
  if (cached && cached.digest === hash) {
    return cached.wgsl
  }

  const args = ["wgsl", absCoax]
  if (vertices.length > 0) args.push("--vertices", vertices)
  if (fragments.length > 0) args.push("--fragments", fragments)
  if (computes.length > 0) args.push("--computes", computes)
  if (absBindings) args.push("--bindings", absBindings)
  if (stripOpt.length > 0) args.push("--strip", stripOpt)

  const res = spawnSync(coaxBin, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, SSH_CONNECTION: "1" }
  })

  if (res.error) {
    throw res.error
  }
  if (res.status !== 0) {
    throw new Error(
      `coax wgsl failed for ${path.relative(root, absCoax)} (exit ${res.status}):\n${res.stderr || res.stdout}`
    )
  }

  const wgsl = res.stdout
  if (options.writeGenerated !== false) {
    const candidateGenDir = path.resolve(shaderDir, "../generated")
    if (path.basename(shaderDir) === "shaders" && fs.existsSync(path.dirname(candidateGenDir))) {
      fs.mkdirSync(candidateGenDir, { recursive: true })
      const outWgslPath = path.join(candidateGenDir, `${stem}.wgsl`)
      const existing = fs.existsSync(outWgslPath) ? fs.readFileSync(outWgslPath, "utf8") : null
      if (existing !== wgsl) {
        fs.writeFileSync(outWgslPath, wgsl, "utf8")
      }
    }
  }

  const moduleId = `ui/gpu/${stem}`
  const artifact = {
    kind: "coax-wgsl-v1",
    moduleId,
    wgsl,
    vertexEntry: vertices.split(",")[0] ?? "vs_main",
    fragmentEntry: fragments.split(",")[0] ?? "fs_main",
    ...(computes.length > 0 ? { computeEntry: computes.split(",")[0] } : {}),
    uniformBytes
  }

  memoryCache.set(absCoax, { wgsl, artifact, digest: hash })
  return wgsl
}

/**
 * Builds the ESM module source for a `.coax?wgsl` import with Vite `import.meta.hot` support.
 * @param {string} absCoax
 * @param {Record<string, unknown>} options
 */
function buildEsmModule(absCoax, options) {
  const wgsl = compileCoaxWgsl(absCoax, options)
  const entry = memoryCache.get(absCoax)
  const artifact = entry?.artifact ?? {
    kind: "coax-wgsl-v1",
    moduleId: `ui/gpu/${path.basename(absCoax, ".coax")}`,
    wgsl,
    vertexEntry: "vs_main",
    fragmentEntry: "fs_main",
    uniformBytes: 32
  }

  return [
    `export const wgsl = ${JSON.stringify(wgsl)};`,
    `export const artifact = ${JSON.stringify(artifact)};`,
    `export default artifact;`,
    `if (import.meta.hot) {`,
    `  import.meta.hot.accept((nextMod) => {`,
    `    if (nextMod && nextMod.artifact && typeof window !== "undefined") {`,
    `      window.dispatchEvent(new CustomEvent("oa:coax-wgsl-hmr", { detail: nextMod.artifact }));`,
    `    }`,
    `  });`,
    `}`
  ].join("\n")
}

/**
 * Vite plugin compiling `.coax?wgsl` shaders and pushing live `"oa:coax-wgsl-hmr"` updates.
 * @param {{ root?: string, coaxBin?: string }} [pluginOptions]
 * @returns {import("vite").Plugin}
 */
export function coaxWgslPlugin(pluginOptions = {}) {
  let resolvedRoot = pluginOptions.root ?? DEFAULT_ROOT

  const resolveUiShaderDir = () => path.join(resolvedRoot, "packages/ui/src/gpu/shaders")

  const seedDefaultShaderOptions = () => {
    const uiShaderDir = resolveUiShaderDir()
    for (const meta of Object.values(INLINE_SHADER_TS_WRAPPERS)) {
      const coaxPath = path.join(uiShaderDir, `${meta.stem}.coax`)
      if (!optionsCache.has(coaxPath)) {
        optionsCache.set(coaxPath, {
          vertices: meta.vertices,
          fragments: meta.fragments,
          uniformBytes: meta.uniformBytes
        })
      }
    }
    const graphPath = path.join(uiShaderDir, "graph-bezier-ring.coax")
    if (!optionsCache.has(graphPath)) {
      optionsCache.set(graphPath, {
        vertices: "graph_vs",
        fragments: "graph_fs",
        uniformBytes: 32
      })
    }
  }

  return {
    name: "openagents:coax-wgsl",
    enforce: "pre",

    configResolved(config) {
      if (!pluginOptions.root && config.root) {
        let cur = config.root
        for (let i = 0; i < 4; i += 1) {
          if (fs.existsSync(path.join(cur, "vendor/coax/coax/bin/coax"))) {
            resolvedRoot = cur
            break
          }
          const parent = path.dirname(cur)
          if (parent === cur) break
          cur = parent
        }
      }
      seedDefaultShaderOptions()
    },

    configureServer(server) {
      seedDefaultShaderOptions()
      const uiShaderDir = resolveUiShaderDir()
      if (fs.existsSync(uiShaderDir) && server?.watcher && typeof server.watcher.add === "function") {
        server.watcher.add(uiShaderDir)
      }
    },

    resolveId(source, importer) {
      const parsed = parseCoaxWgslRequest(source)
      if (!parsed) return null
      const baseDir = importer ? path.dirname(importer.split("?")[0]) : resolvedRoot
      const absFile = path.resolve(baseDir, parsed.filePath)
      const query = source.slice(source.indexOf("?"))
      return `${absFile}${query}`
    },

    load(id) {
      const parsed = parseCoaxWgslRequest(id)
      if (!parsed) return null
      const absCoax = path.resolve(resolvedRoot, parsed.filePath)
      if (typeof this?.addWatchFile === "function") {
        this.addWatchFile(absCoax)
        const bindingsCandidate = parsed.bindings
          ? path.resolve(path.dirname(absCoax), parsed.bindings)
          : path.join(path.dirname(absCoax), `${path.basename(absCoax, ".coax")}.bindings`)
        if (fs.existsSync(bindingsCandidate)) {
          this.addWatchFile(bindingsCandidate)
        }
      }
      return buildEsmModule(absCoax, {
        ...parsed,
        root: resolvedRoot,
        coaxBin: pluginOptions.coaxBin
      })
    },

    transform(code, id) {
      const cleanId = id.split("?")[0]
      if (!cleanId.endsWith(".ts")) return null
      const base = path.basename(cleanId)
      const wrapper = INLINE_SHADER_TS_WRAPPERS[base]
      if (!wrapper) return null
      const expectedGpuDir = path.join(resolvedRoot, "packages/ui/src/gpu")
      if (path.resolve(path.dirname(cleanId)) !== expectedGpuDir) return null

      const uiShaderDir = resolveUiShaderDir()
      const coaxPath = path.join(uiShaderDir, `${wrapper.stem}.coax`)
      const bindingsPath = path.join(uiShaderDir, `${wrapper.stem}.bindings`)
      const genWgslPath = path.join(expectedGpuDir, "generated", `${wrapper.stem}.wgsl`)

      if (typeof this?.addWatchFile === "function") {
        if (fs.existsSync(coaxPath)) this.addWatchFile(coaxPath)
        if (fs.existsSync(bindingsPath)) this.addWatchFile(bindingsPath)
      }

      if (!fs.existsSync(genWgslPath)) return null
      const latestWgsl = fs.readFileSync(genWgslPath, "utf8")
      const declPrefix = `export const ${wrapper.exportConst} = \``
      const startIdx = code.indexOf(declPrefix)
      if (startIdx === -1) return null
      const bodyStart = startIdx + declPrefix.length
      const endIdx = code.indexOf("`", bodyStart)
      if (endIdx === -1) return null

      const inlineWgsl = code.slice(bodyStart, endIdx)
      if (inlineWgsl === latestWgsl) return null
      const escaped = latestWgsl.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")
      return {
        code: `${code.slice(0, bodyStart)}${escaped}${code.slice(endIdx)}`,
        map: null
      }
    },

    handleHotUpdate(ctx) {
      const cleanFile = path.resolve(ctx.file)
      if (!cleanFile.endsWith(".coax") && !cleanFile.endsWith(".bindings")) {
        return undefined
      }
      const dir = path.dirname(cleanFile)
      const stem = cleanFile.endsWith(".bindings")
        ? path.basename(cleanFile, ".bindings")
        : path.basename(cleanFile, ".coax")
      const coaxPath = path.join(dir, `${stem}.coax`)
      if (!fs.existsSync(coaxPath)) {
        return undefined
      }

      seedDefaultShaderOptions()
      const uiShaderDir = resolveUiShaderDir()
      const inUiShaderDir =
        dir === uiShaderDir || coaxPath.startsWith(`${uiShaderDir}${path.sep}`)
      let inWgslModuleGraph = memoryCache.has(coaxPath)
      if (!inWgslModuleGraph && ctx.server?.moduleGraph?.idToModuleMap) {
        for (const id of ctx.server.moduleGraph.idToModuleMap.keys()) {
          if (id.startsWith(`${coaxPath}?wgsl`)) {
            inWgslModuleGraph = true
            break
          }
        }
      }
      if (!inUiShaderDir && !inWgslModuleGraph) {
        return undefined
      }

      compileCoaxWgsl(coaxPath, {
        root: resolvedRoot,
        coaxBin: pluginOptions.coaxBin,
        writeGenerated: true
      })
      const entry = memoryCache.get(coaxPath)
      if (entry && ctx.server?.ws) {
        ctx.server.ws.send({
          type: "custom",
          event: "oa:coax-wgsl-hmr",
          data: entry.artifact
        })
      }

      const affected = []
      if (ctx.server?.moduleGraph?.idToModuleMap) {
        for (const [id, mod] of ctx.server.moduleGraph.idToModuleMap.entries()) {
          if (id.startsWith(`${coaxPath}?wgsl`)) {
            affected.push(mod)
          } else if (
            inUiShaderDir &&
            (id.endsWith("/packages/ui/src/gpu/OrbShader.ts") ||
              id.endsWith("/packages/ui/src/gpu/VoiceWaveformShader.ts"))
          ) {
            if (typeof ctx.server.moduleGraph.invalidateModule === "function") {
              ctx.server.moduleGraph.invalidateModule(mod)
            }
          }
        }
      }
      return affected
    }
  }
}

export const vitePluginCoaxWgsl = coaxWgslPlugin
export default coaxWgslPlugin
