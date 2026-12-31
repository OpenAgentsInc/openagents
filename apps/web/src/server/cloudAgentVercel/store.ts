import { del, get, list, put } from "@vercel/blob"
import {
  type BaseSnapshotMetadata,
  type CloudAgentEvent,
  type CloudAgentRecord,
  type CloudAgentSummary,
  type EncryptedVaultBlob,
  toCloudAgentSummary
} from "./types.ts"

const BASE_SNAPSHOT_PATH = "config/base-snapshot.json"

function scopePrefix(scopeId = "default"): string {
  return !scopeId || scopeId === "default" ? "" : `users/${scopeId}/`
}

function vaultPath(scopeId = "default"): string {
  return `${scopePrefix(scopeId)}vault/agy-auth.enc.json`
}

function agentsPrefix(scopeId = "default"): string {
  return `${scopePrefix(scopeId)}agents/`
}

function agentsIndexPath(scopeId = "default"): string {
  return `${agentsPrefix(scopeId)}index.json`
}

function agentRecordPath(agentId: string, scopeId = "default"): string {
  return `${agentsPrefix(scopeId)}${agentId}/record.json`
}

function agentEventsPath(agentId: string, scopeId = "default"): string {
  return `${agentsPrefix(scopeId)}${agentId}/events.json`
}

export interface CloudAgentStore {
  getEncryptedAuth(scopeId?: string): Promise<EncryptedVaultBlob | null>
  saveEncryptedAuth(blob: EncryptedVaultBlob, scopeId?: string): Promise<void>
  getBaseSnapshot(): Promise<BaseSnapshotMetadata | null>
  saveBaseSnapshot(meta: BaseSnapshotMetadata): Promise<void>
  listAgentSummaries(scopeId?: string): Promise<Array<CloudAgentSummary>>
  listAgentRecords(scopeId?: string): Promise<Array<CloudAgentRecord>>
  getAgentRecord(agentId: string, scopeId?: string): Promise<CloudAgentRecord | null>
  saveAgentRecord(record: CloudAgentRecord, scopeId?: string): Promise<void>
  deleteAgent(agentId: string, scopeId?: string): Promise<void>
  getAgentEvents(agentId: string, afterSeq?: number, scopeId?: string): Promise<Array<CloudAgentEvent>>
  appendAgentEvents(
    agentId: string,
    events: ReadonlyArray<Omit<CloudAgentEvent, "seq">>,
    scopeId?: string
  ): Promise<{ readonly events: Array<CloudAgentEvent>; readonly lastSeq: number }>
}

async function readStreamToString(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader()
  const chunks: Array<Uint8Array> = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }
  return Buffer.concat(chunks).toString("utf8")
}

export class VercelBlobCloudStore implements CloudAgentStore {
  private readonly token: string | undefined

  constructor(token?: string) {
    this.token = token
  }

  private async readJson<T>(pathname: string): Promise<T | null> {
    try {
      const result = await get(pathname, {
        access: "private",
        useCache: false,
        ...(this.token ? { token: this.token } : {})
      })
      if (!result || result.statusCode !== 200 || !result.stream) {
        return null
      }
      const text = await readStreamToString(result.stream)
      return JSON.parse(text) as T
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (/not found|404|BlobNotFoundError/i.test(msg)) {
        return null
      }
      throw error
    }
  }

  private async writeJson(pathname: string, value: unknown): Promise<void> {
    await put(pathname, JSON.stringify(value), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      ...(this.token ? { token: this.token } : {})
    })
  }

  async getEncryptedAuth(scopeId = "default"): Promise<EncryptedVaultBlob | null> {
    return this.readJson<EncryptedVaultBlob>(vaultPath(scopeId))
  }

  async saveEncryptedAuth(blob: EncryptedVaultBlob, scopeId = "default"): Promise<void> {
    await this.writeJson(vaultPath(scopeId), blob)
  }

  async getBaseSnapshot(): Promise<BaseSnapshotMetadata | null> {
    return this.readJson<BaseSnapshotMetadata>(BASE_SNAPSHOT_PATH)
  }

  async saveBaseSnapshot(meta: BaseSnapshotMetadata): Promise<void> {
    await this.writeJson(BASE_SNAPSHOT_PATH, meta)
  }

  async listAgentSummaries(scopeId = "default"): Promise<Array<CloudAgentSummary>> {
    const cached = await this.readJson<Array<CloudAgentSummary>>(agentsIndexPath(scopeId))
    if (Array.isArray(cached)) {
      return [...cached].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    }
    const records = await this.listAgentRecords(scopeId)
    const summaries = records.map(toCloudAgentSummary)
    await this.writeJson(agentsIndexPath(scopeId), summaries)
    return summaries
  }

  private async upsertIndexSummary(record: CloudAgentRecord, scopeId = "default"): Promise<void> {
    const summary = toCloudAgentSummary(record)
    const existing = (await this.readJson<Array<CloudAgentSummary>>(agentsIndexPath(scopeId))) ?? []
    const next = [summary, ...existing.filter((item) => item.id !== record.id)].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    )
    await this.writeJson(agentsIndexPath(scopeId), next)
  }

  private async removeIndexSummary(agentId: string, scopeId = "default"): Promise<void> {
    const existing = await this.readJson<Array<CloudAgentSummary>>(agentsIndexPath(scopeId))
    if (!Array.isArray(existing)) return
    await this.writeJson(
      agentsIndexPath(scopeId),
      existing.filter((item) => item.id !== agentId)
    )
  }

  async listAgentRecords(scopeId = "default"): Promise<Array<CloudAgentRecord>> {
    const res = await list({
      prefix: agentsPrefix(scopeId),
      limit: 500,
      ...(this.token ? { token: this.token } : {})
    })
    const recordBlobs = res.blobs.filter((b) => b.pathname.endsWith("/record.json"))
    const records = await Promise.all(
      recordBlobs.map((b) => this.readJson<CloudAgentRecord>(b.pathname))
    )
    return records
      .filter((r): r is CloudAgentRecord => r !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async getAgentRecord(agentId: string, scopeId = "default"): Promise<CloudAgentRecord | null> {
    return this.readJson<CloudAgentRecord>(agentRecordPath(agentId, scopeId))
  }

  async saveAgentRecord(record: CloudAgentRecord, scopeId = "default"): Promise<void> {
    await Promise.all([
      this.writeJson(agentRecordPath(record.id, scopeId), record),
      this.upsertIndexSummary(record, scopeId)
    ])
  }

  async deleteAgent(agentId: string, scopeId = "default"): Promise<void> {
    const res = await list({
      prefix: `${agentsPrefix(scopeId)}${agentId}/`,
      limit: 200,
      ...(this.token ? { token: this.token } : {})
    })
    const tasks: Array<Promise<unknown>> = [this.removeIndexSummary(agentId, scopeId)]
    if (res.blobs.length > 0) {
      tasks.push(
        del(
          res.blobs.map((b) => b.url),
          this.token ? { token: this.token } : undefined
        )
      )
    }
    await Promise.all(tasks)
  }

  async getAgentEvents(
    agentId: string,
    afterSeq = 0,
    scopeId = "default"
  ): Promise<Array<CloudAgentEvent>> {
    const all = (await this.readJson<Array<CloudAgentEvent>>(agentEventsPath(agentId, scopeId))) ?? []
    if (afterSeq <= 0) return all
    return all.filter((e) => e.seq > afterSeq)
  }

  async appendAgentEvents(
    agentId: string,
    incoming: ReadonlyArray<Omit<CloudAgentEvent, "seq">>,
    scopeId = "default"
  ): Promise<{ readonly events: Array<CloudAgentEvent>; readonly lastSeq: number }> {
    const existing =
      (await this.readJson<Array<CloudAgentEvent>>(agentEventsPath(agentId, scopeId))) ?? []
    let nextSeq = existing.length > 0 ? existing[existing.length - 1]!.seq : 0
    const added: Array<CloudAgentEvent> = incoming.map((item) => {
      nextSeq += 1
      return { ...item, seq: nextSeq }
    })
    const merged = [...existing, ...added].slice(-1500)
    await this.writeJson(agentEventsPath(agentId, scopeId), merged)
    return { events: added, lastSeq: nextSeq }
  }
}

export class InMemoryCloudStore implements CloudAgentStore {
  private readonly authByScope = new Map<string, EncryptedVaultBlob>()
  private snapshot: BaseSnapshotMetadata | null = null
  private readonly records = new Map<string, CloudAgentRecord>()
  private readonly events = new Map<string, Array<CloudAgentEvent>>()

  private key(scopeId: string, agentId: string): string {
    return `${scopeId || "default"}::${agentId}`
  }

  async getEncryptedAuth(scopeId = "default"): Promise<EncryptedVaultBlob | null> {
    return this.authByScope.get(scopeId || "default") ?? null
  }

  async saveEncryptedAuth(blob: EncryptedVaultBlob, scopeId = "default"): Promise<void> {
    this.authByScope.set(scopeId || "default", blob)
  }

  async getBaseSnapshot(): Promise<BaseSnapshotMetadata | null> {
    return this.snapshot
  }

  async saveBaseSnapshot(meta: BaseSnapshotMetadata): Promise<void> {
    this.snapshot = meta
  }

  async listAgentSummaries(scopeId = "default"): Promise<Array<CloudAgentSummary>> {
    return (await this.listAgentRecords(scopeId)).map(toCloudAgentSummary)
  }

  async listAgentRecords(scopeId = "default"): Promise<Array<CloudAgentRecord>> {
    const prefix = `${scopeId || "default"}::`
    return Array.from(this.records.entries())
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => v)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async getAgentRecord(agentId: string, scopeId = "default"): Promise<CloudAgentRecord | null> {
    return this.records.get(this.key(scopeId, agentId)) ?? null
  }

  async saveAgentRecord(record: CloudAgentRecord, scopeId = "default"): Promise<void> {
    this.records.set(this.key(scopeId, record.id), record)
  }

  async deleteAgent(agentId: string, scopeId = "default"): Promise<void> {
    const k = this.key(scopeId, agentId)
    this.records.delete(k)
    this.events.delete(k)
  }

  async getAgentEvents(
    agentId: string,
    afterSeq = 0,
    scopeId = "default"
  ): Promise<Array<CloudAgentEvent>> {
    const all = this.events.get(this.key(scopeId, agentId)) ?? []
    return afterSeq > 0 ? all.filter((e) => e.seq > afterSeq) : [...all]
  }

  async appendAgentEvents(
    agentId: string,
    incoming: ReadonlyArray<Omit<CloudAgentEvent, "seq">>,
    scopeId = "default"
  ): Promise<{ readonly events: Array<CloudAgentEvent>; readonly lastSeq: number }> {
    const k = this.key(scopeId, agentId)
    const existing = this.events.get(k) ?? []
    let nextSeq = existing.length > 0 ? existing[existing.length - 1]!.seq : 0
    const added: Array<CloudAgentEvent> = incoming.map((item) => {
      nextSeq += 1
      return { ...item, seq: nextSeq }
    })
    this.events.set(k, [...existing, ...added].slice(-1500))
    return { events: added, lastSeq: nextSeq }
  }
}
