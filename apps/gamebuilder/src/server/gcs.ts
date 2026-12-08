/**
 * Content-addressed GCS chunk & point-in-time snapshot store using native GCP
 * Metadata Server OAuth2 tokens + GCS JSON API, with a local disk adapter for dev/tests.
 */

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Schema } from "effect"
import type { WorldSnapshot } from "@openagentsinc/worlds"
import {
  defaultGameBuilderServerHttpBoundary,
  type GameBuilderServerHttpBoundary
} from "./http-client.ts"

const MetadataTokenSchema = Schema.Struct({
  access_token: Schema.String,
  expires_in: Schema.Number
})

export interface WorldBlobStore {
  readonly kind: "gcs" | "disk"
  readonly bucketOrDir: string
  readonly saveSnapshot: (
    snapshot: WorldSnapshot
  ) => Promise<{ readonly snapshotKey: string; readonly chunkSha256: string }>
  readonly loadLatestSnapshot: (worldId: string) => Promise<WorldSnapshot | null>
  readonly loadObjectJson: <T>(key: string) => Promise<T | null>
  readonly saveObjectJson: (
    key: string,
    value: unknown
  ) => Promise<{ readonly key: string; readonly sizeBytes: number; readonly sha256: string }>
  readonly deleteObject: (key: string) => Promise<void>
  readonly saveBinaryBlob: (key: string, bytes: Uint8Array, contentType: string) => Promise<void>
  readonly loadBinaryBlob: (key: string) => Promise<Uint8Array | null>
}

const sha256Hex = (data: string): string =>
  crypto.createHash("sha256").update(data, "utf8").digest("hex")

export const createDiskBlobStore = (baseDir: string): WorldBlobStore => {
  const resolveSafe = (relKey: string): string => {
    const resolvedBase = path.resolve(baseDir)
    const full = path.resolve(resolvedBase, relKey)
    if (!full.startsWith(resolvedBase + path.sep) && full !== resolvedBase) {
      throw new Error(`Invalid blob key: ${relKey}`)
    }
    return full
  }

  const writeFileSafe = (relKey: string, text: string) => {
    const full = resolveSafe(relKey)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text, "utf8")
  }

  return {
    kind: "disk",
    bucketOrDir: baseDir,
    saveSnapshot: async (snapshot) => {
      const worldId = snapshot.manifest.worldId
      const chunksJson = JSON.stringify({
        seed: snapshot.manifest.seed,
        pieces: snapshot.pieces,
        chests: snapshot.chests
      })
      const chunkSha256 = sha256Hex(chunksJson)
      writeFileSafe(`worlds/${worldId}/chunks/${chunkSha256}.json`, chunksJson)

      const snapshotKey = `worlds/${worldId}/snapshots/rev-${snapshot.manifest.worldRev}.json`
      const snapJson = JSON.stringify(snapshot)
      writeFileSafe(snapshotKey, snapJson)
      writeFileSafe(`worlds/${worldId}/latest.json`, snapJson)
      return { snapshotKey, chunkSha256 }
    },
    loadLatestSnapshot: async (worldId) => {
      const full = path.join(baseDir, `worlds/${worldId}/latest.json`)
      if (!fs.existsSync(full)) return null
      return JSON.parse(fs.readFileSync(full, "utf8")) as WorldSnapshot
    },
    loadObjectJson: async <T>(key: string): Promise<T | null> => {
      const full = resolveSafe(key)
      if (!fs.existsSync(full)) return null
      return JSON.parse(fs.readFileSync(full, "utf8")) as T
    },
    saveObjectJson: async (key: string, value: unknown) => {
      const text = JSON.stringify(value)
      writeFileSafe(key, text)
      return {
        key,
        sizeBytes: Buffer.byteLength(text, "utf8"),
        sha256: sha256Hex(text)
      }
    },
    deleteObject: async (key: string) => {
      const full = resolveSafe(key)
      fs.rmSync(full, { force: true })
    },
    saveBinaryBlob: async (key: string, bytes: Uint8Array) => {
      const full = resolveSafe(key)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    },
    loadBinaryBlob: async (key: string): Promise<Uint8Array | null> => {
      const full = resolveSafe(key)
      if (!fs.existsSync(full)) return null
      const buf = fs.readFileSync(full)
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    }
  }
}

export const createGcsBlobStore = (
  bucket: string,
  options: {
    readonly httpBoundary?: GameBuilderServerHttpBoundary | undefined
    readonly retries?: number | undefined
  } = {}
): WorldBlobStore => {
  const httpBoundary = options.httpBoundary ?? defaultGameBuilderServerHttpBoundary
  const retries = options.retries ?? 2
  let cachedToken: { token: string; expiresAtMs: number } | null = null

  const getAccessToken = async (): Promise<string> => {
    if (process.env.GCS_ACCESS_TOKEN) return process.env.GCS_ACCESS_TOKEN
    if (cachedToken && Date.now() < cachedToken.expiresAtMs - 30_000) {
      return cachedToken.token
    }
    const res = await httpBoundary.fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
        timeoutMs: 4000,
        retries
      }
    )
    if (!res.ok) {
      throw new Error(`GCP Metadata token error (${res.status})`)
    }
    const body = Schema.decodeUnknownSync(MetadataTokenSchema)(await res.json())
    cachedToken = {
      token: body.access_token,
      expiresAtMs: Date.now() + body.expires_in * 1000
    }
    return body.access_token
  }

  const uploadJson = async (objectName: string, body: string): Promise<void> => {
    const token = await getAccessToken()
    const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(
      bucket
    )}/o?uploadType=media&name=${encodeURIComponent(objectName)}`
    const res = await httpBoundary.fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body,
      timeoutMs: 10_000,
      retries
    })
    if (!res.ok) {
      const txt = await res.text().catch(() => "")
      throw new Error(`GCS upload failed (${res.status}) for ${objectName}: ${txt.slice(0, 160)}`)
    }
  }

  const downloadJson = async <T>(objectName: string): Promise<T | null> => {
    const token = await getAccessToken()
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
      bucket
    )}/o/${encodeURIComponent(objectName)}?alt=media`
    const res = await httpBoundary.fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 10_000,
      retries
    })
    if (res.status === 404) return null
    if (!res.ok) {
      throw new Error(`GCS download failed (${res.status}) for ${objectName}`)
    }
    return (await res.json()) as T
  }

  return {
    kind: "gcs",
    bucketOrDir: bucket,
    saveSnapshot: async (snapshot) => {
      const worldId = snapshot.manifest.worldId
      const chunksJson = JSON.stringify({
        seed: snapshot.manifest.seed,
        pieces: snapshot.pieces,
        chests: snapshot.chests
      })
      const chunkSha256 = sha256Hex(chunksJson)
      const snapshotKey = `worlds/${worldId}/snapshots/rev-${snapshot.manifest.worldRev}.json`
      const snapJson = JSON.stringify(snapshot)
      await Promise.all([
        uploadJson(`worlds/${worldId}/chunks/${chunkSha256}.json`, chunksJson),
        uploadJson(snapshotKey, snapJson),
        uploadJson(`worlds/${worldId}/latest.json`, snapJson)
      ])
      return { snapshotKey, chunkSha256 }
    },
    loadLatestSnapshot: async (worldId) =>
      downloadJson<WorldSnapshot>(`worlds/${worldId}/latest.json`),
    loadObjectJson: async <T>(key: string) => downloadJson<T>(key),
    saveObjectJson: async (key: string, value: unknown) => {
      const text = JSON.stringify(value)
      await uploadJson(key, text)
      return {
        key,
        sizeBytes: Buffer.byteLength(text, "utf8"),
        sha256: sha256Hex(text)
      }
    },
    deleteObject: async (key: string) => {
      const token = await getAccessToken()
      const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
        bucket
      )}/o/${encodeURIComponent(key)}`
      const res = await httpBoundary.fetch(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        timeoutMs: 10_000,
        retries
      })
      if (!res.ok && res.status !== 404) {
        throw new Error(`GCS delete failed (${res.status}) for ${key}`)
      }
    },
    saveBinaryBlob: async (key: string, bytes: Uint8Array, contentType: string) => {
      const token = await getAccessToken()
      const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(
        bucket
      )}/o?uploadType=media&name=${encodeURIComponent(key)}`
      const res = await httpBoundary.fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": contentType
        },
        body: new Uint8Array(bytes),
        timeoutMs: 15_000,
        retries
      })
      if (!res.ok) {
        const txt = await res.text().catch(() => "")
        throw new Error(`GCS binary upload failed (${res.status}) for ${key}: ${txt.slice(0, 160)}`)
      }
    },
    loadBinaryBlob: async (key: string): Promise<Uint8Array | null> => {
      const token = await getAccessToken()
      const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
        bucket
      )}/o/${encodeURIComponent(key)}?alt=media`
      const res = await httpBoundary.fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        timeoutMs: 15_000,
        retries
      })
      if (res.status === 404) return null
      if (!res.ok) {
        throw new Error(`GCS binary download failed (${res.status}) for ${key}`)
      }
      return new Uint8Array(await res.arrayBuffer())
    }
  }
}
