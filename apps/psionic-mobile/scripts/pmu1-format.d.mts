export const PMU1_SCHEMA_ID: string
export const PMU1_FORMAT: string
export const PINNED_RELEASE_PUBKEY_JWK_X: string
export function hasForbiddenOtaExtension(relPath: string): boolean
export function computeMobileRuntimeFingerprint(repoRoot: string): string
export function buildPmu1CanonicalPayload(opts: {
  readonly format?: string | undefined
  readonly generation: number
  readonly runtimeFingerprint: string
  readonly totalBytes: number
  readonly files: Readonly<
    Record<
      string,
      {
        readonly sha256: string
        readonly bytes: number
        readonly zstdSha256: string
        readonly zstdBytes: number
      }
    >
  >
}): string
export function signPmu1CanonicalPayload(opts: {
  readonly canonicalPayload: string
  readonly privateJwkD: string
  readonly publicJwkX: string
}): string
export function verifyPmu1CanonicalPayload(opts: {
  readonly canonicalPayload: string
  readonly signatureBase64Url: string
  readonly publicJwkX: string
}): boolean
