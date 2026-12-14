import { fileURLToPath } from "node:url"
import * as GCP from "@alchemy.run/gcp"
import * as Alchemy from "alchemy"
import * as Output from "alchemy/Output"
import { Stage } from "alchemy/Stage"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import {
  ALCHEMY_GCP_REGION,
  ALCHEMY_STATE_BUCKET,
  ALCHEMY_STATE_PREFIX,
  resolveHunterStageConfig
} from "./alchemy.config.ts"

const providers = GCP.providers().pipe(
  Layer.provideMerge(GCP.Region(ALCHEMY_GCP_REGION))
)

const state = GCP.state({
  bucketName: ALCHEMY_STATE_BUCKET,
  prefix: ALCHEMY_STATE_PREFIX,
  location: ALCHEMY_GCP_REGION
})

const optionalString = (name: string) =>
  Config.option(Config.String(name)).pipe(Effect.map(Option.getOrUndefined))

const optionalBoolean = (name: string) =>
  Config.option(Config.Boolean(name)).pipe(Effect.map(Option.getOrUndefined))

const optionalNumber = (name: string) =>
  Config.option(Config.Number(name)).pipe(Effect.map(Option.getOrUndefined))

const localJobEntryPath = fileURLToPath(new URL("./hunter.job.ts", import.meta.url))

export default Alchemy.Stack(
  "OpenAgentsRsiCapacityHunter",
  { providers, state },
  Effect.gen(function* () {
    const stage = yield* Stage

    const cfg = resolveHunterStageConfig(stage, {
      project: yield* optionalString("GCP_PROJECT"),
      location: yield* optionalString("GCP_REGION"),
      image: yield* optionalString("HUNTER_IMAGE"),
      imageMode: yield* optionalString("HUNTER_IMAGE_MODE"),
      resendSecretId: yield* optionalString("HUNTER_RESEND_SECRET_ID"),
      createStageSecret: yield* optionalBoolean("HUNTER_CREATE_STAGE_SECRET"),
      hunterGcsBucket: yield* optionalString("HUNTER_GCS_BUCKET"),
      hunterGcsPrefix: yield* optionalString("HUNTER_GCS_PREFIX"),
      runnerServiceAccount: yield* optionalString("HUNTER_RUNNER_SA"),
      vmServiceAccount: yield* optionalString("HUNTER_VM_SERVICE_ACCOUNT"),
      notifyEmail: yield* optionalString("HUNTER_NOTIFY_EMAIL"),
      maxActiveVms: yield* optionalNumber("MAX_ACTIVE_VMS"),
      maxMonthlyUsd: yield* optionalNumber("MAX_MONTHLY_USD"),
      profileCooldownHours: yield* optionalNumber("PROFILE_COOLDOWN_HOURS"),
      hunterEnabled: yield* optionalBoolean("HUNTER_ENABLED"),
      schedulerPaused: yield* optionalBoolean("HUNTER_SCHEDULER_PAUSED")
    })

    // 1. Secret Manager reference (lookup existing `openagents-resend-api-key`, or manage an isolated stage secret).
    const resendSecret = cfg.createStageSecret
      ? yield* GCP.SecretManager.Secret("ResendApiKeySecret", {
          secretId: cfg.resendSecretId,
          value: yield* Config.Redacted("HUNTER_STAGE_RESEND_API_KEY"),
          labels: {
            "oa-component": "rsi-capacity-hunter",
            "oa-stage": cfg.sanitizedStage
          }
        })
      : GCP.SecretManager.Secret.lookup({
          secretId: cfg.resendSecretId,
          project: cfg.project
        })

    // 2. Least-privilege IAM identities:
    // - Non-prod stages mint an isolated runner SA granted ONLY Secret Manager + GCS state bucket access.
    // - All stages mint a dedicated Cloud Scheduler invoker SA granted ONLY `roles/run.invoker` on this Cloud Run Job.
    let runnerEmail: string | Output.Output<string> = cfg.runnerServiceAccountFallback
    let runnerMember: string | Output.Output<string> = `serviceAccount:${cfg.runnerServiceAccountFallback}`

    if (cfg.manageRunnerSa) {
      const runnerSa = yield* GCP.IAM.ServiceAccount("RunnerSa", {
        project: cfg.project,
        accountId: cfg.runnerAccountId,
        displayName: `OA RSI Capacity Hunter Runner (${cfg.sanitizedStage})`,
        description: `Least-privilege Cloud Run Job runner for OpenAgents RSI Capacity Hunter (${cfg.sanitizedStage})`
      })
      runnerEmail = runnerSa.email
      runnerMember = Output.interpolate`serviceAccount:${runnerSa.email}`
    }

    yield* GCP.IAM.Member("RunnerResendSecretAccess", {
      kind: "secretmanager.secret",
      name: resendSecret.name,
      role: "roles/secretmanager.secretAccessor",
      member: runnerMember
    })

    yield* GCP.IAM.Member("RunnerStateBucketAccess", {
      kind: "storage.bucket",
      name: cfg.hunterGcsBucket,
      role: "roles/storage.objectUser",
      member: runnerMember
    })

    const schedulerSa = yield* GCP.IAM.ServiceAccount("SchedulerSa", {
      project: cfg.project,
      accountId: cfg.schedulerAccountId,
      displayName: `OA RSI Capacity Hunter Scheduler (${cfg.sanitizedStage})`,
      description: `Least-privilege Cloud Scheduler OAuth invoker for ${cfg.jobId}`
    })

    // 3. Cloud Run Job (`oa-rsi-capacity-hunter` in prod, stage-isolated in dev).
    const containerEnv = [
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
            secret: resendSecret.secretId,
            version: "latest"
          }
        }
      }
    ]

    const hunterJob =
      cfg.imageMode === "local"
        ? yield* GCP.Run.Job("CapacityHunterJob", {
            jobId: cfg.jobId,
            location: cfg.location,
            launchStage: "GA",
            executionEnvironment: "EXECUTION_ENVIRONMENT_GEN2",
            taskCount: cfg.taskCount,
            maxRetries: cfg.maxRetries,
            timeout: cfg.timeout,
            serviceAccount: runnerEmail,
            main: localJobEntryPath,
            runtime: "node24",
            containers: [
              {
                image: cfg.prebuiltImage,
                env: containerEnv,
                resources: {
                  limits: { ...cfg.limits }
                }
              }
            ]
          })
        : yield* GCP.Run.Job("CapacityHunterJob", {
            jobId: cfg.jobId,
            location: cfg.location,
            launchStage: "GA",
            executionEnvironment: "EXECUTION_ENVIRONMENT_GEN2",
            taskCount: cfg.taskCount,
            maxRetries: cfg.maxRetries,
            timeout: cfg.timeout,
            serviceAccount: runnerEmail,
            containers: [
              {
                image: cfg.prebuiltImage,
                env: containerEnv,
                resources: {
                  limits: { ...cfg.limits }
                }
              }
            ]
          })

    // 4. Explicit resource-scoped IAM binding granting Scheduler SA `roles/run.invoker` on the Cloud Run Job.
    yield* GCP.IAM.Member("SchedulerJobInvoker", {
      kind: "run.job",
      name: hunterJob.name,
      role: "roles/run.invoker",
      member: Output.interpolate`serviceAccount:${schedulerSa.email}`
    })

    // 5. Cloud Scheduler 15-minute cron deriving its HTTP target URI directly from `hunterJob` outputs.
    const runJobUri = Output.interpolate`https://${hunterJob.location}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${hunterJob.project}/jobs/${hunterJob.jobId}:run`

    const schedulerJob = yield* GCP.CloudScheduler.Job("CapacityHunterSchedule", {
      jobId: cfg.schedulerJobId,
      location: cfg.location,
      schedule: cfg.schedule,
      timeZone: cfg.timeZone,
      attemptDeadline: cfg.attemptDeadline,
      paused: cfg.schedulerPaused,
      httpTarget: {
        uri: runJobUri,
        httpMethod: "POST",
        oauthToken: {
          serviceAccountEmail: schedulerSa.email,
          scope: cfg.oauthScope
        }
      }
    })

    return {
      stage: cfg.sanitizedStage,
      imageMode: cfg.imageMode,
      stateBucket: cfg.state.bucketName,
      statePrefix: cfg.state.prefix,
      jobName: hunterJob.name,
      jobId: hunterJob.jobId,
      jobImage: hunterJob.image,
      jobServiceAccount: hunterJob.serviceAccount,
      schedulerName: schedulerJob.name,
      schedulerJobId: schedulerJob.jobId,
      schedulerState: schedulerJob.state,
      schedulerInvokerEmail: schedulerSa.email,
      schedulerTargetUri: runJobUri,
      resendSecretName: resendSecret.name
    }
  })
)
