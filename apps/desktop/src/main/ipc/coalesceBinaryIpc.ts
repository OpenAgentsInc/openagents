// Firm reason: 6 (Electron main Coalesce zero-base64 binary slot store & trusted IPC handlers for OA_IPC.COALESCE_SHM_READ / WRITE #15054).
import {
  COALESCE_SHM_SCHEMA_V1,
  CSHM_FLAG_PAYLOAD_CRC,
  CSHM_HEADER_BYTES,
  CSHM_MAGIC,
  CSHM_MAX_SLOT_BYTES,
  CSHM_VERSION,
  type CoalesceShmDtypeCode,
  decodeCoalesceShmFrame,
  dtypeByteStride,
  encodeCoalesceShmFrame,
  isValidCoalesceShmSlotId
} from "@openagentsinc/coalesce/CoalesceBinaryPort.ts"
import { OA_IPC } from "../../shared/ipc.ts"
import { isTrustedIpcSender, type IpcSenderEventLike } from "../windows/scheme.ts"
import type { IpcMainHandleRegistrar } from "./skillsIpc.ts"

export const DESKTOP_COALESCE_SHM_SCHEMA = COALESCE_SHM_SCHEMA_V1
export { CSHM_HEADER_BYTES, CSHM_MAGIC, CSHM_MAX_SLOT_BYTES, CSHM_VERSION }

const U64_MAX = 0xffff_ffff_ffff_ffffn

export interface DesktopCoalesceShmReadReply {
  readonly ok: boolean
  readonly status: 200 | 400 | 403 | 404 | 409
  readonly slotId: string
  readonly generation?: string | undefined
  readonly activeGen?: string | undefined
  readonly dtype?: number | undefined
  readonly flags?: number | undefined
  readonly dim0?: number | undefined
  readonly dim1?: number | undefined
  /** Framed 32-byte CSHM header + raw payload transferable Uint8Array (0% base64). */
  readonly framedBytes?: Uint8Array | undefined
  readonly error?: string | undefined
}

export interface DesktopCoalesceShmWriteReply {
  readonly ok: boolean
  readonly status: 200 | 400 | 403 | 413
  readonly slotId: string
  readonly generation?: string | undefined
  readonly error?: string | undefined
}

interface StoredSlotEntry {
  readonly slotId: string
  readonly generation: bigint
  readonly framedBytes: Uint8Array
}

export class DesktopCoalesceBinarySlotStore {
  private readonly maxSlots: number
  private readonly slots = new Map<string, StoredSlotEntry>()
  private readonly order: Array<string> = []
  private evictedHighWaterGen = 0n

  constructor(options?: { readonly maxSlots?: number | undefined }) {
    this.maxSlots = Math.max(1, options?.maxSlots ?? 32)
  }

  writeSlot(params: {
    readonly slotId: string
    readonly dtype: number
    readonly payload: Uint8Array
    readonly flags?: number | undefined
    readonly dim0?: number | undefined
    readonly dim1?: number | undefined
    readonly generation?: bigint | undefined
  }): DesktopCoalesceShmWriteReply {
    const { slotId, dtype, payload } = params
    if (!isValidCoalesceShmSlotId(slotId)) {
      return { ok: false, status: 400, slotId: String(slotId ?? ""), error: "Invalid Coalesce SHM slotId." }
    }
    const stride = dtypeByteStride(dtype)
    if (stride === 0) {
      return { ok: false, status: 400, slotId, error: `Invalid CSHM dtype: ${dtype}` }
    }
    const rawFlags = params.flags ?? 0
    if (typeof rawFlags !== "number" || !Number.isInteger(rawFlags) || rawFlags < 0 || rawFlags > 7) {
      return { ok: false, status: 400, slotId, error: `Invalid CSHM flags: ${String(rawFlags)}` }
    }
    if (!(payload instanceof Uint8Array)) {
      return { ok: false, status: 400, slotId, error: "Payload must be a Uint8Array." }
    }
    if (payload.byteLength > CSHM_MAX_SLOT_BYTES) {
      return {
        ok: false,
        status: 413,
        slotId,
        error: `Payload exceeds CSHM_MAX_SLOT_BYTES (${CSHM_MAX_SLOT_BYTES}).`
      }
    }
    if (payload.byteLength % stride !== 0) {
      return {
        ok: false,
        status: 400,
        slotId,
        error: `Payload (${payload.byteLength} B) is not aligned to dtype stride (${stride} B).`
      }
    }

    const prevSlotGen = this.slots.get(slotId)?.generation ?? 0n
    const floorGen = prevSlotGen > this.evictedHighWaterGen ? prevSlotGen : this.evictedHighWaterGen
    let nextGen: bigint
    if (params.generation !== undefined) {
      if (
        typeof params.generation !== "bigint" ||
        params.generation < 1n ||
        params.generation > U64_MAX
      ) {
        return {
          ok: false,
          status: 400,
          slotId,
          error: `CSHM generation must be u64 in [1, 2^64 - 1] (got ${String(params.generation)}).`
        }
      }
      nextGen = params.generation > floorGen ? params.generation : floorGen + 1n
    } else {
      nextGen = floorGen + 1n
    }
    if (nextGen < 1n || nextGen > U64_MAX) {
      return {
        ok: false,
        status: 400,
        slotId,
        error: "CSHM u64 generation overflow."
      }
    }

    const flags = rawFlags | CSHM_FLAG_PAYLOAD_CRC
    const framedBytes = encodeCoalesceShmFrame({
      dtype: dtype as CoalesceShmDtypeCode,
      flags,
      generation: nextGen,
      payload,
      dim0: params.dim0 ?? Math.floor(payload.byteLength / stride),
      dim1: params.dim1 ?? 1
    })

    if (this.slots.has(slotId)) {
      const idx = this.order.indexOf(slotId)
      if (idx >= 0) this.order.splice(idx, 1)
      this.order.push(slotId)
    } else {
      while (this.order.length >= this.maxSlots) {
        const oldest = this.order.shift()
        if (oldest !== undefined) {
          const evicted = this.slots.get(oldest)
          if (evicted && evicted.generation > this.evictedHighWaterGen) {
            this.evictedHighWaterGen = evicted.generation
          }
          this.slots.delete(oldest)
        }
      }
      this.order.push(slotId)
    }
    this.slots.set(slotId, { slotId, generation: nextGen, framedBytes })
    return {
      ok: true,
      status: 200,
      slotId,
      generation: nextGen.toString(10)
    }
  }

  readSlot(slotId: string, expectedGen: bigint = 0n): DesktopCoalesceShmReadReply {
    if (!isValidCoalesceShmSlotId(slotId)) {
      return { ok: false, status: 400, slotId: String(slotId ?? ""), error: "Invalid Coalesce SHM slotId." }
    }
    if (typeof expectedGen !== "bigint" || expectedGen < 0n || expectedGen > U64_MAX) {
      return {
        ok: false,
        status: 400,
        slotId,
        error: `Invalid expectedGen: ${String(expectedGen)}`
      }
    }
    const entry = this.slots.get(slotId)
    if (!entry) {
      return { ok: false, status: 404, slotId, error: "Coalesce SHM slot not found." }
    }
    if (expectedGen > 0n && expectedGen !== entry.generation) {
      return {
        ok: false,
        status: 409,
        slotId,
        activeGen: entry.generation.toString(10),
        error: `Stale SHM generation ${expectedGen} (active ${entry.generation}).`
      }
    }
    const decoded = decodeCoalesceShmFrame(entry.framedBytes)
    if (!decoded) {
      return { ok: false, status: 400, slotId, error: "Corrupt CSHM header." }
    }
    return {
      ok: true,
      status: 200,
      slotId,
      generation: decoded.header.generation.toString(10),
      dtype: decoded.header.dtype,
      flags: decoded.header.flags,
      dim0: decoded.header.dim0,
      dim1: decoded.header.dim1,
      framedBytes: entry.framedBytes
    }
  }

  clear(): void {
    this.slots.clear()
    this.order.length = 0
    this.evictedHighWaterGen = 0n
  }
}

const defaultSlotStore = new DesktopCoalesceBinarySlotStore()

export function getDefaultDesktopCoalesceSlotStore(): DesktopCoalesceBinarySlotStore {
  return defaultSlotStore
}

function parseExpectedGen(raw: unknown): bigint | null {
  if (raw === undefined || raw === null || raw === 0 || raw === "0") {
    return 0n
  }
  if (typeof raw === "bigint") {
    return raw >= 0n && raw <= U64_MAX ? raw : null
  }
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 0 && Number.isSafeInteger(raw) ? BigInt(raw) : null
  }
  if (typeof raw === "string" && /^[0-9]+$/.test(raw)) {
    const parsed = BigInt(raw)
    return parsed <= U64_MAX ? parsed : null
  }
  return null
}

function parseExplicitWriteGen(raw: unknown): { ok: true; value: bigint | undefined } | { ok: false } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: undefined }
  }
  if (typeof raw === "bigint") {
    return raw >= 1n && raw <= U64_MAX ? { ok: true, value: raw } : { ok: false }
  }
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1 && Number.isSafeInteger(raw)
      ? { ok: true, value: BigInt(raw) }
      : { ok: false }
  }
  if (typeof raw === "string" && /^[0-9]+$/.test(raw)) {
    const parsed = BigInt(raw)
    return parsed >= 1n && parsed <= U64_MAX ? { ok: true, value: parsed } : { ok: false }
  }
  return { ok: false }
}

export function registerDesktopCoalesceBinaryIpcHandlers(
  ipcMainLike: IpcMainHandleRegistrar,
  options?: {
    readonly store?: DesktopCoalesceBinarySlotStore | undefined
    readonly onUntrustedSender?: ((channel: string, senderUrl: string | null | undefined) => void) | undefined
  }
): () => void {
  const store = options?.store ?? defaultSlotStore

  ipcMainLike.removeHandler(OA_IPC.COALESCE_SHM_READ)
  ipcMainLike.handle(OA_IPC.COALESCE_SHM_READ, (event: IpcSenderEventLike, raw?: unknown) => {
    if (!isTrustedIpcSender(event)) {
      options?.onUntrustedSender?.(OA_IPC.COALESCE_SHM_READ, event?.senderFrame?.url)
      return { ok: false, status: 403, slotId: "", error: "Untrusted sender." }
    }
    const body =
      typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {}
    const slotId = typeof body["slotId"] === "string" ? body["slotId"] : ""
    const parsedGen = parseExpectedGen(body["expectedGen"])
    if (parsedGen === null) {
      return { ok: false, status: 400, slotId, error: "Invalid expectedGen." }
    }
    return store.readSlot(slotId, parsedGen) as unknown as Record<string, unknown>
  })

  ipcMainLike.removeHandler(OA_IPC.COALESCE_SHM_WRITE)
  ipcMainLike.handle(OA_IPC.COALESCE_SHM_WRITE, (event: IpcSenderEventLike, raw?: unknown) => {
    if (!isTrustedIpcSender(event)) {
      options?.onUntrustedSender?.(OA_IPC.COALESCE_SHM_WRITE, event?.senderFrame?.url)
      return { ok: false, status: 403, slotId: "", error: "Untrusted sender." }
    }
    const body =
      typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {}
    const slotId = typeof body["slotId"] === "string" ? body["slotId"] : ""
    const dtype = typeof body["dtype"] === "number" ? body["dtype"] : -1
    const rawPayload = body["payload"]
    const payload =
      rawPayload instanceof Uint8Array
        ? rawPayload
        : rawPayload instanceof ArrayBuffer
          ? new Uint8Array(rawPayload)
          : null
    if (!payload) {
      return { ok: false, status: 400, slotId, error: "Missing Uint8Array payload." }
    }
    const writeGen = parseExplicitWriteGen(body["generation"])
    if (!writeGen.ok) {
      return { ok: false, status: 400, slotId, error: "Invalid CSHM generation." }
    }
    if (body["flags"] !== undefined && (typeof body["flags"] !== "number" || !Number.isInteger(body["flags"]) || body["flags"] < 0 || body["flags"] > 7)) {
      return { ok: false, status: 400, slotId, error: "Invalid CSHM flags." }
    }
    return store.writeSlot({
      slotId,
      dtype,
      payload,
      ...(typeof body["flags"] === "number" ? { flags: body["flags"] } : {}),
      ...(typeof body["dim0"] === "number" ? { dim0: body["dim0"] } : {}),
      ...(typeof body["dim1"] === "number" ? { dim1: body["dim1"] } : {}),
      ...(writeGen.value !== undefined ? { generation: writeGen.value } : {})
    }) as unknown as Record<string, unknown>
  })

  return () => {
    ipcMainLike.removeHandler(OA_IPC.COALESCE_SHM_READ)
    ipcMainLike.removeHandler(OA_IPC.COALESCE_SHM_WRITE)
  }
}
