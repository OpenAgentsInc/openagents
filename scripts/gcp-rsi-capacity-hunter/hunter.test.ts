import assert from "node:assert/strict"
import test from "node:test"
import {
  buildFlexStartInstanceBody,
  buildGrabNotificationEmail,
  buildTpuQueuedResourceBody,
  evaluateProfileGuard,
  makeInitialState,
  rolloverMonthIfNeeded,
  selectCandidates
} from "./hunter.ts"
import { CAPACITY_PROFILES, findProfile, isTpuQueuedResourceProfile } from "./profiles.ts"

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
  assert.match(items[0]?.value ?? "", /run-sarah-ironwood\.sh/)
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
      estMaxCostUsd: 15,
      maxRunSeconds: 10_800,
      loopId: "D6",
      outputGcs: "gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/runs/run-abc",
      notifiedGrab: true
    }
  })
  assert.match(email.subject, /GRABBED/)
  assert.match(email.subject, /Ironwood TPU7x/)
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
