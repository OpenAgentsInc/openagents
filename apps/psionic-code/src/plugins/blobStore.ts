/**
 * Stage 1 (`PLG-01`, `#14928`) — Deduplicated Content-Addressed Local Plugin Blob Store.
 *
 * Stores verified plugin bundles under `<pluginsRootDir>/blobs/<releaseDigest>/`
 * (default `~/.openagents/plugins/blobs/<sha256>/`) with `integrity.json`:
 *   - Deterministic per-file SHA-256 tree & RFC 8785 JCS `releaseDigest`.
 *   - Root-of-trust Ed25519 signature verification (`node:crypto`) enforced on remote/swarm/marketplace origins.
 *   - Hard rejection of path traversal (`..`), control characters, and symlinks escaping root.
 *   - Post-install tamper verification catching any 1-byte mutation, injected file, or symlink swap.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Schema from "effect/Schema"
import {
  OPENAGENTS_PLUGIN_MANIFEST_FILENAMES,
  PSIONIC_PENDING_HOOK_TRUST_PREFIX,
  canonicalizeJcs,
  isNonZeroLowerHex64,
  sha256HexJcs,
  sha256HexUtf8
} from "./manifest.ts"
import { resolvePluginsRootDir, type QuarantineOptions } from "./quarantine.ts"

export class PluginBlobStoreError extends Schema.TaggedError<PluginBlobStoreError>()(
  "PluginBlobStoreError",
  {
    reason: Schema.Literals([
      "source_not_directory",
      "symlink_escape",
      "path_traversal",
      "signature_missing",
      "signature_invalid",
      "untrusted_signer",
      "integrity_mismatch",
      "missing_blob",
      "io_error"
    ]),
    releaseDigest: Schema.optionalKey(Schema.String),
    filePath: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export interface BlobFileIntegrityEntry {
  readonly path: string
  readonly size: number
  readonly sha256: string
  /** Digest used in `releaseDigest` (strips `signatureEd25519` on root manifest to avoid signing circularity). */
  readonly logicalSha256: string
}

export type PluginInstallOrigin = "local" | "remote" | "swarm" | "marketplace"

export const DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS: ReadonlySet<string> = new Set([
  "e72fd2652d868b3f2ad193fff6ffa29827edee84c3f0f203af869c2a46e54784",
  "3b2372370120a18902478b3a03dda5e213d82f4603a6752c8c0b419b8894996f"
])

export function isRemotePluginOrigin(origin: PluginInstallOrigin | undefined): boolean {
  return origin === "remote" || origin === "swarm" || origin === "marketplace"
}

export interface BlobIntegrityManifest {
  readonly formatVersion: 1
  readonly releaseDigest: string
  readonly signerPubkey: string | null
  readonly signatureEd25519: string | null
  readonly origin?: PluginInstallOrigin | undefined
  readonly verifiedAtMs: number
  readonly files: ReadonlyArray<BlobFileIntegrityEntry>
}

export interface ComputedDirectoryRelease {
  readonly releaseDigest: string
  readonly files: ReadonlyArray<BlobFileIntegrityEntry>
  readonly signerPubkey: string | null
  readonly signatureEd25519: string | null
}

export interface ComputeDirectoryReleaseOptions {
  readonly forbidAllSymlinks?: boolean | undefined
  readonly origin?: PluginInstallOrigin | undefined
  readonly requireSignatureForRemoteOrigin?: boolean | undefined
  readonly allowUnsignedLocal?: boolean | undefined
  readonly trustedSigners?: ReadonlySet<string> | undefined
  readonly enforceTrustedSigner?: boolean | undefined
}

export interface InstallBlobOptions extends QuarantineOptions {
  readonly expectedReleaseDigest?: string | undefined
  readonly origin?: PluginInstallOrigin | undefined
  readonly requireSignatureForRemoteOrigin?: boolean | undefined
  readonly allowUnsignedLocal?: boolean | undefined
  readonly trustedSigners?: ReadonlySet<string> | undefined
  readonly enforceTrustedSigner?: boolean | undefined
  readonly nowMs?: number | undefined
}

export interface VerifyBlobIntegrityOptions extends QuarantineOptions {
  readonly requireSignatureForRemoteOrigin?: boolean | undefined
  readonly trustedSigners?: ReadonlySet<string> | undefined
}

export interface InstalledBlobHandle {
  readonly releaseDigest: string
  readonly blobDir: string
  readonly integrityPath: string
  readonly deduplicated: boolean
  readonly integrity: BlobIntegrityManifest
}

export interface VerifyBlobIntegrityResult {
  readonly ok: boolean
  readonly releaseDigest: string
  readonly reason?: string | undefined
  readonly mutatedPaths: ReadonlyArray<string>
}

// RFC 8410 ASN.1 DER prefixes for raw 32-byte Ed25519 keys
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex")
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex")

const IGNORED_BUNDLE_NAMES = new Set([".git", ".DS_Store", "integrity.json"])
const ROOT_MANIFEST_NAMES = new Set<string>(OPENAGENTS_PLUGIN_MANIFEST_FILENAMES)

function assertSafeRelativePosixPath(relPosix: string): void {
  if (
    relPosix.length === 0 ||
    relPosix.startsWith("/") ||
    relPosix.includes("\\") ||
    /[\x00-\x1f\x7f]/.test(relPosix)
  ) {
    throw new PluginBlobStoreError({
      reason: "path_traversal",
      filePath: relPosix,
      message: `Unsafe relative file path '${relPosix}' in plugin bundle.`
    })
  }
  const segments = relPosix.split("/")
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      throw new PluginBlobStoreError({
        reason: "path_traversal",
        filePath: relPosix,
        message: `Path traversal segment forbidden in plugin bundle path '${relPosix}'.`
      })
    }
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function computeManifestLogicalDigestAndSig(
  relPosix: string,
  rawBytes: Buffer
): {
  readonly rawSha256: string
  readonly logicalSha256: string
  readonly signerPubkey: string | null
  readonly signatureEd25519: string | null
} {
  const rawSha256 = sha256HexUtf8(rawBytes)
  if (!ROOT_MANIFEST_NAMES.has(relPosix)) {
    return {
      rawSha256,
      logicalSha256: rawSha256,
      signerPubkey: null,
      signatureEd25519: null
    }
  }

  try {
    const parsed: unknown = JSON.parse(rawBytes.toString("utf8"))
    if (!isPlainRecord(parsed)) {
      return {
        rawSha256,
        logicalSha256: rawSha256,
        signerPubkey: null,
        signatureEd25519: null
      }
    }
    const signerPubkey =
      typeof parsed["signerPubkey"] === "string" ? parsed["signerPubkey"] : null
    const signatureEd25519 =
      typeof parsed["signatureEd25519"] === "string" ? parsed["signatureEd25519"] : null
    const withoutSig: Record<string, unknown> = { ...parsed }
    delete withoutSig["signatureEd25519"]
    const logicalSha256 = sha256HexUtf8(canonicalizeJcs(withoutSig))
    return {
      rawSha256,
      logicalSha256,
      signerPubkey,
      signatureEd25519
    }
  } catch {
    return {
      rawSha256,
      logicalSha256: rawSha256,
      signerPubkey: null,
      signatureEd25519: null
    }
  }
}

/**
 * Generates an Ed25519 keypair returning raw 64-hex public key and 64-hex private seed.
 */
export function generatePluginEd25519Keypair(): {
  readonly signerPubkeyHex: string
  readonly privateSeedHex: string
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519")
  const spki = publicKey.export({ format: "der", type: "spki" })
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" })
  const rawPub = spki.subarray(spki.length - 32).toString("hex")
  const rawSeed = pkcs8.subarray(pkcs8.length - 32).toString("hex")
  return {
    signerPubkeyHex: rawPub,
    privateSeedHex: rawSeed
  }
}

/**
 * Signs a 64-hex `releaseDigest` with a 64-hex Ed25519 private seed, returning 128-hex signature.
 */
export function signPluginReleaseDigestEd25519(
  releaseDigest: string,
  privateSeedHex: string
): string {
  if (!isNonZeroLowerHex64(releaseDigest) || !isNonZeroLowerHex64(privateSeedHex)) {
    throw new PluginBlobStoreError({
      reason: "signature_invalid",
      releaseDigest,
      message: "Ed25519 signing requires non-zero 64-hex releaseDigest and privateSeedHex."
    })
  }
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(privateSeedHex, "hex")])
  const keyObj = crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" })
  const sig = crypto.sign(null, Buffer.from(releaseDigest, "utf8"), keyObj)
  return sig.toString("hex")
}

/**
 * Verifies an Ed25519 signature (`128-hex`) over `releaseDigest` against `signerPubkeyHex` (`64-hex`).
 */
export function verifyPluginEd25519Signature(
  releaseDigest: string,
  signerPubkeyHex: string,
  signatureEd25519Hex: string
): boolean {
  if (
    !isNonZeroLowerHex64(releaseDigest) ||
    !isNonZeroLowerHex64(signerPubkeyHex) ||
    !/^[0-9a-f]{128}$/.test(signatureEd25519Hex)
  ) {
    return false
  }
  try {
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(signerPubkeyHex, "hex")])
    const pubKeyObj = crypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" })
    return crypto.verify(
      null,
      Buffer.from(releaseDigest, "utf8"),
      pubKeyObj,
      Buffer.from(signatureEd25519Hex, "hex")
    )
  } catch {
    return false
  }
}

/**
 * Verifies segment-by-segment symlink confinement AND final `realpathSync` containment
 * strictly inside `realBaseRoot` (`C2-01`), catching intermediate directory symlinks
 * even when leaf `lstat.isSymbolicLink()` is `false`.
 */
export function resolveConfinedPathInsideRoot(
  baseRoot: string,
  relPosixOrAbsPath: string
):
  | {
      readonly ok: true
      readonly realPath: string
      readonly isFile: boolean
      readonly isDirectory: boolean
    }
  | {
      readonly ok: false
      readonly reason: "not_found" | "path_traversal" | "symlink_escape"
    } {
  let realBaseRoot: string
  try {
    realBaseRoot = fs.realpathSync(baseRoot)
  } catch {
    return { ok: false, reason: "not_found" }
  }
  const lexicalBaseRoot = path.resolve(baseRoot)
  let relFromBase: string
  if (path.isAbsolute(relPosixOrAbsPath)) {
    const resolvedInput = path.resolve(relPosixOrAbsPath)
    const relLexical = path.relative(lexicalBaseRoot, resolvedInput)
    relFromBase =
      !relLexical.startsWith("..") && !path.isAbsolute(relLexical)
        ? relLexical
        : path.relative(realBaseRoot, resolvedInput)
  } else {
    const candidateAbs = path.resolve(realBaseRoot, ...relPosixOrAbsPath.split("/"))
    relFromBase = path.relative(realBaseRoot, candidateAbs)
  }
  const candidateAbs =
    relFromBase.length === 0 ? realBaseRoot : path.join(realBaseRoot, relFromBase)
  if (
    relFromBase.startsWith("..") ||
    path.isAbsolute(relFromBase) ||
    /[\x00-\x1f\x7f]/.test(relFromBase)
  ) {
    return { ok: false, reason: "path_traversal" }
  }

  const segments = relFromBase.length === 0 ? [] : relFromBase.split(path.sep)
  let cursor = realBaseRoot
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      return { ok: false, reason: "path_traversal" }
    }
    cursor = path.join(cursor, seg)
    let lstat: fs.Stats
    try {
      lstat = fs.lstatSync(cursor)
    } catch {
      return { ok: false, reason: "not_found" }
    }
    if (lstat.isSymbolicLink()) {
      let stepReal: string
      try {
        stepReal = fs.realpathSync(cursor)
      } catch {
        return { ok: false, reason: "symlink_escape" }
      }
      if (stepReal !== realBaseRoot && !stepReal.startsWith(`${realBaseRoot}${path.sep}`)) {
        return { ok: false, reason: "symlink_escape" }
      }
    }
  }

  let finalReal: string
  let finalStat: fs.Stats
  try {
    finalReal = fs.realpathSync(candidateAbs)
    finalStat = fs.statSync(finalReal)
  } catch {
    return { ok: false, reason: "not_found" }
  }

  if (finalReal !== realBaseRoot && !finalReal.startsWith(`${realBaseRoot}${path.sep}`)) {
    return { ok: false, reason: "symlink_escape" }
  }

  return {
    ok: true,
    realPath: finalReal,
    isFile: finalStat.isFile(),
    isDirectory: finalStat.isDirectory()
  }
}

/**
 * Walks `sourceDir` deterministically, enforcing symlink confinement (`realpath` inside `sourceDir`),
 * rejecting directory symlink ancestor cycles (`C2-02`), and computing per-file SHA-256 digests + canonical `releaseDigest`.
 */
export function computeDirectoryReleaseDigest(
  sourceDir: string,
  options: ComputeDirectoryReleaseOptions = {}
): ComputedDirectoryRelease {
  let rootLstat: fs.Stats
  try {
    rootLstat = fs.lstatSync(sourceDir)
  } catch (err) {
    throw new PluginBlobStoreError({
      reason: "source_not_directory",
      filePath: sourceDir,
      message: `Plugin directory '${sourceDir}' does not exist: ${err instanceof Error ? err.message : String(err)}`
    })
  }
  if (rootLstat.isSymbolicLink()) {
    throw new PluginBlobStoreError({
      reason: "symlink_escape",
      filePath: sourceDir,
      message: `Refused symlinked plugin root directory '${sourceDir}'.`
    })
  }
  if (!rootLstat.isDirectory()) {
    throw new PluginBlobStoreError({
      reason: "source_not_directory",
      filePath: sourceDir,
      message: `Plugin source '${sourceDir}' is not a directory.`
    })
  }

  const realRoot = fs.realpathSync(sourceDir)
  const collected: Array<BlobFileIntegrityEntry> = []
  let signerPubkey = null as string | null
  let signatureEd25519 = null as string | null

  const walk = (
    absDir: string,
    relPrefix: string,
    activeAncestorRealDirs: ReadonlySet<string>
  ): void => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true })
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    for (const entry of entries) {
      if (
        IGNORED_BUNDLE_NAMES.has(entry.name) ||
        entry.name.startsWith(PSIONIC_PENDING_HOOK_TRUST_PREFIX)
      ) {
        continue
      }

      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      assertSafeRelativePosixPath(relPosix)
      const fullPath = path.join(absDir, entry.name)
      const lstat = fs.lstatSync(fullPath)

      if (lstat.isSymbolicLink()) {
        if (options.forbidAllSymlinks === true) {
          throw new PluginBlobStoreError({
            reason: "symlink_escape",
            filePath: fullPath,
            message: `Unexpected symbolic link '${relPosix}' inside content-addressed blob store.`
          })
        }
        let realTarget: string
        try {
          realTarget = fs.realpathSync(fullPath)
        } catch {
          throw new PluginBlobStoreError({
            reason: "symlink_escape",
            filePath: fullPath,
            message: `Dangling symbolic link '${relPosix}' in plugin source '${sourceDir}'.`
          })
        }
        if (!realTarget.startsWith(`${realRoot}${path.sep}`)) {
          throw new PluginBlobStoreError({
            reason: "symlink_escape",
            filePath: fullPath,
            message: `Symbolic link '${relPosix}' escapes or loops to plugin root '${realRoot}' -> '${realTarget}'.`
          })
        }
        const targetStat = fs.statSync(realTarget)
        if (targetStat.isDirectory()) {
          if (activeAncestorRealDirs.has(realTarget)) {
            throw new PluginBlobStoreError({
              reason: "symlink_escape",
              filePath: fullPath,
              message: `Directory symbolic link '${relPosix}' forms a recursive cycle to '${realTarget}'.`
            })
          }
          const nextAncestors = new Set(activeAncestorRealDirs)
          nextAncestors.add(realTarget)
          walk(realTarget, relPosix, nextAncestors)
          continue
        }
        if (!targetStat.isFile()) {
          continue
        }
      } else if (lstat.isDirectory()) {
        const realChildDir = fs.realpathSync(fullPath)
        if (!realChildDir.startsWith(`${realRoot}${path.sep}`)) {
          throw new PluginBlobStoreError({
            reason: "symlink_escape",
            filePath: fullPath,
            message: `Directory '${relPosix}' escapes plugin root '${realRoot}'.`
          })
        }
        if (activeAncestorRealDirs.has(realChildDir)) {
          throw new PluginBlobStoreError({
            reason: "symlink_escape",
            filePath: fullPath,
            message: `Directory '${relPosix}' forms a recursive cycle to '${realChildDir}'.`
          })
        }
        const nextAncestors = new Set(activeAncestorRealDirs)
        nextAncestors.add(realChildDir)
        walk(realChildDir, relPosix, nextAncestors)
        continue
      } else if (!lstat.isFile()) {
        continue
      }

      const rawBytes = fs.readFileSync(fullPath)
      const info = computeManifestLogicalDigestAndSig(relPosix, rawBytes)
      if (relPosix === "openagents-plugin.json" || (signerPubkey === null && info.signerPubkey !== null)) {
        if (info.signerPubkey !== null) signerPubkey = info.signerPubkey
        if (info.signatureEd25519 !== null) signatureEd25519 = info.signatureEd25519
      }

      collected.push({
        path: relPosix,
        size: rawBytes.byteLength,
        sha256: info.rawSha256,
        logicalSha256: info.logicalSha256
      })
    }
  }

  walk(realRoot, "", new Set([realRoot]))

  collected.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  const releaseDigest = sha256HexJcs({
    files: collected.map((f) => ({
      path: f.path,
      sha256: f.logicalSha256,
      size: f.size
    }))
  })

  const remoteOrigin = isRemotePluginOrigin(options.origin)
  const requireRemoteSig = options.requireSignatureForRemoteOrigin ?? true
  const unsignedForbidden =
    (remoteOrigin && requireRemoteSig) || (!remoteOrigin && options.allowUnsignedLocal === false)

  if (unsignedForbidden && (signerPubkey === null || signatureEd25519 === null)) {
    throw new PluginBlobStoreError({
      reason: "signature_missing",
      releaseDigest,
      message: remoteOrigin
        ? `Remote/swarm/marketplace plugin bundle '${releaseDigest}' (origin='${options.origin}') must carry a verified root-of-trust Ed25519 signature; pass origin='local' (--allow-unsigned-local) only for local development bundles.`
        : `Unsigned local plugin bundle '${releaseDigest}' rejected because allowUnsignedLocal is false.`
    })
  }

  if (signerPubkey !== null || signatureEd25519 !== null) {
    if (
      signerPubkey === null ||
      signatureEd25519 === null ||
      !verifyPluginEd25519Signature(releaseDigest, signerPubkey, signatureEd25519)
    ) {
      throw new PluginBlobStoreError({
        reason: "signature_invalid",
        releaseDigest,
        message: `Ed25519 signature verification failed for plugin bundle '${releaseDigest}'.`
      })
    }
    const mustVerifyTrustedSigner =
      options.enforceTrustedSigner ??
      ((remoteOrigin && requireRemoteSig) || options.trustedSigners !== undefined)
    if (mustVerifyTrustedSigner) {
      const trusted = options.trustedSigners ?? DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS
      const normalizedPub = signerPubkey.toLowerCase()
      let allowed = trusted.has(normalizedPub)
      if (!allowed) {
        for (const entry of trusted) {
          if (entry.toLowerCase() === normalizedPub) {
            allowed = true
            break
          }
        }
      }
      if (!allowed) {
        throw new PluginBlobStoreError({
          reason: "untrusted_signer",
          releaseDigest,
          message: `Untrusted Ed25519 signerPubkey '${signerPubkey}' on plugin bundle '${releaseDigest}'; remote/swarm/marketplace bundles cannot self-assert unpinned signers.`
        })
      }
    }
  }

  return {
    releaseDigest,
    files: collected,
    signerPubkey,
    signatureEd25519
  }
}

export function resolveBlobDir(releaseDigest: string, options: QuarantineOptions = {}): string {
  if (!isNonZeroLowerHex64(releaseDigest)) {
    throw new PluginBlobStoreError({
      reason: "path_traversal",
      releaseDigest,
      message: `Invalid blob releaseDigest '${releaseDigest}' (expected non-zero 64-hex SHA-256).`
    })
  }
  return path.join(resolvePluginsRootDir(options), "blobs", releaseDigest)
}

/**
 * Verifies post-install integrity of `~/.openagents/plugins/blobs/<releaseDigest>/` against
 * its `integrity.json` manifest, per-file raw SHA-256 digests, canonical `releaseDigest`,
 * and optional Ed25519 signature.
 */
export function verifyInstalledBlobIntegrity(
  releaseDigest: string,
  options: VerifyBlobIntegrityOptions = {}
): VerifyBlobIntegrityResult {
  const blobDir = resolveBlobDir(releaseDigest, options)
  const integrityPath = path.join(blobDir, "integrity.json")

  let integrityRaw: string
  try {
    const stat = fs.lstatSync(integrityPath)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return {
        ok: false,
        releaseDigest,
        reason: "integrity_json_invalid_file_type",
        mutatedPaths: ["integrity.json"]
      }
    }
    integrityRaw = fs.readFileSync(integrityPath, "utf8")
  } catch {
    return {
      ok: false,
      releaseDigest,
      reason: "integrity_json_missing",
      mutatedPaths: ["integrity.json"]
    }
  }

  let recorded: BlobIntegrityManifest
  try {
    const parsed: unknown = JSON.parse(integrityRaw)
    if (!isPlainRecord(parsed) || parsed["releaseDigest"] !== releaseDigest || !Array.isArray(parsed["files"])) {
      return {
        ok: false,
        releaseDigest,
        reason: "integrity_json_corrupted",
        mutatedPaths: ["integrity.json"]
      }
    }
    recorded = parsed as unknown as BlobIntegrityManifest
  } catch {
    return {
      ok: false,
      releaseDigest,
      reason: "integrity_json_parse_failed",
      mutatedPaths: ["integrity.json"]
    }
  }

  let live: ComputedDirectoryRelease
  try {
    live = computeDirectoryReleaseDigest(blobDir, { forbidAllSymlinks: true })
  } catch (err) {
    return {
      ok: false,
      releaseDigest,
      reason: err instanceof PluginBlobStoreError ? err.reason : "scan_failed",
      mutatedPaths: [
        err instanceof PluginBlobStoreError && err.filePath ? err.filePath : blobDir
      ]
    }
  }

  const mutatedPaths: Array<string> = []
  const recordedByPath = new Map<string, BlobFileIntegrityEntry>()
  for (const item of recorded.files) {
    recordedByPath.set(item.path, item)
  }
  const liveByPath = new Map<string, BlobFileIntegrityEntry>()
  for (const item of live.files) {
    liveByPath.set(item.path, item)
    const expected = recordedByPath.get(item.path)
    if (!expected || expected.sha256 !== item.sha256 || expected.size !== item.size) {
      mutatedPaths.push(item.path)
    }
  }
  for (const recPath of recordedByPath.keys()) {
    if (!liveByPath.has(recPath)) {
      mutatedPaths.push(recPath)
    }
  }

  if (mutatedPaths.length > 0) {
    mutatedPaths.sort()
    return {
      ok: false,
      releaseDigest,
      reason: "file_digest_mismatch",
      mutatedPaths
    }
  }

  if (live.releaseDigest !== releaseDigest) {
    return {
      ok: false,
      releaseDigest,
      reason: "release_digest_mismatch",
      mutatedPaths: ["integrity.json"]
    }
  }

  const remoteRecorded = isRemotePluginOrigin(recorded.origin)
  const requireRemoteSig = options.requireSignatureForRemoteOrigin ?? true
  if (remoteRecorded && requireRemoteSig && (recorded.signerPubkey === null || recorded.signatureEd25519 === null)) {
    return {
      ok: false,
      releaseDigest,
      reason: "signature_missing",
      mutatedPaths: ["integrity.json"]
    }
  }

  if (recorded.signerPubkey !== null || recorded.signatureEd25519 !== null) {
    if (
      recorded.signerPubkey === null ||
      recorded.signatureEd25519 === null ||
      !verifyPluginEd25519Signature(releaseDigest, recorded.signerPubkey, recorded.signatureEd25519)
    ) {
      return {
        ok: false,
        releaseDigest,
        reason: "signature_invalid",
        mutatedPaths: ["integrity.json"]
      }
    }
    if (remoteRecorded && requireRemoteSig) {
      const trusted = options.trustedSigners ?? DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS
      const normalizedPub = recorded.signerPubkey.toLowerCase()
      let allowed = trusted.has(normalizedPub)
      if (!allowed) {
        for (const entry of trusted) {
          if (entry.toLowerCase() === normalizedPub) {
            allowed = true
            break
          }
        }
      }
      if (!allowed) {
        return {
          ok: false,
          releaseDigest,
          reason: "untrusted_signer",
          mutatedPaths: ["integrity.json"]
        }
      }
    }
  }

  return {
    ok: true,
    releaseDigest,
    mutatedPaths: []
  }
}

export function assertInstalledBlobIntegrity(
  releaseDigest: string,
  options: VerifyBlobIntegrityOptions = {}
): string {
  const check = verifyInstalledBlobIntegrity(releaseDigest, options)
  if (!check.ok) {
    throw new PluginBlobStoreError({
      reason: "integrity_mismatch",
      releaseDigest,
      ...(check.mutatedPaths[0] !== undefined ? { filePath: check.mutatedPaths[0] } : {}),
      message: `Blob '${releaseDigest}' failed integrity verification (${check.reason ?? "tampered"}: ${check.mutatedPaths.join(", ")}).`
    })
  }
  return resolveBlobDir(releaseDigest, options)
}

/**
 * Unpacks and deduplicates `sourceDir` into `<pluginsRootDir>/blobs/<releaseDigest>/` with
 * an atomic staging directory and `integrity.json` receipt.
 */
export function installDirectoryIntoBlobStore(
  sourceDir: string,
  options: InstallBlobOptions = {}
): InstalledBlobHandle {
  const computed = computeDirectoryReleaseDigest(sourceDir, {
    origin: options.origin,
    requireSignatureForRemoteOrigin: options.requireSignatureForRemoteOrigin,
    allowUnsignedLocal: options.allowUnsignedLocal,
    trustedSigners: options.trustedSigners,
    enforceTrustedSigner: options.enforceTrustedSigner
  })
  if (
    options.expectedReleaseDigest !== undefined &&
    computed.releaseDigest !== options.expectedReleaseDigest
  ) {
    throw new PluginBlobStoreError({
      reason: "integrity_mismatch",
      releaseDigest: computed.releaseDigest,
      message: `Computed releaseDigest '${computed.releaseDigest}' does not match expected '${options.expectedReleaseDigest}'.`
    })
  }

  const blobsRoot = path.join(resolvePluginsRootDir(options), "blobs")
  const targetBlobDir = path.join(blobsRoot, computed.releaseDigest)
  const integrityPath = path.join(targetBlobDir, "integrity.json")

  // Deduplicate if blob already exists AND passes full post-install integrity verification
  if (fs.existsSync(targetBlobDir)) {
    const existingCheck = verifyInstalledBlobIntegrity(computed.releaseDigest, options)
    if (existingCheck.ok) {
      const existingIntegrity = JSON.parse(
        fs.readFileSync(integrityPath, "utf8")
      ) as BlobIntegrityManifest
      return {
        releaseDigest: computed.releaseDigest,
        blobDir: targetBlobDir,
        integrityPath,
        deduplicated: true,
        integrity: existingIntegrity
      }
    }
    // Corrupted/partial blob dir — remove before clean re-staging
    fs.rmSync(targetBlobDir, { recursive: true, force: true })
  }

  fs.mkdirSync(blobsRoot, { recursive: true, mode: 0o700 })
  const stagingDir = path.join(
    blobsRoot,
    `.staging-${computed.releaseDigest.slice(0, 16)}-${process.pid}-${Date.now()}`
  )
  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 })

  const realSourceRoot = fs.realpathSync(sourceDir)
  try {
    for (const fileEntry of computed.files) {
      const srcFile = path.join(realSourceRoot, ...fileEntry.path.split("/"))
      const dstFile = path.join(stagingDir, ...fileEntry.path.split("/"))
      fs.mkdirSync(path.dirname(dstFile), { recursive: true, mode: 0o700 })
      const bytes = fs.readFileSync(srcFile)
      fs.writeFileSync(dstFile, bytes, { mode: 0o600 })
    }

    const integrity: BlobIntegrityManifest = {
      formatVersion: 1,
      releaseDigest: computed.releaseDigest,
      signerPubkey: computed.signerPubkey,
      signatureEd25519: computed.signatureEd25519,
      ...(options.origin !== undefined ? { origin: options.origin } : {}),
      verifiedAtMs: options.nowMs ?? Date.now(),
      files: computed.files
    }
    fs.writeFileSync(
      path.join(stagingDir, "integrity.json"),
      `${JSON.stringify(integrity, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 }
    )

    fs.renameSync(stagingDir, targetBlobDir)

    // Post-install integrity verification
    assertInstalledBlobIntegrity(computed.releaseDigest, options)

    return {
      releaseDigest: computed.releaseDigest,
      blobDir: targetBlobDir,
      integrityPath,
      deduplicated: false,
      integrity
    }
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true })
    if (err instanceof PluginBlobStoreError) throw err
    throw new PluginBlobStoreError({
      reason: "io_error",
      releaseDigest: computed.releaseDigest,
      message: `Failed to stage plugin blob '${computed.releaseDigest}': ${err instanceof Error ? err.message : String(err)}`
    })
  }
}

export function removeBlobFromStore(
  releaseDigest: string,
  options: QuarantineOptions = {}
): boolean {
  const blobDir = resolveBlobDir(releaseDigest, options)
  if (!fs.existsSync(blobDir)) return false
  fs.rmSync(blobDir, { recursive: true, force: true })
  return true
}
