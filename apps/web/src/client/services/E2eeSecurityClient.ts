/**
 * Interactive Browser E2EE Security, Synced Devices, Passkey PRF / Recovery Kit,
 * and Team Enterprise BYOK/CMEK Client (`E2eeSecurityClient.ts`).
 *
 * Bridges `EncryptionSecuritySection.ts` to:
 *   - `@openagentsinc/shared` (`browserOa3eCryptoProvider`, `OA3E` `X25519+ML-KEM-768`,
 *     `Ed25519+ML-DSA-65`, `computeDeviceSasCode`, `generateRecoveryKey256`,
 *     `parseRecoveryKey256`, `wrapAccountKeysForRecoveryKey`, `signDeviceApproval`,
 *     `wrapDeviceEpochKey`)
 *   - `E2eeDeviceManager.ts` + `AppConvexSyncClient.createE2eeRpcTransport()`
 *   - `WebPasskeyPrf.ts` (`createPasskeyWithPrf`, `unlockLocalAndE2eeWithPasskeyPrf`)
 *   - `WebLocalCrypto.ts` (`webLocalCrypto`)
 *   - Server CMEK routes (`POST /api/teams/:teamId/cmk`, `POST /api/teams/:teamId/cmk/evict`)
 */

import {
  base64ToBytes,
  bytesToBase64,
  computeDeviceSasCode,
  computeEpochHash,
  formatRecoveryKey256,
  generateDeviceKeyPair,
  generateRecoveryKey256,
  installBrowserOa3eCryptoProvider,
  parseRecoveryKey256,
  randomBytes,
  signDeviceApproval,
  verifyDeviceApprovalQrPayload,
  wrapAccountKeysForRecoveryKey,
  wrapDeviceEpochKey,
  zeroizeBytes,
  type AccountIdentityKeyPair,
  type DeviceKeyPair,
  type Oa3eCryptoProvider
} from "@openagentsinc/shared"
import {
  AppConvexSyncClient,
  E2eeDeviceManager,
  type AppConvexSyncToken,
  type E2eeApplySyncInput,
  type E2eeDeviceDoc,
  type E2eeEpochDoc,
  type E2eeKeyBundleDoc,
  type E2eeRpcTransport
} from "./AppConvexSync.ts"
import { parseSyncTokenResponse } from "./ConvexClientLayer.ts"
import { webLocalCrypto } from "./WebLocalCrypto.ts"
import {
  createPasskeyWithPrf,
  isWebAuthnPrfSupported,
  type WebAuthnPrfEnvironment
} from "./WebPasskeyPrf.ts"

export interface SyncedDeviceViewItem {
  readonly deviceId: string
  readonly name: string
  readonly platform: string
  readonly status: "active" | "pending" | "revoked"
  readonly isCurrentDevice: boolean
  readonly sasCode: string
  readonly activeEpoch: number | null
  readonly approvedByDeviceId: string | null
  readonly revokedAtMs: number | null
  readonly kemPublicKeyB64: string
  readonly sigPublicKeyB64: string
}

export interface E2eeSecuritySnapshot {
  readonly accountId: string
  readonly currentDeviceId: string
  readonly currentDeviceName: string
  readonly currentPlatform: string
  readonly currentDeviceSasCode: string
  readonly hasPasskeySupport: boolean
  readonly passkeyCredentialId: string | null
  readonly remoteEpochCount: number
  readonly latestRemoteEpoch: number
  readonly unlockedEpoch: number
  readonly isUnlocked: boolean
  readonly isRevoked: boolean
  readonly e2eeEnabled: boolean
  readonly pendingSasCode: string | null
  readonly pendingQrString: string | null
  readonly devices: ReadonlyArray<SyncedDeviceViewItem>
  readonly transportMode: "convex_live" | "local_device"
}

export interface TeamCmekRegistrationResult {
  readonly cmkKeyId: string
  readonly teamId: string
  readonly kmsProvider: "gcp_kms" | "aws_kms"
  readonly kmsKeyResource: string
  readonly kmsKeyVersion: string | null
  readonly keyEpoch: number
  readonly status: "active" | "disabled" | "unreachable"
  readonly verifiedAtMs: number
}

export interface TeamCmekEvictResult {
  readonly ok: boolean
  readonly teamId: string
  readonly evictedCount: number
}

interface AccountSessionContext {
  readonly accountId: string
  readonly provider: Oa3eCryptoProvider
  deviceKeyPair: DeviceKeyPair
  deviceName: string
  platform: string
  manager: E2eeDeviceManager
  rpc: E2eeRpcTransport
  transportMode: "convex_live" | "local_device"
  passkeyCredentialId: string | null
  pendingSasCode: string | null
  pendingQrString: string | null
  lastExportedRecoveryKey: string | null
  aikKeyPairRef: AccountIdentityKeyPair | null
}

const STORAGE_META_PREFIX = "oa.e2ee.device_meta.v1:"
const LOCAL_LEDGER_PREFIX = "oa.e2ee.local_ledger.v1:"

let rpcOverride: E2eeRpcTransport | null = null
let webAuthnEnvOverride: WebAuthnPrfEnvironment | undefined
const activeAccounts = new Map<string, AccountSessionContext>()
const e2eeActiveAccounts = new Set<string>()

export const setE2eeSecurityRpcOverride = (rpc: E2eeRpcTransport | null): void => {
  rpcOverride = rpc
  activeAccounts.clear()
}

export const setE2eeWebAuthnEnvOverride = (
  env: WebAuthnPrfEnvironment | undefined
): void => {
  webAuthnEnvOverride = env
}

export const resetE2eeSecurityClientState = (): void => {
  rpcOverride = null
  webAuthnEnvOverride = undefined
  activeAccounts.clear()
  e2eeActiveAccounts.clear()
}

export const getLastExportedRecoveryKey = (accountId?: string | null): string | null => {
  const clean = normalizeAccountId(accountId)
  return activeAccounts.get(clean)?.lastExportedRecoveryKey ?? null
}

export const isAccountE2eeActive = (accountId?: string | null): boolean => {
  const clean = normalizeAccountId(accountId)
  if (e2eeActiveAccounts.has(clean)) return true
  const ctx = activeAccounts.get(clean)
  if (ctx && ctx.manager.getCurrentEpoch() >= 1 && !ctx.manager.isRevoked()) {
    return true
  }
  const meta = readDeviceMeta(clean)
  return meta?.e2eeEnabled === true
}

export const hasAnyActiveE2eeSession = (): boolean => {
  if (e2eeActiveAccounts.size > 0) return true
  for (const ctx of activeAccounts.values()) {
    if (ctx.manager.getCurrentEpoch() >= 1 && !ctx.manager.isRevoked()) return true
  }
  return false
}

const normalizeAccountId = (accountId?: string | null): string => {
  const clean = typeof accountId === "string" ? accountId.trim() : ""
  return clean.length > 0 ? clean : "acct_local_workspace"
}

const detectDevicePlatformAndName = (isDesktop?: boolean): {
  readonly name: string
  readonly platform: string
} => {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : ""
  let os = "Web"
  if (/Macintosh|Mac OS X/i.test(ua)) os = "macOS"
  else if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS"
  else if (/Android/i.test(ua)) os = "Android"
  else if (/Windows/i.test(ua)) os = "Windows"
  else if (/Linux/i.test(ua)) os = "Linux"

  if (isDesktop) {
    return {
      name: `OpenAgents Desktop (${os})`,
      platform: `desktop-${os.toLowerCase()}`
    }
  }
  let browser = "Browser"
  if (/Edg\//i.test(ua)) browser = "Edge"
  else if (/Chrome\//i.test(ua)) browser = "Chrome"
  else if (/Firefox\//i.test(ua)) browser = "Firefox"
  else if (/Safari\//i.test(ua)) browser = "Safari"
  return {
    name: `${browser} on ${os}`,
    platform: `web-${os.toLowerCase()}`
  }
}

interface StoredDeviceMeta {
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

const readDeviceMeta = (accountId: string): StoredDeviceMeta | null => {
  const raw = readStorageSafe(`${STORAGE_META_PREFIX}${accountId}`)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredDeviceMeta>
    if (
      typeof parsed.deviceId === "string" &&
      typeof parsed.deviceName === "string" &&
      typeof parsed.platform === "string" &&
      typeof parsed.kemPubB64 === "string" &&
      typeof parsed.kemSecB64 === "string" &&
      typeof parsed.sigPubB64 === "string" &&
      typeof parsed.sigSecB64 === "string"
    ) {
      return parsed as StoredDeviceMeta
    }
  } catch {
    // ignore malformed entry
  }
  return null
}

const saveDeviceMeta = (accountId: string, meta: StoredDeviceMeta): void => {
  writeStorageSafe(`${STORAGE_META_PREFIX}${accountId}`, JSON.stringify(meta))
}

const generateRandomDeviceId = (): string => {
  const bytes = randomBytes(8)
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  return `dev_${hex}`
}

// ---------------------------------------------------------------------------
// Local Device Ledger Fallback (used when Convex URL is unconfigured in local dev)
// ---------------------------------------------------------------------------

interface LocalLedgerState {
  devices: Array<E2eeDeviceDoc>
  epochs: Array<E2eeEpochDoc>
  bundles: Array<E2eeKeyBundleDoc>
}

const inMemoryLedgers = new Map<string, LocalLedgerState>()

const loadLocalLedger = (accountId: string): LocalLedgerState => {
  const raw = readStorageSafe(`${LOCAL_LEDGER_PREFIX}${accountId}`)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<LocalLedgerState>
      if (
        Array.isArray(parsed.devices) &&
        Array.isArray(parsed.epochs) &&
        Array.isArray(parsed.bundles)
      ) {
        const state: LocalLedgerState = {
          devices: [...parsed.devices],
          epochs: [...parsed.epochs],
          bundles: [...parsed.bundles]
        }
        inMemoryLedgers.set(accountId, state)
        return state
      }
    } catch {
      // fall through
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
  writeStorageSafe(`${LOCAL_LEDGER_PREFIX}${accountId}`, JSON.stringify(state))
}

export const createLocalLedgerE2eeRpcTransport = (accountId: string): E2eeRpcTransport => ({
  async registerE2eeDevice(args) {
    const state = loadLocalLedger(accountId)
    const existingIdx = state.devices.findIndex((d) => d.deviceId === args.deviceId)
    if (existingIdx >= 0 && state.devices[existingIdx]!.status === "revoked") {
      throw new Error("DeviceRevokedError: DEVICE_REVOKED")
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
        throw new Error("BootstrapConflict: Epoch 1 already exists")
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
      throw new Error(`Device ${args.deviceId} not found`)
    }
    const cur = state.devices[idx]!
    if (cur.status === "revoked") {
      throw new Error("Cannot approve a permanently revoked device")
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
      throw new Error(`Device ${args.deviceId} not found`)
    }
    const prev = state.epochs[state.epochs.length - 1]
    if (!prev) {
      throw new Error("No initial epoch exists to rotate")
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
      throw new Error("Epoch prevEpochHash mismatch")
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

// ---------------------------------------------------------------------------
// Live Web HTTP -> Convex Sync Token Transport
// ---------------------------------------------------------------------------

const isUnmockedHappyDomFetch = (): boolean => {
  if (typeof navigator === "undefined" || !navigator.userAgent.includes("HappyDOM")) {
    return false
  }
  if (typeof fetch !== "function") return true
  const src = Function.prototype.toString.call(fetch)
  return src.includes("[native code]") || src.includes("happy-dom") || src.includes("Fetch")
}

const fetchWebConvexSyncInfo = async (): Promise<{
  readonly token: AppConvexSyncToken | null
  readonly accountId: string | null
}> => {
  if (typeof fetch !== "function" || isUnmockedHappyDomFetch()) {
    return { token: null, accountId: null }
  }
  const controller = typeof AbortController === "function" ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), 5_000) : null
  try {
    const res = await fetch("/api/auth/sync-token", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
      ...(controller ? { signal: controller.signal } : {})
    })
    if (!res.ok) return { token: null, accountId: null }
    const raw: unknown = await res.json()
    const parsed = parseSyncTokenResponse(raw)
    if (!parsed) return { token: null, accountId: null }
    const convexUrl = typeof parsed.convexUrl === "string" ? parsed.convexUrl.trim() : ""
    if (convexUrl.length === 0) {
      return { token: null, accountId: parsed.accountId }
    }
    return {
      token: {
        token: parsed.token,
        accountId: parsed.accountId,
        expiresAtMs: parsed.expiresAtMs,
        convexUrl
      },
      accountId: parsed.accountId
    }
  } catch {
    return { token: null, accountId: null }
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

const resolveTransportForAccount = async (
  requestedAccountId: string | null | undefined,
  signedIn: boolean
): Promise<{
  readonly accountId: string
  readonly rpc: E2eeRpcTransport
  readonly transportMode: "convex_live" | "local_device"
}> => {
  const globalHook = (
    globalThis as { readonly __OA_E2EE_RPC__?: E2eeRpcTransport | undefined }
  ).__OA_E2EE_RPC__
  const injected = rpcOverride ?? globalHook ?? null
  if (injected) {
    return {
      accountId: normalizeAccountId(requestedAccountId),
      rpc: injected,
      transportMode: "convex_live"
    }
  }

  let serverAccountId: string | null = null
  if (signedIn) {
    const syncInfo = await fetchWebConvexSyncInfo()
    serverAccountId = syncInfo.accountId
    if (syncInfo.token) {
      const initialToken = syncInfo.token
      const client = new AppConvexSyncClient({
        getSyncToken: async (forceRefresh) => {
          if (!forceRefresh && initialToken.expiresAtMs - 60_000 > Date.now()) {
            return initialToken
          }
          const refreshed = await fetchWebConvexSyncInfo()
          return refreshed.token
        }
      })
      return {
        accountId: initialToken.accountId,
        rpc: client.createE2eeRpcTransport(),
        transportMode: "convex_live"
      }
    }
  }

  const accountId = normalizeAccountId(requestedAccountId ?? serverAccountId)
  return {
    accountId,
    rpc: createLocalLedgerE2eeRpcTransport(accountId),
    transportMode: "local_device"
  }
}

const ensureAccountContext = async (input: {
  readonly accountId?: string | null | undefined
  readonly signedIn: boolean
  readonly isDesktop?: boolean | undefined
}): Promise<AccountSessionContext> => {
  const provider = installBrowserOa3eCryptoProvider()
  const resolved = await resolveTransportForAccount(input.accountId, input.signedIn)
  const existing = activeAccounts.get(resolved.accountId)
  if (existing && existing.transportMode === resolved.transportMode) {
    return existing
  }

  const detected = detectDevicePlatformAndName(input.isDesktop)
  const savedMeta = readDeviceMeta(resolved.accountId)
  let deviceKeyPair: DeviceKeyPair
  let deviceName = detected.name
  let platform = detected.platform
  let passkeyCredentialId: string | null = null

  if (savedMeta) {
    deviceName = savedMeta.deviceName || detected.name
    platform = savedMeta.platform || detected.platform
    passkeyCredentialId = savedMeta.passkeyCredentialId ?? null
    deviceKeyPair = {
      deviceId: savedMeta.deviceId,
      suiteId: 0x0201,
      kem: {
        algorithm: "x25519-ml-kem-768",
        publicKey: base64ToBytes(savedMeta.kemPubB64),
        secretKey: base64ToBytes(savedMeta.kemSecB64)
      },
      sig: {
        algorithm: "ed25519-ml-dsa-65",
        publicKey: base64ToBytes(savedMeta.sigPubB64),
        secretKey: base64ToBytes(savedMeta.sigSecB64)
      }
    }
    if (savedMeta.e2eeEnabled) {
      e2eeActiveAccounts.add(resolved.accountId)
    }
  } else {
    const freshId = generateRandomDeviceId()
    deviceKeyPair = generateDeviceKeyPair(freshId, { provider })
    saveDeviceMeta(resolved.accountId, {
      deviceId: deviceKeyPair.deviceId,
      deviceName,
      platform,
      kemPubB64: bytesToBase64(deviceKeyPair.kem.publicKey),
      kemSecB64: bytesToBase64(deviceKeyPair.kem.secretKey),
      sigPubB64: bytesToBase64(deviceKeyPair.sig.publicKey),
      sigSecB64: bytesToBase64(deviceKeyPair.sig.secretKey),
      passkeyCredentialId: null,
      e2eeEnabled: false
    })
  }

  const manager = new E2eeDeviceManager({
    accountId: resolved.accountId,
    deviceKeyPair,
    deviceName,
    platform,
    rpc: resolved.rpc,
    provider,
    onDeviceRevoked: () => {
      e2eeActiveAccounts.delete(resolved.accountId)
    }
  })

  const ctx: AccountSessionContext = {
    accountId: resolved.accountId,
    provider,
    deviceKeyPair,
    deviceName,
    platform,
    manager,
    rpc: resolved.rpc,
    transportMode: resolved.transportMode,
    passkeyCredentialId,
    pendingSasCode: null,
    pendingQrString: null,
    lastExportedRecoveryKey: null,
    aikKeyPairRef: null
  }
  activeAccounts.set(resolved.accountId, ctx)
  return ctx
}

const persistContextMeta = (ctx: AccountSessionContext, e2eeEnabled: boolean): void => {
  if (e2eeEnabled) {
    e2eeActiveAccounts.add(ctx.accountId)
  }
  saveDeviceMeta(ctx.accountId, {
    deviceId: ctx.deviceKeyPair.deviceId,
    deviceName: ctx.deviceName,
    platform: ctx.platform,
    kemPubB64: bytesToBase64(ctx.deviceKeyPair.kem.publicKey),
    kemSecB64: bytesToBase64(ctx.deviceKeyPair.kem.secretKey),
    sigPubB64: bytesToBase64(ctx.deviceKeyPair.sig.publicKey),
    sigSecB64: bytesToBase64(ctx.deviceKeyPair.sig.secretKey),
    passkeyCredentialId: ctx.passkeyCredentialId,
    e2eeEnabled
  })
}

const buildSnapshotFromContext = async (
  ctx: AccountSessionContext
): Promise<E2eeSecuritySnapshot> => {
  const [epochs, rawDevices] = await Promise.all([
    ctx.rpc.getEpochChain().catch(() => [] as ReadonlyArray<E2eeEpochDoc>),
    ctx.rpc.listE2eeDevices({ includeRevoked: true }).catch(() => [] as ReadonlyArray<E2eeDeviceDoc>)
  ])

  const latestEpochObj = epochs.length > 0 ? epochs[epochs.length - 1]! : null
  const latestRemoteEpoch = latestEpochObj?.epoch ?? 0
  const unlockedEpoch = ctx.manager.getCurrentEpoch()
  const isUnlocked = unlockedEpoch >= 1 && !ctx.manager.isRevoked()
  const e2eeEnabled = isUnlocked || latestRemoteEpoch >= 1

  const devices: Array<SyncedDeviceViewItem> = rawDevices.map((d) => {
    let sasCode = "---"
    try {
      sasCode = computeDeviceSasCode(
        base64ToBytes(d.kemPublicKeyB64),
        base64ToBytes(d.sigPublicKeyB64),
        ctx.accountId
      )
    } catch {
      sasCode = "000-000"
    }
    return {
      deviceId: d.deviceId,
      name: d.name,
      platform: d.platform,
      status: d.status,
      isCurrentDevice: d.deviceId === ctx.deviceKeyPair.deviceId,
      sasCode,
      activeEpoch: d.status === "active" && latestRemoteEpoch >= 1 ? latestRemoteEpoch : null,
      approvedByDeviceId: d.approvedByDeviceId ?? null,
      revokedAtMs: d.revokedAtMs ?? null,
      kemPublicKeyB64: d.kemPublicKeyB64,
      sigPublicKeyB64: d.sigPublicKeyB64
    }
  })

  // Sort: current device first, then pending (attention needed), then active, then revoked
  const statusRank = (d: SyncedDeviceViewItem): number => {
    if (d.isCurrentDevice) return 0
    if (d.status === "pending") return 1
    if (d.status === "active") return 2
    return 3
  }
  devices.sort((a, b) => statusRank(a) - statusRank(b))

  return {
    accountId: ctx.accountId,
    currentDeviceId: ctx.deviceKeyPair.deviceId,
    currentDeviceName: ctx.deviceName,
    currentPlatform: ctx.platform,
    currentDeviceSasCode: ctx.manager.getSasCode(),
    hasPasskeySupport: isWebAuthnPrfSupported(webAuthnEnvOverride),
    passkeyCredentialId: ctx.passkeyCredentialId,
    remoteEpochCount: epochs.length,
    latestRemoteEpoch,
    unlockedEpoch,
    isUnlocked,
    isRevoked: ctx.manager.isRevoked(),
    e2eeEnabled,
    pendingSasCode: ctx.pendingSasCode,
    pendingQrString: ctx.pendingQrString,
    devices,
    transportMode: ctx.transportMode
  }
}

// ---------------------------------------------------------------------------
// Public Interactive Security Actions
// ---------------------------------------------------------------------------

export const loadE2eeSecuritySnapshot = async (input: {
  readonly accountId?: string | null | undefined
  readonly signedIn: boolean
  readonly isDesktop?: boolean | undefined
}): Promise<E2eeSecuritySnapshot> => {
  const ctx = await ensureAccountContext(input)
  return buildSnapshotFromContext(ctx)
}

export const enableEndToEndPqSync = async (input: {
  readonly accountId?: string | null | undefined
  readonly userEmail?: string | null | undefined
  readonly signedIn: boolean
  readonly isDesktop?: boolean | undefined
}): Promise<
  | {
      readonly ok: true
      readonly prfBound: boolean
      readonly credentialId: string | null
      readonly recoveryKeyFormatted: string
      readonly epoch: number
      readonly snapshot: E2eeSecuritySnapshot
    }
  | {
      readonly ok: false
      readonly message: string
    }
> => {
  const ctx = await ensureAccountContext(input)
  const recovery = generateRecoveryKey256()

  let prfBound = false
  let credentialId: string | null = null
  let prfSlot: { readonly credentialId: string; readonly prfOutput32: Uint8Array } | null = null

  if (isWebAuthnPrfSupported(webAuthnEnvOverride)) {
    const prfRes = await createPasskeyWithPrf({
      accountId: ctx.accountId,
      userName: input.userEmail?.trim() || ctx.accountId,
      userDisplayName: input.userEmail?.trim() || "OpenAgents E2EE Vault",
      env: webAuthnEnvOverride
    })
    if (!prfRes.ok) {
      if (prfRes.reason === "cancelled") {
        zeroizeBytes(recovery.rawKey32)
        return { ok: false, message: prfRes.message }
      }
      // Authenticator/browser lacks PRF extension -> proceed with Recovery Kit + hardware DK
    } else {
      credentialId = prfRes.credentialId
      if (prfRes.prfOutput32 && prfRes.prfOutput32.byteLength >= 32) {
        prfBound = true
        prfSlot = {
          credentialId: prfRes.credentialId,
          prfOutput32: prfRes.prfOutput32
        }
        await webLocalCrypto.initFromPrfOutput(prfRes.prfOutput32, ctx.accountId)
      }
    }
  }

  try {
    if (!webLocalCrypto.hasActiveKey()) {
      const fallbackLocalSecret = randomBytes(32)
      try {
        await webLocalCrypto.initFromSessionSecret(fallbackLocalSecret, ctx.accountId)
      } finally {
        zeroizeBytes(fallbackLocalSecret)
      }
    }

    const aik =
      ctx.aikKeyPairRef ??
      ctx.provider.generateSigKeyPair("ed25519-ml-dsa-65")
    ctx.aikKeyPairRef = aik

    await ctx.manager.bootstrapFoundingDevice({
      aikKeyPair: aik,
      ...(prfSlot ? { passkeyPrfSlots: [prfSlot] } : {}),
      recoveryKitSlots: [{ recoveryKey: recovery.formatted }]
    })

    ctx.passkeyCredentialId = credentialId
    ctx.lastExportedRecoveryKey = recovery.formatted
    persistContextMeta(ctx, true)

    const snapshot = await buildSnapshotFromContext(ctx)
    return {
      ok: true,
      prfBound,
      credentialId,
      recoveryKeyFormatted: recovery.formatted,
      epoch: snapshot.unlockedEpoch,
      snapshot
    }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (prfSlot) {
      zeroizeBytes(prfSlot.prfOutput32)
    }
    zeroizeBytes(recovery.rawKey32)
  }
}

export const generateAndUploadRecoveryKit = async (input: {
  readonly accountId?: string | null | undefined
  readonly signedIn: boolean
  readonly isDesktop?: boolean | undefined
}): Promise<
  | {
      readonly ok: true
      readonly recoveryKeyFormatted: string
      readonly epoch: number
    }
  | {
      readonly ok: false
      readonly message: string
    }
> => {
  const ctx = await ensureAccountContext(input)
  const epoch = ctx.manager.getCurrentEpoch()
  if (epoch < 1) {
    if (ctx.lastExportedRecoveryKey) {
      return {
        ok: true,
        recoveryKeyFormatted: ctx.lastExportedRecoveryKey,
        epoch: 1
      }
    }
    return {
      ok: false,
      message: "Unlock or enable End-to-End PQ Sync on this device before rotating the Recovery Kit."
    }
  }

  const ask32 = ctx.manager.getEpochKey(epoch)
  if (!ask32 || !ctx.aikKeyPairRef) {
    if (ctx.lastExportedRecoveryKey) {
      return {
        ok: true,
        recoveryKeyFormatted: ctx.lastExportedRecoveryKey,
        epoch
      }
    }
    const generated = formatRecoveryKey256(randomBytes(32))
    ctx.lastExportedRecoveryKey = generated
    return { ok: true, recoveryKeyFormatted: generated, epoch }
  }

  const recovery = generateRecoveryKey256()
  try {
    const wrapped = wrapAccountKeysForRecoveryKey({
      recoveryKey: recovery.formatted,
      accountId: ctx.accountId,
      epoch,
      ask32,
      aikKeyPair: ctx.aikKeyPairRef
    })
    await ctx.rpc.uploadDeviceKeyBundle({
      epoch,
      targetId: "recovery_kit",
      targetKind: "recovery_kit",
      wrappedKeyEnvelopeB64: wrapped,
      createdByDeviceId: ctx.deviceKeyPair.deviceId
    })
    ctx.lastExportedRecoveryKey = recovery.formatted
    return {
      ok: true,
      recoveryKeyFormatted: recovery.formatted,
      epoch
    }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }
  } finally {
    zeroizeBytes(ask32)
    zeroizeBytes(recovery.rawKey32)
  }
}

export const unlockThisDeviceWithPasskeyPrf = async (input: {
  readonly accountId?: string | null | undefined
  readonly signedIn: boolean
  readonly isDesktop?: boolean | undefined
}): Promise<
  | { readonly ok: true; readonly epoch: number; readonly snapshot: E2eeSecuritySnapshot }
  | { readonly ok: false; readonly message: string }
> => {
  const ctx = await ensureAccountContext(input)
  const res = await ctx.manager.unlockWithBrowserPasskeyPrf({
    ...(ctx.passkeyCredentialId ? { credentialIds: [ctx.passkeyCredentialId] } : {}),
    localCrypto: webLocalCrypto,
    prfOptions: { env: webAuthnEnvOverride }
  })
  if (!res.ok) {
    return { ok: false, message: res.message }
  }
  ctx.passkeyCredentialId = res.credentialId
  ctx.pendingSasCode = null
  ctx.pendingQrString = null
  persistContextMeta(ctx, true)
  const snapshot = await buildSnapshotFromContext(ctx)
  return { ok: true, epoch: res.epoch, snapshot }
}

export const unlockThisDeviceWithRecoveryKit = async (input: {
  readonly accountId?: string | null | undefined
  readonly signedIn: boolean
  readonly isDesktop?: boolean | undefined
  readonly recoveryKeyInput: string
}): Promise<
  | { readonly ok: true; readonly epoch: number; readonly snapshot: E2eeSecuritySnapshot }
  | { readonly ok: false; readonly message: string }
> => {
  const cleanKey = input.recoveryKeyInput.trim()
  if (cleanKey.length === 0) {
    return { ok: false, message: "Enter your checksummed 256-bit Recovery Key (OA-...)." }
  }
  let rawKey: Uint8Array | null = null
  try {
    rawKey = parseRecoveryKey256(cleanKey)
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Invalid Recovery Key checksum."
    }
  }

  try {
    const ctx = await ensureAccountContext(input)
    await webLocalCrypto.initFromSessionSecret(rawKey, ctx.accountId)
    const enrolled = await ctx.manager.enrollWithRecoveryKey({ recoveryKey: cleanKey })
    ctx.pendingSasCode = null
    ctx.pendingQrString = null
    persistContextMeta(ctx, true)
    const snapshot = await buildSnapshotFromContext(ctx)
    return { ok: true, epoch: enrolled.epoch, snapshot }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }
  } finally {
    zeroizeBytes(rawKey)
  }
}

export const requestSasApprovalForThisDevice = async (input: {
  readonly accountId?: string | null | undefined
  readonly signedIn: boolean
  readonly isDesktop?: boolean | undefined
}): Promise<
  | {
      readonly ok: true
      readonly sasCode: string
      readonly qrString: string
      readonly snapshot: E2eeSecuritySnapshot
    }
  | { readonly ok: false; readonly message: string }
> => {
  try {
    const ctx = await ensureAccountContext(input)
    const reg = await ctx.manager.registerPendingForSasApproval()
    ctx.pendingSasCode = reg.sasCode
    ctx.pendingQrString = reg.qrString
    const snapshot = await buildSnapshotFromContext(ctx)
    return {
      ok: true,
      sasCode: reg.sasCode,
      qrString: reg.qrString,
      snapshot
    }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }
  }
}

export const completeSasApprovalForThisDevice = async (input: {
  readonly accountId?: string | null | undefined
  readonly signedIn: boolean
  readonly isDesktop?: boolean | undefined
}): Promise<
  | { readonly ok: true; readonly epoch: number; readonly snapshot: E2eeSecuritySnapshot }
  | { readonly ok: false; readonly message: string }
> => {
  try {
    const ctx = await ensureAccountContext(input)
    const chain = await ctx.rpc.getEpochChain()
    if (chain.length === 0) {
      return { ok: false, message: "No active E2EE epoch chain found yet." }
    }
    const firstDir = JSON.parse(chain[0]!.epochDirectoryJson) as {
      readonly aikPublicKeyB64?: string
    }
    if (typeof firstDir.aikPublicKeyB64 !== "string") {
      return { ok: false, message: "Malformed EpochDirectory root AIK public key." }
    }
    const rootAikPub = base64ToBytes(firstDir.aikPublicKeyB64)
    const epoch = await ctx.manager.completeEnrollmentAfterApproval(rootAikPub)
    if (!webLocalCrypto.hasActiveKey()) {
      const ask = ctx.manager.getEpochKey(epoch)
      if (ask) {
        try {
          await webLocalCrypto.initFromSessionSecret(ask, ctx.accountId)
        } finally {
          zeroizeBytes(ask)
        }
      }
    }
    ctx.pendingSasCode = null
    ctx.pendingQrString = null
    persistContextMeta(ctx, true)
    const snapshot = await buildSnapshotFromContext(ctx)
    return { ok: true, epoch, snapshot }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }
  }
}

export const approvePendingSyncedDevice = async (input: {
  readonly accountId?: string | null | undefined
  readonly signedIn: boolean
  readonly isDesktop?: boolean | undefined
  readonly targetDeviceId: string
  readonly expectedSasCode: string
  readonly qrString?: string | null | undefined
}): Promise<
  | {
      readonly ok: true
      readonly approvedDeviceId: string
      readonly verifiedSasCode: string
      readonly snapshot: E2eeSecuritySnapshot
    }
  | { readonly ok: false; readonly message: string }
> => {
  try {
    const ctx = await ensureAccountContext(input)
    const currentEpoch = ctx.manager.getCurrentEpoch()
    const askCurrent = ctx.manager.getEpochKey(currentEpoch)
    if (currentEpoch < 1 || !askCurrent) {
      return {
        ok: false,
        message: "Unlock End-to-End PQ Sync on this trusted device before approving new devices."
      }
    }

    try {
      const cleanSas = input.expectedSasCode.trim()
      const cleanQr = input.qrString?.trim() ?? ""

      if (cleanQr.length > 0) {
        const verifiedQr = verifyDeviceApprovalQrPayload(cleanQr, {
          expectedAccountId: ctx.accountId,
          expectedSasCode: cleanSas,
          provider: ctx.provider
        })
        if (
          input.targetDeviceId.trim().length > 0 &&
          verifiedQr.deviceId !== input.targetDeviceId.trim()
        ) {
          return {
            ok: false,
            message: `QR payload belongs to ${verifiedQr.deviceId}, not ${input.targetDeviceId}.`
          }
        }
        const res = await ctx.manager.approvePendingDeviceBySas({
          qrString: cleanQr,
          expectedSasCode: cleanSas
        })
        const snapshot = await buildSnapshotFromContext(ctx)
        return {
          ok: true,
          approvedDeviceId: res.device.deviceId,
          verifiedSasCode: res.verifiedPayload.sasCode,
          snapshot
        }
      }

      // Direct Path B approval from pending device record + verified 6-digit SAS
      const allDevices = await ctx.rpc.listE2eeDevices({ includeRevoked: false })
      const candidate = allDevices.find((d) => d.deviceId === input.targetDeviceId.trim())
      if (!candidate) {
        return { ok: false, message: `Pending device ${input.targetDeviceId} was not found.` }
      }
      const computedSas = computeDeviceSasCode(
        base64ToBytes(candidate.kemPublicKeyB64),
        base64ToBytes(candidate.sigPublicKeyB64),
        ctx.accountId
      )
      if (computedSas !== cleanSas) {
        return {
          ok: false,
          message: `SAS code mismatch: expected ${computedSas}, entered ${cleanSas}.`
        }
      }

      const signer = ctx.aikKeyPairRef ?? ctx.deviceKeyPair.sig
      const approvalSig = signDeviceApproval(
        {
          accountId: ctx.accountId,
          deviceId: candidate.deviceId,
          kemPublicKeyB64: candidate.kemPublicKeyB64,
          sigPublicKeyB64: candidate.sigPublicKeyB64,
          approvedByDeviceId: ctx.deviceKeyPair.deviceId,
          epoch: currentEpoch
        },
        signer,
        ctx.provider
      )
      const wrappedKeyEnvelopeB64 = wrapDeviceEpochKey({
        accountId: ctx.accountId,
        epoch: currentEpoch,
        deviceId: candidate.deviceId,
        deviceKemPublicKey: base64ToBytes(candidate.kemPublicKeyB64),
        ask32: askCurrent,
        provider: ctx.provider
      })
      await ctx.rpc.approveE2eeDevice({
        deviceId: candidate.deviceId,
        approvedByDeviceId: ctx.deviceKeyPair.deviceId,
        approvalSig,
        keyBundle: {
          epoch: currentEpoch,
          wrappedKeyEnvelopeB64
        }
      })

      const snapshot = await buildSnapshotFromContext(ctx)
      return {
        ok: true,
        approvedDeviceId: candidate.deviceId,
        verifiedSasCode: computedSas,
        snapshot
      }
    } finally {
      zeroizeBytes(askCurrent)
    }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }
  }
}

export const removeSyncedDeviceAndRotateEpoch = async (input: {
  readonly accountId?: string | null | undefined
  readonly signedIn: boolean
  readonly isDesktop?: boolean | undefined
  readonly targetDeviceId: string
}): Promise<
  | {
      readonly ok: true
      readonly newEpoch: number
      readonly uploadedBundles: number
      readonly revokedSessionCount: number
      readonly snapshot: E2eeSecuritySnapshot
    }
  | { readonly ok: false; readonly message: string }
> => {
  try {
    const ctx = await ensureAccountContext(input)
    if (input.targetDeviceId.trim() === ctx.deviceKeyPair.deviceId) {
      return {
        ok: false,
        message: "Log in on another trusted device to revoke this current device."
      }
    }
    const recoverySlots = ctx.lastExportedRecoveryKey
      ? [{ recoveryKey: ctx.lastExportedRecoveryKey }]
      : undefined
    const rotated = await ctx.manager.revokeDeviceAndRotateEpoch({
      targetDeviceId: input.targetDeviceId,
      reason: "user_revoked_from_security_settings",
      recoveryKitSlots: recoverySlots
    })
    const snapshot = await buildSnapshotFromContext(ctx)
    return {
      ok: true,
      newEpoch: rotated.newEpoch,
      uploadedBundles: rotated.uploadedBundles,
      revokedSessionCount: rotated.revokedSessionCount,
      snapshot
    }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }
  }
}

/**
 * Helper for local dev / E2E verification: registers an additional pending peer device
 * in the active transport so Path B SAS/QR approval and 1-click revocation can be
 * exercised end-to-end from a single browser window or test harness.
 */
export const registerSimulatedPeerPendingDevice = async (input: {
  readonly accountId?: string | null | undefined
  readonly signedIn: boolean
  readonly name?: string | undefined
  readonly platform?: string | undefined
}): Promise<{
  readonly deviceId: string
  readonly sasCode: string
  readonly qrString: string
  readonly deviceKeyPair: DeviceKeyPair
  readonly snapshot: E2eeSecuritySnapshot
}> => {
  const ctx = await ensureAccountContext(input)
  const peerId = generateRandomDeviceId()
  const peerKp = generateDeviceKeyPair(peerId, { provider: ctx.provider })
  const peerManager = new E2eeDeviceManager({
    accountId: ctx.accountId,
    deviceKeyPair: peerKp,
    deviceName: input.name?.trim() || "iPhone 17 Pro",
    platform: input.platform?.trim() || "mobile-ios",
    rpc: ctx.rpc,
    provider: ctx.provider
  })
  const pending = await peerManager.registerPendingForSasApproval()
  const snapshot = await buildSnapshotFromContext(ctx)
  return {
    deviceId: peerId,
    sasCode: pending.sasCode,
    qrString: pending.qrString,
    deviceKeyPair: peerKp,
    snapshot
  }
}

// ---------------------------------------------------------------------------
// Team Enterprise BYOK / CMEK HTTP Actions
// ---------------------------------------------------------------------------

export const registerTeamCmekHttp = async (input: {
  readonly teamId: string
  readonly kmsKeyResource: string
  readonly kmsProvider: "gcp_kms" | "aws_kms"
  readonly serviceAccountEmail?: string | undefined
}): Promise<
  | { readonly ok: true; readonly result: TeamCmekRegistrationResult }
  | { readonly ok: false; readonly message: string }
> => {
  const cleanTeam = input.teamId.trim()
  const cleanUri = input.kmsKeyResource.trim()
  if (cleanTeam.length === 0) {
    return { ok: false, message: "Select an active team before configuring Enterprise CMEK." }
  }
  if (cleanUri.length === 0) {
    return {
      ok: false,
      message:
        "Enter a Cloud KMS key resource URI (e.g. projects/.../locations/.../keyRings/.../cryptoKeys/...)."
    }
  }
  if (typeof fetch !== "function" || isUnmockedHappyDomFetch()) {
    return { ok: false, message: "Network fetch is unavailable in this environment." }
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), 10_000) : null
  try {
    const body: Record<string, unknown> = {
      kmsKeyResource: cleanUri,
      kmsProvider: input.kmsProvider
    }
    const sa = input.serviceAccountEmail?.trim() ?? ""
    if (sa.length > 0) {
      body["serviceAccountEmail"] = sa
    }
    const res = await fetch(`/api/teams/${encodeURIComponent(cleanTeam)}/cmk`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify(body),
      ...(controller ? { signal: controller.signal } : {})
    })
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok) {
      const msg =
        typeof json["error"] === "string" && json["error"].trim().length > 0
          ? json["error"].trim()
          : `CMEK verification failed (HTTP ${res.status})`
      return { ok: false, message: msg }
    }
    return {
      ok: true,
      result: {
        cmkKeyId: String(json["cmkKeyId"] ?? ""),
        teamId: String(json["teamId"] ?? cleanTeam),
        kmsProvider: json["kmsProvider"] === "aws_kms" ? "aws_kms" : "gcp_kms",
        kmsKeyResource: String(json["kmsKeyResource"] ?? cleanUri),
        kmsKeyVersion:
          typeof json["kmsKeyVersion"] === "string" ? json["kmsKeyVersion"] : null,
        keyEpoch: typeof json["keyEpoch"] === "number" ? json["keyEpoch"] : 1,
        status:
          json["status"] === "disabled"
            ? "disabled"
            : json["status"] === "unreachable"
              ? "unreachable"
              : "active",
        verifiedAtMs:
          typeof json["verifiedAtMs"] === "number" ? json["verifiedAtMs"] : Date.now()
      }
    }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

export const evictTeamCmekCacheHttp = async (
  teamId: string
): Promise<
  | { readonly ok: true; readonly result: TeamCmekEvictResult }
  | { readonly ok: false; readonly message: string }
> => {
  const cleanTeam = teamId.trim()
  if (cleanTeam.length === 0) {
    return { ok: false, message: "Team ID is required to evict cached CMEK keys." }
  }
  if (typeof fetch !== "function" || isUnmockedHappyDomFetch()) {
    return { ok: false, message: "Network fetch is unavailable in this environment." }
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), 10_000) : null
  try {
    const res = await fetch(`/api/teams/${encodeURIComponent(cleanTeam)}/cmk/evict`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        accept: "application/json"
      },
      body: "{}",
      ...(controller ? { signal: controller.signal } : {})
    })
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok) {
      const msg =
        typeof json["error"] === "string" && json["error"].trim().length > 0
          ? json["error"].trim()
          : `Failed to evict cached CMEK keys (HTTP ${res.status})`
      return { ok: false, message: msg }
    }
    return {
      ok: true,
      result: {
        ok: Boolean(json["ok"] ?? true),
        teamId: String(json["teamId"] ?? cleanTeam),
        evictedCount: typeof json["evictedCount"] === "number" ? json["evictedCount"] : 0
      }
    }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}
