// Firm reason: 6 (Structural WebGPU interfaces & bitflag constants split out of gpu.ts for modular @openagentsinc/effect-3d types).

export interface WebGpuBufferLike {
  readonly destroy: () => void
  readonly mapAsync?: (mode: number, offset?: number, size?: number) => Promise<void>
  readonly getMappedRange?: (offset?: number, size?: number) => ArrayBuffer
  readonly unmap?: () => void
}

export interface WebGpuTextureViewLike {}

export interface WebGpuTextureLike {
  readonly createView: () => WebGpuTextureViewLike
  readonly destroy: () => void
}

export interface WebGpuSamplerLike {}

export interface WebGpuCompilationMessageLike {
  readonly type: string
  readonly message: string
  readonly lineNum?: number | undefined
  readonly linePos?: number | undefined
}

export interface WebGpuShaderModuleLike {
  readonly getCompilationInfo?: () => Promise<{
    readonly messages: ReadonlyArray<WebGpuCompilationMessageLike>
  }>
}

export interface WebGpuBindGroupLayoutLike {}
export interface WebGpuBindGroupLike {}

export interface WebGpuRenderPipelineLike {
  readonly getBindGroupLayout: (index: number) => WebGpuBindGroupLayoutLike
}

export interface WebGpuRenderPassEncoderLike {
  readonly setPipeline: (pipeline: WebGpuRenderPipelineLike) => void
  readonly setBindGroup: (index: number, bindGroup: WebGpuBindGroupLike) => void
  readonly setVertexBuffer: (slot: number, buffer: WebGpuBufferLike) => void
  readonly setIndexBuffer: (buffer: WebGpuBufferLike, format: "uint16" | "uint32") => void
  readonly draw?: (
    vertexCount: number,
    instanceCount?: number,
    firstVertex?: number,
    firstInstance?: number
  ) => void
  readonly drawIndexed: (
    indexCount: number,
    instanceCount?: number,
    firstIndex?: number,
    baseVertex?: number,
    firstInstance?: number
  ) => void
  readonly end: () => void
}

export interface WebGpuCommandEncoderLike {
  readonly beginRenderPass: (descriptor: unknown) => WebGpuRenderPassEncoderLike
  readonly copyTextureToBuffer?: (
    source: unknown,
    destination: unknown,
    copySize: ReadonlyArray<number>
  ) => void
  readonly finish: () => unknown
}

export interface WebGpuQueueLike {
  readonly writeBuffer: (
    buffer: WebGpuBufferLike,
    bufferOffset: number,
    data: ArrayBufferView
  ) => void
  readonly writeTexture?: (
    destination: unknown,
    data: ArrayBufferView,
    dataLayout: unknown,
    size: ReadonlyArray<number>
  ) => void
  readonly submit: (commandBuffers: ReadonlyArray<unknown>) => void
}

export interface WebGpuDeviceLike {
  readonly queue: WebGpuQueueLike
  readonly createBuffer: (descriptor: {
    readonly label?: string
    readonly size: number
    readonly usage: number
  }) => WebGpuBufferLike
  readonly createTexture: (descriptor: {
    readonly label?: string
    readonly size: ReadonlyArray<number>
    readonly format: string
    readonly usage: number
  }) => WebGpuTextureLike
  readonly createSampler?: (descriptor?: unknown) => WebGpuSamplerLike
  readonly createShaderModule: (descriptor: {
    readonly label?: string
    readonly code: string
  }) => WebGpuShaderModuleLike
  readonly createRenderPipeline: (descriptor: unknown) => WebGpuRenderPipelineLike
  readonly createBindGroup: (descriptor: unknown) => WebGpuBindGroupLike
  readonly createCommandEncoder: (descriptor?: {
    readonly label?: string
  }) => WebGpuCommandEncoderLike
  readonly destroy?: () => void
}

export interface WebGpuAdapterLike {
  readonly requestDevice: () => Promise<WebGpuDeviceLike | null>
}

export interface WebGpuNavigatorLike {
  readonly requestAdapter: (options?: {
    readonly powerPreference?: "high-performance" | "low-power"
  }) => Promise<WebGpuAdapterLike | null>
  readonly getPreferredCanvasFormat: () => string
}

export interface WebGpuCanvasContextLike {
  readonly configure: (config: {
    readonly device: WebGpuDeviceLike
    readonly format: string
    readonly alphaMode?: string
  }) => void
  readonly getCurrentTexture: () => WebGpuTextureLike
  readonly unconfigure?: () => void
}

export interface BrowserCanvasLike {
  width: number
  height: number
  readonly getContext: (contextId: string) => unknown
}

export const GPU_BUFFER_USAGE = {
  MAP_READ: 0x0001,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080
} as const

export const GPU_TEXTURE_USAGE = {
  COPY_SRC: 0x0001,
  COPY_DST: 0x0002,
  TEXTURE_BINDING: 0x0004,
  RENDER_ATTACHMENT: 0x0010
} as const

export const GPU_MAP_MODE = {
  READ: 0x0001
} as const
