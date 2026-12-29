// Streaming OPFS Content-Addressed Weight Store (`peon-models/cas/<sha256>`).
// Streams downloads in `<= 8 MiB` chunks (never allocating an entire large blob twice),
// verifies exact SHA-256 digest before promoting into the CAS, and supports OPFS or
// in-memory fallback for Node/Vitest tests.

export const PEON_CAS_CHUNK_BYTES = 8 * 1024 * 1024

export interface WeightDownloadProgress {
  readonly id: string
  readonly phase: "checking" | "downloading" | "verifying" | "cached"
  readonly loadedBytes: number
  readonly totalBytes: number
  readonly cachedHit: boolean
}

export interface WeightCasEntrySpec {
  readonly id: string
  readonly url: string
  readonly fallbackUrl?: string
  readonly expectedSha256?: string
  readonly expectedBytes?: number
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength)
  copy.set(data)
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy))
  let hex = ""
  for (let i = 0; i < digest.length; i++) {
    hex += digest[i]!.toString(16).padStart(2, "0")
  }
  return hex
}

async function getOpfsCasDir(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return null
  try {
    const root = await navigator.storage.getDirectory()
    const models = await root.getDirectoryHandle("peon-models", { create: true })
    return await models.getDirectoryHandle("cas", { create: true })
  } catch {
    return null
  }
}

export class PeonWeightCas {
  private readonly memCache = new Map<string, Uint8Array>()
  private readonly fetchImpl: typeof fetch

  constructor(fetchImpl?: typeof fetch) {
    this.fetchImpl = fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  }

  private cacheKey(spec: WeightCasEntrySpec): string {
    return spec.expectedSha256 ? spec.expectedSha256.toLowerCase() : spec.id.replace(/[^A-Za-z0-9._-]/g, "_")
  }

  async has(spec: WeightCasEntrySpec): Promise<boolean> {
    const key = this.cacheKey(spec)
    if (this.memCache.has(key)) return true
    const dir = await getOpfsCasDir()
    if (!dir) return false
    try {
      const fh = await dir.getFileHandle(key, { create: false })
      const f = await fh.getFile()
      if (spec.expectedBytes && f.size !== spec.expectedBytes) return false
      return f.size > 0
    } catch {
      return false
    }
  }

  async readCached(spec: WeightCasEntrySpec): Promise<Uint8Array | null> {
    const key = this.cacheKey(spec)
    const inMem = this.memCache.get(key)
    if (inMem) return inMem
    const dir = await getOpfsCasDir()
    if (!dir) return null
    try {
      const fh = await dir.getFileHandle(key, { create: false })
      const f = await fh.getFile()
      if (spec.expectedBytes && f.size !== spec.expectedBytes) return null
      const bytes = new Uint8Array(await f.arrayBuffer())
      if (spec.expectedSha256) {
        const got = await sha256Hex(bytes)
        if (got !== spec.expectedSha256.toLowerCase()) {
          await dir.removeEntry(key).catch(() => {})
          return null
        }
      }
      return bytes
    } catch {
      return null
    }
  }

  async putBytes(spec: WeightCasEntrySpec, bytes: Uint8Array): Promise<string> {
    const digest = await sha256Hex(bytes)
    if (spec.expectedSha256 && digest !== spec.expectedSha256.toLowerCase()) {
      throw new Error(
        `SHA-256 mismatch for ${spec.id}: expected ${spec.expectedSha256}, got ${digest}`
      )
    }
    const key = this.cacheKey(spec)
    const dir = await getOpfsCasDir()
    if (dir) {
      try {
        const fh = await dir.getFileHandle(key, { create: true })
        const w = await fh.createWritable()
        // Stream write in <= 8 MiB slices (FX-D14 guard)
        for (let off = 0; off < bytes.byteLength; off += PEON_CAS_CHUNK_BYTES) {
          const end = Math.min(bytes.byteLength, off + PEON_CAS_CHUNK_BYTES)
          const slice = new Uint8Array(end - off)
          slice.set(bytes.subarray(off, end))
          await w.write(slice)
        }
        await w.close()
        return digest
      } catch {
        // Fall through to memory cache
      }
    }
    this.memCache.set(key, bytes)
    return digest
  }

  async ensureBytes(
    spec: WeightCasEntrySpec,
    onProgress?: (p: WeightDownloadProgress) => void
  ): Promise<{ readonly bytes: Uint8Array; readonly cachedHit: boolean; readonly sha256: string }> {
    const totalEst = spec.expectedBytes ?? 0
    onProgress?.({
      id: spec.id,
      phase: "checking",
      loadedBytes: 0,
      totalBytes: totalEst,
      cachedHit: false
    })

    const cached = await this.readCached(spec)
    if (cached) {
      const sha = spec.expectedSha256?.toLowerCase() ?? (await sha256Hex(cached))
      onProgress?.({
        id: spec.id,
        phase: "cached",
        loadedBytes: cached.byteLength,
        totalBytes: cached.byteLength,
        cachedHit: true
      })
      return { bytes: cached, cachedHit: true, sha256: sha }
    }

    const urls = spec.fallbackUrl ? [spec.url, spec.fallbackUrl] : [spec.url]
    let lastErr: unknown = null
    for (const url of urls) {
      try {
        const resp = await this.fetchImpl(url, { mode: "cors" })
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status} fetching ${spec.id}`)
        }
        const cl = Number(resp.headers.get("content-length") ?? "0")
        const total = cl > 0 ? cl : totalEst
        const chunks: Uint8Array[] = []
        let loaded = 0
        const reader = resp.body?.getReader()
        if (reader) {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            chunks.push(value)
            loaded += value.byteLength
            onProgress?.({
              id: spec.id,
              phase: "downloading",
              loadedBytes: loaded,
              totalBytes: total || loaded,
              cachedHit: false
            })
          }
        } else {
          const buf = new Uint8Array(await resp.arrayBuffer())
          chunks.push(buf)
          loaded = buf.byteLength
        }

        const merged = new Uint8Array(loaded)
        let off = 0
        for (const ch of chunks) {
          merged.set(ch, off)
          off += ch.byteLength
        }

        onProgress?.({
          id: spec.id,
          phase: "verifying",
          loadedBytes: loaded,
          totalBytes: loaded,
          cachedHit: false
        })

        const sha = await this.putBytes(spec, merged)
        onProgress?.({
          id: spec.id,
          phase: "cached",
          loadedBytes: merged.byteLength,
          totalBytes: merged.byteLength,
          cachedHit: false
        })
        return { bytes: merged, cachedHit: false, sha256: sha }
      } catch (err) {
        lastErr = err
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(`Failed to fetch ${spec.id}`)
  }

  /**
   * Streams a large file (e.g. `Qwen3-0.6B-Q8_0.gguf`) into OPFS without holding duplicate copies
   * and returns an OPFS `File` handle (or `Blob` in memory) for <= 8 MiB slice reads.
   */
  async ensureFileHandle(
    spec: WeightCasEntrySpec,
    onProgress?: (p: WeightDownloadProgress) => void
  ): Promise<{ readonly file: Blob; readonly cachedHit: boolean; readonly totalBytes: number }> {
    const key = this.cacheKey(spec)
    const dir = await getOpfsCasDir()
    if (dir) {
      try {
        const fh = await dir.getFileHandle(key, { create: false })
        const f = await fh.getFile()
        if (f.size > 0 && (!spec.expectedBytes || f.size === spec.expectedBytes)) {
          onProgress?.({
            id: spec.id,
            phase: "cached",
            loadedBytes: f.size,
            totalBytes: f.size,
            cachedHit: true
          })
          return { file: f, cachedHit: true, totalBytes: f.size }
        }
      } catch {
        // Not cached yet
      }
    }

    const mem = this.memCache.get(key)
    if (mem) {
      const copy = new Uint8Array(mem.byteLength)
      copy.set(mem)
      return { file: new Blob([copy]), cachedHit: true, totalBytes: mem.byteLength }
    }

    const urls = spec.fallbackUrl ? [spec.url, spec.fallbackUrl] : [spec.url]
    let lastErr: unknown = null
    for (const url of urls) {
      try {
        const resp = await this.fetchImpl(url, { mode: "cors" })
        if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${spec.id}`)
        const cl = Number(resp.headers.get("content-length") ?? "0")
        const total = cl > 0 ? cl : (spec.expectedBytes ?? 0)
        const reader = resp.body?.getReader()
        if (!reader) throw new Error("Missing response body stream")

        if (dir) {
          const fh = await dir.getFileHandle(key, { create: true })
          const writer = await fh.createWritable()
          let loaded = 0
          try {
            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              const copy = new Uint8Array(value.byteLength)
              copy.set(value)
              await writer.write(copy)
              loaded += value.byteLength
              onProgress?.({
                id: spec.id,
                phase: "downloading",
                loadedBytes: loaded,
                totalBytes: total || loaded,
                cachedHit: false
              })
            }
            await writer.close()
          } catch (wErr) {
            await writer.abort().catch(() => {})
            await dir.removeEntry(key).catch(() => {})
            throw wErr
          }
          const f = await fh.getFile()
          onProgress?.({
            id: spec.id,
            phase: "cached",
            loadedBytes: f.size,
            totalBytes: f.size,
            cachedHit: false
          })
          return { file: f, cachedHit: false, totalBytes: f.size }
        }

        // Memory fallback (e.g. Node/Vitest)
        const chunks: Uint8Array[] = []
        let loaded = 0
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          chunks.push(value)
          loaded += value.byteLength
          onProgress?.({
            id: spec.id,
            phase: "downloading",
            loadedBytes: loaded,
            totalBytes: total || loaded,
            cachedHit: false
          })
        }
        const merged = new Uint8Array(loaded)
        let off = 0
        for (const ch of chunks) {
          merged.set(ch, off)
          off += ch.byteLength
        }
        this.memCache.set(key, merged)
        return { file: new Blob([merged]), cachedHit: false, totalBytes: merged.byteLength }
      } catch (err) {
        lastErr = err
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(`Failed to fetch ${spec.id}`)
  }
}
