/**
 * Effect `Scope`-managed window-singleton `GPUDevice` service (`#15053`, `SPEC.md` §2.5,
 * `docs/mobile/coalesce-spec.md` §4.3–§4.5).
 *
 * - Acquires one shared `GPUDevice` per window to prevent browser / `WKWebView` adapter
 *   exhaustion across multiple concurrent `<GpuCanvas>` instances.
 * - Retains canonical CPU `CoaxWgslArtifact` shader descriptors (`coax/lib/gpu/README.md`)
 *   and automatically re-hydrates `GPUShaderModule` & `GPURenderPipeline` objects on
 *   `device.lost` (OS sleep/wake or GPU reset) and `"oa:coax-wgsl-hmr"` shader hot-swaps.
 */
import { Context, Effect, Layer } from "effect"

export interface CoaxWgslArtifact {
  readonly kind: "coax-wgsl-v1"
  readonly moduleId: string
  readonly wgsl: string
  readonly vertexEntry: string
  readonly fragmentEntry: string
  readonly computeEntry?: string | undefined
  readonly uniformBytes: number
  readonly shaderSha256?: string | undefined
}

export interface GpuShaderCompilationEventDetail {
  readonly moduleId: string
  readonly ok: boolean
  readonly errorCount: number
  readonly firstError: string | null
  readonly errorMessage: string | null
  readonly shaderSha256: string
  readonly elapsedMs: number
}

// ---- Minimal structural WebGPU host interfaces (zero external @webgpu/types dependency) ----

export interface WebGpuCompilationMessage {
  readonly type: "error" | "warning" | "info"
  readonly lineNum?: number
  readonly linePos?: number
  readonly message: string
}

export interface WebGpuCompilationInfo {
  readonly messages: ReadonlyArray<WebGpuCompilationMessage>
}

export interface WebGpuShaderModule {
  readonly getCompilationInfo?: () => Promise<WebGpuCompilationInfo>
}

export interface WebGpuBuffer {
  readonly size?: number
  readonly destroy: () => void
}

export type WebGpuBindGroupLayout = object
export type WebGpuPipelineLayout = object
export type WebGpuBindGroup = object

export interface WebGpuRenderPipeline {
  readonly getBindGroupLayout?: (index: number) => WebGpuBindGroupLayout
}

export interface WebGpuRenderPassEncoder {
  readonly setViewport?: (
    x: number,
    y: number,
    width: number,
    height: number,
    minDepth: number,
    maxDepth: number
  ) => void
  readonly setScissorRect?: (x: number, y: number, width: number, height: number) => void
  readonly setPipeline: (pipeline: WebGpuRenderPipeline) => void
  readonly setBindGroup: (index: number, bindGroup: WebGpuBindGroup) => void
  readonly draw: (
    vertexCount: number,
    instanceCount?: number,
    firstVertex?: number,
    firstInstance?: number
  ) => void
  readonly end: () => void
}

export interface WebGpuCommandEncoder {
  readonly beginRenderPass: (descriptor: unknown) => WebGpuRenderPassEncoder
  readonly finish: () => unknown
}

export interface WebGpuQueue {
  readonly writeBuffer: (
    buffer: WebGpuBuffer,
    bufferOffset: number,
    data: ArrayBuffer | ArrayBufferView,
    dataOffset?: number,
    size?: number
  ) => void
  readonly submit: (commandBuffers: ReadonlyArray<unknown>) => void
}

export interface WebGpuDeviceLostInfo {
  readonly reason: string
  readonly message: string
}

export interface WebGpuDevice {
  readonly limits?: {
    readonly maxTextureDimension2D?: number
  }
  readonly lost?: PromiseLike<WebGpuDeviceLostInfo>
  readonly destroy: () => void
  readonly createShaderModule: (descriptor: {
    readonly label?: string
    readonly code: string
  }) => WebGpuShaderModule
  readonly createBindGroupLayout?: (descriptor: unknown) => WebGpuBindGroupLayout
  readonly createPipelineLayout?: (descriptor: unknown) => WebGpuPipelineLayout
  readonly createRenderPipeline: (descriptor: unknown) => WebGpuRenderPipeline
  readonly createRenderPipelineAsync?: (descriptor: unknown) => Promise<WebGpuRenderPipeline>
  readonly createBuffer: (descriptor: {
    readonly label?: string
    readonly size: number
    readonly usage: number
  }) => WebGpuBuffer
  readonly createBindGroup: (descriptor: unknown) => WebGpuBindGroup
  readonly createCommandEncoder?: (descriptor?: { readonly label?: string }) => WebGpuCommandEncoder
  readonly queue: WebGpuQueue
}

export interface WebGpuAdapter {
  readonly requestDevice: (descriptor?: unknown) => Promise<WebGpuDevice>
}

export interface WebGpuNavigatorGpu {
  readonly getPreferredCanvasFormat?: () => string
  readonly requestAdapter: (options?: {
    readonly powerPreference?: "low-power" | "high-performance"
  }) => Promise<WebGpuAdapter | null>
}

export interface WebGpuCanvasContext {
  readonly configure: (configuration: {
    readonly device: WebGpuDevice
    readonly format: string
    readonly alphaMode?: "opaque" | "premultiplied"
  }) => void
  readonly unconfigure?: () => void
  readonly getCurrentTexture: () => {
    readonly createView: () => unknown
  }
}

// WebGPU usage bitmasks per W3C WebGPU specification
export const GPU_BUFFER_USAGE = {
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  STORAGE: 0x0080
} as const

export const GPU_SHADER_STAGE = {
  VERTEX: 0x1,
  FRAGMENT: 0x2,
  COMPUTE: 0x4
} as const

export interface DetectedWgslBinding {
  readonly binding: number
  readonly kind: "uniform" | "read-only-storage" | "storage"
}

/**
 * Inspects `@group(0) @binding(N) var<...>` declarations in a compiled WGSL module so
 * explicit `GPUBindGroupLayout` creation matches every `coax wgsl` shader deterministically.
 */
export const inspectWgslGroup0Bindings = (wgsl: string): ReadonlyArray<DetectedWgslBinding> => {
  const byBinding = new Map<number, DetectedWgslBinding>()
  const re = /@group\(0\)\s*@binding\((\d+)\)\s*var(?:<([^>]+)>)?/g
  for (const match of wgsl.matchAll(re)) {
    const binding = Number.parseInt(match[1] ?? "-1", 10)
    if (!Number.isFinite(binding) || binding < 0) continue
    const qualifier = (match[2] ?? "").replace(/\s+/g, "")
    const kind: DetectedWgslBinding["kind"] = qualifier.startsWith("uniform")
      ? "uniform"
      : qualifier.includes("read_write")
        ? "storage"
        : "read-only-storage"
    byBinding.set(binding, { binding, kind })
  }
  return [...byBinding.values()].sort((a, b) => a.binding - b.binding)
}

export interface CompiledGpuPipelineEntry {
  readonly epoch: number
  readonly device: WebGpuDevice
  readonly format: string
  readonly shader: CoaxWgslArtifact
  readonly pipeline: WebGpuRenderPipeline
  readonly bindGroupLayout: WebGpuBindGroupLayout | null
  readonly bindings: ReadonlyArray<DetectedWgslBinding>
}

export type GpuDeviceEvent =
  | { readonly _tag: "DeviceLost"; readonly epoch: number; readonly reason: string; readonly message: string }
  | { readonly _tag: "DeviceAcquired"; readonly epoch: number }
  | { readonly _tag: "ShaderUpdated"; readonly moduleId: string; readonly shader: CoaxWgslArtifact }

export interface GpuDeviceManager {
  readonly isSupported: () => boolean
  readonly getEpoch: () => number
  readonly getDeviceLostCount: () => number
  readonly getPreferredFormat: () => string
  readonly acquireDevice: () => Promise<WebGpuDevice | null>
  readonly ensurePipeline: (
    shader: CoaxWgslArtifact,
    options?: { readonly format?: string | undefined; readonly shaderSha256?: string | undefined }
  ) => Promise<CompiledGpuPipelineEntry | null>
  readonly getOrCreatePipeline: (
    shader: CoaxWgslArtifact,
    options?: { readonly format?: string | undefined; readonly shaderSha256?: string | undefined }
  ) => Promise<CompiledGpuPipelineEntry | null>
  readonly registerShader: (shader: CoaxWgslArtifact) => Promise<CompiledGpuPipelineEntry | null>
  readonly updateShaderArtifact: (shader: CoaxWgslArtifact) => void
  readonly getRetainedShader: (moduleId: string) => CoaxWgslArtifact | undefined
  readonly subscribe: (listener: (event: GpuDeviceEvent) => void) => () => void
  readonly simulateDeviceLostForTesting: (message?: string) => void
  readonly dispose: () => void
}

export interface CreateGpuDeviceManagerOptions {
  readonly gpu?: WebGpuNavigatorGpu | null | undefined
  readonly navigatorGpu?: WebGpuNavigatorGpu | null | undefined
  readonly powerPreference?: "low-power" | "high-performance" | undefined
}

const resolveAmbientNavigatorGpu = (): WebGpuNavigatorGpu | null => {
  if (typeof navigator === "undefined") return null
  const maybeGpu = (navigator as unknown as { readonly gpu?: WebGpuNavigatorGpu | undefined }).gpu
  return maybeGpu && typeof maybeGpu.requestAdapter === "function" ? maybeGpu : null
}

const fnv1aHex = (text: string): string => {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, "0")
}

const SHA256_TABLES = (() => {
  const primes: number[] = []
  for (let n = 2; primes.length < 64; n += 1) {
    if (primes.every((p) => n % p !== 0)) primes.push(n)
  }
  const init = Uint32Array.from(
    primes.slice(0, 8),
    (p) => Math.floor((Math.sqrt(p) % 1) * 4_294_967_296) >>> 0
  )
  const k = Uint32Array.from(primes, (p) => Math.floor((Math.cbrt(p) % 1) * 4_294_967_296) >>> 0)
  return { init, k }
})()

const rotr32 = (value: number, bits: number): number =>
  ((value >>> bits) | (value << (32 - bits))) >>> 0

/**
 * Synchronous pure-TS FIPS 180-4 UTF-8 SHA-256 hex digest (64 lowercase hex chars),
 * avoiding `crypto.subtle.digest` async microtask races when dispatching `"oa:gpu-shader-compilation"`.
 */
export const sha256HexUtf8 = (code: string): string => {
  const bytes = new TextEncoder().encode(code)
  const padLen = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(padLen)
  padded.set(bytes, 0)
  padded[bytes.length] = 0x80
  const dv = new DataView(padded.buffer)
  dv.setUint32(padLen - 8, Math.floor(bytes.length / 536_870_912) >>> 0, false)
  dv.setUint32(padLen - 4, (bytes.length << 3) >>> 0, false)

  const state = Uint32Array.from(SHA256_TABLES.init)
  const w = new Uint32Array(64)
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = dv.getUint32(off + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0
      const w2 = w[i - 2] ?? 0
      const s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3)
      const s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10)
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0
    }

    let a = state[0] ?? 0
    let b = state[1] ?? 0
    let c = state[2] ?? 0
    let d = state[3] ?? 0
    let e = state[4] ?? 0
    let f = state[5] ?? 0
    let g = state[6] ?? 0
    let h = state[7] ?? 0

    for (let i = 0; i < 64; i += 1) {
      const sum1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + sum1 + ch + (SHA256_TABLES.k[i] ?? 0) + (w[i] ?? 0)) >>> 0
      const sum0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (sum0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }

    state[0] = ((state[0] ?? 0) + a) >>> 0
    state[1] = ((state[1] ?? 0) + b) >>> 0
    state[2] = ((state[2] ?? 0) + c) >>> 0
    state[3] = ((state[3] ?? 0) + d) >>> 0
    state[4] = ((state[4] ?? 0) + e) >>> 0
    state[5] = ((state[5] ?? 0) + f) >>> 0
    state[6] = ((state[6] ?? 0) + g) >>> 0
    state[7] = ((state[7] ?? 0) + h) >>> 0
  }

  return Array.from(state, (word) => (word >>> 0).toString(16).padStart(8, "0")).join("")
}

export const createGpuDeviceManager = (
  options?: CreateGpuDeviceManagerOptions | undefined
): GpuDeviceManager => {
  const resolveGpu = (): WebGpuNavigatorGpu | null =>
    options?.gpu ?? options?.navigatorGpu ?? resolveAmbientNavigatorGpu()

  let currentDevice: WebGpuDevice | null = null
  let inflightDevice: Promise<WebGpuDevice | null> | null = null
  let epoch = 0
  let lostCount = 0
  let disposed = false

  const retainedShaders = new Map<string, CoaxWgslArtifact>()
  const hmrOverrides = new Map<
    string,
    { readonly replacedWgsl: string | undefined; readonly shader: CoaxWgslArtifact }
  >()
  const pipelineCache = new Map<string, Promise<CompiledGpuPipelineEntry | null>>()
  const listeners = new Set<(event: GpuDeviceEvent) => void>()
  let ignoredDeviceErrors = 0

  const emit = (event: GpuDeviceEvent): void => {
    for (const listener of listeners) {
      try {
        listener(event)
      } catch {
        ignoredDeviceErrors += 1
      }
    }
  }

  const handleDeviceLost = (lostDevice: WebGpuDevice, info: WebGpuDeviceLostInfo): void => {
    if (disposed) return
    if (currentDevice === lostDevice) {
      currentDevice = null
      inflightDevice = null
      pipelineCache.clear()
      lostCount += 1
      epoch += 1
      emit({
        _tag: "DeviceLost",
        epoch,
        reason: info.reason,
        message: info.message
      })
    }
  }

  const acquireDevice = async (): Promise<WebGpuDevice | null> => {
    if (disposed) return null
    if (currentDevice !== null) return currentDevice
    if (inflightDevice !== null) return inflightDevice

    const gpu = resolveGpu()
    if (gpu === null) return null

    const requestPromise = (async (): Promise<WebGpuDevice | null> => {
      try {
        const adapter =
          (await gpu.requestAdapter({
            powerPreference: options?.powerPreference ?? "high-performance"
          })) ?? (await gpu.requestAdapter())
        if (adapter === null || disposed) {
          return null
        }
        const device = await adapter.requestDevice()
        if (disposed) {
          try {
            device.destroy()
          } catch {
            // ignore destroy errors
          }
          return null
        }
        currentDevice = device
        epoch += 1
        const capturedEpoch = epoch
        if (device.lost && typeof device.lost.then === "function") {
          void device.lost.then((info) => {
            handleDeviceLost(device, info ?? { reason: "unknown", message: "GPUDevice lost" })
          })
        }
        emit({ _tag: "DeviceAcquired", epoch: capturedEpoch })
        return device
      } catch {
        ignoredDeviceErrors += 1
        return null
      } finally {
        inflightDevice = null
      }
    })()

    inflightDevice = requestPromise
    return requestPromise
  }

  const getPreferredFormat = (): string => {
    const gpu = resolveGpu()
    if (gpu && typeof gpu.getPreferredCanvasFormat === "function") {
      try {
        return gpu.getPreferredCanvasFormat()
      } catch {
        ignoredDeviceErrors += 1
        return "bgra8unorm"
      }
    }
    return "bgra8unorm"
  }

  const dispatchShaderCompilationEvent = (detail: GpuShaderCompilationEventDetail): void => {
    if (
      typeof globalThis.window !== "undefined" &&
      typeof globalThis.window.dispatchEvent === "function" &&
      typeof CustomEvent === "function"
    ) {
      globalThis.window.dispatchEvent(new CustomEvent("oa:gpu-shader-compilation", { detail }))
    }
  }

  const ensurePipeline = async (
    shader: CoaxWgslArtifact,
    pipelineOptions?: { readonly format?: string | undefined; readonly shaderSha256?: string | undefined },
    attempt = 0
  ): Promise<CompiledGpuPipelineEntry | null> => {
    if (disposed || attempt > 3) return null
    const override = hmrOverrides.get(shader.moduleId)
    const activeShader =
      override !== undefined && override.replacedWgsl === shader.wgsl ? override.shader : shader
    if (
      override !== undefined &&
      override.replacedWgsl !== shader.wgsl &&
      override.shader.wgsl !== shader.wgsl
    ) {
      hmrOverrides.delete(shader.moduleId)
    }
    retainedShaders.set(activeShader.moduleId, activeShader)

    const device = await acquireDevice()
    if (device === null || disposed) return null
    if (currentDevice !== device) {
      return ensurePipeline(shader, pipelineOptions, attempt + 1)
    }

    const capturedEpoch = epoch
    const format = pipelineOptions?.format ?? getPreferredFormat()
    const key = `${capturedEpoch}|${activeShader.moduleId}|${format}|${fnv1aHex(activeShader.wgsl)}`
    const cached = pipelineCache.get(key)
    if (cached !== undefined) {
      const entry = await cached
      if (entry !== null && currentDevice === entry.device && epoch === entry.epoch) {
        return entry
      }
      pipelineCache.delete(key)
      if (!disposed && (currentDevice !== device || epoch !== capturedEpoch)) {
        return ensurePipeline(shader, pipelineOptions, attempt + 1)
      }
      return entry
    }

    const buildPromise = (async (): Promise<CompiledGpuPipelineEntry | null> => {
      const compileStartMs = typeof performance !== "undefined" ? performance.now() : 0
      const shaderModule = device.createShaderModule({
        label: activeShader.moduleId,
        code: activeShader.wgsl
      })

      if (typeof shaderModule.getCompilationInfo === "function") {
        const info = await shaderModule.getCompilationInfo()
        const elapsedMs = Math.max(
          0,
          (typeof performance !== "undefined" ? performance.now() : 0) - compileStartMs
        )
        const fatal = info.messages.filter((msg) => msg.type === "error")
        const ok = fatal.length === 0
        const firstError = fatal[0]?.message ?? null
        const shaderSha256 =
          pipelineOptions?.shaderSha256 ??
          activeShader.shaderSha256 ??
          sha256HexUtf8(activeShader.wgsl)
        dispatchShaderCompilationEvent({
          moduleId: activeShader.moduleId,
          ok,
          errorCount: fatal.length,
          firstError,
          errorMessage: firstError,
          shaderSha256,
          elapsedMs
        })
        if (!ok) {
          pipelineCache.delete(key)
          return null
        }
      }

      if (disposed || currentDevice !== device || epoch !== capturedEpoch) {
        pipelineCache.delete(key)
        return null
      }

      const bindings = inspectWgslGroup0Bindings(activeShader.wgsl)
      let bindGroupLayout: WebGpuBindGroupLayout | null = null
      let layoutDesc: WebGpuPipelineLayout | "auto" = "auto"

      if (
        typeof device.createBindGroupLayout === "function" &&
        typeof device.createPipelineLayout === "function"
      ) {
        bindGroupLayout = device.createBindGroupLayout({
          label: `${activeShader.moduleId}:bgl0`,
          entries: bindings.map((b) => ({
            binding: b.binding,
            visibility: GPU_SHADER_STAGE.VERTEX | GPU_SHADER_STAGE.FRAGMENT,
            buffer: { type: b.kind }
          }))
        })
        layoutDesc = device.createPipelineLayout({
          label: `${activeShader.moduleId}:layout`,
          bindGroupLayouts: [bindGroupLayout]
        })
      }

      const pipelineDescriptor = {
        label: `${activeShader.moduleId}:pipeline`,
        layout: layoutDesc,
        vertex: {
          module: shaderModule,
          entryPoint: activeShader.vertexEntry
        },
        fragment: {
          module: shaderModule,
          entryPoint: activeShader.fragmentEntry,
          targets: [
            {
              format,
              blend: {
                color: {
                  srcFactor: "one",
                  dstFactor: "one-minus-src-alpha",
                  operation: "add"
                },
                alpha: {
                  srcFactor: "one",
                  dstFactor: "one-minus-src-alpha",
                  operation: "add"
                }
              }
            }
          ]
        },
        primitive: {
          topology: "triangle-list"
        }
      }

      const pipeline =
        typeof device.createRenderPipelineAsync === "function"
          ? await device.createRenderPipelineAsync(pipelineDescriptor)
          : device.createRenderPipeline(pipelineDescriptor)

      if (disposed || currentDevice !== device || epoch !== capturedEpoch) {
        pipelineCache.delete(key)
        return null
      }

      const resolvedBgl =
        bindGroupLayout ??
        (typeof pipeline.getBindGroupLayout === "function" ? pipeline.getBindGroupLayout(0) : null)

      return {
        epoch: capturedEpoch,
        device,
        format,
        shader: activeShader,
        pipeline,
        bindGroupLayout: resolvedBgl,
        bindings
      }
    })().catch(() => {
      ignoredDeviceErrors += 1
      pipelineCache.delete(key)
      return null
    })

    pipelineCache.set(key, buildPromise)
    const built = await buildPromise
    if (built === null && !disposed && (currentDevice !== device || epoch !== capturedEpoch)) {
      pipelineCache.delete(key)
      return ensurePipeline(shader, pipelineOptions, attempt + 1)
    }
    return built
  }

  const updateShaderArtifact = (shader: CoaxWgslArtifact): void => {
    if (disposed) return
    const prev = retainedShaders.get(shader.moduleId)
    hmrOverrides.set(shader.moduleId, {
      replacedWgsl: prev?.wgsl,
      shader
    })
    retainedShaders.set(shader.moduleId, shader)
    for (const cacheKey of [...pipelineCache.keys()]) {
      if (cacheKey.includes(`|${shader.moduleId}|`)) {
        pipelineCache.delete(cacheKey)
      }
    }
    emit({ _tag: "ShaderUpdated", moduleId: shader.moduleId, shader })
  }

  let unsubWindowHmr: (() => void) | null = null
  if (
    typeof globalThis.window !== "undefined" &&
    typeof globalThis.window.addEventListener === "function"
  ) {
    const hmrWin = globalThis.window
    const onHmr = (event: Event) => {
      const detail = (event as CustomEvent<CoaxWgslArtifact | undefined>).detail
      if (detail && detail.kind === "coax-wgsl-v1" && typeof detail.wgsl === "string") {
        updateShaderArtifact(detail)
      }
    }
    hmrWin.addEventListener("oa:coax-wgsl-hmr", onHmr)
    unsubWindowHmr = () => {
      hmrWin.removeEventListener("oa:coax-wgsl-hmr", onHmr)
    }
  }

  return {
    isSupported: () => resolveGpu() !== null,
    getEpoch: () => epoch,
    getDeviceLostCount: () => lostCount,
    getPreferredFormat,
    acquireDevice,
    ensurePipeline,
    getOrCreatePipeline: ensurePipeline,
    registerShader: (shader) => ensurePipeline(shader),
    updateShaderArtifact,
    getRetainedShader: (moduleId) => retainedShaders.get(moduleId),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    simulateDeviceLostForTesting: (message = "Simulated GPUDevice.lost") => {
      if (currentDevice !== null) {
        handleDeviceLost(currentDevice, { reason: "unknown", message })
      } else {
        lostCount += 1
        epoch += 1
        pipelineCache.clear()
        emit({ _tag: "DeviceLost", epoch, reason: "unknown", message })
      }
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      unsubWindowHmr?.()
      unsubWindowHmr = null
      pipelineCache.clear()
      listeners.clear()
      const dev = currentDevice
      currentDevice = null
      inflightDevice = null
      if (dev !== null) {
        try {
          dev.destroy()
        } catch {
          ignoredDeviceErrors += 1
        }
      }
      void ignoredDeviceErrors
    }
  }
}

export const makeGpuDeviceManager = createGpuDeviceManager

const WINDOW_SINGLETON_KEY = Symbol.for("@openagentsinc/ui/WindowGpuDeviceManager")

/**
 * Returns the shared window-scoped `GpuDeviceManager` singleton so multiple `<GpuCanvas>`
 * mounts share a single `GPUDevice` across the document lifetime.
 */
export const getWindowGpuDeviceManager = (): GpuDeviceManager => {
  if (typeof window === "undefined") {
    return createGpuDeviceManager()
  }
  const host = window as unknown as Record<symbol, GpuDeviceManager | undefined>
  let existing = host[WINDOW_SINGLETON_KEY]
  if (existing === undefined) {
    existing = createGpuDeviceManager()
    Object.defineProperty(host, WINDOW_SINGLETON_KEY, {
      value: existing,
      configurable: true,
      enumerable: false,
      writable: true
    })
  }
  return existing
}

export const resetWindowGpuDeviceManagerForTests = (): void => {
  if (typeof window === "undefined") return
  const host = window as unknown as Record<symbol, GpuDeviceManager | undefined>
  const existing = host[WINDOW_SINGLETON_KEY]
  if (existing !== undefined) {
    existing.dispose()
    delete host[WINDOW_SINGLETON_KEY]
  }
}

/**
 * Deterministic simulated WebGPU backend for headless Vitest & `@anomaly/tear-browser`
 * suites when testing `device.lost` recovery, uniform uploads, and render pass counts
 * without depending on OS GPU drivers.
 */
export interface SimulatedWebGpuTelemetry {
  requestAdapterCalls: number
  requestDeviceCalls: number
  shaderCompilations: number
  renderPassCount: number
  writeBufferCount: number
  triggerDeviceLost: (message?: string) => void
}

export const createSimulatedNavigatorGpu = (): {
  readonly gpu: WebGpuNavigatorGpu
  readonly telemetry: SimulatedWebGpuTelemetry
} => {
  let activeLostResolver: ((info: WebGpuDeviceLostInfo) => void) | null = null
  const telemetry: SimulatedWebGpuTelemetry = {
    requestAdapterCalls: 0,
    requestDeviceCalls: 0,
    shaderCompilations: 0,
    renderPassCount: 0,
    writeBufferCount: 0,
    triggerDeviceLost: (message = "Simulated GPUDevice.lost") => {
      const resolve = activeLostResolver
      activeLostResolver = null
      resolve?.({ reason: "unknown", message })
    }
  }

  const gpu: WebGpuNavigatorGpu = {
    getPreferredCanvasFormat: () => "bgra8unorm",
    requestAdapter: async () => {
      telemetry.requestAdapterCalls += 1
      return {
        requestDevice: async () => {
          telemetry.requestDeviceCalls += 1
          let settledInfo: WebGpuDeviceLostInfo | null = null
          const waiters: Array<(info: WebGpuDeviceLostInfo) => void> = []
          activeLostResolver = (info) => {
            if (settledInfo !== null) return
            settledInfo = info
            for (const fn of waiters.splice(0, waiters.length)) fn(info)
          }
          const lost: Promise<WebGpuDeviceLostInfo> = Promise.resolve({
            then: (resolve: (value: WebGpuDeviceLostInfo) => void) => {
              if (settledInfo !== null) {
                resolve(settledInfo)
              } else {
                waiters.push(resolve)
              }
            }
          } as PromiseLike<WebGpuDeviceLostInfo>)
          return {
            limits: { maxTextureDimension2D: 8192 },
            lost,
            destroy: () => {
              activeLostResolver = null
            },
            createShaderModule: (desc) => {
              if (desc.code.length > 0) telemetry.shaderCompilations += 1
              return {
                getCompilationInfo: async () => ({ messages: [] })
              }
            },
            createBindGroupLayout: () => ({}),
            createPipelineLayout: () => ({}),
            createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
            createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
            createBuffer: (desc) => ({ size: desc.size, destroy: () => {} }),
            createBindGroup: () => ({}),
            createCommandEncoder: () => ({
              beginRenderPass: () => {
                telemetry.renderPassCount += 1
                return {
                  setViewport: () => {},
                  setScissorRect: () => {},
                  setPipeline: () => {},
                  setBindGroup: () => {},
                  draw: () => {},
                  end: () => {}
                }
              },
              finish: () => ({})
            }),
            queue: {
              writeBuffer: () => {
                telemetry.writeBufferCount += 1
              },
              submit: () => {}
            }
          }
        }
      }
    }
  }

  return { gpu, telemetry }
}

export const makeGpuDeviceService = (options?: CreateGpuDeviceManagerOptions | undefined) =>
  Effect.acquireRelease(
    Effect.sync(() => createGpuDeviceManager(options)),
    (manager) => Effect.sync(() => manager.dispose())
  )

export class GpuDeviceService extends Context.Service<GpuDeviceService, GpuDeviceManager>()(
  "@openagentsinc/ui/GpuDeviceService"
) {}

export const GpuDeviceLive: Layer.Layer<GpuDeviceService> = Layer.sync(
  GpuDeviceService,
  () => getWindowGpuDeviceManager()
)

export const GpuDeviceTestLayer = (
  options?: CreateGpuDeviceManagerOptions | undefined
): Layer.Layer<GpuDeviceService> =>
  Layer.effect(GpuDeviceService, makeGpuDeviceService(options))
