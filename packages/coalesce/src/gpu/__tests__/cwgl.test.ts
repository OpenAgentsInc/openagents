import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { brotliCompressSync, constants as zlibConstants } from "node:zlib"
import ts from "typescript"
import { describe, expect, it } from "vitest"
import {
  CWGL_HEADER_BYTES,
  CWGL_MAGIC,
  CWGL_VERSION,
  CwglBlend,
  CwglBuf,
  CwglDrawMode,
  CwglOp,
  CwglTexFlag,
  CwglUsage,
  createCwglFallbackRenderer,
  createCwglRunner,
  resolveCoalesceWebGpuFallback
} from "../index.js"

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, "../../../../..")

interface RecordedCall {
  readonly fn: string
  readonly args: readonly unknown[]
}

function createMockWebGL2(opts?: {
  readonly failShader?: boolean
  readonly failLink?: boolean
}): {
  readonly gl: WebGL2RenderingContext
  readonly calls: RecordedCall[]
  readonly canvas: { width: number; height: number }
} {
  const calls: RecordedCall[] = []
  const canvas = { width: 0, height: 0 }
  let nextId = 1

  const rec = (fn: string, ...args: unknown[]): void => {
    calls.push({ fn, args })
  }

  const mock: Record<string, unknown> = {
    canvas,
    // Constants
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    STREAM_DRAW: 0x88e0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_3D: 0x806f,
    TEXTURE0: 0x84c0,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_WRAP_R: 0x8072,
    LINEAR: 0x2601,
    NEAREST: 0x2600,
    REPEAT: 0x2901,
    CLAMP_TO_EDGE: 0x812f,
    RGBA: 0x1908,
    R8: 0x8229,
    RED: 0x1903,
    UNSIGNED_BYTE: 0x1401,
    FLOAT: 0x1406,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    COLOR_BUFFER_BIT: 0x4000,
    BLEND: 0x0be2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    ONE: 1,
    TRIANGLES: 0x0004,
    TRIANGLE_STRIP: 0x0005,
    LINES: 0x0001,
    LINE_STRIP: 0x0003,
    POINTS: 0x0000,

    // Methods
    createShader: (type: number) => {
      const sh = { kind: "shader", id: nextId++, type }
      rec("createShader", type)
      return sh
    },
    shaderSource: (sh: unknown, src: string) => rec("shaderSource", sh, src),
    compileShader: (sh: unknown) => rec("compileShader", sh),
    getShaderParameter: (_sh: unknown, pname: number) =>
      pname === 0x8b81 ? !opts?.failShader : true,
    getShaderInfoLog: () => (opts?.failShader ? "mock syntax error" : ""),
    deleteShader: (sh: unknown) => rec("deleteShader", sh),

    createProgram: () => {
      const p = { kind: "program", id: nextId++ }
      rec("createProgram")
      return p
    },
    attachShader: (p: unknown, sh: unknown) => rec("attachShader", p, sh),
    linkProgram: (p: unknown) => rec("linkProgram", p),
    getProgramParameter: (_p: unknown, pname: number) =>
      pname === 0x8b82 ? !opts?.failLink : true,
    getProgramInfoLog: () => (opts?.failLink ? "mock link error" : ""),
    useProgram: (p: unknown) => rec("useProgram", p),
    deleteProgram: (p: unknown) => rec("deleteProgram", p),
    getUniformLocation: (p: unknown, name: string) => {
      rec("getUniformLocation", p, name)
      return { kind: "uloc", name }
    },

    createBuffer: () => {
      const b = { kind: "buffer", id: nextId++ }
      rec("createBuffer")
      return b
    },
    bindBuffer: (target: number, b: unknown) => rec("bindBuffer", target, b),
    bufferData: (target: number, data: Uint8Array, usage: number) =>
      rec("bufferData", target, new Uint8Array(data), usage),
    bufferSubData: (target: number, offset: number, data: Uint8Array) =>
      rec("bufferSubData", target, offset, new Uint8Array(data)),
    deleteBuffer: (b: unknown) => rec("deleteBuffer", b),

    createTexture: () => {
      const t = { kind: "texture", id: nextId++ }
      rec("createTexture")
      return t
    },
    activeTexture: (unit: number) => rec("activeTexture", unit),
    bindTexture: (target: number, t: unknown) => rec("bindTexture", target, t),
    texParameteri: (target: number, pname: number, param: number) =>
      rec("texParameteri", target, pname, param),
    texImage2D: (
      target: number,
      level: number,
      internalformat: number,
      width: number,
      height: number,
      border: number,
      format: number,
      type: number,
      pixels: Uint8Array | null
    ) =>
      rec(
        "texImage2D",
        target,
        level,
        internalformat,
        width,
        height,
        border,
        format,
        type,
        pixels ? new Uint8Array(pixels) : null
      ),
    texSubImage2D: (
      target: number,
      level: number,
      x: number,
      y: number,
      w: number,
      h: number,
      format: number,
      type: number,
      pixels: Uint8Array
    ) => rec("texSubImage2D", target, level, x, y, w, h, format, type, new Uint8Array(pixels)),
    texImage3D: (
      target: number,
      level: number,
      internalformat: number,
      w: number,
      h: number,
      d: number,
      border: number,
      format: number,
      type: number,
      pixels: Uint8Array | null
    ) =>
      rec(
        "texImage3D",
        target,
        level,
        internalformat,
        w,
        h,
        d,
        border,
        format,
        type,
        pixels ? new Uint8Array(pixels) : null
      ),
    deleteTexture: (t: unknown) => rec("deleteTexture", t),

    createFramebuffer: () => {
      const f = { kind: "fbo", id: nextId++ }
      rec("createFramebuffer")
      return f
    },
    bindFramebuffer: (target: number, f: unknown) => rec("bindFramebuffer", target, f),
    framebufferTexture2D: (
      target: number,
      attachment: number,
      textarget: number,
      tex: unknown,
      level: number
    ) => rec("framebufferTexture2D", target, attachment, textarget, tex, level),
    deleteFramebuffer: (f: unknown) => rec("deleteFramebuffer", f),

    viewport: (x: number, y: number, w: number, h: number) => rec("viewport", x, y, w, h),
    clearColor: (r: number, g: number, b: number, a: number) => rec("clearColor", r, g, b, a),
    clear: (mask: number) => rec("clear", mask),
    enable: (cap: number) => rec("enable", cap),
    disable: (cap: number) => rec("disable", cap),
    blendFunc: (sfactor: number, dfactor: number) => rec("blendFunc", sfactor, dfactor),

    uniform1f: (loc: unknown, x: number) => rec("uniform1f", loc, x),
    uniform2f: (loc: unknown, x: number, y: number) => rec("uniform2f", loc, x, y),
    uniform3f: (loc: unknown, x: number, y: number, z: number) => rec("uniform3f", loc, x, y, z),
    uniform4f: (loc: unknown, x: number, y: number, z: number, w: number) =>
      rec("uniform4f", loc, x, y, z, w),
    uniform1i: (loc: unknown, v: number) => rec("uniform1i", loc, v),
    uniformMatrix4fv: (loc: unknown, transpose: boolean, data: Float32Array) =>
      rec("uniformMatrix4fv", loc, transpose, Array.from(data)),
    uniform1fv: (loc: unknown, data: Float32Array) => rec("uniform1fv", loc, Array.from(data)),
    uniform4fv: (loc: unknown, data: Float32Array) => rec("uniform4fv", loc, Array.from(data)),

    enableVertexAttribArray: (loc: number) => rec("enableVertexAttribArray", loc),
    vertexAttribPointer: (
      loc: number,
      size: number,
      type: number,
      normalized: boolean,
      stride: number,
      offset: number
    ) => rec("vertexAttribPointer", loc, size, type, normalized, stride, offset),
    vertexAttribDivisor: (loc: number, divisor: number) => rec("vertexAttribDivisor", loc, divisor),

    drawArrays: (mode: number, first: number, count: number) =>
      rec("drawArrays", mode, first, count),
    drawArraysInstanced: (mode: number, first: number, count: number, instanceCount: number) =>
      rec("drawArraysInstanced", mode, first, count, instanceCount)
  }

  return { gl: mock as unknown as WebGL2RenderingContext, calls, canvas }
}

describe("CWGL v1 compact binary WebGL2 fallback", () => {
  it("encodes, validates header, and executes all 32 opcodes roundtrip against WebGL2", () => {
    expect(Object.keys(CwglOp)).toHaveLength(32)
    expect(Math.min(...Object.values(CwglOp))).toBe(1)
    expect(Math.max(...Object.values(CwglOp))).toBe(32)

    const buf = new CwglBuf(64, 64) // intentionally small to exercise geometric growth
    const vertData = new Float32Array([0, 0, 1, 0, 0, 1])
    const subVertData = new Float32Array([0.5, 0.5])
    const rgba2x2 = new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255
    ])
    const subRgba1x1 = new Uint8Array([10, 20, 30, 255])
    const vol2x2x2 = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    const mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 4, 5, 1]

    buf
      .resize(1280, 720) // 1
      .createProgram(1, "#version 300 es\nvoid main(){}", "#version 300 es\nvoid main(){}") // 2
      .createFragProgram(2, "#version 300 es\nprecision highp float;out vec4 o;void main(){o=vec4(1);}") // 3
      .useProgram(1) // 4
      .createBuffer(10, vertData, CwglUsage.DYNAMIC_DRAW) // 5
      .updateBuffer(10, 8, subVertData) // 6
      .createTextureRgba(20, 2, 2, rgba2x2, CwglTexFlag.LINEAR_REPEAT) // 7
      .updateTextureRgba(20, 1, 1, 1, 1, subRgba1x1) // 8
      .createTextureRgba(21, 64, 64, null, CwglTexFlag.NEAREST_CLAMP) // 7 (empty FBO target)
      .createFbo(30, 21) // 9
      .bindFbo(30) // 10
      .viewport(0, 0, 64, 64) // 11
      .clear(0.1, 0.2, 0.3, 1.0) // 12
      .setBlend(CwglBlend.ALPHA) // 13
      .setBlend(CwglBlend.PREMULTIPLIED) // 13
      .setBlend(CwglBlend.ADDITIVE) // 13
      .setBlend(CwglBlend.NONE) // 13
      .uniform1f("u_t", 1.5) // 14
      .uniform2f("u_res", 1280, 720) // 15
      .uniform3f("u_eye", 1, 2, 3) // 16
      .uniform4f("u_col", 0.25, 0.5, 0.75, 1.0) // 17
      .uniform1i("u_mode", 7) // 18
      .uniformMat4("u_mvp", mat4) // 19
      .uniform1fv("u_weights", [0.25, 0.5, 0.25]) // 20
      .uniform4fv("u_palette", [1, 0, 0, 1, 0, 1, 0, 1]) // 21
      .bindTexture(0, 20, "u_atlas") // 22
      .bindAttrib(10, 0, 2, 8, 0, false) // 23
      .drawArrays(CwglDrawMode.TRIANGLES, 0, 3) // 24
      .useProgram(2) // 4
      .bindFbo(0) // 10
      .viewport(0, 0, 1280, 720) // 11
      .drawFullscreen() // 25
      .bindAttribInstanced(10, 1, 2, 8, 0, 1, true) // 29
      .drawArraysInstanced(CwglDrawMode.TRIANGLE_STRIP, 0, 4, 4096) // 30
      .createTexture3dR8(22, 2, 2, 2, vol2x2x2, CwglTexFlag.LINEAR_REPEAT) // 31
      .bindTexture3d(1, 22, "u_vol") // 32
      .deleteProgram(1) // 26
      .deleteBuffer(10) // 27
      .deleteTexture(20) // 28

    const frame = buf.finish()
    const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
    expect(dv.getUint32(0, true)).toBe(CWGL_MAGIC)
    expect(dv.getUint32(4, true)).toBe(CWGL_VERSION)
    expect(dv.getUint32(8, true)).toBe(buf.opsLength)
    expect(dv.getUint32(12, true)).toBe(buf.dataLength)
    expect(frame.byteLength).toBe(CWGL_HEADER_BYTES + buf.opsLength + buf.dataLength)

    const { gl, calls, canvas } = createMockWebGL2()
    const runner = createCwglRunner(gl)
    const executed = runner.exec(frame)
    expect(executed).toBe(39)

    // Verify key side effects for all 32 opcodes
    expect(canvas).toEqual({ width: 1280, height: 720 })
    const byName = (name: string) => calls.filter((c) => c.fn === name)

    expect(byName("createProgram")).toHaveLength(2)
    expect(byName("useProgram")).toHaveLength(2)
    expect(byName("bufferData")).toHaveLength(1)
    expect(byName("bufferSubData")[0]?.args[1]).toBe(8)
    expect(byName("texImage2D")).toHaveLength(2)
    expect(byName("texImage2D")[1]?.args[8]).toBeNull()
    expect(byName("texSubImage2D")).toHaveLength(1)
    expect(byName("framebufferTexture2D")).toHaveLength(1)
    expect(byName("bindFramebuffer").at(-1)?.args[1]).toBeNull()
    expect(byName("viewport")).toHaveLength(2)
    expect(byName("clearColor")[0]?.args[0]).toBeCloseTo(0.1, 5)
    expect(byName("clear")).toHaveLength(1)
    expect(byName("blendFunc")).toHaveLength(3)
    expect(byName("disable")).toHaveLength(1)

    expect(byName("uniform1f")[0]?.args[1]).toBeCloseTo(1.5, 5)
    expect(byName("uniform2f")[0]?.args.slice(1)).toEqual([1280, 720])
    expect(byName("uniform3f")[0]?.args.slice(1)).toEqual([1, 2, 3])
    expect(byName("uniform4f")[0]?.args.slice(1)).toEqual([0.25, 0.5, 0.75, 1.0])
    expect(byName("uniform1i").map((c) => c.args[1])).toEqual([7, 0, 1])
    expect(byName("uniformMatrix4fv")[0]?.args[2]).toEqual(mat4)
    expect(byName("uniform1fv")[0]?.args[1]).toEqual([0.25, 0.5, 0.25])
    expect(byName("uniform4fv")[0]?.args[1]).toEqual([1, 0, 0, 1, 0, 1, 0, 1])

    expect(byName("vertexAttribPointer")).toHaveLength(2)
    expect(byName("vertexAttribDivisor").map((c) => c.args)).toEqual([
      [0, 0],
      [1, 1]
    ])
    expect(byName("drawArrays").map((c) => c.args)).toEqual([
      [gl.TRIANGLES, 0, 3],
      [gl.TRIANGLES, 0, 3]
    ])
    expect(byName("drawArraysInstanced")[0]?.args).toEqual([gl.TRIANGLE_STRIP, 0, 4, 4096])
    expect(byName("texImage3D")[0]?.args.slice(0, 6)).toEqual([gl.TEXTURE_3D, 0, gl.R8, 2, 2, 2])
    expect(byName("activeTexture").map((c) => c.args[0])).toEqual([gl.TEXTURE0, gl.TEXTURE0 + 1])

    expect(byName("deleteProgram")).toHaveLength(1)
    expect(byName("deleteBuffer")).toHaveLength(1)
    expect(byName("deleteTexture")).toHaveLength(1)

    // Dispose cleans up remaining live program (2), textures (21, 22), and FBO (30)
    runner.dispose()
    expect(byName("deleteProgram")).toHaveLength(2)
    expect(byName("deleteTexture")).toHaveLength(3)
    expect(byName("deleteFramebuffer")).toHaveLength(1)
  })

  it("validates malformed CWGL frames, encoder guards, reset reuse, and fallback selection", () => {
    const { gl } = createMockWebGL2()
    const runner = createCwglRunner(gl)

    expect(() => runner.exec(new Uint8Array(8))).toThrow(/truncated header/)

    const badMagic = new Uint8Array(16)
    expect(() => runner.exec(badMagic)).toThrow(/bad magic/)

    const badVersion = new Uint8Array(16)
    new DataView(badVersion.buffer).setUint32(0, CWGL_MAGIC, true)
    new DataView(badVersion.buffer).setUint32(4, 2, true)
    expect(() => runner.exec(badVersion)).toThrow(/bad version/)

    const truncatedBody = new Uint8Array(16)
    const tdv = new DataView(truncatedBody.buffer)
    tdv.setUint32(0, CWGL_MAGIC, true)
    tdv.setUint32(4, CWGL_VERSION, true)
    tdv.setUint32(8, 10, true)
    expect(() => runner.exec(truncatedBody)).toThrow(/truncated body/)

    const unknownOp = new Uint8Array(17)
    const udv = new DataView(unknownOp.buffer)
    udv.setUint32(0, CWGL_MAGIC, true)
    udv.setUint32(4, CWGL_VERSION, true)
    udv.setUint32(8, 1, true)
    unknownOp[16] = 99
    expect(() => runner.exec(unknownOp)).toThrow(/unknown op 99/)

    const enc = new CwglBuf()
    expect(() => enc.uniformMat4("m", [1, 2, 3])).toThrow(/16 floats/)
    expect(() => enc.uniform4fv("v", [1, 2, 3])).toThrow(/multiple of 4/)
    enc.clear(0, 0, 0, 1)
    expect(enc.opsLength).toBeGreaterThan(0)
    enc.reset()
    expect(enc.opsLength).toBe(0)
    expect(enc.dataLength).toBe(0)

    const { gl: badShaderGl } = createMockWebGL2({ failShader: true })
    const badShaderFrame = new CwglBuf().createFragProgram(1, "broken").finish()
    expect(() => createCwglRunner(badShaderGl).exec(badShaderFrame)).toThrow(/shader error/)

    const { gl: badLinkGl } = createMockWebGL2({ failLink: true })
    expect(() => createCwglRunner(badLinkGl).exec(badShaderFrame)).toThrow(/link error/)

    const mockCanvas = { getContext: () => gl }
    expect(createCwglFallbackRenderer(mockCanvas)).not.toBeNull()
    const fb = resolveCoalesceWebGpuFallback(mockCanvas, { preferWebGl2Fallback: true })
    expect(fb.backend).toBe("webgl2-cwgl")
    expect(fb.runner).not.toBeNull()
    expect(resolveCoalesceWebGpuFallback(null, { preferWebGl2Fallback: true }).backend).toBe("none")
  })

  it("keeps cwglRunner.ts minified + Brotli-11 footprint <= 3,072 bytes (<= 3 KB)", () => {
    const runnerPath = resolve(__dirname, "../cwglRunner.ts")
    const src = readFileSync(runnerPath, "utf8")
    const transpiled = ts.transpileModule(src, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        removeComments: true
      }
    }).outputText

    // Compact whitespace without altering string literals (conservative upper bound vs esbuild/terser).
    const compact = transpiled
      .replace(/\n\s*/g, "\n")
      .replace(/[ \t]+/g, " ")
      .trim()

    const brotli = brotliCompressSync(Buffer.from(compact, "utf8"), {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 }
    })
    expect(brotli.byteLength).toBeLessThanOrEqual(3072)
  })

  it("passes Coax #authority tests for audit.coax and tokens.coax", () => {
    const coaxBin = resolve(REPO_ROOT, "vendor/coax/coax/bin/coax")
    for (const file of ["runtime/local/ui/ui3d/tokens.coax", "runtime/local/ui/ui3d/audit.coax"]) {
      const out = execFileSync(coaxBin, ["test", file], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 30_000
      })
      expect(out).toContain("0 failed")
    }
  })
})
