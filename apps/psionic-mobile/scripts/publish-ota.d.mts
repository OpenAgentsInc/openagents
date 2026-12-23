export const PMU1_PUBLISHED_SCHEMA_ID: string
export const DEFAULT_OTA_GCS_BUCKET: string
export const DEFAULT_OTA_CHANNEL: string

export type ExecGcloudFn = (
  args: Array<string>,
  opts?: { readonly allowFailure?: boolean | undefined }
) => string | null

export function resolveNextGcsGeneration(opts: {
  readonly gcsBucket: string
  readonly channel?: string | undefined
  readonly runtimeFingerprint: string
  readonly execGcloudImpl?: ExecGcloudFn | undefined
}): number

export function publishPmu1Ota(opts: {
  readonly bundleDir: string
  readonly targetDir?: string | undefined
  readonly targetUrl?: string | undefined
  readonly gcsBucket?: string | undefined
  readonly channel?: string | undefined
  readonly authBearerToken?: string | undefined
  readonly publicJwkX?: string | undefined
  readonly fetchImpl?: typeof globalThis.fetch | undefined
  readonly execGcloudImpl?: ExecGcloudFn | undefined
}): Promise<{
  readonly generation: number
  readonly runtimeFingerprint: string
  readonly channel: string
  readonly totalBlobs: number
  readonly uploadedBlobs: number
  readonly skippedExistingBlobs: number
  readonly uploadedBytes: number
  readonly manifestUri?: string | undefined
}>
