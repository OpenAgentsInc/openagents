import assert from "node:assert/strict"
import test from "node:test"
import {
  ALCHEMY_GCP_REGION,
  ALCHEMY_STATE_BUCKET,
  ALCHEMY_STATE_PREFIX,
  buildHunterContainerEnv,
  buildRunJobRunUri,
  parseHunterImageMode,
  resolveHunterStageConfig
} from "./alchemy.config.ts"
import {
  buildFlexStartInstanceBody,
  buildGrabNotificationEmail,
  buildTpuQueuedResourceBody,
  evaluateProfileGuard,
  loadConfigFromEnv,
  makeInitialState,
  reconcileCompletedGrabCooldown,
  rolloverMonthIfNeeded,
  selectCandidates
} from "./hunter.ts"
import {
  CAPACITY_PROFILES,
  buildStartupScript,
  findProfile,
  isHoldOnExitProfile,
  isTpuQueuedResourceProfile
} from "./profiles.ts"

test("guard enforces MAX_ACTIVE_VMS across both running VMs and pending Flex-Start ops", () => {
  const now = new Date("2026-12-10T20:00:00Z")
  const state = makeInitialState(now)
  const tpu1t = findProfile("tpu7x-1t-sarah-surgery")!

  const blockedByRunning = evaluateProfileGuard({
    state,
    profile: tpu1t,
    activeVmCount: 1,
    maxActiveVms: 1,
    maxMonthlyUsd: 300,
    profileCooldownHours: 12,
    hasMatchingQueuedJob: false,
    forced: false,
    now
  })
  assert.equal(blockedByRunning.allowed, false)
  assert.match(blockedByRunning.reason, /max_active_vms_reached/)

  const blockedByPending = evaluateProfileGuard({
    state: {
      ...state,
      pendingOps: [
        {
          opName: "op-1",
          vmName: "oa-rsi-tpu1",
          runId: "r1",
          profileId: tpu1t.id,
          zone: tpu1t.zone,
          submittedAtIso: now.toISOString(),
          estMaxCostUsd: 15,
          loopId: "D6"
        }
      ]
    },
    profile: tpu1t,
    activeVmCount: 0,
    maxActiveVms: 1,
    maxMonthlyUsd: 300,
    profileCooldownHours: 12,
    hasMatchingQueuedJob: false,
    forced: false,
    now
  })
  assert.equal(blockedByPending.allowed, false)
})

test("guard enforces monthly USD budget cap and rolls over cleanly on new month", () => {
  const dec = new Date("2026-12-10T20:00:00Z")
  const jan = new Date("2027-01-01T00:05:00Z")
  const tpu4t = findProfile("tpu7x-4t-sarah-batch")!
  const nearCap = {
    ...makeInitialState(dec),
    monthEstimatedSpendUsd: 280
  }

  const denied = evaluateProfileGuard({
    state: nearCap,
    profile: tpu4t, // $36 max -> $316 > $300
    activeVmCount: 0,
    maxActiveVms: 1,
    maxMonthlyUsd: 300,
    profileCooldownHours: 12,
    hasMatchingQueuedJob: false,
    forced: false,
    now: dec
  })
  assert.equal(denied.allowed, false)
  assert.match(denied.reason, /monthly_budget_cap/)

  const rolled = rolloverMonthIfNeeded(nearCap, jan)
  assert.equal(rolled.monthKey, "2027-01")
  assert.equal(rolled.monthEstimatedSpendUsd, 0)
})

test("queue_only H100 profile skips when queue is empty and grabs when an org RSI job is queued", () => {
  const now = new Date("2026-12-10T20:00:00Z")
  const state = makeInitialState(now)

  const noQueue = selectCandidates({
    state,
    queuedJobs: [],
    activeVmCount: 0,
    config: {
      maxActiveVms: 1,
      maxMonthlyUsd: 300,
      profileCooldownHours: 12,
      forceProfileId: null
    },
    now
  })
  assert.ok(!noQueue.some((c) => c.profile.id === "h100-1g-voice-rsi"))
  assert.equal(noQueue[0]?.profile.id, "tpu7x-1t-sarah-surgery")

  const withQueue = selectCandidates({
    state,
    queuedJobs: [
      {
        jobId: "org-acme-voice-1",
        loopId: "D6-voice",
        title: "Acme Org Sarah Voice Prosody LoRA",
        preferredProfiles: ["h100-1g-voice-rsi"]
      }
    ],
    activeVmCount: 0,
    config: {
      maxActiveVms: 1,
      maxMonthlyUsd: 300,
      profileCooldownHours: 12,
      forceProfileId: null
    },
    now
  })
  assert.equal(withQueue[0]?.profile.id, "h100-1g-voice-rsi")
  assert.equal(withQueue[0]?.job?.jobId, "org-acme-voice-1")
})

test("Compute Engine Beta FLEX_START payload puts requestValidForDuration in params and hard auto-delete in scheduling", () => {
  const tpu1t = CAPACITY_PROFILES[0]!
  const body = buildFlexStartInstanceBody({
    project: "openagentsgemini",
    vmName: "oa-rsi-tpu7x-test",
    runId: "run-123",
    profile: tpu1t,
    serviceAccountEmail: "oa-mvp-automation@openagentsgemini.iam.gserviceaccount.com",
    bucket: "openagentsgemini-psionic-ergo-us",
    prefix: "rsi-capacity-hunter"
  }) as Record<string, Record<string, unknown>>

  assert.equal(
    (body["params"]?.["requestValidForDuration"] as { seconds: string })?.seconds,
    String(tpu1t.requestValidForSeconds)
  )
  assert.equal(body["scheduling"]?.["provisioningModel"], "FLEX_START")
  assert.equal(body["scheduling"]?.["instanceTerminationAction"], "DELETE")
  assert.equal(
    (body["scheduling"]?.["maxRunDuration"] as { seconds: string })?.seconds,
    String(tpu1t.maxRunSeconds)
  )
  const items = (body["metadata"]?.["items"] as Array<{ key: string; value: string }>) ?? []
  assert.equal(items[0]?.key, "startup-script")
  const script = items[0]?.value ?? ""
  assert.equal(tpu1t.holdOnExit, true)
  assert.equal(tpu1t.maxRunSeconds, 21_600)
  assert.match(script, /ready\.json/)
  assert.match(script, /run-tpu7x-next\.sh/)
  assert.match(script, /HOLD MODE ACTIVE/)
  assert.doesNotMatch(script, /sudo shutdown/)
  assert.doesNotMatch(script, /run-sarah-ironwood\.sh/)
})

test("all tpu7x-* profiles default to holdOnExit=true (6h) with zero shutdown on exit and ready.json verification", () => {
  const tpu7xProfiles = CAPACITY_PROFILES.filter((p) => p.machineType.startsWith("tpu7x-"))
  assert.ok(tpu7xProfiles.length >= 7)
  for (const profile of tpu7xProfiles) {
    assert.equal(profile.holdOnExit, true, `expected holdOnExit=true on ${profile.id}`)
    assert.equal(isHoldOnExitProfile(profile), true)
    assert.equal(profile.maxRunSeconds, 21_600, `expected 6h maxRunSeconds on ${profile.id}`)
    const script = buildStartupScript({
      profile,
      runId: "test-run-hold",
      bucket: "openagentsgemini-psionic-ergo-us",
      prefix: "rsi-capacity-hunter"
    })
    assert.doesNotMatch(script, /sudo shutdown/, `${profile.id} must never self-destruct on script exit`)
    assert.match(script, /lspci/)
    assert.match(script, /libtpu\.so/)
    assert.match(script, /zealot-v1\/bootstrap\//)
    assert.match(script, /ready\.json/)
    assert.match(script, /HOLD MODE ACTIVE/)
  }
})

test("non-zero exitCode clears profile cooldown while exitCode=0 preserves 12h cooldown", () => {
  const now = new Date("2026-12-23T19:00:00Z")
  const initialLastGrab = {
    "tpu7x-1t-sarah-surgery": "2026-12-23T16:00:47.717Z",
    "tpu7x-4t-sarah-batch": "2026-12-23T15:00:00.000Z"
  }

  const afterFailure = reconcileCompletedGrabCooldown({
    lastGrabByProfile: initialLastGrab,
    profileId: "tpu7x-1t-sarah-surgery",
    receipt: { exitCode: 127 }
  })
  assert.equal(afterFailure["tpu7x-1t-sarah-surgery"], undefined)
  assert.equal(afterFailure["tpu7x-4t-sarah-batch"], "2026-12-23T15:00:00.000Z")

  // Verify guard immediately allows re-hunting after cooldown reset
  const tpu1t = findProfile("tpu7x-1t-sarah-surgery")!
  const guardAfterReset = evaluateProfileGuard({
    state: { ...makeInitialState(now), lastGrabByProfile: afterFailure },
    profile: tpu1t,
    activeVmCount: 0,
    maxActiveVms: 1,
    maxMonthlyUsd: 300,
    profileCooldownHours: 12,
    hasMatchingQueuedJob: false,
    forced: false,
    now
  })
  assert.equal(guardAfterReset.allowed, true)

  const afterSuccess = reconcileCompletedGrabCooldown({
    lastGrabByProfile: initialLastGrab,
    profileId: "tpu7x-1t-sarah-surgery",
    receipt: { exitCode: 0 }
  })
  assert.equal(afterSuccess["tpu7x-1t-sarah-surgery"], "2026-12-23T16:00:47.717Z")
})

test("Resend notification email contains VM, zone, loop, SSH command, and GCS output", () => {
  const tpu1t = CAPACITY_PROFILES[0]!
  const state = { ...makeInitialState(), monthEstimatedSpendUsd: 15 }
  const email = buildGrabNotificationEmail({
    project: "openagentsgemini",
    profile: tpu1t,
    state,
    maxMonthlyUsd: 300,
    grab: {
      vmName: "oa-rsi-tpu7x-abc",
      runId: "run-abc",
      profileId: tpu1t.id,
      zone: tpu1t.zone,
      machineType: tpu1t.machineType,
      grabbedAtIso: "2026-12-10T20:00:00Z",
      estMaxCostUsd: 30,
      maxRunSeconds: 21_600,
      loopId: "D6",
      outputGcs: "gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/runs/run-abc",
      notifiedGrab: true
    }
  })
  assert.match(email.subject, /GRABBED/)
  assert.match(email.subject, /Ironwood TPU7x/)
  assert.match(email.text, /HOLD MODE: VM stays alive up to 6\.0h \(no shutdown on script exit\)/)
  assert.match(email.html, /HOLD MODE:/)
  assert.match(email.text, /gcloud compute ssh oa-rsi-tpu7x-abc --zone=us-central1-c/)
  assert.match(email.html, /rsi-capacity-hunter\/runs\/run-abc/)
})

test("Cloud TPU v2alpha1 QueuedResource Flex-Start profiles and expanded tpu7x zones match empirical allowlist", () => {
  const v5p = findProfile("tpu-v5p8-ue5a-flex")!
  assert.ok(v5p)
  assert.equal(isTpuQueuedResourceProfile(v5p), true)

  for (const requiredId of [
    "tpu7x-1t-uc1b-surgery",
    "tpu7x-1t-ue1b-surgery",
    "tpu7x-1t-ue5a-surgery",
    "tpu7x-1t-ew2a-surgery",
    "tpu-v5p8-ue5a-flex",
    "tpu-v6e8-uc1a-flex",
    "tpu-v6e8-ue5a-flex",
    "tpu-v6e8-ue5b-flex",
    "tpu-v6e8-ew4a-flex",
    "tpu-v6e4-uc1a-flex",
    "tpu-v6e4-ue5b-flex"
  ]) {
    assert.ok(findProfile(requiredId), `missing profile ${requiredId}`)
  }

  // Ensure unsupported TPU Flex-Start zone/type pairs are never registered
  for (const p of CAPACITY_PROFILES) {
    if (isTpuQueuedResourceProfile(p) && p.tpuAcceleratorType?.startsWith("v6e")) {
      assert.ok(!["us-east1-d", "us-central1-b", "us-west1-c"].includes(p.zone))
    }
    if (isTpuQueuedResourceProfile(p) && p.tpuAcceleratorType === "v5p-8") {
      assert.notEqual(p.zone, "europe-west4-b")
    }
  }

  const qrBody = buildTpuQueuedResourceBody({
    project: "openagentsgemini",
    vmName: "oa-rsi-v5p8-test",
    qrId: "oa-rsi-v5p8-test",
    runId: "run-qr-1",
    profile: v5p,
    serviceAccountEmail: "oa-mvp-automation@openagentsgemini.iam.gserviceaccount.com",
    bucket: "openagentsgemini-psionic-ergo-us",
    prefix: "rsi-capacity-hunter"
  }) as Record<string, unknown>

  assert.equal(qrBody["provisioningModel"], "FLEX_START")
  assert.deepEqual(qrBody["runDuration"], { maxRunDuration: `${v5p.maxRunSeconds}s` })
  assert.deepEqual(qrBody["queueingPolicy"], { validUntilDuration: `${v5p.requestValidForSeconds}s` })
  const spec = ((qrBody["tpu"] as Record<string, unknown>)?.["nodeSpec"] as Array<Record<string, unknown>>)?.[0]!
  assert.equal(spec["parent"], "projects/openagentsgemini/locations/us-east5-a")
  assert.equal(spec["nodeId"], "oa-rsi-v5p8-test")
  const node = spec["node"] as Record<string, unknown>
  assert.equal(node["acceleratorType"], "v5p-8")
  assert.equal(node["runtimeVersion"], "v2-alpha-tpuv5")
})

test("Alchemy stage config isolates dev vs prod resources and enforces MAX_ACTIVE_VMS, MAX_MONTHLY_USD, and RESEND_API_KEY secretKeyRef (#14679)", () => {
  const dev = resolveHunterStageConfig("dev")
  assert.equal(dev.isProd, false)
  assert.equal(dev.jobId, "oa-rsi-capacity-hunter-dev")
  assert.equal(dev.schedulerJobId, "oa-rsi-capacity-hunter-15m-dev")
  assert.equal(dev.schedulerAccountId, "oa-rsi-sched-dev")
  assert.equal(dev.runnerAccountId, "oa-rsi-hunter-dev")
  assert.equal(dev.manageRunnerSa, true)
  assert.equal(dev.maxActiveVms, 0)
  assert.equal(dev.maxMonthlyUsd, 10)
  assert.equal(dev.hunterGcsPrefix, "rsi-capacity-hunter-dev")
  assert.equal(dev.taskCount, 1)
  assert.equal(dev.maxRetries, 0)
  assert.equal(dev.timeout, "180s")
  assert.deepEqual(dev.limits, { cpu: "1", memory: "512Mi" })
  assert.equal(dev.schedule, "*/15 * * * *")
  assert.equal(dev.timeZone, "America/Chicago")
  assert.deepEqual(dev.state, {
    bucketName: ALCHEMY_STATE_BUCKET,
    prefix: ALCHEMY_STATE_PREFIX,
    location: ALCHEMY_GCP_REGION
  })

  const devEnv = buildHunterContainerEnv(dev, dev.resendSecretId)
  const devEnvByName = new Map(devEnv.map((entry) => [entry.name, entry]))
  assert.equal(devEnvByName.get("MAX_ACTIVE_VMS")?.value, "0")
  assert.equal(devEnvByName.get("MAX_MONTHLY_USD")?.value, "10")
  assert.equal(devEnvByName.get("HUNTER_GCS_PREFIX")?.value, "rsi-capacity-hunter-dev")
  assert.deepEqual(devEnvByName.get("RESEND_API_KEY")?.valueSource, {
    secretKeyRef: {
      secret: "openagents-resend-api-key",
      version: "latest"
    }
  })
  assert.equal(devEnvByName.get("RESEND_API_KEY")?.value, undefined)

  const prod = resolveHunterStageConfig("prod")
  assert.equal(prod.isProd, true)
  assert.equal(prod.jobId, "oa-rsi-capacity-hunter")
  assert.equal(prod.schedulerJobId, "oa-rsi-capacity-hunter-15m")
  assert.equal(prod.schedulerAccountId, "oa-rsi-sched-prod")
  assert.equal(prod.manageRunnerSa, false)
  assert.equal(prod.maxActiveVms, 1)
  assert.equal(prod.maxMonthlyUsd, 300)
  assert.equal(prod.hunterGcsPrefix, "rsi-capacity-hunter")

  const prodEnv = buildHunterContainerEnv(prod, prod.resendSecretId)
  const prodEnvByName = new Map(prodEnv.map((entry) => [entry.name, entry]))
  assert.equal(prodEnvByName.get("MAX_ACTIVE_VMS")?.value, "1")
  assert.equal(prodEnvByName.get("MAX_MONTHLY_USD")?.value, "300")
  assert.equal(prodEnvByName.get("HUNTER_ENABLED")?.value, "true")
  assert.deepEqual(prodEnvByName.get("RESEND_API_KEY")?.valueSource, {
    secretKeyRef: {
      secret: "openagents-resend-api-key",
      version: "latest"
    }
  })

  assert.equal(
    buildRunJobRunUri({
      location: prod.location,
      project: prod.project,
      jobId: prod.jobId
    }),
    "https://us-central1-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/openagentsgemini/jobs/oa-rsi-capacity-hunter:run"
  )

  assert.equal(parseHunterImageMode(undefined), "prebuilt")
  assert.equal(parseHunterImageMode("local"), "local")
  assert.throws(() => parseHunterImageMode("invalid"), /Invalid HUNTER_IMAGE_MODE/)
  assert.throws(() => resolveHunterStageConfig("prod", { maxMonthlyUsd: 5000 }), /Invalid MAX_MONTHLY_USD/)
  assert.throws(() => resolveHunterStageConfig("prod", { maxActiveVms: 9 }), /Invalid MAX_ACTIVE_VMS/)
})

test("loadConfigFromEnv honors MAX_ACTIVE_VMS=0 dry-run stage cap without clamping back to 1 (#14679)", () => {
  const parsedZero = loadConfigFromEnv([], {
    GCP_PROJECT: "openagentsgemini",
    HUNTER_GCS_PREFIX: "rsi-capacity-hunter-dev",
    MAX_ACTIVE_VMS: "0",
    MAX_MONTHLY_USD: "10",
    RESEND_API_KEY: "re_test_nonempty"
  })
  assert.equal(parsedZero.maxActiveVms, 0)
  assert.equal(parsedZero.maxMonthlyUsd, 10)
  assert.equal(parsedZero.prefix, "rsi-capacity-hunter-dev")
  assert.equal(parsedZero.resendApiKey, "re_test_nonempty")

  const candidates = selectCandidates({
    state: makeInitialState(new Date("2026-12-14T08:00:00Z")),
    queuedJobs: [],
    activeVmCount: 0,
    config: parsedZero
  })
  assert.equal(candidates.length, 0)
})
