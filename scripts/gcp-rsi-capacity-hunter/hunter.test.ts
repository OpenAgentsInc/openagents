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
  DEFAULT_MAX_MONTHLY_USD,
  buildFlexStartInstanceBody,
  buildGrabNotificationEmail,
  buildTpuQueuedResourceBody,
  evaluateProfileGuard,
  executeCandidateWaterfall,
  loadConfigFromEnv,
  makeInitialState,
  reconcileCompletedGrabCooldown,
  recordTierBackoff,
  rolloverMonthIfNeeded,
  selectCandidates
} from "./hunter.ts"
import {
  CAPACITY_PROFILES,
  MAX_FLEX_START_RUN_SECONDS,
  TPU7X_DURATION_WATERFALL,
  buildStartupScript,
  findProfile,
  isHoldOnExitProfile,
  isTpuQueuedResourceProfile,
  resolvePreferredSurgeryProfiles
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

test("guard enforces monthly USD budget cap and allows 7d tpu7x-standard-1t ($840) under $3,000 default", () => {
  const dec = new Date("2026-12-10T20:00:00Z")
  const jan = new Date("2027-01-01T00:05:00Z")
  const tpu1t = findProfile("tpu7x-1t-sarah-surgery")!
  const tpu4t = findProfile("tpu7x-4t-sarah-batch")!

  // Default $3,000/mo budget allows a full 7d (168h, $840) tpu7x-standard-1t grab even with $45 already spent
  const defaultCfg = loadConfigFromEnv([], {})
  assert.equal(defaultCfg.maxMonthlyUsd, DEFAULT_MAX_MONTHLY_USD)
  assert.equal(defaultCfg.maxMonthlyUsd, 3000)

  const stateWithSpend = { ...makeInitialState(dec), monthEstimatedSpendUsd: 45 }
  const allowed7d = evaluateProfileGuard({
    state: stateWithSpend,
    profile: tpu1t,
    activeVmCount: 0,
    maxActiveVms: 1,
    maxMonthlyUsd: defaultCfg.maxMonthlyUsd,
    profileCooldownHours: 12,
    hasMatchingQueuedJob: false,
    forced: false,
    estMaxCostUsdOverride: 840,
    now: dec
  })
  assert.equal(allowed7d.allowed, true)

  // Near cap: 7d ($840) is denied, but shorter tier (72h = $360) cascades cleanly
  const nearCap = {
    ...makeInitialState(dec),
    monthEstimatedSpendUsd: 2500
  }
  const denied7d = evaluateProfileGuard({
    state: nearCap,
    profile: tpu1t,
    activeVmCount: 0,
    maxActiveVms: 1,
    maxMonthlyUsd: 3000,
    profileCooldownHours: 12,
    hasMatchingQueuedJob: false,
    forced: false,
    estMaxCostUsdOverride: 840,
    now: dec
  })
  assert.equal(denied7d.allowed, false)
  assert.match(denied7d.reason, /monthly_budget_cap/)

  const cascadedCandidates = selectCandidates({
    state: nearCap,
    queuedJobs: [],
    activeVmCount: 0,
    config: {
      maxActiveVms: 1,
      maxMonthlyUsd: 3000,
      profileCooldownHours: 12,
      forceProfileId: null
    },
    now: dec
  })
  assert.equal(cascadedCandidates[0]?.profile.id, "tpu7x-1t-sarah-surgery")
  assert.equal(cascadedCandidates[0]?.tier.id, "72h")
  assert.equal(cascadedCandidates[0]?.effectiveEstMaxCostUsd, 360)

  const denied4t = evaluateProfileGuard({
    state: { ...makeInitialState(dec), monthEstimatedSpendUsd: 2950 },
    profile: tpu4t,
    activeVmCount: 0,
    maxActiveVms: 1,
    maxMonthlyUsd: 3000,
    profileCooldownHours: 12,
    hasMatchingQueuedJob: false,
    forced: false,
    estMaxCostUsdOverride: 108,
    now: dec
  })
  assert.equal(denied4t.allowed, false)
  assert.match(denied4t.reason, /monthly_budget_cap/)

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
      maxMonthlyUsd: 3000,
      profileCooldownHours: 12,
      forceProfileId: null
    },
    now
  })
  assert.ok(!noQueue.some((c) => c.profile.id === "h100-1g-voice-rsi"))
  assert.equal(noQueue[0]?.profile.id, "tpu7x-1t-sarah-surgery")
  assert.equal(noQueue[0]?.tier.id, "168h")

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
      maxMonthlyUsd: 3000,
      profileCooldownHours: 12,
      forceProfileId: null
    },
    now
  })
  assert.equal(withQueue[0]?.profile.id, "h100-1g-voice-rsi")
  assert.equal(withQueue[0]?.job?.jobId, "org-acme-voice-1")
})

test("Ironwood TPU7x duration waterfall cascades 168h -> 72h -> 24h -> 6h FLEX_START -> SPOT last resort across us-central1-c/b", () => {
  const now = new Date("2026-12-24T02:05:00Z")
  // Simulate our existing 6h VM finishing 6h after grab: tpu7x cooldownHours=0 must immediately re-hunt 168h!
  const state = {
    ...makeInitialState(now),
    monthEstimatedSpendUsd: 45,
    lastGrabByProfile: {
      "tpu7x-1t-sarah-surgery": "2026-12-23T20:01:08.621Z"
    }
  }

  const candidates = selectCandidates({
    state,
    queuedJobs: [],
    activeVmCount: 0,
    config: {
      maxActiveVms: 1,
      maxMonthlyUsd: 3000,
      profileCooldownHours: 12,
      forceProfileId: null
    },
    now
  })

  const tpu1tFlex = candidates.filter(
    (c) => c.profile.machineType === "tpu7x-standard-1t" && c.tier.provisioningModel === "FLEX_START"
  )
  assert.deepEqual(
    tpu1tFlex.map((c) => `${c.profile.zone}:${c.tier.id}:${c.effectiveMaxRunSeconds}`),
    [
      "us-central1-c:168h:604800",
      "us-central1-b:168h:604800",
      "us-central1-c:72h:259200",
      "us-central1-b:72h:259200",
      "us-central1-c:24h:86400",
      "us-central1-b:24h:86400",
      "us-central1-c:6h:21600",
      "us-central1-b:6h:21600"
    ]
  )

  // SPOT must appear strictly AFTER all FLEX_START durations for tpu7x
  let lastFlexIdx = -1
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i]!
    if (c.profile.machineType.startsWith("tpu7x-") && c.tier.provisioningModel === "FLEX_START") {
      lastFlexIdx = i
    }
  }
  const firstSpotIdx = candidates.findIndex(
    (c) => c.profile.machineType.startsWith("tpu7x-") && c.tier.provisioningModel === "SPOT"
  )
  assert.ok(lastFlexIdx >= 0 && firstSpotIdx > lastFlexIdx, "SPOT must be tried only after FLEX_START tiers")

  // Inter-tick slow DWS queue expiry backoff: if 168h expires in us-central1-c, next tick skips it cleanly
  const backedOffState = {
    ...state,
    tierBackoffUntil: recordTierBackoff(
      recordTierBackoff({}, "tpu7x-1t-sarah-surgery", "168h", now),
      "tpu7x-1t-uc1b-surgery",
      "168h",
      now
    )
  }
  const afterBackoff = selectCandidates({
    state: backedOffState,
    queuedJobs: [],
    activeVmCount: 0,
    config: {
      maxActiveVms: 1,
      maxMonthlyUsd: 3000,
      profileCooldownHours: 12,
      forceProfileId: null
    },
    now: new Date(now.getTime() + 15 * 60_000)
  })
  assert.equal(afterBackoff[0]?.profile.id, "tpu7x-1t-sarah-surgery")
  assert.equal(afterBackoff[0]?.tier.id, "72h")
})

test("executeCandidateWaterfall stops immediately after first successful grab or queued op (zero duplicate launches)", async () => {
  const now = new Date("2026-12-24T02:05:00Z")
  const candidates = selectCandidates({
    state: makeInitialState(now),
    queuedJobs: [],
    activeVmCount: 0,
    config: {
      maxActiveVms: 1,
      maxMonthlyUsd: 3000,
      profileCooldownHours: 12,
      forceProfileId: "tpu7x-1t-sarah-surgery"
    },
    now
  })
  assert.deepEqual(
    candidates.map((c) => c.tier.id),
    ["168h", "72h", "24h", "6h", "spot"]
  )

  // Case 1: 168h grabs immediately -> 72h, 24h, 6h, spot are NEVER attempted
  const immediate168 = await executeCandidateWaterfall({
    candidates,
    stockoutCountsByProfile: {},
    attemptCandidate: async (cand) => ({
      status: "grabbed",
      grab: {
        vmName: `oa-rsi-${cand.tier.id}`,
        runId: `run-${cand.tier.id}`,
        profileId: cand.profile.id,
        zone: cand.profile.zone,
        tierId: cand.tier.id,
        provisioningModel: cand.tier.provisioningModel,
        machineType: cand.profile.machineType,
        grabbedAtIso: now.toISOString(),
        estMaxCostUsd: cand.effectiveEstMaxCostUsd,
        maxRunSeconds: cand.effectiveMaxRunSeconds,
        loopId: cand.profile.rsiLoopId,
        outputGcs: "gs://bucket/run",
        notifiedGrab: true
      }
    })
  })
  assert.equal(immediate168.outcome?.status, "grabbed")
  assert.equal(immediate168.attempted.length, 1)
  assert.equal(immediate168.attempted[0]?.tierId, "168h")
  assert.equal(immediate168.attempted[0]?.maxRunSeconds, 604_800)

  // Case 2: 168h & 72h stock out, 24h queues -> stops immediately at 24h, NEVER tries 6h or spot
  const fallbackTo24 = await executeCandidateWaterfall({
    candidates,
    stockoutCountsByProfile: {},
    attemptCandidate: async (cand) => {
      if (cand.tier.id === "168h" || cand.tier.id === "72h") {
        return { status: "stockout", errorCode: "ZONE_RESOURCE_POOL_EXHAUSTED" }
      }
      return {
        status: "queued",
        pending: {
          opName: `op-${cand.tier.id}`,
          vmName: `oa-rsi-${cand.tier.id}`,
          runId: `run-${cand.tier.id}`,
          profileId: cand.profile.id,
          zone: cand.profile.zone,
          tierId: cand.tier.id,
          provisioningModel: cand.tier.provisioningModel,
          maxRunSeconds: cand.effectiveMaxRunSeconds,
          submittedAtIso: now.toISOString(),
          estMaxCostUsd: cand.effectiveEstMaxCostUsd,
          loopId: cand.profile.rsiLoopId
        }
      }
    }
  })
  assert.equal(fallbackTo24.outcome?.status, "queued")
  assert.deepEqual(
    fallbackTo24.attempted.map((a) => `${a.tierId}:${a.status}`),
    ["168h:stockout", "72h:stockout", "24h:queued"]
  )
  assert.equal(fallbackTo24.stockoutCountsByProfile["tpu7x-1t-sarah-surgery"], 2)

  // Case 3: all FLEX_START tiers stock out -> falls back to SPOT last resort and stops
  const fallbackToSpot = await executeCandidateWaterfall({
    candidates,
    stockoutCountsByProfile: {},
    attemptCandidate: async (cand) => {
      if (cand.tier.provisioningModel === "FLEX_START") {
        return { status: "stockout", errorCode: "ZONE_RESOURCE_POOL_EXHAUSTED" }
      }
      return {
        status: "grabbed",
        grab: {
          vmName: "oa-rsi-spot",
          runId: "run-spot",
          profileId: cand.profile.id,
          zone: cand.profile.zone,
          tierId: cand.tier.id,
          provisioningModel: "SPOT",
          machineType: cand.profile.machineType,
          grabbedAtIso: now.toISOString(),
          estMaxCostUsd: cand.effectiveEstMaxCostUsd,
          maxRunSeconds: cand.effectiveMaxRunSeconds,
          loopId: cand.profile.rsiLoopId,
          outputGcs: "gs://bucket/run-spot",
          notifiedGrab: true
        }
      }
    }
  })
  assert.equal(fallbackToSpot.outcome?.status, "grabbed")
  assert.deepEqual(
    fallbackToSpot.attempted.map((a) => `${a.tierId}:${a.provisioningModel}:${a.status}`),
    [
      "168h:FLEX_START:stockout",
      "72h:FLEX_START:stockout",
      "24h:FLEX_START:stockout",
      "6h:FLEX_START:stockout",
      "spot:SPOT:grabbed"
    ]
  )
})

test("Compute Engine Beta FLEX_START (7d) and SPOT payloads set scheduling correctly and omit requestValidForDuration on SPOT", () => {
  const tpu1t = CAPACITY_PROFILES[0]!
  const tier168h = TPU7X_DURATION_WATERFALL[0]!
  const tierSpot = TPU7X_DURATION_WATERFALL[TPU7X_DURATION_WATERFALL.length - 1]!

  const body = buildFlexStartInstanceBody({
    project: "openagentsgemini",
    vmName: "oa-rsi-tpu7x-test-168h",
    runId: "run-123",
    profile: tpu1t,
    tier: tier168h,
    serviceAccountEmail: "oa-mvp-automation@openagentsgemini.iam.gserviceaccount.com",
    bucket: "openagentsgemini-psionic-ergo-us",
    prefix: "rsi-capacity-hunter"
  }) as Record<string, Record<string, unknown>>

  assert.equal(
    (body["params"]?.["requestValidForDuration"] as { seconds: string })?.seconds,
    String(tier168h.requestValidForSeconds)
  )
  assert.equal(body["scheduling"]?.["provisioningModel"], "FLEX_START")
  assert.equal(body["scheduling"]?.["instanceTerminationAction"], "DELETE")
  assert.equal(
    (body["scheduling"]?.["maxRunDuration"] as { seconds: string })?.seconds,
    String(MAX_FLEX_START_RUN_SECONDS)
  )
  assert.equal(body["labels"]?.["rsi-tier"], "168h")
  const items = (body["metadata"]?.["items"] as Array<{ key: string; value: string }>) ?? []
  assert.equal(items[0]?.key, "startup-script")
  const script = items[0]?.value ?? ""
  assert.equal(tpu1t.holdOnExit, true)
  assert.equal(tpu1t.maxRunSeconds, 604_800)
  assert.match(script, /ready\.json/)
  assert.match(script, /gs:\/\/openagentsgemini-psionic-ergo-us\/zealot-v1\/bootstrap\/run-tpu7x-next\.sh/)
  assert.match(script, /HOLD MODE ACTIVE/)
  assert.doesNotMatch(script, /sudo shutdown/)
  assert.doesNotMatch(script, /run-sarah-ironwood\.sh/)

  const spotBody = buildFlexStartInstanceBody({
    project: "openagentsgemini",
    vmName: "oa-rsi-tpu7x-test-spot",
    runId: "run-spot",
    profile: tpu1t,
    tier: tierSpot,
    serviceAccountEmail: "oa-mvp-automation@openagentsgemini.iam.gserviceaccount.com",
    bucket: "openagentsgemini-psionic-ergo-us",
    prefix: "rsi-capacity-hunter"
  }) as Record<string, Record<string, unknown>>
  assert.equal(spotBody["params"], undefined, "SPOT payload must not include params.requestValidForDuration")
  assert.equal(spotBody["scheduling"]?.["provisioningModel"], "SPOT")
  assert.equal(spotBody["scheduling"]?.["instanceTerminationAction"], "DELETE")
  assert.equal((spotBody["scheduling"]?.["maxRunDuration"] as { seconds: string })?.seconds, "21600")
  assert.equal(spotBody["labels"]?.["rsi-tier"], "spot")
})

test("all tpu7x-* profiles default to holdOnExit=true (7d waterfall), exclude us-east5, and never shutdown on exit", () => {
  const tpu7xProfiles = CAPACITY_PROFILES.filter((p) => p.machineType.startsWith("tpu7x-"))
  assert.ok(tpu7xProfiles.length >= 4)
  for (const profile of tpu7xProfiles) {
    assert.ok(
      !profile.zone.startsWith("us-east5"),
      `tpu7x profile ${profile.id} must not target us-east5 (TPUS_PER_TPU_FAMILY=0)`
    )
    assert.equal(profile.holdOnExit, true, `expected holdOnExit=true on ${profile.id}`)
    assert.equal(isHoldOnExitProfile(profile), true)
    assert.equal(profile.maxRunSeconds, 604_800, `expected 7d (168h) maxRunSeconds on ${profile.id}`)
    assert.deepEqual(
      profile.durationWaterfall?.map((t) => t.id),
      ["168h", "72h", "24h", "6h", "spot"],
      `expected 168h->72h->24h->6h->spot waterfall on ${profile.id}`
    )
    const script = buildStartupScript({
      profile,
      runId: "test-run-hold",
      bucket: "openagentsgemini-psionic-ergo-us",
      prefix: "rsi-capacity-hunter"
    })
    assert.doesNotMatch(script, /sudo shutdown/, `${profile.id} must never self-destruct on script exit`)
    assert.match(script, /lspci/)
    assert.match(script, /libtpu\.so/)
    assert.match(script, /zealot-v1\/bootstrap\/run-tpu7x-next\.sh/)
    assert.match(script, /ready\.json/)
    assert.match(script, /HOLD MODE ACTIVE/)
  }

  // Also verify resolvePreferredSurgeryProfiles never returns removed us-east5 profiles
  const surgeryProfiles = resolvePreferredSurgeryProfiles("qwen4")
  assert.deepEqual(surgeryProfiles, ["tpu7x-1t-sarah-surgery", "tpu7x-1t-uc1b-surgery"])
  assert.equal(findProfile("tpu7x-1t-ue5a-surgery"), undefined)
  assert.equal(findProfile("tpu7x-4t-ue5a-batch"), undefined)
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
    maxMonthlyUsd: 3000,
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
  const state = { ...makeInitialState(), monthEstimatedSpendUsd: 885 }
  const email = buildGrabNotificationEmail({
    project: "openagentsgemini",
    profile: tpu1t,
    state,
    maxMonthlyUsd: 3000,
    grab: {
      vmName: "oa-rsi-tpu7x-168h-abc",
      runId: "run-abc",
      profileId: tpu1t.id,
      zone: tpu1t.zone,
      tierId: "168h",
      provisioningModel: "FLEX_START",
      machineType: tpu1t.machineType,
      grabbedAtIso: "2026-12-10T20:00:00Z",
      estMaxCostUsd: 840,
      maxRunSeconds: 604_800,
      loopId: "D6",
      outputGcs: "gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/runs/run-abc",
      notifiedGrab: true
    }
  })
  assert.match(email.subject, /GRABBED/)
  assert.match(email.subject, /Ironwood TPU7x/)
  assert.match(email.subject, /168h FLEX_START/)
  assert.match(
    email.text,
    /HOLD MODE \(FLEX_START\): VM stays alive up to 168\.0h \(no shutdown on script exit\)/
  )
  assert.match(email.html, /HOLD MODE \(FLEX_START\):/)
  assert.match(email.text, /gcloud compute ssh oa-rsi-tpu7x-168h-abc --zone=us-central1-c/)
  assert.match(email.html, /rsi-capacity-hunter\/runs\/run-abc/)
})

test("Cloud TPU v2alpha1 QueuedResource Flex-Start profiles and valid tpu7x zones match empirical allowlist", () => {
  const v5p = findProfile("tpu-v5p8-ue5a-flex")!
  assert.ok(v5p)
  assert.equal(isTpuQueuedResourceProfile(v5p), true)

  for (const requiredId of [
    "tpu7x-1t-sarah-surgery",
    "tpu7x-1t-uc1b-surgery",
    "tpu7x-1t-ue1b-surgery",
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
  assert.equal(prod.maxMonthlyUsd, 3000)
  assert.equal(prod.hunterGcsPrefix, "rsi-capacity-hunter")

  const prodEnv = buildHunterContainerEnv(prod, prod.resendSecretId)
  const prodEnvByName = new Map(prodEnv.map((entry) => [entry.name, entry]))
  assert.equal(prodEnvByName.get("MAX_ACTIVE_VMS")?.value, "1")
  assert.equal(prodEnvByName.get("MAX_MONTHLY_USD")?.value, "3000")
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
  assert.throws(() => resolveHunterStageConfig("prod", { maxMonthlyUsd: 50_000 }), /Invalid MAX_MONTHLY_USD/)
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
