/**
 * Compact Binary WebGL2 Command Buffer Encoder (`CWGL` v1, modeled on `blood-web` `BWGL` v1).
 *
 * Wire format (little-endian):
 *   Header (16 bytes):
 *     [0..3]   u32  magic    = 0x4c475743 ("CWGL")
 *     [4..7]   u32  version  = 1
 *     [8..11]  u32  opsLen   (byte length of command stream)
 *     [12..15] u32  dataLen  (byte length of data arena)
 *   Body:
 *     [16 .. 16 + opsLen)                  1-byte opcodes + fixed LE operands
 *     [16 + opsLen .. 16 + opsLen + dataLen) variable-length UTF-8/pixel/float data arena
 */

export const CWGL_MAGIC = 0x4c475743 as const
export const CWGL_VERSION = 1 as const
export const CWGL_HEADER_BYTES = 16 as const

export const CwglOp = {
  RESIZE: 1,
  CREATE_PROGRAM: 2,
  CREATE_FRAG_PROGRAM: 3,
  USE_PROGRAM: 4,
  CREATE_BUFFER: 5,
  UPDATE_BUFFER: 6,
  CREATE_TEXTURE_RGBA: 7,
  UPDATE_TEXTURE_RGBA: 8,
  CREATE_FBO: 9,
  BIND_FBO: 10,
  VIEWPORT: 11,
  CLEAR: 12,
  SET_BLEND: 13,
  UNIFORM_1F: 14,
  UNIFORM_2F: 15,
  UNIFORM_3F: 16,
  UNIFORM_4F: 17,
  UNIFORM_1I: 18,
  UNIFORM_MAT4: 19,
  UNIFORM_1FV: 20,
  UNIFORM_4FV: 21,
  BIND_TEXTURE: 22,
  BIND_ATTRIB: 23,
  DRAW_ARRAYS: 24,
  DRAW_FULLSCREEN: 25,
  DELETE_PROGRAM: 26,
  DELETE_BUFFER: 27,
  DELETE_TEXTURE: 28,
  BIND_ATTRIB_INSTANCED: 29,
  DRAW_ARRAYS_INSTANCED: 30,
  CREATE_TEXTURE_3D_R8: 31,
  BIND_TEXTURE_3D: 32
} as const

export type CwglOpCode = (typeof CwglOp)[keyof typeof CwglOp]

export const CwglUsage = {
  STATIC_DRAW: 0,
  DYNAMIC_DRAW: 1,
  STREAM_DRAW: 2
} as const
export type CwglUsageMode = (typeof CwglUsage)[keyof typeof CwglUsage]

export const CwglBlend = {
  NONE: 0,
  ALPHA: 1,
  PREMULTIPLIED: 2,
  ADDITIVE: 3
} as const
export type CwglBlendMode = (typeof CwglBlend)[keyof typeof CwglBlend]

export const CwglDrawMode = {
  TRIANGLES: 0,
  TRIANGLE_STRIP: 1,
  LINES: 2,
  LINE_STRIP: 3,
  POINTS: 4
} as const
export type CwglDrawPrimitive = (typeof CwglDrawMode)[keyof typeof CwglDrawMode]

export const CwglTexFlag = {
  NEAREST_CLAMP: 0,
  LINEAR: 1,
  REPEAT: 2,
  LINEAR_REPEAT: 3
} as const

const textEncoder = new TextEncoder()

export class CwglBuf {
  private ops: Uint8Array
  private opsView: DataView
  private opsPos = 0

  private data: Uint8Array
  private dataPos = 0

  constructor(initialOpsCapacity = 512, initialDataCapacity = 1024) {
    this.ops = new Uint8Array(Math.max(64, initialOpsCapacity))
    this.opsView = new DataView(this.ops.buffer)
    this.data = new Uint8Array(Math.max(64, initialDataCapacity))
  }

  /** Resets write cursors for zero-allocation frame reuse. */
  reset(): this {
    this.opsPos = 0
    this.dataPos = 0
    return this
  }

  get opsLength(): number {
    return this.opsPos
  }

  get dataLength(): number {
    return this.dataPos
  }

  private ensureOps(extra: number): void {
    const need = this.opsPos + extra
    if (need <= this.ops.byteLength) return
    let cap = this.ops.byteLength
    while (cap < need) cap *= 2
    const next = new Uint8Array(cap)
    next.set(this.ops.subarray(0, this.opsPos))
    this.ops = next
    this.opsView = new DataView(next.buffer)
  }

  private ensureData(extra: number): void {
    const need = this.dataPos + extra
    if (need <= this.data.byteLength) return
    let cap = this.data.byteLength
    while (cap < need) cap *= 2
    const next = new Uint8Array(cap)
    next.set(this.data.subarray(0, this.dataPos))
    this.data = next
  }

  private pushU8(v: number): void {
    this.ops[this.opsPos++] = v & 0xff
  }

  private pushU16(v: number): void {
    this.opsView.setUint16(this.opsPos, v, true)
    this.opsPos += 2
  }

  private pushU32(v: number): void {
    this.opsView.setUint32(this.opsPos, v >>> 0, true)
    this.opsPos += 4
  }

  private pushI32(v: number): void {
    this.opsView.setInt32(this.opsPos, v | 0, true)
    this.opsPos += 4
  }

  private pushF32(v: number): void {
    this.opsView.setFloat32(this.opsPos, v, true)
    this.opsPos += 4
  }

  private appendBytes(src: Uint8Array | ArrayBufferView | null): readonly [number, number] {
    if (src === null || src.byteLength === 0) return [0, 0]
    const bytes =
      src instanceof Uint8Array
        ? src
        : new Uint8Array(src.buffer, src.byteOffset, src.byteLength)
    const off = this.dataPos
    this.ensureData(bytes.byteLength)
    this.data.set(bytes, off)
    this.dataPos += bytes.byteLength
    return [off, bytes.byteLength]
  }

  private appendString(s: string): readonly [number, number] {
    if (s.length === 0) return [0, 0]
    const encoded = textEncoder.encode(s)
    return this.appendBytes(encoded)
  }

  private appendF32Array(values: Float32Array | readonly number[]): readonly [number, number] {
    const count = values.length
    if (count === 0) return [0, 0]
    const byteLen = count * 4
    // Align float slices in the data arena to 4 bytes so Float32Array views can read directly.
    const pad = (4 - (this.dataPos & 3)) & 3
    this.ensureData(pad + byteLen)
    this.dataPos += pad
    const off = this.dataPos
    const dv = new DataView(this.data.buffer, this.data.byteOffset + off, byteLen)
    for (let i = 0; i < count; i++) {
      dv.setFloat32(i * 4, values[i] ?? 0, true)
    }
    this.dataPos += byteLen
    return [off, count]
  }

  // ---- 32 Opcodes (1..32) ----

  /** 1. Resize drawing buffer canvas dimensions. */
  resize(width: number, height: number): this {
    this.ensureOps(9)
    this.pushU8(CwglOp.RESIZE)
    this.pushU32(width)
    this.pushU32(height)
    return this
  }

  /** 2. Compile & link vertex + fragment GLSL ES 3.00 shader program. */
  createProgram(progId: number, vertexSrc: string, fragmentSrc: string): this {
    const [vsOff, vsLen] = this.appendString(vertexSrc)
    const [fsOff, fsLen] = this.appendString(fragmentSrc)
    this.ensureOps(21)
    this.pushU8(CwglOp.CREATE_PROGRAM)
    this.pushU32(progId)
    this.pushU32(vsOff)
    this.pushU32(vsLen)
    this.pushU32(fsOff)
    this.pushU32(fsLen)
    return this
  }

  /** 3. Compile & link fragment GLSL ES 3.00 shader paired with built-in fullscreen triangle VS. */
  createFragProgram(progId: number, fragmentSrc: string): this {
    const [fsOff, fsLen] = this.appendString(fragmentSrc)
    this.ensureOps(13)
    this.pushU8(CwglOp.CREATE_FRAG_PROGRAM)
    this.pushU32(progId)
    this.pushU32(fsOff)
    this.pushU32(fsLen)
    return this
  }

  /** 4. Bind active shader program (`0` unbinds). */
  useProgram(progId: number): this {
    this.ensureOps(5)
    this.pushU8(CwglOp.USE_PROGRAM)
    this.pushU32(progId)
    return this
  }

  /** 5. Create ARRAY_BUFFER and upload initial bytes. */
  createBuffer(
    bufId: number,
    data: ArrayBufferView | Uint8Array,
    usage: CwglUsageMode = CwglUsage.STATIC_DRAW
  ): this {
    const [dataOff, dataLen] = this.appendBytes(data)
    this.ensureOps(14)
    this.pushU8(CwglOp.CREATE_BUFFER)
    this.pushU32(bufId)
    this.pushU8(usage)
    this.pushU32(dataOff)
    this.pushU32(dataLen)
    return this
  }

  /** 6. Sub-update an existing ARRAY_BUFFER at `dstByteOffset`. */
  updateBuffer(bufId: number, dstByteOffset: number, data: ArrayBufferView | Uint8Array): this {
    const [dataOff, dataLen] = this.appendBytes(data)
    this.ensureOps(17)
    this.pushU8(CwglOp.UPDATE_BUFFER)
    this.pushU32(bufId)
    this.pushU32(dstByteOffset)
    this.pushU32(dataOff)
    this.pushU32(dataLen)
    return this
  }

  /** 7. Create a 2D RGBA8 texture (pass `null` pixels to allocate empty FBO attachment storage). */
  createTextureRgba(
    texId: number,
    width: number,
    height: number,
    pixels: Uint8Array | null = null,
    flags: number = CwglTexFlag.LINEAR
  ): this {
    const [dataOff, dataLen] = this.appendBytes(pixels)
    this.ensureOps(22)
    this.pushU8(CwglOp.CREATE_TEXTURE_RGBA)
    this.pushU32(texId)
    this.pushU32(width)
    this.pushU32(height)
    this.pushU8(flags)
    this.pushU32(dataOff)
    this.pushU32(dataLen)
    return this
  }

  /** 8. Sub-upload a rectangle of RGBA8 pixels to an existing 2D texture. */
  updateTextureRgba(
    texId: number,
    x: number,
    y: number,
    width: number,
    height: number,
    pixels: Uint8Array
  ): this {
    const [dataOff, dataLen] = this.appendBytes(pixels)
    this.ensureOps(29)
    this.pushU8(CwglOp.UPDATE_TEXTURE_RGBA)
    this.pushU32(texId)
    this.pushU32(x)
    this.pushU32(y)
    this.pushU32(width)
    this.pushU32(height)
    this.pushU32(dataOff)
    this.pushU32(dataLen)
    return this
  }

  /** 9. Create a framebuffer object attaching `colorTexId` at COLOR_ATTACHMENT0. */
  createFbo(fboId: number, colorTexId: number): this {
    this.ensureOps(9)
    this.pushU8(CwglOp.CREATE_FBO)
    this.pushU32(fboId)
    this.pushU32(colorTexId)
    return this
  }

  /** 10. Bind framebuffer (`0` restores default canvas framebuffer). */
  bindFbo(fboId: number): this {
    this.ensureOps(5)
    this.pushU8(CwglOp.BIND_FBO)
    this.pushU32(fboId)
    return this
  }

  /** 11. Set WebGL viewport rectangle. */
  viewport(x: number, y: number, width: number, height: number): this {
    this.ensureOps(17)
    this.pushU8(CwglOp.VIEWPORT)
    this.pushI32(x)
    this.pushI32(y)
    this.pushU32(width)
    this.pushU32(height)
    return this
  }

  /** 12. Clear color buffer to `(r, g, b, a)`. */
  clear(r: number, g: number, b: number, a: number): this {
    this.ensureOps(17)
    this.pushU8(CwglOp.CLEAR)
    this.pushF32(r)
    this.pushF32(g)
    this.pushF32(b)
    this.pushF32(a)
    return this
  }

  /** 13. Configure alpha blending mode. */
  setBlend(mode: CwglBlendMode): this {
    this.ensureOps(2)
    this.pushU8(CwglOp.SET_BLEND)
    this.pushU8(mode)
    return this
  }

  /** 14. Set float uniform. */
  uniform1f(name: string, x: number): this {
    const [off, len] = this.appendString(name)
    this.ensureOps(13)
    this.pushU8(CwglOp.UNIFORM_1F)
    this.pushU32(off)
    this.pushU32(len)
    this.pushF32(x)
    return this
  }

  /** 15. Set vec2 uniform. */
  uniform2f(name: string, x: number, y: number): this {
    const [off, len] = this.appendString(name)
    this.ensureOps(17)
    this.pushU8(CwglOp.UNIFORM_2F)
    this.pushU32(off)
    this.pushU32(len)
    this.pushF32(x)
    this.pushF32(y)
    return this
  }

  /** 16. Set vec3 uniform. */
  uniform3f(name: string, x: number, y: number, z: number): this {
    const [off, len] = this.appendString(name)
    this.ensureOps(21)
    this.pushU8(CwglOp.UNIFORM_3F)
    this.pushU32(off)
    this.pushU32(len)
    this.pushF32(x)
    this.pushF32(y)
    this.pushF32(z)
    return this
  }

  /** 17. Set vec4 uniform. */
  uniform4f(name: string, x: number, y: number, z: number, w: number): this {
    const [off, len] = this.appendString(name)
    this.ensureOps(25)
    this.pushU8(CwglOp.UNIFORM_4F)
    this.pushU32(off)
    this.pushU32(len)
    this.pushF32(x)
    this.pushF32(y)
    this.pushF32(z)
    this.pushF32(w)
    return this
  }

  /** 18. Set int/sampler uniform. */
  uniform1i(name: string, value: number): this {
    const [off, len] = this.appendString(name)
    this.ensureOps(13)
    this.pushU8(CwglOp.UNIFORM_1I)
    this.pushU32(off)
    this.pushU32(len)
    this.pushI32(value)
    return this
  }

  /** 19. Set 4x4 column-major matrix uniform (16 floats). */
  uniformMat4(name: string, mat16: Float32Array | readonly number[]): this {
    if (mat16.length < 16) {
      throw new RangeError(`CWGL uniformMat4 requires 16 floats, got ${mat16.length}`)
    }
    const [nameOff, nameLen] = this.appendString(name)
    const [dataOff] = this.appendF32Array(
      mat16.length === 16 ? mat16 : Array.prototype.slice.call(mat16, 0, 16)
    )
    this.ensureOps(13)
    this.pushU8(CwglOp.UNIFORM_MAT4)
    this.pushU32(nameOff)
    this.pushU32(nameLen)
    this.pushU32(dataOff)
    return this
  }

  /** 20. Set float array uniform (`uniform1fv`). */
  uniform1fv(name: string, values: Float32Array | readonly number[]): this {
    const [nameOff, nameLen] = this.appendString(name)
    const [dataOff, count] = this.appendF32Array(values)
    this.ensureOps(17)
    this.pushU8(CwglOp.UNIFORM_1FV)
    this.pushU32(nameOff)
    this.pushU32(nameLen)
    this.pushU32(dataOff)
    this.pushU32(count)
    return this
  }

  /** 21. Set vec4 array uniform (`uniform4fv`, `values.length` must be multiple of 4). */
  uniform4fv(name: string, values: Float32Array | readonly number[]): this {
    if ((values.length & 3) !== 0) {
      throw new RangeError(`CWGL uniform4fv length must be a multiple of 4, got ${values.length}`)
    }
    const [nameOff, nameLen] = this.appendString(name)
    const [dataOff, floatCount] = this.appendF32Array(values)
    this.ensureOps(17)
    this.pushU8(CwglOp.UNIFORM_4FV)
    this.pushU32(nameOff)
    this.pushU32(nameLen)
    this.pushU32(dataOff)
    this.pushU32(floatCount >>> 2)
    return this
  }

  /** 22. Bind 2D texture to `unit` and optionally set sampler uniform `name`. */
  bindTexture(unit: number, texId: number, samplerName = ""): this {
    const [nameOff, nameLen] = this.appendString(samplerName)
    this.ensureOps(14)
    this.pushU8(CwglOp.BIND_TEXTURE)
    this.pushU8(unit)
    this.pushU32(texId)
    this.pushU32(nameOff)
    this.pushU32(nameLen)
    return this
  }

  /** 23. Bind per-vertex float attribute (resets divisor to 0). */
  bindAttrib(
    bufId: number,
    location: number,
    size: number,
    stride: number,
    offset: number,
    normalized = false
  ): this {
    this.ensureOps(14)
    this.pushU8(CwglOp.BIND_ATTRIB)
    this.pushU32(bufId)
    this.pushU8(location)
    this.pushU8(size)
    this.pushU8(normalized ? 1 : 0)
    this.pushU16(stride)
    this.pushU32(offset)
    return this
  }

  /** 24. Draw vertex arrays with primitive mode. */
  drawArrays(mode: CwglDrawPrimitive, first: number, count: number): this {
    this.ensureOps(10)
    this.pushU8(CwglOp.DRAW_ARRAYS)
    this.pushU8(mode)
    this.pushU32(first)
    this.pushU32(count)
    return this
  }

  /** 25. Draw fullscreen triangle (`TRIANGLES, 0, 3`). */
  drawFullscreen(): this {
    this.ensureOps(1)
    this.pushU8(CwglOp.DRAW_FULLSCREEN)
    return this
  }

  /** 26. Delete shader program. */
  deleteProgram(progId: number): this {
    this.ensureOps(5)
    this.pushU8(CwglOp.DELETE_PROGRAM)
    this.pushU32(progId)
    return this
  }

  /** 27. Delete GPU buffer. */
  deleteBuffer(bufId: number): this {
    this.ensureOps(5)
    this.pushU8(CwglOp.DELETE_BUFFER)
    this.pushU32(bufId)
    return this
  }

  /** 28. Delete GPU texture. */
  deleteTexture(texId: number): this {
    this.ensureOps(5)
    this.pushU8(CwglOp.DELETE_TEXTURE)
    this.pushU32(texId)
    return this
  }

  /** 29. Bind instanced float vertex attribute with `divisor`. */
  bindAttribInstanced(
    bufId: number,
    location: number,
    size: number,
    stride: number,
    offset: number,
    divisor = 1,
    normalized = false
  ): this {
    this.ensureOps(15)
    this.pushU8(CwglOp.BIND_ATTRIB_INSTANCED)
    this.pushU32(bufId)
    this.pushU8(location)
    this.pushU8(size)
    this.pushU8(normalized ? 1 : 0)
    this.pushU16(stride)
    this.pushU32(offset)
    this.pushU8(divisor)
    return this
  }

  /** 30. Draw instanced vertex arrays. */
  drawArraysInstanced(
    mode: CwglDrawPrimitive,
    first: number,
    count: number,
    instanceCount: number
  ): this {
    this.ensureOps(14)
    this.pushU8(CwglOp.DRAW_ARRAYS_INSTANCED)
    this.pushU8(mode)
    this.pushU32(first)
    this.pushU32(count)
    this.pushU32(instanceCount)
    return this
  }

  /** 31. Create a 3D volumetric R8 texture (`width * height * depth` bytes). */
  createTexture3dR8(
    texId: number,
    width: number,
    height: number,
    depth: number,
    voxels: Uint8Array | null = null,
    flags: number = CwglTexFlag.LINEAR
  ): this {
    const [dataOff, dataLen] = this.appendBytes(voxels)
    this.ensureOps(26)
    this.pushU8(CwglOp.CREATE_TEXTURE_3D_R8)
    this.pushU32(texId)
    this.pushU32(width)
    this.pushU32(height)
    this.pushU32(depth)
    this.pushU8(flags)
    this.pushU32(dataOff)
    this.pushU32(dataLen)
    return this
  }

  /** 32. Bind 3D texture to `unit` and optionally set sampler uniform `name`. */
  bindTexture3d(unit: number, texId: number, samplerName = ""): this {
    const [nameOff, nameLen] = this.appendString(samplerName)
    this.ensureOps(14)
    this.pushU8(CwglOp.BIND_TEXTURE_3D)
    this.pushU8(unit)
    this.pushU32(texId)
    this.pushU32(nameOff)
    this.pushU32(nameLen)
    return this
  }

  /** Finalizes the `"CWGL"` v1 frame into a single contiguous little-endian `Uint8Array`. */
  finish(): Uint8Array {
    const out = new Uint8Array(CWGL_HEADER_BYTES + this.opsPos + this.dataPos)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, CWGL_MAGIC, true)
    dv.setUint32(4, CWGL_VERSION, true)
    dv.setUint32(8, this.opsPos, true)
    dv.setUint32(12, this.dataPos, true)
    out.set(this.ops.subarray(0, this.opsPos), CWGL_HEADER_BYTES)
    out.set(this.data.subarray(0, this.dataPos), CWGL_HEADER_BYTES + this.opsPos)
    return out
  }
}
