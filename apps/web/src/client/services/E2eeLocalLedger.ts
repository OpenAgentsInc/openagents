import { Option, Schema } from "effect"
import { computeEpochHash } from "@openagentsinc/shared"
import type {
  E2eeApplySyncInput,
  E2eeDeviceDoc,
  E2eeEpochDoc,
  E2eeKeyBundleDoc,
  E2eeRpcTransport
} from "./E2eeDeviceManager.ts"
import {
  E2eeDeviceError,
  E2eeEpochError,
  LocalLedgerStateJsonSchema,
  StoredDeviceMetaJsonSchema
} from "./syncErrors.ts"

const STORAGE_META_PREFIX = "oa.e2ee.device_meta.v1:"
const LOCAL_LEDGER_PREFIX = "oa.e2ee.local_ledger.v1:"

export interface StoredDeviceMeta {
  readonly deviceId: string
  readonly deviceName: string
  readonly platform: string
  readonly kemPubB64: string
  readonly kemSecB64: string
  readonly sigPubB64: string
  readonly sigSecB64: string
  readonly passkeyCredentialId?: string | null | undefined
  readonly e2eeEnabled?: boolean | undefined
}

const readStorageSafe = (key: string): string | null => {
  try {
    if (typeof globalThis.localStorage !== "undefined") {
      return globalThis.localStorage.getItem(key)
    }
  } catch {
    // ignore private browsing / sandbox storage restrictions
  }
  return null
}

const writeStorageSafe = (key: string, value: string): void => {
  try {
    if (typeof globalThis.localStorage !== "undefined") {
      globalThis.localStorage.setItem(key, value)
    }
  } catch {
    // ignore storage quota / sandbox restrictions
  }
}

export const readDeviceMeta = (accountId: string): StoredDeviceMeta | null => {
  const raw = readStorageSafe(`${STORAGE_META_PREFIX}${accountId}`)
  if (!raw) return null
  const decoded = Schema.decodeUnknownOption(StoredDeviceMetaJsonSchema)(raw)
  return Option.isSome(decoded) ? (decoded.value as StoredDeviceMeta) : null
}

export const saveDeviceMeta = (accountId: string, meta: StoredDeviceMeta): void => {
  const encoded = Schema.encodeUnknownOption(StoredDeviceMetaJsonSchema)(meta)
  writeStorageSafe(
    `${STORAGE_META_PREFIX}${accountId}`,
    Option.isSome(encoded) ? encoded.value : JSON.stringify(meta)
  )
}

interface LocalLedgerState {
  devices: Array<E2eeDeviceDoc>
  epochs: Array<E2eeEpochDoc>
  bundles: Array<E2eeKeyBundleDoc>
}

const inMemoryLedgers = new Map<string, LocalLedgerState>()

const loadLocalLedger = (accountId: string): LocalLedgerState => {
  const raw = readStorageSafe(`${LOCAL_LEDGER_PREFIX}${accountId}`)
  if (raw) {
    const decoded = Schema.decodeUnknownOption(LocalLedgerStateJsonSchema)(raw)
    if (Option.isSome(decoded)) {
      const state: LocalLedgerState = {
        devices: [...(decoded.value.devices as ReadonlyArray<E2eeDeviceDoc>)],
        epochs: [...(decoded.value.epochs as ReadonlyArray<E2eeEpochDoc>)],
        bundles: [...(decoded.value.bundles as ReadonlyArray<E2eeKeyBundleDoc>)]
      }
      inMemoryLedgers.set(accountId, state)
      return state
    }
  }
  const existing = inMemoryLedgers.get(accountId)
  if (existing) return existing
  const fresh: LocalLedgerState = { devices: [], epochs: [], bundles: [] }
  inMemoryLedgers.set(accountId, fresh)
  return fresh
}

const persistLocalLedger = (accountId: string, state: LocalLedgerState): void => {
  inMemoryLedgers.set(accountId, state)
  const encoded = Schema.encodeUnknownOption(LocalLedgerStateJsonSchema)(state)
  writeStorageSafe(
    `${LOCAL_LEDGER_PREFIX}${accountId}`,
    Option.isSome(encoded) ? encoded.value : JSON.stringify(state)
  )
}

export const createLocalLedgerE2eeRpcTransport = (accountId: string): E2eeRpcTransport => ({
  async registerE2eeDevice(args) {
    const state = loadLocalLedger(accountId)
    const existingIdx = state.devices.findIndex((d) => d.deviceId === args.deviceId)
    if (existingIdx >= 0 && state.devices[existingIdx]!.status === "revoked") {
      throw new E2eeDeviceError({
        deviceId: args.deviceId,
        code: "DEVICE_REVOKED",
        reason: "DEVICE_REVOKED",
        message: "DeviceRevokedError: DEVICE_REVOKED"
      })
    }
    const isBootstrap = args.bootstrapInitialEpoch !== undefined && state.epochs.length === 0
    const doc: E2eeDeviceDoc = {
      accountId,
      deviceId: args.deviceId,
      name: args.name,
      platform: args.platform,
      kemPublicKeyB64: args.kemPublicKeyB64,
      sigPublicKeyB64: args.sigPublicKeyB64,
      status: isBootstrap
        ? "active"
        : existingIdx >= 0
          ? state.devices[existingIdx]!.status
          : "pending",
      ...(isBootstrap ? { approvedByDeviceId: args.deviceId } : {})
    }
    if (existingIdx >= 0) {
      state.devices[existingIdx] = doc
    } else {
      state.devices.push(doc)
    }

    if (args.bootstrapInitialEpoch) {
      if (state.epochs.length > 0) {
        throw new E2eeEpochError({
          currentEpoch: state.epochs.length,
          reason: "BOOTSTRAP_CONFLICT",
          message: "BootstrapConflict: Epoch 1 already exists"
        })
      }
      const epochDoc: E2eeEpochDoc = {
        accountId,
        epoch: 1,
        minWriteEpoch: 1,
        prevEpochHash: "",
        epochDirectoryJson: args.bootstrapInitialEpoch.epochDirectoryJson,
        directorySig: args.bootstrapInitialEpoch.directorySig,
        createdByDeviceId: args.deviceId,
        createdMs: Date.now()
      }
      state.epochs.push(epochDoc)
      for (const b of args.bootstrapInitialEpoch.bundles ?? []) {
        state.bundles = state.bundles.filter(
          (x) => !(x.epoch === 1 && x.targetId === b.targetId)
        )
        state.bundles.push({
          accountId,
          epoch: 1,
          targetId: b.targetId,
          targetKind: b.targetKind,
          wrappedKeyEnvelopeB64: b.wrappedKeyEnvelopeB64
        })
      }
    }

    persistLocalLedger(accountId, state)
    return doc
  },

  async approveE2eeDevice(args) {
    const state = loadLocalLedger(accountId)
    const idx = state.devices.findIndex((d) => d.deviceId === args.deviceId)
    if (idx < 0) {
      throw new E2eeDeviceError({
        deviceId: args.deviceId,
        code: "DEVICE_NOT_FOUND",
        reason: "DEVICE_NOT_FOUND",
        message: `Device ${args.deviceId} not found`
      })
    }
    const cur = state.devices[idx]!
    if (cur.status === "revoked") {
      throw new E2eeDeviceError({
        deviceId: args.deviceId,
        code: "DEVICE_REVOKED",
        reason: "DEVICE_REVOKED",
        message: "Cannot approve a permanently revoked device"
      })
    }
    const updated: E2eeDeviceDoc = {
      ...cur,
      status: "active",
      approvedByDeviceId: args.approvedByDeviceId,
      approvalSig: args.approvalSig
    }
    state.devices[idx] = updated
    if (args.keyBundle) {
      const targetId = `dev:${args.deviceId}`
      state.bundles = state.bundles.filter(
        (b) => !(b.epoch === args.keyBundle!.epoch && b.targetId === targetId)
      )
      state.bundles.push({
        accountId,
        epoch: args.keyBundle.epoch,
        targetId,
        targetKind: "device",
        wrappedKeyEnvelopeB64: args.keyBundle.wrappedKeyEnvelopeB64
      })
    }
    persistLocalLedger(accountId, state)
    return updated
  },

  async revokeE2eeDevice(args) {
    const state = loadLocalLedger(accountId)
    const idx = state.devices.findIndex((d) => d.deviceId === args.deviceId)
    if (idx < 0) {
      throw new E2eeDeviceError({
        deviceId: args.deviceId,
        code: "DEVICE_NOT_FOUND",
        reason: "DEVICE_NOT_FOUND",
        message: `Device ${args.deviceId} not found`
      })
    }
    const prev = state.epochs[state.epochs.length - 1]
    if (!prev) {
      throw new E2eeEpochError({
        currentEpoch: 0,
        reason: "NO_INITIAL_EPOCH",
        message: "No initial epoch exists to rotate"
      })
    }
    const expectedPrevHash = computeEpochHash({
      accountId: prev.accountId,
      epoch: prev.epoch,
      minWriteEpoch: prev.minWriteEpoch,
      prevEpochHash: prev.prevEpochHash,
      epochDirectoryJson: prev.epochDirectoryJson,
      directorySig: prev.directorySig
    })
    if (args.prevEpochHash !== expectedPrevHash) {
      throw new E2eeEpochError({
        currentEpoch: prev.epoch,
        reason: "PREV_EPOCH_HASH_MISMATCH",
        message: "Epoch prevEpochHash mismatch"
      })
    }
    const nextEpochNum = prev.epoch + 1
    const revokedDoc: E2eeDeviceDoc = {
      ...state.devices[idx]!,
      status: "revoked",
      revokedAtMs: Date.now()
    }
    state.devices[idx] = revokedDoc

    const epochDoc: E2eeEpochDoc = {
      accountId,
      epoch: nextEpochNum,
      minWriteEpoch: nextEpochNum,
      prevEpochHash: args.prevEpochHash,
      epochDirectoryJson: args.epochDirectoryJson,
      directorySig: args.directorySig,
      epochHistoryBoxEnc: args.epochHistoryBoxEnc,
      createdByDeviceId: args.revokedByDeviceId,
      createdMs: Date.now()
    }
    state.epochs.push(epochDoc)

    for (const b of args.replacementBundles) {
      state.bundles = state.bundles.filter(
        (x) => !(x.epoch === nextEpochNum && x.targetId === b.targetId)
      )
      state.bundles.push({
        accountId,
        epoch: nextEpochNum,
        targetId: b.targetId,
        targetKind: b.targetKind,
        wrappedKeyEnvelopeB64: b.wrappedKeyEnvelopeB64
      })
    }

    persistLocalLedger(accountId, state)
    return {
      device: revokedDoc,
      epoch: epochDoc,
      uploadedBundles: args.replacementBundles.length,
      revokedSessionCount: args.revokedSids?.length ?? 1
    }
  },

  async listE2eeDevices(args) {
    const state = loadLocalLedger(accountId)
    if (args?.includeRevoked) return [...state.devices]
    return state.devices.filter((d) => d.status !== "revoked")
  },

  async getEpochChain(args) {
    const state = loadLocalLedger(accountId)
    const after = args?.afterEpoch ?? 0
    return state.epochs.filter((e) => e.epoch > after).sort((a, b) => a.epoch - b.epoch)
  },

  async getDeviceKeyBundle(args) {
    const state = loadLocalLedger(accountId)
    const targetEpoch =
      args.epoch ?? (state.epochs.length > 0 ? state.epochs[state.epochs.length - 1]!.epoch : 1)
    return (
      state.bundles.find((b) => b.epoch === targetEpoch && b.targetId === args.targetId) ?? null
    )
  },

  async uploadDeviceKeyBundle(args) {
    const state = loadLocalLedger(accountId)
    const doc: E2eeKeyBundleDoc = {
      accountId,
      epoch: args.epoch,
      targetId: args.targetId,
      targetKind: args.targetKind ?? "recovery_kit",
      wrappedKeyEnvelopeB64: args.wrappedKeyEnvelopeB64
    }
    state.bundles = state.bundles.filter(
      (b) => !(b.epoch === args.epoch && b.targetId === args.targetId)
    )
    state.bundles.push(doc)
    persistLocalLedger(accountId, state)
    return doc
  },

  async applyEncryptedSync(_args: E2eeApplySyncInput) {
    return { kind: "ok", replayed: false }
  }
})
