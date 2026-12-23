export const ALCHEMY_STATE_BUCKET = "oa-alchemy-state-openagentsgemini"
export const ALCHEMY_STATE_PREFIX = "rsi-capacity-hunter"
export const ALCHEMY_GCP_REGION = "us-central1"

export const DEFAULT_GCP_PROJECT = "openagentsgemini"
export const DEFAULT_RESEND_SECRET_ID = "openagents-resend-api-key"
export const DEFAULT_HUNTER_GCS_BUCKET = "openagentsgemini-psionic-ergo-us"
export const DEFAULT_HUNTER_GCS_PREFIX = "rsi-capacity-hunter"
export const DEFAULT_NOTIFY_EMAIL = "chris@openagents.com"
export const DEFAULT_SCHEDULER_CRON = "*/15 * * * *"
export const DEFAULT_SCHEDULER_TIMEZONE = "America/Chicago"
export const DEFAULT_OAUTH_SCOPE = "https://www.googleapis.com/auth/cloud-platform"

export type HunterImageMode = "prebuilt" | "local"

export interface HunterStageOverrides {
  readonly project?: string | undefined
  readonly location?: string | undefined
  readonly image?: string | undefined
  readonly imageMode?: string | undefined
  readonly resendSecretId?: string | undefined
  readonly createStageSecret?: boolean | undefined
  readonly resendSecretValue?: string | undefined
  readonly hunterGcsBucket?: string | undefined
  readonly hunterGcsPrefix?: string | undefined
  readonly runnerServiceAccount?: string | undefined
  readonly vmServiceAccount?: string | undefined
  readonly notifyEmail?: string | undefined
  readonly maxActiveVms?: number | undefined
  readonly maxMonthlyUsd?: number | undefined
  readonly profileCooldownHours?: number | undefined
  readonly hunterEnabled?: boolean | undefined
  readonly schedulerPaused?: boolean | undefined
}

export interface HunterJobEnvEntry {
  readonly name: string
  readonly value?: string
  readonly valueSource?: {
    readonly secretKeyRef: {
      readonly secret: string
      readonly version: string
    }
  }
}

export interface HunterStageConfig {
  readonly stage: string
  readonly sanitizedStage: string
  readonly isProd: boolean
  readonly project: string
  readonly location: string
  readonly jobId: string
  readonly schedulerJobId: string
  readonly schedulerAccountId: string
  readonly runnerAccountId: string
  readonly manageRunnerSa: boolean
  readonly runnerServiceAccountFallback: string
  readonly vmServiceAccount: string
  readonly resendSecretId: string
  readonly createStageSecret: boolean
  readonly imageMode: HunterImageMode
  readonly prebuiltImage: string
  readonly hunterGcsBucket: string
  readonly hunterGcsPrefix: string
  readonly notifyEmail: string
  readonly maxActiveVms: number
  readonly maxMonthlyUsd: number
  readonly profileCooldownHours: number
  readonly hunterEnabled: boolean
  readonly taskCount: number
  readonly maxRetries: number
  readonly timeout: string
  readonly limits: {
    readonly cpu: string
    readonly memory: string
  }
  readonly schedule: string
  readonly timeZone: string
  readonly attemptDeadline: string
  readonly oauthScope: string
  readonly schedulerPaused: boolean
  readonly state: {
    readonly bucketName: string
    readonly prefix: string
    readonly location: string
  }
}

export function sanitizeStageSegment(stage: string): string {
  const cleaned = stage
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .replaceAll(/-+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
  if (cleaned.length === 0) {
    throw new Error(`Invalid Alchemy stage name: ${JSON.stringify(stage)}`)
  }
  return cleaned
}

export function isProdStage(stage: string): boolean {
  const normalized = stage.trim().toLowerCase()
  return normalized === "prod" || normalized === "production"
}

function clampServiceAccountId(prefix: string, stageSegment: string): string {
  const base = `${prefix}-${stageSegment}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .replaceAll(/-+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
  const trimmed = base.slice(0, 30).replaceAll(/-+$/g, "")
  if (trimmed.length < 6) {
    return `${trimmed}-sa`.slice(0, 30)
  }
  return trimmed
}

function clampCloudRunJobId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .replaceAll(/-+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
  return cleaned.slice(0, 49).replaceAll(/-+$/g, "")
}

export function parseHunterImageMode(raw?: string): HunterImageMode {
  const normalized = (raw ?? "").trim().toLowerCase()
  if (normalized === "" || normalized === "prebuilt") {
    return "prebuilt"
  }
  if (normalized === "local" || normalized === "docker" || normalized === "effect") {
    return "local"
  }
  throw new Error(
    `Invalid HUNTER_IMAGE_MODE=${JSON.stringify(raw)} (expected "prebuilt" or "local")`
  )
}

export function buildRunJobRunUri(input: {
  readonly location: string
  readonly project: string
  readonly jobId: string
}): string {
  return `https://${input.location}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${input.project}/jobs/${input.jobId}:run`
}

export function resolveHunterStageConfig(
  stage: string,
  overrides: HunterStageOverrides = {}
): HunterStageConfig {
  const sanitizedStage = sanitizeStageSegment(stage)
  const prod = isProdStage(stage)
  const stageKey = prod ? "prod" : sanitizedStage

  const project = overrides.project?.trim() || DEFAULT_GCP_PROJECT
  const location = (overrides.location?.trim() || ALCHEMY_GCP_REGION).toLowerCase()

  const jobId = prod
    ? "oa-rsi-capacity-hunter"
    : clampCloudRunJobId(`oa-rsi-capacity-hunter-${sanitizedStage}`)

  const schedulerJobId = prod
    ? "oa-rsi-capacity-hunter-15m"
    : `oa-rsi-capacity-hunter-15m-${sanitizedStage}`.slice(0, 63).replaceAll(/-+$/g, "")

  const schedulerAccountId = clampServiceAccountId("oa-rsi-sched", stageKey)
  const runnerAccountId = clampServiceAccountId("oa-rsi-hunter", stageKey)

  const defaultAutomationSa = `oa-mvp-automation@${project}.iam.gserviceaccount.com`
  const explicitRunnerSa = overrides.runnerServiceAccount?.trim() || undefined
  // Non-prod stages mint an isolated least-privilege runner SA by default (`MAX_ACTIVE_VMS=0`),
  // while prod defaults to the Compute/TPU-capable runner SA unless overridden.
  const manageRunnerSa = !prod && explicitRunnerSa === undefined
  const runnerServiceAccountFallback = explicitRunnerSa ?? defaultAutomationSa
  const vmServiceAccount = overrides.vmServiceAccount?.trim() || defaultAutomationSa

  const createStageSecret = overrides.createStageSecret === true
  const defaultSecretId = createStageSecret && !prod
    ? `oa-rsi-resend-api-key-${sanitizedStage}`
    : DEFAULT_RESEND_SECRET_ID
  const resendSecretId = overrides.resendSecretId?.trim() || defaultSecretId

  const imageMode = parseHunterImageMode(overrides.imageMode)
  const defaultPrebuiltImage = `us-central1-docker.pkg.dev/${project}/cloud-run-source-deploy/oa-rsi-capacity-hunter:latest`
  const prebuiltImage = overrides.image?.trim() || defaultPrebuiltImage

  const hunterGcsBucket = overrides.hunterGcsBucket?.trim() || DEFAULT_HUNTER_GCS_BUCKET
  const hunterGcsPrefix =
    overrides.hunterGcsPrefix?.trim() ||
    (prod ? DEFAULT_HUNTER_GCS_PREFIX : `${DEFAULT_HUNTER_GCS_PREFIX}-${sanitizedStage}`)

  const notifyEmail = overrides.notifyEmail?.trim() || DEFAULT_NOTIFY_EMAIL

  // Safe stage defaults: prod hunts up to 1 active VM within $3,000/mo (supports 7d 1-chip TPU7x ~$840 grabs);
  // non-prod defaults to MAX_ACTIVE_VMS=0 dry-run safety.
  const maxActiveVms =
    overrides.maxActiveVms !== undefined ? overrides.maxActiveVms : prod ? 1 : 0
  const maxMonthlyUsd =
    overrides.maxMonthlyUsd !== undefined ? overrides.maxMonthlyUsd : prod ? 3000 : 10
  const profileCooldownHours =
    overrides.profileCooldownHours !== undefined ? overrides.profileCooldownHours : 12

  if (!Number.isInteger(maxActiveVms) || maxActiveVms < 0 || maxActiveVms > 4) {
    throw new Error(`Invalid MAX_ACTIVE_VMS=${maxActiveVms} (expected integer in [0, 4])`)
  }
  if (!Number.isFinite(maxMonthlyUsd) || maxMonthlyUsd < 0 || maxMonthlyUsd > 10_000) {
    throw new Error(`Invalid MAX_MONTHLY_USD=${maxMonthlyUsd} (expected number in [0, 10000])`)
  }
  if (!Number.isFinite(profileCooldownHours) || profileCooldownHours < 0) {
    throw new Error(`Invalid PROFILE_COOLDOWN_HOURS=${profileCooldownHours}`)
  }

  const hunterEnabled =
    overrides.hunterEnabled !== undefined ? overrides.hunterEnabled : true
  const schedulerPaused =
    overrides.schedulerPaused !== undefined ? overrides.schedulerPaused : false

  return {
    stage,
    sanitizedStage: stageKey,
    isProd: prod,
    project,
    location,
    jobId,
    schedulerJobId,
    schedulerAccountId,
    runnerAccountId,
    manageRunnerSa,
    runnerServiceAccountFallback,
    vmServiceAccount,
    resendSecretId,
    createStageSecret,
    imageMode,
    prebuiltImage,
    hunterGcsBucket,
    hunterGcsPrefix,
    notifyEmail,
    maxActiveVms,
    maxMonthlyUsd,
    profileCooldownHours,
    hunterEnabled,
    taskCount: 1,
    maxRetries: 0,
    timeout: "180s",
    limits: {
      cpu: "1",
      memory: "512Mi"
    },
    schedule: DEFAULT_SCHEDULER_CRON,
    timeZone: DEFAULT_SCHEDULER_TIMEZONE,
    attemptDeadline: "180s",
    oauthScope: DEFAULT_OAUTH_SCOPE,
    schedulerPaused,
    state: {
      bucketName: ALCHEMY_STATE_BUCKET,
      prefix: ALCHEMY_STATE_PREFIX,
      location: ALCHEMY_GCP_REGION
    }
  }
}

export function buildHunterContainerEnv(
  cfg: HunterStageConfig,
  resendSecretRef: string
): HunterJobEnvEntry[] {
  return [
    { name: "GCP_PROJECT", value: cfg.project },
    { name: "HUNTER_GCS_BUCKET", value: cfg.hunterGcsBucket },
    { name: "HUNTER_GCS_PREFIX", value: cfg.hunterGcsPrefix },
    { name: "HUNTER_VM_SERVICE_ACCOUNT", value: cfg.vmServiceAccount },
    { name: "HUNTER_NOTIFY_EMAIL", value: cfg.notifyEmail },
    { name: "MAX_ACTIVE_VMS", value: String(cfg.maxActiveVms) },
    { name: "MAX_MONTHLY_USD", value: String(cfg.maxMonthlyUsd) },
    { name: "PROFILE_COOLDOWN_HOURS", value: String(cfg.profileCooldownHours) },
    { name: "HUNTER_ENABLED", value: String(cfg.hunterEnabled) },
    {
      name: "RESEND_API_KEY",
      valueSource: {
        secretKeyRef: {
          secret: resendSecretRef,
          version: "latest"
        }
      }
    }
  ]
}
