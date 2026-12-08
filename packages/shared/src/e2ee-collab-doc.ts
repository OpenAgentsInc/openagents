/**
 * Wave E5 · Client-Side E2EE Collaborative Docs CRDT (`openagents.e2ee.collab-doc.v1`).
 *
 * Combines:
 *   1. **RGA (Replicated Growable Array)** for ordered collaborative text/block editing
 *      with deterministic `(lamport, clientId)` tie-breaking (Strong Eventual Consistency:
 *      commutative, associative, and idempotent across arbitrary offline/concurrent edits).
 *   2. **LWW-Element-Set** for document metadata / attributes (title, tags, properties).
 *   3. **`OA3E` Encrypted Update Frames & Periodic Snapshot Compaction** so private E2EE
 *      documents collaborate offline and online with zero server plaintext visibility,
 *      coexisting alongside Pro Team Docs ProseMirror OT.
 *
 * Strictly isomorphic (zero `node:*` imports).
 */

import { Schema } from "effect"

const decodeCollabJsonRecordSync = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
)
import {
  OA3E_SUITE_MLKEM768_XCHACHA20,
  openOa3e,
  sealOa3e,
  type HybridSigKeyPair,
  type Oa3eCryptoProvider,
  type Oa3eSuiteId
} from "./e2ee-v3.ts"
import { utf8Encode } from "./sha256.ts"

export const E2EE_COLLAB_DOC_SCHEMA = "openagents.e2ee.collab-doc.v1" as const

export interface CrdtOpId {
  readonly clock: number
  readonly clientId: string
}

export interface RgaNode {
  readonly id: CrdtOpId
  readonly originId: CrdtOpId | null // Left neighbor at insert time (null = head of doc)
  readonly value: string
  readonly deleted: boolean
}

export interface LwwRegisterEntry {
  readonly key: string
  readonly value: string | null // null = tombstone / removed
  readonly id: CrdtOpId
}

export type CollabCrdtOp =
  | {
      readonly kind: "insert"
      readonly id: CrdtOpId
      readonly originId: CrdtOpId | null
      readonly value: string
    }
  | {
      readonly kind: "delete"
      readonly targetId: CrdtOpId
      readonly id: CrdtOpId
    }
  | {
      readonly kind: "set_attr"
      readonly key: string
      readonly value: string | null
      readonly id: CrdtOpId
    }

export interface CollabDocSnapshot {
  readonly schema: typeof E2EE_COLLAB_DOC_SCHEMA
  readonly docId: string
  readonly epochId: number
  readonly compactedAtClock: number
  readonly nodes: ReadonlyArray<RgaNode>
  readonly attrs: ReadonlyArray<LwwRegisterEntry>
}

export interface EncryptedCollabFrame {
  readonly kind: "update" | "snapshot"
  readonly docId: string
  readonly epochId: number
  readonly frameSeq: number
  readonly envelope: Uint8Array
}

export interface CollabSealOptions {
  readonly docKey32: Uint8Array
  readonly epochId: number
  readonly suiteId?: Oa3eSuiteId | undefined
  readonly senderSigKeyPair?: HybridSigKeyPair | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}

export interface CollabOpenOptions {
  readonly docKey32: Uint8Array
  readonly expectedEpochId?: number | undefined
  readonly senderSigPublicKey?: Uint8Array | undefined
  readonly requireSenderSignature?: boolean | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}

const opIdKey = (id: CrdtOpId): string => `${id.clock}:${id.clientId}`

const compareOpId = (a: CrdtOpId, b: CrdtOpId): number => {
  if (a.clock !== b.clock) return a.clock - b.clock
  if (a.clientId === b.clientId) return 0
  return a.clientId < b.clientId ? -1 : 1
}

const utf8Decoder = new TextDecoder()

/**
 * In-memory CRDT replica for a client-side E2EE collaborative document.
 */
export class E2eeCollabDoc {
  readonly docId: string
  readonly clientId: string
  private lamportClock = 0
  private frameSeq = 0
  private nodes: Array<RgaNode> = []
  private readonly nodeByKey = new Map<string, RgaNode>()
  private readonly pendingDeletes = new Set<string>()
  private readonly attrs = new Map<string, LwwRegisterEntry>()
  private pendingOutgoingOps: Array<CollabCrdtOp> = []

  constructor(docId: string, clientId: string) {
    this.docId = docId
    this.clientId = clientId
  }

  private nextOpId(): CrdtOpId {
    this.lamportClock += 1
    return { clock: this.lamportClock, clientId: this.clientId }
  }

  private advanceClock(remoteClock: number): void {
    if (remoteClock > this.lamportClock) {
      this.lamportClock = remoteClock
    }
  }

  getClock(): number {
    return this.lamportClock
  }

  /** Visible (non-tombstoned) document text */
  getText(): string {
    let out = ""
    for (const n of this.nodes) {
      if (!n.deleted) out += n.value
    }
    return out
  }

  /** Visible document attributes (LWW-Element-Set) */
  getAttributes(): Readonly<Record<string, string>> {
    const out: Record<string, string> = {}
    const sortedKeys = [...this.attrs.keys()].sort()
    for (const key of sortedKeys) {
      const entry = this.attrs.get(key)!
      if (entry.value !== null) {
        out[key] = entry.value
      }
    }
    return out
  }

  getTotalNodeCount(): number {
    return this.nodes.length
  }

  getTombstoneCount(): number {
    let count = 0
    for (const n of this.nodes) {
      if (n.deleted) count += 1
    }
    return count
  }

  /** Insert `text` at visible character index `index` (each UTF-16 code unit as an atomic RGA op). */
  insertText(index: number, text: string): ReadonlyArray<CollabCrdtOp> {
    const visible = this.nodes.filter((n) => !n.deleted)
    const clampedIdx = Math.max(0, Math.min(index, visible.length))
    let originId: CrdtOpId | null = clampedIdx === 0 ? null : visible[clampedIdx - 1]!.id
    const ops: Array<CollabCrdtOp> = []
    for (let i = 0; i < text.length; i++) {
      const id = this.nextOpId()
      const op: CollabCrdtOp = {
        kind: "insert",
        id,
        originId,
        value: text[i]!
      }
      this.applyOp(op)
      this.pendingOutgoingOps.push(op)
      ops.push(op)
      originId = id
    }
    return ops
  }

  /** Delete `length` visible characters starting at `index`. */
  deleteText(index: number, length: number): ReadonlyArray<CollabCrdtOp> {
    if (length <= 0) return []
    const visible = this.nodes.filter((n) => !n.deleted)
    const start = Math.max(0, Math.min(index, visible.length))
    const end = Math.min(visible.length, start + length)
    const ops: Array<CollabCrdtOp> = []
    for (let i = start; i < end; i++) {
      const target = visible[i]!
      const op: CollabCrdtOp = {
        kind: "delete",
        targetId: target.id,
        id: this.nextOpId()
      }
      this.applyOp(op)
      this.pendingOutgoingOps.push(op)
      ops.push(op)
    }
    return ops
  }

  /** Set or delete (`value = null`) a document attribute using LWW-Element-Set semantics. */
  setAttribute(key: string, value: string | null): CollabCrdtOp {
    const op: CollabCrdtOp = {
      kind: "set_attr",
      key,
      value,
      id: this.nextOpId()
    }
    this.applyOp(op)
    this.pendingOutgoingOps.push(op)
    return op
  }

  /** Apply a single CRDT op idempotently. */
  applyOp(op: CollabCrdtOp): boolean {
    this.advanceClock(op.id.clock)
    if (op.kind === "insert") {
      const key = opIdKey(op.id)
      if (this.nodeByKey.has(key)) return false

      // Locate origin index (-1 means head of document)
      let insertAfterIdx = -1
      if (op.originId !== null) {
        const originKey = opIdKey(op.originId)
        insertAfterIdx = this.nodes.findIndex((n) => opIdKey(n.id) === originKey)
      }

      // RGA integration: scan right past any sibling/descendant nodes that have a GREATER opId
      // so concurrent inserts at the same origin converge to identical order across all replicas.
      let pos = insertAfterIdx + 1
      while (pos < this.nodes.length) {
        const existing = this.nodes[pos]!
        if (compareOpId(existing.id, op.id) > 0) {
          pos += 1
        } else {
          break
        }
      }

      const deleted = this.pendingDeletes.delete(key)
      const node: RgaNode = {
        id: op.id,
        originId: op.originId,
        value: op.value,
        deleted
      }
      this.nodes.splice(pos, 0, node)
      this.nodeByKey.set(key, node)
      return true
    }

    if (op.kind === "delete") {
      const targetKey = opIdKey(op.targetId)
      const existing = this.nodeByKey.get(targetKey)
      if (!existing) {
        this.pendingDeletes.add(targetKey)
        return true
      }
      if (existing.deleted) return false
      const idx = this.nodes.indexOf(existing)
      const updated: RgaNode = { ...existing, deleted: true }
      if (idx >= 0) this.nodes[idx] = updated
      this.nodeByKey.set(targetKey, updated)
      return true
    }

    // set_attr (LWW-Element-Set)
    const prev = this.attrs.get(op.key)
    if (prev && compareOpId(op.id, prev.id) <= 0) {
      return false
    }
    this.attrs.set(op.key, {
      key: op.key,
      value: op.value,
      id: op.id
    })
    return true
  }

  applyOps(ops: ReadonlyArray<CollabCrdtOp>): number {
    let applied = 0
    for (const op of ops) {
      if (this.applyOp(op)) applied += 1
    }
    return applied
  }

  /** Drain queued local operations and seal them into an `OA3E` update frame. */
  flushEncryptedUpdateFrame(options: CollabSealOptions): EncryptedCollabFrame | null {
    if (this.pendingOutgoingOps.length === 0) return null
    const ops = this.pendingOutgoingOps
    this.pendingOutgoingOps = []
    return this.sealUpdateFrame(ops, options)
  }

  /** Seal an explicit list of CRDT ops into an `OA3E` update frame. */
  sealUpdateFrame(
    ops: ReadonlyArray<CollabCrdtOp>,
    options: CollabSealOptions
  ): EncryptedCollabFrame {
    this.frameSeq += 1
    const seq = this.frameSeq
    const payload = utf8Encode(
      JSON.stringify({
        schema: E2EE_COLLAB_DOC_SCHEMA,
        kind: "update",
        docId: this.docId,
        ops
      })
    )
    const aad = `oa.collab.v1:update:${this.docId}:${options.epochId}:${seq}`
    const envelope = sealOa3e(payload, {
      suiteId: options.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20,
      epochId: options.epochId,
      epochBaseKey: options.docKey32,
      aad,
      ...(options.senderSigKeyPair ? { senderSigKeyPair: options.senderSigKeyPair } : {}),
      ...(options.provider ? { provider: options.provider } : {})
    })
    return {
      kind: "update",
      docId: this.docId,
      epochId: options.epochId,
      frameSeq: seq,
      envelope
    }
  }

  /** Decrypt and apply an `OA3E`-encrypted update frame, rejecting tampered or mismatched envelopes. */
  applyEncryptedUpdateFrame(
    frame: EncryptedCollabFrame,
    options: CollabOpenOptions
  ): number {
    if (frame.kind !== "update") {
      throw new Error(`Expected collab update frame, received ${frame.kind}`)
    }
    if (frame.docId !== this.docId) {
      throw new Error(`Collab frame docId mismatch (${frame.docId} != ${this.docId})`)
    }
    if (options.expectedEpochId !== undefined && frame.epochId !== options.expectedEpochId) {
      throw new Error(
        `Collab frame epochId mismatch (${frame.epochId} != ${options.expectedEpochId})`
      )
    }
    const aad = `oa.collab.v1:update:${frame.docId}:${frame.epochId}:${frame.frameSeq}`
    const opened = openOa3e(frame.envelope, {
      epochBaseKey: options.docKey32,
      aad,
      ...(options.senderSigPublicKey ? { senderSigPublicKey: options.senderSigPublicKey } : {}),
      ...(options.requireSenderSignature
        ? { requireSenderSignature: options.requireSenderSignature }
        : {}),
      ...(options.provider ? { provider: options.provider } : {})
    })
    if (Number(opened.header.epochId) !== frame.epochId) {
      throw new Error("Collab frame header epoch mismatch")
    }
    const parsed = decodeCollabJsonRecordSync(utf8Decoder.decode(opened.plaintext)) as {
      readonly schema?: string
      readonly kind?: string
      readonly docId?: string
      readonly ops?: ReadonlyArray<CollabCrdtOp>
    }
    if (
      parsed.schema !== E2EE_COLLAB_DOC_SCHEMA ||
      parsed.kind !== "update" ||
      parsed.docId !== this.docId ||
      !Array.isArray(parsed.ops)
    ) {
      throw new Error("Malformed decrypted E2EE collab update payload")
    }
    return this.applyOps(parsed.ops)
  }

  /**
   * Compact the CRDT state into an `OA3E`-encrypted periodic snapshot.
   * When `pruneTombstones = true`, tombstoned characters are dropped and remaining
   * visible nodes are re-linked cleanly for compact storage.
   */
  createEncryptedSnapshot(
    options: CollabSealOptions & { readonly pruneTombstones?: boolean | undefined }
  ): EncryptedCollabFrame {
    this.frameSeq += 1
    const seq = this.frameSeq
    let snapshotNodes: Array<RgaNode>
    if (options.pruneTombstones) {
      snapshotNodes = []
      let prevId: CrdtOpId | null = null
      for (const n of this.nodes) {
        if (n.deleted) continue
        snapshotNodes.push({
          id: n.id,
          originId: prevId,
          value: n.value,
          deleted: false
        })
        prevId = n.id
      }
    } else {
      snapshotNodes = [...this.nodes]
    }

    const snapshot: CollabDocSnapshot = {
      schema: E2EE_COLLAB_DOC_SCHEMA,
      docId: this.docId,
      epochId: options.epochId,
      compactedAtClock: this.lamportClock,
      nodes: snapshotNodes,
      attrs: [...this.attrs.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    }

    const aad = `oa.collab.v1:snapshot:${this.docId}:${options.epochId}:${seq}`
    const envelope = sealOa3e(utf8Encode(JSON.stringify(snapshot)), {
      suiteId: options.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20,
      epochId: options.epochId,
      epochBaseKey: options.docKey32,
      aad,
      ...(options.senderSigKeyPair ? { senderSigKeyPair: options.senderSigKeyPair } : {}),
      ...(options.provider ? { provider: options.provider } : {})
    })
    return {
      kind: "snapshot",
      docId: this.docId,
      epochId: options.epochId,
      frameSeq: seq,
      envelope
    }
  }

  /** Load or merge an `OA3E`-encrypted snapshot frame into a replica. */
  loadEncryptedSnapshot(frame: EncryptedCollabFrame, options: CollabOpenOptions): CollabDocSnapshot {
    if (frame.kind !== "snapshot") {
      throw new Error(`Expected collab snapshot frame, received ${frame.kind}`)
    }
    if (frame.docId !== this.docId) {
      throw new Error(`Collab snapshot docId mismatch (${frame.docId} != ${this.docId})`)
    }
    if (options.expectedEpochId !== undefined && frame.epochId !== options.expectedEpochId) {
      throw new Error(
        `Collab snapshot epochId mismatch (${frame.epochId} != ${options.expectedEpochId})`
      )
    }
    const aad = `oa.collab.v1:snapshot:${frame.docId}:${frame.epochId}:${frame.frameSeq}`
    const opened = openOa3e(frame.envelope, {
      epochBaseKey: options.docKey32,
      aad,
      ...(options.senderSigPublicKey ? { senderSigPublicKey: options.senderSigPublicKey } : {}),
      ...(options.requireSenderSignature
        ? { requireSenderSignature: options.requireSenderSignature }
        : {}),
      ...(options.provider ? { provider: options.provider } : {})
    })
    const snapshot = decodeCollabJsonRecordSync(
      utf8Decoder.decode(opened.plaintext)
    ) as unknown as CollabDocSnapshot
    if (snapshot.schema !== E2EE_COLLAB_DOC_SCHEMA || snapshot.docId !== this.docId) {
      throw new Error("Malformed decrypted E2EE collab snapshot payload")
    }

    this.advanceClock(snapshot.compactedAtClock)
    for (const node of snapshot.nodes) {
      this.applyOp({
        kind: "insert",
        id: node.id,
        originId: node.originId,
        value: node.value
      })
      if (node.deleted) {
        this.applyOp({
          kind: "delete",
          targetId: node.id,
          id: node.id
        })
      }
    }
    for (const attr of snapshot.attrs) {
      this.applyOp({
        kind: "set_attr",
        key: attr.key,
        value: attr.value,
        id: attr.id
      })
    }
    return snapshot
  }
}
