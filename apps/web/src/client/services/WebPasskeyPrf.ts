/**
 * Browser WebAuthn Passkey PRF Bridge (`WebPasskeyPrf.ts`).
 *
 * Uses the standard W3C WebAuthn Level 3 `prf` extension on `navigator.credentials.create`
 * and `navigator.credentials.get` with a deterministic 32-byte account salt:
 *
 *   `salt32 = SHA-256("openagents.e2ee.prf.salt.v1:" || accountId)`
 *
 * Enables single-biometric-tap unlock (`unlockLocalAndE2eeWithPasskeyPrf`) that derives BOTH:
 *   1. The non-extractable Layer 1 `WebLocalCrypto` AES-256-GCM IndexedDB `CryptoKey`
 *      (`deriveKeyFromPrfOutput`), AND
 *   2. Layer 2 `E2eeDeviceManager` `ASK_current + AIK_sk` zero-peer enrollment/unwrap
 *      (`enrollWithPasskeyPrf`).
 *
 * Security invariants:
 *   - Raw PRF bytes are zeroized (`zeroizeBytes`) in `finally` immediately after key derivation.
 *   - Graceful typed results (`unsupported`, `cancelled`, `prf_unsupported`, `error`) without
 *     throwing unhandled DOMExceptions across unsupported browsers.
 */
import { zeroizeBytes } from "@openagentsinc/shared/e2ee-v3.ts"
import { sha256Bytes, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import {
  deriveKeyFromPrfOutput,
  webLocalCrypto,
  type WebLocalCryptoController
} from "./WebLocalCrypto.ts"

export const PASSKEY_PRF_SALT_DOMAIN = "openagents.e2ee.prf.salt.v1:"
export const PASSKEY_PRF_OUTPUT_BYTES = 32

export interface WebAuthnPrfExtensionResults {
  readonly enabled?: boolean | undefined
  readonly results?: {
    readonly first?: ArrayBuffer | ArrayBufferView | undefined
    readonly second?: ArrayBuffer | ArrayBufferView | undefined
  } | undefined
}

export interface WebAuthnCredentialLike {
  readonly id?: string | undefined
  readonly rawId?: ArrayBuffer | ArrayBufferView | undefined
  readonly getClientExtensionResults?: (() => { readonly prf?: WebAuthnPrfExtensionResults | undefined }) | undefined
}

export interface WebAuthnCredentialsContainerLike {
  readonly create?: ((options?: CredentialCreationOptions) => Promise<Credential | WebAuthnCredentialLike | null>) | undefined
  readonly get?: ((options?: CredentialRequestOptions) => Promise<Credential | WebAuthnCredentialLike | null>) | undefined
}

export interface WebAuthnPrfEnvironment {
  readonly navigator?: { readonly credentials?: WebAuthnCredentialsContainerLike | undefined } | undefined
  readonly publicKeyCredential?: unknown
  readonly isSecureContext?: boolean | undefined
  readonly crypto?: Crypto | undefined
}

export type PasskeyPrfFailureReason = "unsupported" | "cancelled" | "prf_unsupported" | "error"

export type PasskeyPrfEvalResult =
  | {
      readonly ok: true
      readonly credentialId: string
      readonly prfOutput32: Uint8Array
    }
  | {
      readonly ok: false
      readonly reason: PasskeyPrfFailureReason
      readonly message: string
    }

export type PasskeyPrfCreateResult =
  | {
      readonly ok: true
      readonly credentialId: string
      readonly prfEnabled: boolean
      readonly prfOutput32?: Uint8Array | undefined
    }
  | {
      readonly ok: false
      readonly reason: PasskeyPrfFailureReason
      readonly message: string
    }

export interface EvaluatePasskeyPrfOptions {
  readonly rpId?: string | undefined
  readonly challenge?: Uint8Array | undefined
  readonly timeoutMs?: number | undefined
  readonly userVerification?: UserVerificationRequirement | undefined
  readonly signal?: AbortSignal | undefined
  readonly env?: WebAuthnPrfEnvironment | undefined
}

export interface CreatePasskeyWithPrfOptions {
  readonly accountId: string
  readonly userName: string
  readonly userDisplayName?: string | undefined
  readonly rpId?: string | undefined
  readonly rpName?: string | undefined
  readonly challenge?: Uint8Array | undefined
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
  readonly env?: WebAuthnPrfEnvironment | undefined
}

export interface PasskeyPrfE2eeManagerLike<TDevice = unknown> {
  readonly accountId: string
  enrollWithPasskeyPrf(input: {
    readonly credentialId: string
    readonly prfOutput32: Uint8Array
    readonly expectedRootAikPublicKey?: Uint8Array | undefined
  }): Promise<{ readonly device: TDevice; readonly epoch: number }>
}

export type UnlockLocalAndE2eeWithPasskeyPrfResult<TDevice = unknown> =
  | {
      readonly ok: true
      readonly credentialId: string
      readonly epoch: number
      readonly device: TDevice
      readonly localStorageKey: CryptoKey
    }
  | {
      readonly ok: false
      readonly reason: PasskeyPrfFailureReason
      readonly message: string
    }

const toArrayBufferCopy = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  out.set(bytes)
  return out
}

const bytesToBase64Url = (bytes: Uint8Array): string => {
  let binary = ""
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

const base64UrlToBytes = (encoded: string): Uint8Array<ArrayBuffer> => {
  const clean = encoded.trim()
  if (clean.length === 0) return new Uint8Array(new ArrayBuffer(0))
  const normalized = clean.replace(/-/g, "+").replace(/_/g, "/")
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4))
  const binary = atob(normalized + pad)
  const out = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

const extractBufferBytes = (value: ArrayBuffer | ArrayBufferView | undefined): Uint8Array | null => {
  if (!value) return null
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0))
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
  }
  return null
}

const resolveEnv = (override?: WebAuthnPrfEnvironment): {
  readonly credentials: WebAuthnCredentialsContainerLike | null
  readonly hasPublicKeyCredential: boolean
  readonly isSecureContext: boolean
  readonly cryptoObj: Crypto | null
} => {
  const nav =
    override?.navigator !== undefined
      ? override.navigator
      : typeof globalThis.navigator !== "undefined"
        ? (globalThis.navigator as { readonly credentials?: WebAuthnCredentialsContainerLike | undefined })
        : undefined
  const pkc =
    override?.publicKeyCredential !== undefined
      ? override.publicKeyCredential
      : (globalThis as { readonly PublicKeyCredential?: unknown }).PublicKeyCredential
  const secureCtx =
    override?.isSecureContext !== undefined
      ? override.isSecureContext
      : typeof globalThis.isSecureContext === "boolean"
        ? globalThis.isSecureContext
        : true
  const cryptoObj = override?.crypto ?? globalThis.crypto ?? null

  return {
    credentials: nav?.credentials ?? null,
    hasPublicKeyCredential: typeof pkc !== "undefined" && pkc !== null,
    isSecureContext: secureCtx,
    cryptoObj
  }
}

const randomChallenge32 = (cryptoObj: Crypto): Uint8Array<ArrayBuffer> => {
  const buf = new Uint8Array(new ArrayBuffer(32))
  cryptoObj.getRandomValues(buf)
  return buf
}

const classifyWebAuthnError = (err: unknown): { readonly reason: PasskeyPrfFailureReason; readonly message: string } => {
  const name =
    err !== null && typeof err === "object" && "name" in err && typeof err.name === "string"
      ? err.name
      : ""
  const message =
    err instanceof Error
      ? err.message
      : err !== null && typeof err === "object" && "message" in err && typeof err.message === "string"
        ? err.message
        : String(err)

  if (name === "NotAllowedError" || name === "AbortError") {
    return {
      reason: "cancelled",
      message: message || "Passkey authentication was cancelled or timed out."
    }
  }
  if (name === "NotSupportedError" || name === "SecurityError") {
    return {
      reason: "unsupported",
      message: message || "WebAuthn Passkey PRF is not supported in this context."
    }
  }
  return {
    reason: "error",
    message: message || "WebAuthn Passkey PRF request failed."
  }
}

const extractCredentialId = (cred: WebAuthnCredentialLike): string => {
  if (typeof cred.id === "string" && cred.id.trim().length > 0) {
    return cred.id.trim()
  }
  const raw = extractBufferBytes(cred.rawId)
  if (raw && raw.byteLength > 0) {
    return bytesToBase64Url(raw)
  }
  return ""
}

/**
 * Deterministic 32-byte WebAuthn PRF salt for an OpenAgents account:
 *   `SHA-256("openagents.e2ee.prf.salt.v1:" || accountId)`
 */
export function computePasskeyPrfSalt(accountId: string): Uint8Array<ArrayBuffer> {
  const cleanAccount = accountId.trim()
  if (cleanAccount.length === 0) {
    throw new Error("accountId must be non-empty to compute the Passkey PRF salt")
  }
  return toArrayBufferCopy(sha256Bytes(`${PASSKEY_PRF_SALT_DOMAIN}${cleanAccount}`))
}

/**
 * Checks whether the current browser / WebView context supports WebAuthn credentials
 * and SubtleCrypto required for Passkey PRF unlock.
 */
export function isWebAuthnPrfSupported(env?: WebAuthnPrfEnvironment): boolean {
  const resolved = resolveEnv(env)
  if (!resolved.isSecureContext) return false
  if (!resolved.hasPublicKeyCredential) return false
  if (!resolved.credentials) return false
  if (typeof resolved.credentials.get !== "function") return false
  if (typeof resolved.credentials.create !== "function") return false
  if (!resolved.cryptoObj || !resolved.cryptoObj.subtle) return false
  return true
}

/**
 * Registers a new resident passkey with the W3C WebAuthn `prf` extension enabled
 * using the deterministic account salt.
 */
export async function createPasskeyWithPrf(
  options: CreatePasskeyWithPrfOptions
): Promise<PasskeyPrfCreateResult> {
  const cleanAccount = options.accountId.trim()
  if (cleanAccount.length === 0) {
    return { ok: false, reason: "error", message: "accountId is required for Passkey PRF registration." }
  }
  if (!isWebAuthnPrfSupported(options.env)) {
    return {
      ok: false,
      reason: "unsupported",
      message: "WebAuthn Passkey PRF is not available in this browser."
    }
  }
  const resolved = resolveEnv(options.env)
  const salt32 = computePasskeyPrfSalt(cleanAccount)
  const challenge = options.challenge
    ? toArrayBufferCopy(options.challenge)
    : randomChallenge32(resolved.cryptoObj!)

  try {
    const publicKey: PublicKeyCredentialCreationOptions = {
      rp: {
        name: options.rpName?.trim() || "OpenAgents",
        ...(options.rpId?.trim() ? { id: options.rpId.trim() } : {})
      },
      user: {
        id: toArrayBufferCopy(utf8Encode(cleanAccount)),
        name: options.userName.trim() || cleanAccount,
        displayName: options.userDisplayName?.trim() || options.userName.trim() || cleanAccount
      },
      challenge,
      pubKeyCredParams: [
        { type: "public-key", alg: -7 }, // ES256
        { type: "public-key", alg: -257 } // RS256
      ],
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "required"
      },
      timeout: options.timeoutMs ?? 60_000,
      extensions: {
        prf: {
          eval: {
            first: salt32
          }
        }
      } as AuthenticationExtensionsClientInputs
    }

    const cred = (await resolved.credentials!.create!({
      publicKey,
      ...(options.signal ? { signal: options.signal } : {})
    })) as WebAuthnCredentialLike | null

    if (!cred) {
      return {
        ok: false,
        reason: "cancelled",
        message: "Passkey registration was cancelled."
      }
    }

    const credentialId = extractCredentialId(cred)
    if (!credentialId) {
      return {
        ok: false,
        reason: "error",
        message: "Authenticator returned a passkey without a credential identifier."
      }
    }

    const prfExt = cred.getClientExtensionResults?.()?.prf
    const firstBytes = extractBufferBytes(prfExt?.results?.first)
    const prfOutput32 =
      firstBytes && firstBytes.byteLength >= PASSKEY_PRF_OUTPUT_BYTES
        ? firstBytes.slice(0, PASSKEY_PRF_OUTPUT_BYTES)
        : undefined
    const prfEnabled = prfExt?.enabled === true || prfOutput32 !== undefined

    return {
      ok: true,
      credentialId,
      prfEnabled,
      ...(prfOutput32 !== undefined ? { prfOutput32 } : {})
    }
  } catch (err) {
    const classified = classifyWebAuthnError(err)
    return { ok: false, reason: classified.reason, message: classified.message }
  }
}

/**
 * Evaluates the W3C WebAuthn `prf` extension via `navigator.credentials.get` using
 * the deterministic account salt `SHA-256("openagents.e2ee.prf.salt.v1:" || accountId)`.
 */
export async function evaluatePasskeyPrf(
  accountId: string,
  credentialIds?: ReadonlyArray<string | Uint8Array>,
  options?: EvaluatePasskeyPrfOptions
): Promise<PasskeyPrfEvalResult> {
  const cleanAccount = accountId.trim()
  if (cleanAccount.length === 0) {
    return { ok: false, reason: "error", message: "accountId is required for Passkey PRF evaluation." }
  }
  if (!isWebAuthnPrfSupported(options?.env)) {
    return {
      ok: false,
      reason: "unsupported",
      message: "WebAuthn Passkey PRF is not available in this browser."
    }
  }

  const resolved = resolveEnv(options?.env)
  const salt32 = computePasskeyPrfSalt(cleanAccount)
  const challenge = options?.challenge
    ? toArrayBufferCopy(options.challenge)
    : randomChallenge32(resolved.cryptoObj!)

  const allowCredentials: Array<PublicKeyCredentialDescriptor> | undefined =
    credentialIds && credentialIds.length > 0
      ? credentialIds
          .map((id): PublicKeyCredentialDescriptor | null => {
            if (typeof id === "string") {
              const bytes = base64UrlToBytes(id)
              return bytes.byteLength > 0 ? { type: "public-key", id: bytes } : null
            }
            return id.byteLength > 0 ? { type: "public-key", id: toArrayBufferCopy(id) } : null
          })
          .filter((d): d is PublicKeyCredentialDescriptor => d !== null)
      : undefined

  try {
    const publicKey: PublicKeyCredentialRequestOptions = {
      challenge,
      ...(options?.rpId?.trim() ? { rpId: options.rpId.trim() } : {}),
      ...(allowCredentials && allowCredentials.length > 0 ? { allowCredentials } : {}),
      userVerification: options?.userVerification ?? "required",
      timeout: options?.timeoutMs ?? 60_000,
      extensions: {
        prf: {
          eval: {
            first: salt32
          }
        }
      } as AuthenticationExtensionsClientInputs
    }

    const cred = (await resolved.credentials!.get!({
      publicKey,
      ...(options?.signal ? { signal: options.signal } : {})
    })) as WebAuthnCredentialLike | null

    if (!cred) {
      return {
        ok: false,
        reason: "cancelled",
        message: "Passkey authentication was cancelled."
      }
    }

    const credentialId = extractCredentialId(cred)
    if (!credentialId) {
      return {
        ok: false,
        reason: "error",
        message: "Authenticator returned a credential without an identifier."
      }
    }

    const prfExt = cred.getClientExtensionResults?.()?.prf
    const firstBytes = extractBufferBytes(prfExt?.results?.first)
    if (!firstBytes || firstBytes.byteLength < PASSKEY_PRF_OUTPUT_BYTES) {
      return {
        ok: false,
        reason: "prf_unsupported",
        message:
          "This passkey or authenticator did not return a 32-byte WebAuthn PRF secret. Use a Recovery Kit or QR/SAS device approval instead."
      }
    }

    return {
      ok: true,
      credentialId,
      prfOutput32: firstBytes.slice(0, PASSKEY_PRF_OUTPUT_BYTES)
    }
  } catch (err) {
    const classified = classifyWebAuthnError(err)
    return { ok: false, reason: classified.reason, message: classified.message }
  }
}

/**
 * Single-biometric-tap unlock: evaluates WebAuthn Passkey PRF ONCE, then derives BOTH:
 *   1. The non-extractable Layer 1 `WebLocalCrypto` AES-256-GCM IndexedDB `CryptoKey`
 *      (`deriveKeyFromPrfOutput`), AND
 *   2. Layer 2 `E2eeDeviceManager` (`enrollWithPasskeyPrf` unwrapping `ASK_current + AIK_sk`).
 *
 * Raw PRF secret bytes are zeroized immediately in `finally`.
 */
export async function unlockLocalAndE2eeWithPasskeyPrf<TDevice = unknown>(input: {
  readonly accountId: string
  readonly e2eeManager: PasskeyPrfE2eeManagerLike<TDevice>
  readonly localCrypto?: WebLocalCryptoController | undefined
  readonly credentialIds?: ReadonlyArray<string | Uint8Array> | undefined
  readonly expectedRootAikPublicKey?: Uint8Array | undefined
  readonly options?: EvaluatePasskeyPrfOptions | undefined
}): Promise<UnlockLocalAndE2eeWithPasskeyPrfResult<TDevice>> {
  const evalResult = await evaluatePasskeyPrf(
    input.accountId,
    input.credentialIds,
    input.options
  )
  if (!evalResult.ok) {
    return evalResult
  }

  const targetLocalCrypto = input.localCrypto ?? webLocalCrypto
  try {
    const localStorageKey = await deriveKeyFromPrfOutput(
      evalResult.prfOutput32,
      input.accountId
    )
    const enrolled = await input.e2eeManager.enrollWithPasskeyPrf({
      credentialId: evalResult.credentialId,
      prfOutput32: evalResult.prfOutput32,
      expectedRootAikPublicKey: input.expectedRootAikPublicKey
    })
    targetLocalCrypto.setActiveKey(localStorageKey)
    return {
      ok: true,
      credentialId: evalResult.credentialId,
      epoch: enrolled.epoch,
      device: enrolled.device,
      localStorageKey
    }
  } catch (err) {
    return {
      ok: false,
      reason: "error",
      message: err instanceof Error ? err.message : String(err)
    }
  } finally {
    zeroizeBytes(evalResult.prfOutput32)
  }
}
