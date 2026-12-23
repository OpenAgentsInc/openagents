export function publishPmu1Ota(opts: {
  readonly bundleDir: string
  readonly targetDir?: string | undefined
  readonly targetUrl?: string | undefined
  readonly authBearerToken?: string | undefined
  readonly publicJwkX?: string | undefined
}): Promise<{
  readonly generation: number
  readonly totalBlobs: number
  readonly uploadedBlobs: number
  readonly skippedExistingBlobs: number
  readonly uploadedBytes: number
}>
