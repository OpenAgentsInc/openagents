export function bundlePmu1Ota(opts: {
  readonly repoRoot: string
  readonly distDir: string
  readonly outDir: string
  readonly generation: number
  readonly privateJwkD: string
  readonly publicJwkX?: string | undefined
  readonly keyId?: string | undefined
  readonly runtimeFingerprintOverride?: string | undefined
  readonly compressionLevel?: number | undefined
}): {
  readonly manifestPath: string
  readonly casDir: string
  readonly canonicalPayload: string
}
