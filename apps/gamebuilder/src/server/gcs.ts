/**
 * Content-addressed GCS chunk & point-in-time snapshot store using native GCP
 * Metadata Server OAuth2 tokens + GCS JSON API, with a local disk adapter for dev/tests.
 */

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { WorldSnapshot } from "@openagentsinc/worlds"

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
}

const sha256Hex = (data: string): string =>
  crypto.createHash("sha256").update(data, "utf8").digest("hex")

export const createDiskBlobStore = (baseDir: string): WorldBlobStore => {
  const writeFileSafe = (relKey: string, text: string) => {
    const full = path.join(baseDir, relKey)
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
      const full = path.join(baseDir, key)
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
      const full = path.join(baseDir, key)
      fs.rmSync(full, { force: true })
    }
  }
}

export const createGcsBlobStore = (bucket: string): WorldBlobStore => {
  let cachedToken: { token: string; expiresAtMs: number } | null = null

  const getAccessToken = async (): Promise<string> => {
    if (process.env.GCS_ACCESS_TOKEN) return process.env.GCS_ACCESS_TOKEN
    if (cachedToken && Date.now() < cachedToken.expiresAtMs - 30_000) {
      return cachedToken.token
    }
    const res = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(4000)
      }
    )
    if (!res.ok) {
      throw new Error(`GCP Metadata token error (${res.status})`)
    }
    const body = (await res.json()) as { access_token: string; expires_in: number }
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
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body,
      signal: AbortSignal.timeout(10_000)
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
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000)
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
      const res = await fetch(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000)
      })
      if (!res.ok && res.status !== 404) {
        throw new Error(`GCS delete failed (${res.status}) for ${key}`)
      }
    }
  }
}
