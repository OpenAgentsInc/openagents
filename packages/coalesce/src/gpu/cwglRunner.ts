/**
 * Zero-Dependency Compact WebGL2 Command-Buffer Runner (`CWGL` v1).
 *
 * Mirrors `cwglEncoder.ts` byte-for-byte with zero external imports.
 * Target budget: <= 3,072 bytes minified + Brotli-11.
 */

export interface CwglRunner {
  readonly gl: WebGL2RenderingContext
  exec(frame: Uint8Array): number
  dispose(): void
}

const MAGIC = 0x4c475743
const FULLSCREEN_VS =
  "#version 300 es\nconst vec2 p[3]=vec2[3](vec2(-1),vec2(3,-1),vec2(-1,3));out vec2 v_uv;void main(){gl_Position=vec4(p[gl_VertexID],0,1);v_uv=p[gl_VertexID]*.5+.5;}"

export function createCwglRunner(gl: WebGL2RenderingContext): CwglRunner {
  const progs = new Map<number, WebGLProgram>()
  const locs = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>()
  const bufs = new Map<number, WebGLBuffer>()
  const texs = new Map<number, WebGLTexture>()
  const fbos = new Map<number, WebGLFramebuffer>()
  const td = new TextDecoder()
  const usages = [gl.STATIC_DRAW, gl.DYNAMIC_DRAW, gl.STREAM_DRAW]
  const modes = [gl.TRIANGLES, gl.TRIANGLE_STRIP, gl.LINES, gl.LINE_STRIP, gl.POINTS]
  let curProg: WebGLProgram | null = null

  const compile = (type: number, src: string): WebGLShader => {
    const sh = gl.createShader(type)
    if (!sh) throw new Error("CWGL createShader failed")
    gl.shaderSource(sh, src)
    gl.compileShader(sh)
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) ?? ""
      gl.deleteShader(sh)
      throw new Error(`CWGL shader error: ${log}`)
    }
    return sh
  }

  const link = (id: number, vsSrc: string, fsSrc: string): void => {
    const prev = progs.get(id)
    if (prev) {
      gl.deleteProgram(prev)
      locs.delete(prev)
    }
    const vs = compile(gl.VERTEX_SHADER, vsSrc)
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc)
    const p = gl.createProgram()
    if (!p) throw new Error("CWGL createProgram failed")
    gl.attachShader(p, vs)
    gl.attachShader(p, fs)
    gl.linkProgram(p)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p) ?? ""
      gl.deleteProgram(p)
      throw new Error(`CWGL link error: ${log}`)
    }
    progs.set(id, p)
  }

  const uloc = (name: string): WebGLUniformLocation | null => {
    if (!curProg) return null
    let m = locs.get(curProg)
    if (!m) {
      m = new Map()
      locs.set(curProg, m)
    }
    let l = m.get(name)
    if (l === undefined) {
      l = gl.getUniformLocation(curProg, name)
      m.set(name, l)
    }
    return l
  }

  const texParams = (target: number, flags: number): void => {
    const f = flags & 1 ? gl.LINEAR : gl.NEAREST
    const w = flags & 2 ? gl.REPEAT : gl.CLAMP_TO_EDGE
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, f)
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, f)
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, w)
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, w)
    if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, w)
  }

  const exec = (frame: Uint8Array): number => {
    if (frame.byteLength < 16) throw new Error("CWGL truncated header")
    const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
    if (dv.getUint32(0, true) !== MAGIC) throw new Error("CWGL bad magic")
    if (dv.getUint32(4, true) !== 1) throw new Error("CWGL bad version")
    const opsLen = dv.getUint32(8, true)
    const dataLen = dv.getUint32(12, true)
    const dataBase = 16 + opsLen
    if (dataBase + dataLen > frame.byteLength) throw new Error("CWGL truncated body")

    let p = 16
    let count = 0
    const u8 = (): number => frame[p++]!
    const u16 = (): number => {
      const v = dv.getUint16(p, true)
      p += 2
      return v
    }
    const u32 = (): number => {
      const v = dv.getUint32(p, true)
      p += 4
      return v
    }
    const i32 = (): number => {
      const v = dv.getInt32(p, true)
      p += 4
      return v
    }
    const f32 = (): number => {
      const v = dv.getFloat32(p, true)
      p += 4
      return v
    }
    const str = (off: number, len: number): string =>
      td.decode(frame.subarray(dataBase + off, dataBase + off + len))
    const slice = (off: number, len: number): Uint8Array =>
      frame.subarray(dataBase + off, dataBase + off + len)
    const f32s = (off: number, n: number): Float32Array => {
      const byteOff = frame.byteOffset + dataBase + off
      if ((byteOff & 3) === 0) return new Float32Array(frame.buffer, byteOff, n)
      const out = new Float32Array(n)
      for (let i = 0; i < n; i++) out[i] = dv.getFloat32(dataBase + off + i * 4, true)
      return out
    }

    while (p < dataBase) {
      const op = u8()
      count++
      switch (op) {
        case 1: {
          const w = u32()
          const h = u32()
          const c = gl.canvas
          if (c) {
            c.width = w
            c.height = h
          }
          break
        }
        case 2: {
          const id = u32()
          const vs = str(u32(), u32())
          const fs = str(u32(), u32())
          link(id, vs, fs)
          break
        }
        case 3: {
          const id = u32()
          link(id, FULLSCREEN_VS, str(u32(), u32()))
          break
        }
        case 4: {
          const id = u32()
          curProg = id === 0 ? null : (progs.get(id) ?? null)
          gl.useProgram(curProg)
          break
        }
        case 5: {
          const id = u32()
          const u = u8()
          const b = bufs.get(id) ?? gl.createBuffer()
          if (!b) throw new Error("CWGL createBuffer failed")
          bufs.set(id, b)
          gl.bindBuffer(gl.ARRAY_BUFFER, b)
          gl.bufferData(gl.ARRAY_BUFFER, slice(u32(), u32()), usages[u] ?? gl.STATIC_DRAW)
          break
        }
        case 6: {
          const b = bufs.get(u32())
          const dst = u32()
          const d = slice(u32(), u32())
          if (b) {
            gl.bindBuffer(gl.ARRAY_BUFFER, b)
            gl.bufferSubData(gl.ARRAY_BUFFER, dst, d)
          }
          break
        }
        case 7: {
          const id = u32()
          const w = u32()
          const h = u32()
          const fl = u8()
          const off = u32()
          const len = u32()
          const t = texs.get(id) ?? gl.createTexture()
          if (!t) throw new Error("CWGL createTexture failed")
          texs.set(id, t)
          gl.bindTexture(gl.TEXTURE_2D, t)
          texParams(gl.TEXTURE_2D, fl)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, len ? slice(off, len) : null)
          break
        }
        case 8: {
          const t = texs.get(u32())
          const x = u32()
          const y = u32()
          const w = u32()
          const h = u32()
          const d = slice(u32(), u32())
          if (t) {
            gl.bindTexture(gl.TEXTURE_2D, t)
            gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, d)
          }
          break
        }
        case 9: {
          const id = u32()
          const tex = texs.get(u32()) ?? null
          const f = fbos.get(id) ?? gl.createFramebuffer()
          if (!f) throw new Error("CWGL createFramebuffer failed")
          fbos.set(id, f)
          gl.bindFramebuffer(gl.FRAMEBUFFER, f)
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
          break
        }
        case 10: {
          const id = u32()
          gl.bindFramebuffer(gl.FRAMEBUFFER, id === 0 ? null : (fbos.get(id) ?? null))
          break
        }
        case 11:
          gl.viewport(i32(), i32(), u32(), u32())
          break
        case 12:
          gl.clearColor(f32(), f32(), f32(), f32())
          gl.clear(gl.COLOR_BUFFER_BIT)
          break
        case 13: {
          const m = u8()
          if (m === 0) gl.disable(gl.BLEND)
          else {
            gl.enable(gl.BLEND)
            gl.blendFunc(
              m === 2 ? gl.ONE : gl.SRC_ALPHA,
              m === 3 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA
            )
          }
          break
        }
        case 14:
          gl.uniform1f(uloc(str(u32(), u32())), f32())
          break
        case 15:
          gl.uniform2f(uloc(str(u32(), u32())), f32(), f32())
          break
        case 16:
          gl.uniform3f(uloc(str(u32(), u32())), f32(), f32(), f32())
          break
        case 17:
          gl.uniform4f(uloc(str(u32(), u32())), f32(), f32(), f32(), f32())
          break
        case 18:
          gl.uniform1i(uloc(str(u32(), u32())), i32())
          break
        case 19:
          gl.uniformMatrix4fv(uloc(str(u32(), u32())), false, f32s(u32(), 16))
          break
        case 20: {
          const l = uloc(str(u32(), u32()))
          gl.uniform1fv(l, f32s(u32(), u32()))
          break
        }
        case 21: {
          const l = uloc(str(u32(), u32()))
          gl.uniform4fv(l, f32s(u32(), u32() * 4))
          break
        }
        case 22:
        case 32: {
          const unit = u8()
          const tid = u32()
          const nOff = u32()
          const nLen = u32()
          const tgt = op === 32 ? gl.TEXTURE_3D : gl.TEXTURE_2D
          gl.activeTexture(gl.TEXTURE0 + unit)
          gl.bindTexture(tgt, texs.get(tid) ?? null)
          if (nLen) gl.uniform1i(uloc(str(nOff, nLen)), unit)
          break
        }
        case 23:
        case 29: {
          const b = bufs.get(u32()) ?? null
          const loc = u8()
          const sz = u8()
          const norm = u8() !== 0
          const stride = u16()
          const off = u32()
          const div = op === 29 ? u8() : 0
          gl.bindBuffer(gl.ARRAY_BUFFER, b)
          gl.enableVertexAttribArray(loc)
          gl.vertexAttribPointer(loc, sz, gl.FLOAT, norm, stride, off)
          gl.vertexAttribDivisor(loc, div)
          break
        }
        case 24:
          gl.drawArrays(modes[u8()] ?? gl.TRIANGLES, u32(), u32())
          break
        case 25:
          gl.drawArrays(gl.TRIANGLES, 0, 3)
          break
        case 26: {
          const id = u32()
          const pr = progs.get(id)
          if (pr) {
            if (curProg === pr) curProg = null
            gl.deleteProgram(pr)
            locs.delete(pr)
            progs.delete(id)
          }
          break
        }
        case 27: {
          const id = u32()
          const b = bufs.get(id)
          if (b) {
            gl.deleteBuffer(b)
            bufs.delete(id)
          }
          break
        }
        case 28: {
          const id = u32()
          const t = texs.get(id)
          if (t) {
            gl.deleteTexture(t)
            texs.delete(id)
          }
          break
        }
        case 30:
          gl.drawArraysInstanced(modes[u8()] ?? gl.TRIANGLES, u32(), u32(), u32())
          break
        case 31: {
          const id = u32()
          const w = u32()
          const h = u32()
          const d = u32()
          const fl = u8()
          const off = u32()
          const len = u32()
          const t = texs.get(id) ?? gl.createTexture()
          if (!t) throw new Error("CWGL createTexture3D failed")
          texs.set(id, t)
          gl.bindTexture(gl.TEXTURE_3D, t)
          texParams(gl.TEXTURE_3D, fl)
          gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, w, h, d, 0, gl.RED, gl.UNSIGNED_BYTE, len ? slice(off, len) : null)
          break
        }
        default:
          throw new Error(`CWGL unknown op ${op}`)
      }
    }
    return count
  }

  const dispose = (): void => {
    for (const p of progs.values()) gl.deleteProgram(p)
    for (const b of bufs.values()) gl.deleteBuffer(b)
    for (const t of texs.values()) gl.deleteTexture(t)
    for (const f of fbos.values()) gl.deleteFramebuffer(f)
    progs.clear()
    locs.clear()
    bufs.clear()
    texs.clear()
    fbos.clear()
    curProg = null
  }

  return { gl, exec, dispose }
}
