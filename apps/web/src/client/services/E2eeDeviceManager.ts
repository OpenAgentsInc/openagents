import { Context, Effect, Layer } from "effect"
import {
  computeDeviceSasCode,
  createInitialAccountEpoch,
  deriveConversationDek,
  encodeDeviceApprovalQrPayload,
  generateAccountIdentityKeyPair,
  openEpochHistoryBox,
  rotateAccountEpoch,
  signDeviceApproval,
  toEpochDirectoryDeviceEntry,
  unwrapAccountKeysFromPasskeyPrf,
  unwrapAccountKeysFromRecoveryKey,
  unwrapDeviceEpochKey,
  verifyDeviceApprovalQrPayload,
  verifyEpochDirectoryChain,
  wrapDeviceEpochKey,
  type AccountIdentityKeyPair,
  type DeviceApprovalQrPayload,
  type DeviceKeyPair,
  type EpochChainRecordInput,
  type EpochDirectoryDeviceEntry,
  type EpochDirectoryPayload,
  type PasskeyPrfSlotConfig,
  type RecoveryKitSlotConfig,
  type WrappedKeyBundleRecord
} from "@openagentsinc/shared/e2ee-key-hierarchy.ts"
import {
  base64ToBytes,
  bytesToBase64,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  openOa3e,
  sealOa3e,
  zeroizeBytes,
  type Oa3eCryptoProvider,
  type Oa3eSuiteId
} from "@openagentsinc/shared/e2ee-v3.ts"
import {
  EncryptedOfflineOutboxCore,
  InMemoryEncryptedOutboxStorage,
  type EncryptedOutboxEntry,
  type EncryptedOutboxFlushResult,
  type EncryptedOutboxStorage,
  type OutboxDeliveryOutcome,
  type ReSealEntryFn
} from "@openagentsinc/shared/offline-outbox-core.ts"
import { sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import {
  E2eeDeviceError,
  E2eeEpochError,
  E2eeKeyError,
  toE2eeServiceError,
  type E2eeServiceError
} from "./syncErrors.ts"
import type { WebLocalCryptoController } from "./WebLocalCrypto.ts"
import {
  unlockLocalAndE2eeWithPasskeyPrf,
  type EvaluatePasskeyPrfOptions,
  type UnlockLocalAndE2eeWithPasskeyPrfResult
} from "./WebPasskeyPrf.ts"

const UTF8_DECODER = new TextDecoder()

export interface E2eeDeviceDoc {
  readonly accountId: string
  readonly deviceId: string
  readonly name: string
  readonly platform: string
  readonly kemPublicKeyB64: string
  readonly sigPublicKeyB64: string
  readonly status: "pending" | "active" | "revoked"
  readonly approvedByDeviceId?: string | undefined
  readonly approvalSig?: string | undefined
  readonly lastCommittedDeviceOpSeq?: number | undefined
  readonly revokedAtMs?: number | undefined
}

export interface E2eeEpochDoc extends EpochChainRecordInput {
  readonly createdByDeviceId?: string | undefined
  readonly createdMs?: number | undefined
}

export interface E2eeKeyBundleDoc {
  readonly accountId: string
  readonly epoch: number
  readonly targetId: string
  readonly targetKind: "device" | "passkey_prf" | "recovery_kit"
  readonly wrappedKeyEnvelopeB64: string
}

export interface E2eeApplySyncInput {
  readonly operation: string
  readonly conversation: string
  readonly turn?: string | undefined
  readonly compute: "local" | "cloud" | "sandbox"
  readonly encryptionTier: "e2ee_pq"
  readonly keyEpoch: number
  readonly ciphertextEnvelope: string
  readonly deviceId: string
  readonly deviceOpSeq: number
  readonly events?: ReadonlyArray<{
    readonly kind: "user_message" | "text_delta" | "completed" | "failed" | "approval"
    readonly text?: string | undefined
    readonly encryptionTier: "e2ee_pq"
    readonly keyEpoch: number
    readonly ciphertextEnvelope: string
    readonly deviceId?: string | undefined
    readonly deviceOpSeq?: number | undefined
    readonly approvalStatus?: "requested" | "approved" | "denied" | undefined
    readonly ticket?: number | undefined
    readonly createdMs?: number | undefined
  }> | undefined
}

export interface E2eeRpcTransport {
  registerE2eeDevice(args: {
    readonly deviceId: string
    readonly name: string
    readonly platform: string
    readonly kemPublicKeyB64: string
    readonly sigPublicKeyB64: string
    readonly bootstrapInitialEpoch?: {
      readonly epochDirectoryJson: string
      readonly directorySig: string
      readonly bundles?: ReadonlyArray<WrappedKeyBundleRecord> | undefined
    } | undefined
  }): Promise<E2eeDeviceDoc>

  approveE2eeDevice(args: {
    readonly deviceId: string
    readonly approvedByDeviceId: string
    readonly approvalSig: string
    readonly keyBundle?: {
      readonly epoch: number
      readonly wrappedKeyEnvelopeB64: string
    } | undefined
  }): Promise<E2eeDeviceDoc>

  revokeE2eeDevice(args: {
    readonly deviceId: string
    readonly revokedByDeviceId: string
    readonly prevEpochHash: string
    readonly epochDirectoryJson: string
    readonly directorySig: string
    readonly epochHistoryBoxEnc?: string | undefined
    readonly replacementBundles: ReadonlyArray<WrappedKeyBundleRecord>
    readonly revokedSids?: ReadonlyArray<string> | undefined
    readonly reason?: string | undefined
  }): Promise<{
    readonly device: E2eeDeviceDoc
    readonly epoch: E2eeEpochDoc
    readonly uploadedBundles: number
    readonly revokedSessionCount: number
  }>

  listE2eeDevices(args?: {
    readonly includeRevoked?: boolean | undefined
  }): Promise<ReadonlyArray<E2eeDeviceDoc>>

  getEpochChain(args?: {
    readonly afterEpoch?: number | undefined
  }): Promise<ReadonlyArray<E2eeEpochDoc>>

  getDeviceKeyBundle(args: {
    readonly epoch?: number | undefined
    readonly targetId: string
  }): Promise<E2eeKeyBundleDoc | null>

  uploadDeviceKeyBundle(args: {
    readonly epoch: number
    readonly targetId: string
    readonly targetKind?: "device" | "passkey_prf" | "recovery_kit" | undefined
    readonly wrappedKeyEnvelopeB64: string
    readonly createdByDeviceId?: string | undefined
  }): Promise<E2eeKeyBundleDoc>

  applyEncryptedSync(args: E2eeApplySyncInput): Promise<OutboxDeliveryOutcome>
}

export interface E2eeDeviceManagerOptions {
  readonly accountId: string
  readonly deviceKeyPair: DeviceKeyPair
  readonly deviceName: string
  readonly platform: string
  readonly rpc: E2eeRpcTransport
  readonly provider: Oa3eCryptoProvider
  readonly suiteId?: Oa3eSuiteId | undefined
  readonly storage?: EncryptedOutboxStorage | undefined
  readonly rootAikPublicKey?: Uint8Array | undefined
  readonly now?: (() => number) | undefined
  readonly onDeviceRevoked?: ((reason: string) => void) | undefined
}

export class E2eeDeviceManager {
  readonly accountId: string
  readonly deviceKeyPair: DeviceKeyPair
  readonly deviceName: string
  readonly platform: string
  readonly outbox: EncryptedOfflineOutboxCore

  private readonly rpc: E2eeRpcTransport
  private readonly provider: Oa3eCryptoProvider
  private readonly suiteId: Oa3eSuiteId
  private readonly now: () => number
  private readonly onDeviceRevokedCb: ((reason: string) => void) | undefined

  private aikKeyPair: AccountIdentityKeyPair | null = null
  private rootAikPublicKey: Uint8Array | null
  private readonly epochKeys = new Map<number, Uint8Array>()
  private currentEpoch = 0
  private latestEpochHash = ""
  private latestEpochRecord: E2eeEpochDoc | null = null
  private latestDirectory: EpochDirectoryPayload | null = null
  private revoked = false

  constructor(options: E2eeDeviceManagerOptions) {
    this.accountId = options.accountId.trim()
    this.deviceKeyPair = options.deviceKeyPair
    this.deviceName = options.deviceName.trim()
    this.platform = options.platform.trim()
    this.rpc = options.rpc
    this.provider = options.provider
    this.suiteId = options.suiteId ?? options.deviceKeyPair.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20
    this.rootAikPublicKey = options.rootAikPublicKey ? new Uint8Array(options.rootAikPublicKey) : null
    this.now = options.now ?? (() => Date.now())
    this.onDeviceRevokedCb = options.onDeviceRevoked
    this.outbox = new EncryptedOfflineOutboxCore({
      deviceId: options.deviceKeyPair.deviceId,
      storage: options.storage ?? new InMemoryEncryptedOutboxStorage(),
      now: this.now
    })
  }

  get deviceId(): string {
    return this.deviceKeyPair.deviceId
  }

  getCurrentEpoch(): number {
    return this.currentEpoch
  }

  isRevoked(): boolean {
    return this.revoked
  }

  getRootAikPublicKey(): Uint8Array | null {
    return this.rootAikPublicKey ? new Uint8Array(this.rootAikPublicKey) : null
  }

  getEpochKey(epoch: number): Uint8Array | null {
    const key = this.epochKeys.get(epoch)
    return key ? new Uint8Array(key) : null
  }

  getLatestDirectory(): EpochDirectoryPayload | null {
    return this.latestDirectory
  }

  getSasCode(): string {
    return computeDeviceSasCode(
      this.deviceKeyPair.kem.publicKey,
      this.deviceKeyPair.sig.publicKey,
      this.accountId
    )
  }

  /**
   * Founding device bootstrap: generates AIK + Epoch 1 ASK + signed EpochDirectory(1)
   * + hybrid KEM bundle + optional Passkey PRF & Recovery Kit slots.
   */
  async bootstrapFoundingDevice(options?: {
    readonly aikKeyPair?: AccountIdentityKeyPair | undefined
    readonly passkeyPrfSlots?: ReadonlyArray<PasskeyPrfSlotConfig> | undefined
    readonly recoveryKitSlots?: ReadonlyArray<RecoveryKitSlotConfig> | undefined
  }): Promise<{
    readonly device: E2eeDeviceDoc
    readonly aikPublicKey: Uint8Array
    readonly epoch: number
  }> {
    const aik =
      options?.aikKeyPair ??
      generateAccountIdentityKeyPair({ suiteId: this.suiteId, provider: this.provider })

    const init = createInitialAccountEpoch({
      accountId: this.accountId,
      aikKeyPair: aik,
      foundingDevices: [toEpochDirectoryDeviceEntry(this.deviceKeyPair)],
      suiteId: this.suiteId,
      passkeyPrfSlots: options?.passkeyPrfSlots,
      recoveryKitSlots: options?.recoveryKitSlots,
      provider: this.provider
    })

    const device = await this.rpc.registerE2eeDevice({
      deviceId: this.deviceId,
      name: this.deviceName,
      platform: this.platform,
      kemPublicKeyB64: bytesToBase64(this.deviceKeyPair.kem.publicKey),
      sigPublicKeyB64: bytesToBase64(this.deviceKeyPair.sig.publicKey),
      bootstrapInitialEpoch: {
        epochDirectoryJson: init.epochRecord.epochDirectoryJson,
        directorySig: init.epochRecord.directorySig,
        bundles: init.bundles
      }
    })

    this.aikKeyPair = aik
    this.rootAikPublicKey = new Uint8Array(aik.publicKey)
    this.epochKeys.set(1, new Uint8Array(init.ask32))
    this.currentEpoch = 1
    this.latestEpochHash = init.epochRecord.epochHash
    this.latestEpochRecord = init.epochRecord
    this.latestDirectory = init.directory

    return {
      device,
      aikPublicKey: new Uint8Array(aik.publicKey),
      epoch: 1
    }
  }

  /**
   * Path A — Zero-peer Passkey PRF enrollment (works even when all other devices are offline).
   */
  async enrollWithPasskeyPrf(input: {
    readonly credentialId: string
    readonly prfOutput32: Uint8Array
    readonly expectedRootAikPublicKey?: Uint8Array | undefined
  }): Promise<{ readonly device: E2eeDeviceDoc; readonly epoch: number }> {
    const chain = await this.rpc.getEpochChain()
    if (chain.length === 0) {
      throw new E2eeEpochError({
        currentEpoch: this.currentEpoch,
        reason: "NO_EPOCHS",
        message: "Cannot enroll via Passkey PRF: no accountKeyEpochs exist yet"
      })
    }
    const latestRec = chain[chain.length - 1]!
    const prfBundle = await this.rpc.getDeviceKeyBundle({
      epoch: latestRec.epoch,
      targetId: `prf:${input.credentialId.trim()}`
    })
    if (!prfBundle) {
      throw new E2eeKeyError({
        operation: "enrollWithPasskeyPrf",
        reason: "BUNDLE_NOT_FOUND",
        message: `Passkey PRF bundle prf:${input.credentialId} not found at epoch ${latestRec.epoch}`
      })
    }

    const unwrapped = unwrapAccountKeysFromPasskeyPrf({
      envelopeB64: prfBundle.wrappedKeyEnvelopeB64,
      prfOutput32: input.prfOutput32,
      accountId: this.accountId,
      expectedEpoch: latestRec.epoch
    })
    const pinnedAikPub = input.expectedRootAikPublicKey ?? unwrapped.aikKeyPair.publicKey
    const verified = verifyEpochDirectoryChain(chain, pinnedAikPub, {
      expectedAccountId: this.accountId,
      provider: this.provider
    })

    this.aikKeyPair = unwrapped.aikKeyPair
    this.rootAikPublicKey = new Uint8Array(pinnedAikPub)
    this.epochKeys.set(verified.latestEpoch, new Uint8Array(unwrapped.ask32))
    this.loadHistoryBoxIfPresent(latestRec.epochHistoryBoxEnc, unwrapped.ask32, verified.latestEpoch)
    this.currentEpoch = verified.latestEpoch
    this.latestEpochHash = verified.latestEpochHash
    this.latestEpochRecord = latestRec
    this.latestDirectory = verified.latestDirectory

    await this.rpc.registerE2eeDevice({
      deviceId: this.deviceId,
      name: this.deviceName,
      platform: this.platform,
      kemPublicKeyB64: bytesToBase64(this.deviceKeyPair.kem.publicKey),
      sigPublicKeyB64: bytesToBase64(this.deviceKeyPair.sig.publicKey)
    })

    const approverDeviceId = verified.latestDirectory.devices[0]?.deviceId
    if (!approverDeviceId) {
      throw new E2eeDeviceError({
        deviceId: this.deviceId,
        code: "NO_ACTIVE_APPROVER",
        reason: "NO_ACTIVE_APPROVER",
        message: "Verified EpochDirectory contains no active approver device"
      })
    }

    const kemPublicKeyB64 = bytesToBase64(this.deviceKeyPair.kem.publicKey)
    const sigPublicKeyB64 = bytesToBase64(this.deviceKeyPair.sig.publicKey)
    const approvalSig = signDeviceApproval(
      {
        accountId: this.accountId,
        deviceId: this.deviceId,
        kemPublicKeyB64,
        sigPublicKeyB64,
        approvedByDeviceId: approverDeviceId,
        epoch: verified.latestEpoch
      },
      unwrapped.aikKeyPair,
      this.provider
    )
    const wrappedForSelf = wrapDeviceEpochKey({
      accountId: this.accountId,
      epoch: verified.latestEpoch,
      deviceId: this.deviceId,
      deviceKemPublicKey: this.deviceKeyPair.kem.publicKey,
      ask32: unwrapped.ask32,
      suiteId: this.suiteId,
      provider: this.provider
    })

    const device = await this.rpc.approveE2eeDevice({
      deviceId: this.deviceId,
      approvedByDeviceId: approverDeviceId,
      approvalSig,
      keyBundle: {
        epoch: verified.latestEpoch,
        wrappedKeyEnvelopeB64: wrappedForSelf
      }
    })
    return { device, epoch: verified.latestEpoch }
  }

  /**
   * Path A (Browser convenience): evaluates WebAuthn Passkey PRF once in a single
   * biometric tap, derives the non-extractable `WebLocalCrypto` IndexedDB `CryptoKey`,
   * and unwraps/enrolls this device's E2EE `ASK_current + AIK_sk`.
   */
  async unlockWithBrowserPasskeyPrf(options?: {
    readonly credentialIds?: ReadonlyArray<string | Uint8Array> | undefined
    readonly expectedRootAikPublicKey?: Uint8Array | undefined
    readonly localCrypto?: WebLocalCryptoController | undefined
    readonly prfOptions?: EvaluatePasskeyPrfOptions | undefined
  }): Promise<UnlockLocalAndE2eeWithPasskeyPrfResult<E2eeDeviceDoc>> {
    return unlockLocalAndE2eeWithPasskeyPrf({
      accountId: this.accountId,
      e2eeManager: this,
      localCrypto: options?.localCrypto,
      credentialIds: options?.credentialIds,
      expectedRootAikPublicKey: options?.expectedRootAikPublicKey,
      options: options?.prfOptions
    })
  }

  /**
   * Path C — Zero-peer 256-bit Recovery Kit enrollment.
   */
  async enrollWithRecoveryKey(input: {
    readonly recoveryKey: Uint8Array | string
    readonly targetId?: string | undefined
  }): Promise<{ readonly device: E2eeDeviceDoc; readonly epoch: number }> {
    const chain = await this.rpc.getEpochChain()
    if (chain.length === 0) {
      throw new E2eeEpochError({
        currentEpoch: this.currentEpoch,
        reason: "NO_EPOCHS",
        message: "Cannot enroll via Recovery Kit: no accountKeyEpochs exist yet"
      })
    }
    const latestRec = chain[chain.length - 1]!
    const rkBundle = await this.rpc.getDeviceKeyBundle({
      epoch: latestRec.epoch,
      targetId: (input.targetId ?? "recovery_kit").trim()
    })
    if (!rkBundle) {
      throw new E2eeKeyError({
        operation: "enrollWithRecoveryKey",
        reason: "BUNDLE_NOT_FOUND",
        message: `Recovery Kit bundle not found at epoch ${latestRec.epoch}`
      })
    }
    const unwrapped = unwrapAccountKeysFromRecoveryKey({
      envelopeB64: rkBundle.wrappedKeyEnvelopeB64,
      recoveryKey: input.recoveryKey,
      accountId: this.accountId,
      expectedEpoch: latestRec.epoch
    })
    const verified = verifyEpochDirectoryChain(chain, unwrapped.aikKeyPair.publicKey, {
      expectedAccountId: this.accountId,
      provider: this.provider
    })

    this.aikKeyPair = unwrapped.aikKeyPair
    this.rootAikPublicKey = new Uint8Array(unwrapped.aikKeyPair.publicKey)
    this.epochKeys.set(verified.latestEpoch, new Uint8Array(unwrapped.ask32))
    this.loadHistoryBoxIfPresent(latestRec.epochHistoryBoxEnc, unwrapped.ask32, verified.latestEpoch)
    this.currentEpoch = verified.latestEpoch
    this.latestEpochHash = verified.latestEpochHash
    this.latestEpochRecord = latestRec
    this.latestDirectory = verified.latestDirectory

    await this.rpc.registerE2eeDevice({
      deviceId: this.deviceId,
      name: this.deviceName,
      platform: this.platform,
      kemPublicKeyB64: bytesToBase64(this.deviceKeyPair.kem.publicKey),
      sigPublicKeyB64: bytesToBase64(this.deviceKeyPair.sig.publicKey)
    })

    const approverDeviceId = verified.latestDirectory.devices[0]?.deviceId
    if (!approverDeviceId) {
      throw new E2eeDeviceError({
        deviceId: this.deviceId,
        code: "NO_ACTIVE_APPROVER",
        reason: "NO_ACTIVE_APPROVER",
        message: "Verified EpochDirectory contains no active approver device"
      })
    }
    const approvalSig = signDeviceApproval(
      {
        accountId: this.accountId,
        deviceId: this.deviceId,
        kemPublicKeyB64: bytesToBase64(this.deviceKeyPair.kem.publicKey),
        sigPublicKeyB64: bytesToBase64(this.deviceKeyPair.sig.publicKey),
        approvedByDeviceId: approverDeviceId,
        epoch: verified.latestEpoch
      },
      unwrapped.aikKeyPair,
      this.provider
    )
    const wrappedForSelf = wrapDeviceEpochKey({
      accountId: this.accountId,
      epoch: verified.latestEpoch,
      deviceId: this.deviceId,
      deviceKemPublicKey: this.deviceKeyPair.kem.publicKey,
      ask32: unwrapped.ask32,
      suiteId: this.suiteId,
      provider: this.provider
    })
    const device = await this.rpc.approveE2eeDevice({
      deviceId: this.deviceId,
      approvedByDeviceId: approverDeviceId,
      approvalSig,
      keyBundle: {
        epoch: verified.latestEpoch,
        wrappedKeyEnvelopeB64: wrappedForSelf
      }
    })
    return { device, epoch: verified.latestEpoch }
  }

  /**
   * Path B (New device side): registers as pending and returns its 6-digit SAS code + signed QR payload.
   */
  async registerPendingForSasApproval(): Promise<{
    readonly device: E2eeDeviceDoc
    readonly sasCode: string
    readonly qrString: string
    readonly qrPayload: DeviceApprovalQrPayload
  }> {
    const device = await this.rpc.registerE2eeDevice({
      deviceId: this.deviceId,
      name: this.deviceName,
      platform: this.platform,
      kemPublicKeyB64: bytesToBase64(this.deviceKeyPair.kem.publicKey),
      sigPublicKeyB64: bytesToBase64(this.deviceKeyPair.sig.publicKey)
    })
    const { qrString, payload } = encodeDeviceApprovalQrPayload({
      accountId: this.accountId,
      deviceKeyPair: this.deviceKeyPair,
      name: this.deviceName,
      platform: this.platform,
      nowMs: this.now(),
      provider: this.provider
    })
    return {
      device,
      sasCode: payload.sasCode,
      qrString,
      qrPayload: payload
    }
  }

  /**
   * Path B (Existing trusted device side): verifies the pending device's signed QR + 6-digit SAS,
   * signs its approval, wraps `ASK_current` via `X25519 + ML-KEM-768`, and activates it.
   */
  async approvePendingDeviceBySas(input: {
    readonly qrString: string
    readonly expectedSasCode: string
  }): Promise<{ readonly device: E2eeDeviceDoc; readonly verifiedPayload: DeviceApprovalQrPayload }> {
    const askCurrent = this.epochKeys.get(this.currentEpoch)
    if (!askCurrent || this.currentEpoch < 1) {
      throw new E2eeKeyError({
        operation: "approvePendingDeviceBySas",
        reason: "NO_ACTIVE_EPOCH_KEY",
        message: "Approving device has no active epoch key"
      })
    }
    const verifiedPayload = verifyDeviceApprovalQrPayload(input.qrString, {
      expectedAccountId: this.accountId,
      expectedSasCode: input.expectedSasCode,
      nowMs: this.now(),
      provider: this.provider
    })
    const signer = this.aikKeyPair ?? this.deviceKeyPair.sig
    const approvalSig = signDeviceApproval(
      {
        accountId: this.accountId,
        deviceId: verifiedPayload.deviceId,
        kemPublicKeyB64: verifiedPayload.kemPublicKeyB64,
        sigPublicKeyB64: verifiedPayload.sigPublicKeyB64,
        approvedByDeviceId: this.deviceId,
        epoch: this.currentEpoch
      },
      signer,
      this.provider
    )
    const wrappedKeyEnvelopeB64 = wrapDeviceEpochKey({
      accountId: this.accountId,
      epoch: this.currentEpoch,
      deviceId: verifiedPayload.deviceId,
      deviceKemPublicKey: base64ToBytes(verifiedPayload.kemPublicKeyB64),
      ask32: askCurrent,
      suiteId: verifiedPayload.suiteId,
      provider: this.provider
    })
    const device = await this.rpc.approveE2eeDevice({
      deviceId: verifiedPayload.deviceId,
      approvedByDeviceId: this.deviceId,
      approvalSig,
      keyBundle: {
        epoch: this.currentEpoch,
        wrappedKeyEnvelopeB64
      }
    })
    return { device, verifiedPayload }
  }

  /**
   * Path B (New device side after SAS approval): verifies the signed `EpochDirectory` chain
   * against the pinned `rootAikPublicKey`, fetches & decapsulates its `X25519 + ML-KEM-768`
   * key bundle, and opens `EpochHistoryBox` if present.
   */
  async completeEnrollmentAfterApproval(rootAikPublicKey: Uint8Array): Promise<number> {
    this.rootAikPublicKey = new Uint8Array(rootAikPublicKey)
    const chain = await this.rpc.getEpochChain()
    const verified = verifyEpochDirectoryChain(chain, this.rootAikPublicKey, {
      expectedAccountId: this.accountId,
      provider: this.provider
    })
    const latestRec = chain[chain.length - 1]!
    const bundle = await this.rpc.getDeviceKeyBundle({
      epoch: verified.latestEpoch,
      targetId: `dev:${this.deviceId}`
    })
    if (!bundle) {
      throw new E2eeKeyError({
        operation: "completeEnrollmentAfterApproval",
        reason: "BUNDLE_NOT_FOUND",
        message: `No deviceKeyBundle found for dev:${this.deviceId} at epoch ${verified.latestEpoch}`
      })
    }
    const ask = unwrapDeviceEpochKey(
      bundle.wrappedKeyEnvelopeB64,
      this.deviceKeyPair.kem,
      verified.latestEpoch,
      {
        accountId: this.accountId,
        deviceId: this.deviceId,
        provider: this.provider
      }
    )
    this.epochKeys.set(verified.latestEpoch, ask)
    this.loadHistoryBoxIfPresent(latestRec.epochHistoryBoxEnc, ask, verified.latestEpoch)
    this.currentEpoch = verified.latestEpoch
    this.latestEpochHash = verified.latestEpochHash
    this.latestEpochRecord = latestRec
    this.latestDirectory = verified.latestDirectory
    return verified.latestEpoch
  }

  /**
   * 1-click device revocation: permanently tombstones `targetDeviceId`, rotates
   * `Epoch N -> N+1` with signed `EpochDirectory(N+1)` + `EpochHistoryBox`, and
   * wraps `ASK_{N+1}` exclusively to remaining active devices + recovery slots.
   */
  async revokeDeviceAndRotateEpoch(input: {
    readonly targetDeviceId: string
    readonly revokedSids?: ReadonlyArray<string> | undefined
    readonly reason?: string | undefined
    readonly passkeyPrfSlots?: ReadonlyArray<PasskeyPrfSlotConfig> | undefined
    readonly recoveryKitSlots?: ReadonlyArray<RecoveryKitSlotConfig> | undefined
  }): Promise<{
    readonly newEpoch: number
    readonly uploadedBundles: number
    readonly revokedSessionCount: number
  }> {
    if (!this.aikKeyPair) {
      throw new E2eeKeyError({
        operation: "revokeDeviceAndRotateEpoch",
        reason: "MISSING_AIK",
        message: "Epoch rotation requires Account Identity Key (AIK)"
      })
    }
    if (!this.latestEpochRecord) {
      throw new E2eeEpochError({
        currentEpoch: this.currentEpoch,
        reason: "MISSING_EPOCH_DIRECTORY",
        message: "Cannot rotate epoch before syncing initial EpochDirectory"
      })
    }
    const cleanTarget = input.targetDeviceId.trim()
    const allActive = await this.rpc.listE2eeDevices({ includeRevoked: false })
    const survivors: Array<EpochDirectoryDeviceEntry> = []
    for (const dev of allActive) {
      if (dev.deviceId === cleanTarget || dev.status !== "active" || dev.revokedAtMs !== undefined) {
        continue
      }
      const kemBytes = base64ToBytes(dev.kemPublicKeyB64)
      const sigBytes = base64ToBytes(dev.sigPublicKeyB64)
      survivors.push({
        deviceId: dev.deviceId,
        suiteId: this.suiteId,
        kemPublicKeyB64: dev.kemPublicKeyB64,
        sigPublicKeyB64: dev.sigPublicKeyB64,
        kemPubHash: sha256Hex(kemBytes),
        sigPubHash: sha256Hex(sigBytes)
      })
    }

    const rotated = rotateAccountEpoch({
      accountId: this.accountId,
      aikKeyPair: this.aikKeyPair,
      prevEpochRecord: this.latestEpochRecord,
      priorEpochKeys: this.epochKeys,
      activeDevices: survivors,
      revokedDeviceIds: [cleanTarget],
      suiteId: this.suiteId,
      passkeyPrfSlots: input.passkeyPrfSlots,
      recoveryKitSlots: input.recoveryKitSlots,
      provider: this.provider
    })

    const res = await this.rpc.revokeE2eeDevice({
      deviceId: cleanTarget,
      revokedByDeviceId: this.deviceId,
      prevEpochHash: rotated.epochRecord.prevEpochHash,
      epochDirectoryJson: rotated.epochRecord.epochDirectoryJson,
      directorySig: rotated.epochRecord.directorySig,
      epochHistoryBoxEnc: rotated.epochRecord.epochHistoryBoxEnc,
      replacementBundles: rotated.bundles,
      revokedSids: input.revokedSids,
      reason: input.reason
    })

    const nextEpoch = rotated.epochRecord.epoch
    this.epochKeys.set(nextEpoch, new Uint8Array(rotated.ask32))
    this.currentEpoch = nextEpoch
    this.latestEpochHash = rotated.epochRecord.epochHash
    this.latestEpochRecord = rotated.epochRecord
    this.latestDirectory = rotated.directory

    // Re-seal any queued local outbox ops immediately to the new epoch
    await this.outbox.reSealPendingForEpoch(nextEpoch, this.makeReSealFn(rotated.ask32))

    return {
      newEpoch: res.epoch.epoch,
      uploadedBundles: res.uploadedBundles,
      revokedSessionCount: res.revokedSessionCount
    }
  }

  /**
   * Automatic `409 EPOCH_STALE` recovery:
   *   1. Fetches signed `EpochDirectory` chain (`afterEpoch: currentEpoch`).
   *   2. Verifies every hybrid `Ed25519 + ML-DSA-65/87` signature & `prevEpochHash` hop.
   *   3. Fetches & decapsulates this device's `ASK_new` via `X25519 + ML-KEM-768`.
   *   4. Opens `EpochHistoryBox` for O(1) prior-epoch read access.
   *   5. Returns a `ReSealEntryFn` so `EncryptedOfflineOutboxCore` silently re-seals
   *      pending entries preserving `opId` and `deviceOpSeq`.
   */
  async handleEpochStale(
    minWriteEpoch: number,
    currentEpoch: number
  ): Promise<ReSealEntryFn | null> {
    if (this.revoked || !this.rootAikPublicKey) {
      return null
    }
    const targetEpoch = Math.max(minWriteEpoch, currentEpoch)
    const chain = await this.rpc.getEpochChain(
      this.currentEpoch > 0 ? { afterEpoch: this.currentEpoch } : undefined
    )
    if (chain.length === 0) {
      return null
    }

    const verified = verifyEpochDirectoryChain(chain, this.rootAikPublicKey, {
      expectedAccountId: this.accountId,
      anchor:
        this.currentEpoch > 0
          ? {
              epoch: this.currentEpoch,
              epochHash: this.latestEpochHash,
              minWriteEpoch: this.latestEpochRecord?.minWriteEpoch,
              revokedDeviceIds: this.latestDirectory?.revokedDeviceIds
            }
          : undefined,
      provider: this.provider
    })

    if (verified.latestDirectory.revokedDeviceIds.includes(this.deviceId)) {
      await this.handleDeviceRevoked("Device appears in verified EpochDirectory.revokedDeviceIds")
      return null
    }
    if (verified.latestEpoch < targetEpoch) {
      throw new E2eeEpochError({
        currentEpoch: verified.latestEpoch,
        minWriteEpoch: targetEpoch,
        reason: "EPOCH_BELOW_REQUIRED",
        message: `Verified EpochDirectory chain reached epoch ${verified.latestEpoch}, below required ${targetEpoch}`
      })
    }

    const latestRec = chain[chain.length - 1]!
    const bundle = await this.rpc.getDeviceKeyBundle({
      epoch: verified.latestEpoch,
      targetId: `dev:${this.deviceId}`
    })
    if (!bundle) {
      await this.handleDeviceRevoked(
        `No deviceKeyBundle for dev:${this.deviceId} at epoch ${verified.latestEpoch}`
      )
      return null
    }

    const askNew = unwrapDeviceEpochKey(
      bundle.wrappedKeyEnvelopeB64,
      this.deviceKeyPair.kem,
      verified.latestEpoch,
      {
        accountId: this.accountId,
        deviceId: this.deviceId,
        provider: this.provider
      }
    )

    this.epochKeys.set(verified.latestEpoch, askNew)
    this.loadHistoryBoxIfPresent(latestRec.epochHistoryBoxEnc, askNew, verified.latestEpoch)
    this.currentEpoch = verified.latestEpoch
    this.latestEpochHash = verified.latestEpochHash
    this.latestEpochRecord = latestRec
    this.latestDirectory = verified.latestDirectory

    return this.makeReSealFn(askNew)
  }

  /**
   * Halts outbox flushes cleanly on `401 DEVICE_REVOKED` and wipes all in-memory
   * `ASK` epoch keys and `AIK` secret material.
   */
  async handleDeviceRevoked(reason = "DEVICE_REVOKED"): Promise<void> {
    this.revoked = true
    for (const key of this.epochKeys.values()) {
      zeroizeBytes(key)
    }
    this.epochKeys.clear()
    if (this.aikKeyPair) {
      zeroizeBytes(this.aikKeyPair.secretKey)
      this.aikKeyPair = null
    }
    const meta = await this.outbox.getMetadata()
    if (!meta.revoked) {
      // Mark via flush state or keep manager revoked; outbox rejects on revoked metadata too
      await this.outbox.flush(async () => ({ kind: "device_revoked", reason }))
    }
    this.onDeviceRevokedCb?.(reason)
  }

  /**
   * Enqueues an encrypted E2EE turn operation into the durable `OfflineOutbox`
   * sealed once with the conversation's current-epoch `CDEK`.
   */
  async enqueueConversationOp(input: {
    readonly opId: string
    readonly conversationId: string
    readonly turnId?: string | undefined
    readonly compute?: "local" | "cloud" | "sandbox" | undefined
    readonly plaintext: Uint8Array | string
    readonly aad?: string | undefined
  }): Promise<EncryptedOutboxEntry> {
    if (this.revoked) {
      throw new E2eeDeviceError({
        deviceId: this.deviceId,
        code: "DEVICE_REVOKED",
        reason: "DEVICE_REVOKED",
        message: `Device ${this.deviceId} is revoked; cannot enqueue E2EE operations`
      })
    }
    const ask = this.epochKeys.get(this.currentEpoch)
    if (!ask || this.currentEpoch < 1) {
      throw new E2eeKeyError({
        operation: "enqueueConversationOp",
        reason: "MISSING_EPOCH_ASK",
        message: `Device ${this.deviceId} has no active ASK for epoch ${this.currentEpoch}`
      })
    }
    const cdek = deriveConversationDek(ask, input.conversationId, this.currentEpoch)
    try {
      return await this.outbox.enqueue({
        opId: input.opId,
        conversationId: input.conversationId,
        turnId: input.turnId,
        compute: input.compute ?? "local",
        plaintext: input.plaintext,
        epochBaseKey32: cdek,
        keyEpoch: this.currentEpoch,
        suiteId: this.suiteId,
        aad: input.aad
      })
    } finally {
      zeroizeBytes(cdek)
    }
  }

  /**
   * Flushes all queued encrypted outbox entries through `rpc.applyEncryptedSync`,
   * automatically recovering from `409 EPOCH_STALE` and halting + wiping keys on
   * `401 DEVICE_REVOKED`.
   */
  async flushOutbox(options?: {
    readonly buildSyncInput?: ((entry: EncryptedOutboxEntry) => E2eeApplySyncInput) | undefined
    readonly maxEpochRetries?: number | undefined
  }): Promise<EncryptedOutboxFlushResult> {
    if (this.revoked) {
      const remaining = (await this.outbox.listPending()).length
      return {
        flushed: 0,
        replayed: 0,
        remaining,
        epochStale: null,
        deviceRevoked: true,
        lastError: "DEVICE_REVOKED"
      }
    }

    const result = await this.outbox.flush(
      async (entry) => {
        const payload: E2eeApplySyncInput = options?.buildSyncInput
          ? options.buildSyncInput(entry)
          : {
              operation: entry.opId,
              conversation: entry.conversationId,
              ...(entry.turnId !== undefined ? { turn: entry.turnId } : {}),
              compute: entry.compute,
              encryptionTier: "e2ee_pq",
              keyEpoch: entry.keyEpoch,
              ciphertextEnvelope: entry.ciphertextEnvelopeB64,
              deviceId: entry.deviceId,
              deviceOpSeq: entry.deviceOpSeq,
              events: [
                {
                  kind: "user_message",
                  encryptionTier: "e2ee_pq",
                  keyEpoch: entry.keyEpoch,
                  ciphertextEnvelope: entry.ciphertextEnvelopeB64,
                  deviceId: entry.deviceId,
                  deviceOpSeq: entry.deviceOpSeq,
                  createdMs: entry.createdAtMs
                }
              ]
            }
        return this.rpc.applyEncryptedSync(payload)
      },
      {
        onEpochStale: (minWriteEpoch, currentEpoch) =>
          this.handleEpochStale(minWriteEpoch, currentEpoch),
        maxEpochRetries: options?.maxEpochRetries ?? 3
      }
    )

    if (result.deviceRevoked) {
      await this.handleDeviceRevoked(result.lastError ?? "DEVICE_REVOKED")
    }
    return result
  }

  /**
   * Decrypts a synced `OA3E` ciphertext envelope from any known historical or current epoch.
   */
  decryptConversationEnvelope(input: {
    readonly conversationId: string
    readonly keyEpoch: number
    readonly ciphertextEnvelopeB64: string
    readonly aad: string
  }): string {
    const ask = this.epochKeys.get(input.keyEpoch)
    if (!ask) {
      throw new E2eeKeyError({
        operation: "decryptConversationEnvelope",
        reason: "MISSING_EPOCH_ASK",
        message: `Device ${this.deviceId} does not possess ASK for epoch ${input.keyEpoch}`
      })
    }
    const cdek = deriveConversationDek(ask, input.conversationId, input.keyEpoch)
    try {
      const opened = openOa3e(base64ToBytes(input.ciphertextEnvelopeB64), {
        epochBaseKey: cdek,
        aad: input.aad
      })
      return UTF8_DECODER.decode(opened.plaintext)
    } finally {
      zeroizeBytes(cdek)
    }
  }

  private loadHistoryBoxIfPresent(
    epochHistoryBoxEnc: string | undefined,
    askCurrent32: Uint8Array,
    expectedEpoch: number
  ): void {
    if (!epochHistoryBoxEnc || expectedEpoch <= 1) return
    const prior = openEpochHistoryBox(epochHistoryBoxEnc, askCurrent32, {
      accountId: this.accountId,
      expectedEpoch
    })
    for (const [ep, keyBytes] of prior.entries()) {
      if (!this.epochKeys.has(ep)) {
        this.epochKeys.set(ep, keyBytes)
      }
    }
  }

  private makeReSealFn(askNew32: Uint8Array): ReSealEntryFn {
    return async (entry, newEpoch) => {
      const oldAsk = this.epochKeys.get(entry.keyEpoch)
      if (!oldAsk) {
        throw new E2eeKeyError({
          operation: "reSealOutboxEntry",
          reason: "MISSING_PRIOR_ASK",
          message: `Cannot re-seal outbox op ${entry.opId}: missing prior ASK for epoch ${entry.keyEpoch}`
        })
      }
      const oldCdek = deriveConversationDek(oldAsk, entry.conversationId, entry.keyEpoch)
      const newCdek = deriveConversationDek(askNew32, entry.conversationId, newEpoch)
      let plaintext: Uint8Array | null = null
      try {
        plaintext = openOa3e(base64ToBytes(entry.ciphertextEnvelopeB64), {
          epochBaseKey: oldCdek,
          aad: entry.aad
        }).plaintext
        const nextAad = `${entry.conversationId}:${entry.turnId ?? ""}:${newEpoch}:${entry.deviceId}:${entry.deviceOpSeq}`
        const resealed = sealOa3e(plaintext, {
          suiteId: entry.suiteId,
          epochId: newEpoch,
          epochBaseKey: newCdek,
          aad: nextAad
        })
        return {
          ciphertextEnvelopeB64: bytesToBase64(resealed),
          aad: nextAad,
          suiteId: entry.suiteId
        }
      } finally {
        zeroizeBytes(oldCdek)
        zeroizeBytes(newCdek)
        zeroizeBytes(plaintext)
      }
    }
  }

  zeroizeSecrets(): void {
    for (const key of this.epochKeys.values()) {
      zeroizeBytes(key)
    }
    this.epochKeys.clear()
    if (this.aikKeyPair) {
      zeroizeBytes(this.aikKeyPair.secretKey)
      this.aikKeyPair = null
    }
  }

  enrollWithPasskeyPrfEffect(input: {
    readonly credentialId: string
    readonly prfOutput32: Uint8Array
    readonly expectedRootAikPublicKey?: Uint8Array | undefined
  }): Effect.Effect<{ readonly device: E2eeDeviceDoc; readonly epoch: number }, E2eeServiceError> {
    return Effect.tryPromise({
      try: () => this.enrollWithPasskeyPrf(input),
      catch: (err) => toE2eeServiceError("enrollWithPasskeyPrf", err)
    })
  }

  enrollWithRecoveryKeyEffect(input: {
    readonly recoveryKey: Uint8Array | string
    readonly targetId?: string | undefined
  }): Effect.Effect<{ readonly device: E2eeDeviceDoc; readonly epoch: number }, E2eeServiceError> {
    return Effect.tryPromise({
      try: () => this.enrollWithRecoveryKey(input),
      catch: (err) => toE2eeServiceError("enrollWithRecoveryKey", err)
    })
  }

  revokeDeviceAndRotateEpochEffect(input: {
    readonly targetDeviceId: string
    readonly revokedSids?: ReadonlyArray<string> | undefined
    readonly reason?: string | undefined
    readonly passkeyPrfSlots?: ReadonlyArray<PasskeyPrfSlotConfig> | undefined
    readonly recoveryKitSlots?: ReadonlyArray<RecoveryKitSlotConfig> | undefined
  }): Effect.Effect<
    {
      readonly newEpoch: number
      readonly uploadedBundles: number
      readonly revokedSessionCount: number
    },
    E2eeServiceError
  > {
    return Effect.tryPromise({
      try: () => this.revokeDeviceAndRotateEpoch(input),
      catch: (err) => toE2eeServiceError("revokeDeviceAndRotateEpoch", err)
    })
  }

  enqueueConversationOpEffect(input: {
    readonly opId: string
    readonly conversationId: string
    readonly turnId?: string | undefined
    readonly compute?: "local" | "cloud" | "sandbox" | undefined
    readonly plaintext: Uint8Array | string
    readonly aad?: string | undefined
  }): Effect.Effect<EncryptedOutboxEntry, E2eeServiceError> {
    return Effect.tryPromise({
      try: () => this.enqueueConversationOp(input),
      catch: (err) => toE2eeServiceError("enqueueConversationOp", err)
    })
  }

  flushOutboxEffect(options?: {
    readonly maxEpochRetries?: number | undefined
  }): Effect.Effect<EncryptedOutboxFlushResult, E2eeServiceError> {
    return Effect.tryPromise({
      try: () => this.flushOutbox(options),
      catch: (err) => toE2eeServiceError("flushOutbox", err)
    })
  }

  decryptConversationEnvelopeEffect(input: {
    readonly conversationId: string
    readonly keyEpoch: number
    readonly ciphertextEnvelopeB64: string
    readonly aad: string
  }): Effect.Effect<string, E2eeServiceError> {
    return Effect.try({
      try: () => this.decryptConversationEnvelope(input),
      catch: (err) => toE2eeServiceError("decryptConversationEnvelope", err)
    })
  }
}

export class E2eeDeviceManagerService extends Context.Service<
  E2eeDeviceManagerService,
  E2eeDeviceManager
>()("openagents/E2eeDeviceManagerService") {
  static readonly layer = (
    options: E2eeDeviceManagerOptions
  ): Layer.Layer<E2eeDeviceManagerService> =>
    Layer.effect(
      E2eeDeviceManagerService,
      Effect.acquireRelease(
        Effect.sync(() => new E2eeDeviceManager(options)),
        (manager) => Effect.sync(() => manager.zeroizeSecrets())
      )
    )
}

/**
 * Helper for encoding an E2EE turn payload with client-side metadata inside the ciphertext
 * (so timestamps/deviceId/parentTurnId never leak in cleartext to the sync relay).
 */
export const encodeEncryptedTurnPayload = (payload: {
  readonly text: string
  readonly role: "user" | "assistant"
  readonly deviceId: string
  readonly clientCreatedMs: number
  readonly parentTurnId?: string | undefined
}): Uint8Array => utf8Encode(JSON.stringify(payload))
