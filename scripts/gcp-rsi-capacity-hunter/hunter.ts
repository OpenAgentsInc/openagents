/**
 * OpenAgents GCP DWS Flex-Start Capacity Hunter for RSI-as-a-Service & Sarah Continual Training.
 *
 * Runs cleanly inside a GCP Cloud Run Job (triggered every 15m by Cloud Scheduler) OR locally
 * via `node --experimental-strip-types scripts/gcp-rsi-capacity-hunter/hunter.ts`.
 *
 * Zero external npm dependencies (native Node 22+ fetch + GCP Compute/GCS REST APIs + Resend).
 *
 * Safety guardrails:
 *  - Hard MAX_ACTIVE_VMS ceiling (default 1) counting BOTH running hunter VMs and pending Flex-Start ops.
 *  - Hard MAX_MONTHLY_USD budget ceiling (default $300/mo inside the $1,500/mo project guard).
 *  - Hard hypervisor maxRunDuration + instanceTerminationAction=DELETE on every grabbed VM.
 *  - Profile cooldown (default 12h) + queue_only gating for always-available H100s so zero runaway burn.
 */
import { execFileSync } from "node:child_process"
import {
  CAPACITY_PROFILES,
  DEFAULT_FLEET_QUEUE_PREFIX,
  DEFAULT_GCS_BUCKET,
  DEFAULT_HUNTER_PREFIX,
  buildStartupScript,
  findProfile,
  isHoldOnExitProfile,
  isTpuQueuedResourceProfile,
  type CapacityProfile,
  type CapacityResourceKind,
  type QueuedRsiJob
} from "./profiles.ts"

export interface PendingFlexOp {
  readonly opName: string
  readonly vmName: string
  readonly runId: string
  readonly profileId: string
  readonly zone: string
  readonly resourceKind?: CapacityResourceKind
  readonly submittedAtIso: string
  readonly estMaxCostUsd: number
  readonly jobId?: string
  readonly jobTitle?: string
  readonly loopId: string
}

export interface ActiveGrabRecord {
  readonly vmName: string
  readonly runId: string
  readonly profileId: string
  readonly zone: string
  readonly resourceKind?: CapacityResourceKind
  readonly machineType: string
  readonly grabbedAtIso: string
  readonly estMaxCostUsd: number
  readonly maxRunSeconds: number
  readonly loopId: string
  readonly jobId?: string
  readonly jobTitle?: string
  readonly outputGcs: string
  readonly notifiedGrab: boolean
}

export interface HunterState {
  readonly paused: boolean
  readonly monthKey: string // YYYY-MM
  readonly monthEstimatedSpendUsd: number
  readonly lastRunAtIso: string | null
  readonly lastDailyDigestDate: string | null
  readonly pendingOps: ReadonlyArray<PendingFlexOp>
  readonly activeGrabs: ReadonlyArray<ActiveGrabRecord>
  readonly lastGrabByProfile: Readonly<Record<string, string>>
  readonly stockoutCountsByProfile: Readonly<Record<string, number>>
  readonly totalGrabs: number
}

export interface HunterConfig {
  readonly project: string
  readonly bucket: string
  readonly prefix: string
  readonly serviceAccountEmail: string
  readonly notifyEmail: string
  readonly fromEmail: string
  readonly resendApiKey: string
  readonly enabled: boolean
  readonly dryRun: boolean
  readonly maxActiveVms: number
  readonly maxMonthlyUsd: number
  readonly profileCooldownHours: number
  readonly forceProfileId: string | null
  readonly sendTestEmail: boolean
}

export interface GuardDecision {
  readonly allowed: boolean
  readonly reason: string
}

export interface SelectedCandidate {
  readonly profile: CapacityProfile
  readonly job?: QueuedRsiJob
  readonly reason: string
}

export function currentMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7)
}

export function makeInitialState(now = new Date()): HunterState {
  return {
    paused: false,
    monthKey: currentMonthKey(now),
    monthEstimatedSpendUsd: 0,
    lastRunAtIso: null,
    lastDailyDigestDate: null,
    pendingOps: [],
    activeGrabs: [],
    lastGrabByProfile: {},
    stockoutCountsByProfile: {},
    totalGrabs: 0
  }
}

export function rolloverMonthIfNeeded(state: HunterState, now = new Date()): HunterState {
  const mk = currentMonthKey(now)
  if (state.monthKey === mk) return state
  return {
    ...state,
    monthKey: mk,
    monthEstimatedSpendUsd: 0,
    stockoutCountsByProfile: {}
  }
}

export function reconcileCompletedGrabCooldown(opts: {
  readonly lastGrabByProfile: Readonly<Record<string, string>>
  readonly profileId: string
  readonly receipt: Readonly<Record<string, unknown>> | null
}): Record<string, string> {
  const next = { ...opts.lastGrabByProfile }
  if (!opts.receipt || opts.receipt["exitCode"] === undefined) {
    return next
  }
  const numericExit = Number(opts.receipt["exitCode"])
  if (!Number.isFinite(numericExit) || numericExit !== 0) {
    delete next[opts.profileId]
  }
  return next
}

export function evaluateProfileGuard(opts: {
  readonly state: HunterState
  readonly profile: CapacityProfile
  readonly activeVmCount: number
  readonly maxActiveVms: number
  readonly maxMonthlyUsd: number
  readonly profileCooldownHours: number
  readonly hasMatchingQueuedJob: boolean
  readonly forced: boolean
  readonly now?: Date
}): GuardDecision {
  const now = opts.now ?? new Date()
  if (opts.state.paused && !opts.forced) {
    return { allowed: false, reason: "hunter_paused_in_state" }
  }
  const inFlightTotal = opts.activeVmCount + opts.state.pendingOps.length
  if (inFlightTotal >= opts.maxActiveVms) {
    return {
      allowed: false,
      reason: `max_active_vms_reached (${inFlightTotal}/${opts.maxActiveVms})`
    }
  }
  if (opts.state.monthEstimatedSpendUsd + opts.profile.estMaxCostUsd > opts.maxMonthlyUsd) {
    return {
      allowed: false,
      reason: `monthly_budget_cap ($${opts.state.monthEstimatedSpendUsd.toFixed(2)} + $${opts.profile.estMaxCostUsd.toFixed(2)} > $${opts.maxMonthlyUsd.toFixed(2)})`
    }
  }
  if (opts.profile.triggerMode === "queue_only" && !opts.hasMatchingQueuedJob && !opts.forced) {
    return { allowed: false, reason: "queue_only_no_pending_job" }
  }
  if (!opts.hasMatchingQueuedJob && !opts.forced) {
    const lastIso = opts.state.lastGrabByProfile[opts.profile.id]
    if (lastIso) {
      const elapsedHrs = (now.getTime() - Date.parse(lastIso)) / 3_600_000
      if (Number.isFinite(elapsedHrs) && elapsedHrs < opts.profileCooldownHours) {
        return {
          allowed: false,
          reason: `cooldown_active (${elapsedHrs.toFixed(1)}h / ${opts.profileCooldownHours}h)`
        }
      }
    }
  }
  return { allowed: true, reason: "ok" }
}

export function selectCandidates(opts: {
  readonly state: HunterState
  readonly queuedJobs: ReadonlyArray<QueuedRsiJob>
  readonly activeVmCount: number
  readonly config: Pick<
    HunterConfig,
    "maxActiveVms" | "maxMonthlyUsd" | "profileCooldownHours" | "forceProfileId"
  >
  readonly now?: Date
}): ReadonlyArray<SelectedCandidate> {
  const now = opts.now ?? new Date()
  const out: Array<SelectedCandidate> = []
  const seen = new Set<string>()

  if (opts.config.forceProfileId) {
    const forced = findProfile(opts.config.forceProfileId)
    if (!forced) return []
    const g = evaluateProfileGuard({
      state: opts.state,
      profile: forced,
      activeVmCount: opts.activeVmCount,
      maxActiveVms: opts.config.maxActiveVms,
      maxMonthlyUsd: opts.config.maxMonthlyUsd,
      profileCooldownHours: opts.config.profileCooldownHours,
      hasMatchingQueuedJob: false,
      forced: true,
      now
    })
    return g.allowed ? [{ profile: forced, reason: "forced_profile" }] : []
  }

  // 1. Prioritize explicitly queued RSI / org-specific LoRA jobs first.
  for (const job of opts.queuedJobs) {
    for (const pid of job.preferredProfiles) {
      if (seen.has(pid)) continue
      const profile = findProfile(pid)
      if (!profile) continue
      const g = evaluateProfileGuard({
        state: opts.state,
        profile,
        activeVmCount: opts.activeVmCount,
        maxActiveVms: opts.config.maxActiveVms,
        maxMonthlyUsd: opts.config.maxMonthlyUsd,
        profileCooldownHours: opts.config.profileCooldownHours,
        hasMatchingQueuedJob: true,
        forced: false,
        now
      })
      if (g.allowed) {
        seen.add(pid)
        out.push({ profile, job, reason: `queued_job:${job.jobId}` })
      }
    }
  }

  // 2. Then hunt scarce opportunistic profiles (tpu7x-1t, tpu7x-4t, g4-rtx6000) in priority order.
  for (const profile of CAPACITY_PROFILES) {
    if (seen.has(profile.id)) continue
    const g = evaluateProfileGuard({
      state: opts.state,
      profile,
      activeVmCount: opts.activeVmCount,
      maxActiveVms: opts.config.maxActiveVms,
      maxMonthlyUsd: opts.config.maxMonthlyUsd,
      profileCooldownHours: opts.config.profileCooldownHours,
      hasMatchingQueuedJob: false,
      forced: false,
      now
    })
    if (g.allowed) {
      seen.add(profile.id)
      out.push({ profile, reason: "scarce_autograb" })
    }
  }

  return out
}

export function buildFlexStartInstanceBody(opts: {
  readonly project: string
  readonly vmName: string
  readonly runId: string
  readonly profile: CapacityProfile
  readonly serviceAccountEmail: string
  readonly bucket: string
  readonly prefix: string
  readonly job?: QueuedRsiJob
}): Record<string, unknown> {
  const { project, vmName, runId, profile, serviceAccountEmail, bucket, prefix, job } = opts
  const maxRunSec = Math.min(
    job?.maxRunSeconds ?? profile.maxRunSeconds,
    21_600 // hard safety ceiling: 6h max per hunter-grabbed VM
  )
  const startupScript = buildStartupScript({
    profile: { ...profile, maxRunSeconds: maxRunSec },
    runId,
    bucket,
    prefix,
    ...(job !== undefined ? { job } : {})
  })

  const sanitizeLabel = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "-")
      .slice(0, 60)

  return {
    name: vmName,
    machineType: `zones/${profile.zone}/machineTypes/${profile.machineType}`,
    labels: {
      "managed-by": "oa-rsi-capacity-hunter",
      "rsi-profile": sanitizeLabel(profile.id),
      "rsi-loop": sanitizeLabel(job?.loopId ?? profile.rsiLoopId),
      "rsi-run-id": sanitizeLabel(runId)
    },
    params: {
      requestValidForDuration: {
        seconds: String(profile.requestValidForSeconds)
      }
    },
    scheduling: {
      provisioningModel: "FLEX_START",
      instanceTerminationAction: "DELETE",
      maxRunDuration: {
        seconds: String(maxRunSec)
      },
      onHostMaintenance: "TERMINATE",
      automaticRestart: false
    },
    disks: [
      {
        boot: true,
        autoDelete: true,
        type: "PERSISTENT",
        initializeParams: {
          sourceImage: profile.sourceImage ?? "",
          diskSizeGb: String(profile.bootDiskSizeGb ?? 250),
          diskType: `zones/${profile.zone}/diskTypes/${profile.bootDiskType ?? "pd-balanced"}`
        }
      }
    ],
    networkInterfaces: [
      {
        network: `projects/${project}/global/networks/default`,
        accessConfigs: [{ name: "External NAT", type: "ONE_TO_ONE_NAT" }]
      }
    ],
    serviceAccounts: [
      {
        email: serviceAccountEmail,
        scopes: ["https://www.googleapis.com/auth/cloud-platform"]
      }
    ],
    metadata: {
      items: [
        {
          key: "startup-script",
          value: startupScript
        }
      ]
    }
  }
}

export function buildTpuQueuedResourceBody(opts: {
  readonly project: string
  readonly vmName: string
  readonly qrId: string
  readonly runId: string
  readonly profile: CapacityProfile
  readonly serviceAccountEmail: string
  readonly bucket: string
  readonly prefix: string
  readonly job?: QueuedRsiJob
}): Record<string, unknown> {
  const { project, vmName, qrId, runId, profile, serviceAccountEmail, bucket, prefix, job } = opts
  const maxRunSec = Math.min(job?.maxRunSeconds ?? profile.maxRunSeconds, 21_600)
  const jobWithQrEnv: QueuedRsiJob = {
    jobId: job?.jobId ?? "",
    loopId: job?.loopId ?? profile.rsiLoopId,
    title: job?.title ?? profile.displayName,
    preferredProfiles: job?.preferredProfiles ?? [profile.id],
    ...(job?.startupScriptUrl ? { startupScriptUrl: job.startupScriptUrl } : {}),
    ...(job?.maxRunSeconds ? { maxRunSeconds: job.maxRunSeconds } : {}),
    ...(job?.notifyEmail ? { notifyEmail: job.notifyEmail } : {}),
    extraEnv: {
      ...(job?.extraEnv ?? {}),
      OA_RSI_QR_ID: qrId
    }
  }
  const startupScript = buildStartupScript({
    profile: { ...profile, maxRunSeconds: maxRunSec },
    runId,
    bucket,
    prefix,
    job: jobWithQrEnv
  })
  const sanitizeLabel = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "-")
      .slice(0, 60)

  return {
    provisioningModel: "FLEX_START",
    runDuration: {
      maxRunDuration: `${maxRunSec}s`
    },
    queueingPolicy: {
      validUntilDuration: `${profile.requestValidForSeconds}s`
    },
    tpu: {
      nodeSpec: [
        {
          parent: `projects/${project}/locations/${profile.zone}`,
          nodeId: vmName,
          node: {
            acceleratorType: profile.tpuAcceleratorType ?? profile.machineType,
            runtimeVersion: profile.tpuRuntimeVersion ?? "v2-alpha-tpuv6e",
            networkConfig: {
              network: `projects/${project}/global/networks/default`,
              enableExternalIps: true
            },
            serviceAccount: {
              email: serviceAccountEmail,
              scope: ["https://www.googleapis.com/auth/cloud-platform"]
            },
            metadata: {
              "startup-script": startupScript
            },
            labels: {
              "managed-by": "oa-rsi-capacity-hunter",
              "rsi-profile": sanitizeLabel(profile.id),
              "rsi-loop": sanitizeLabel(job?.loopId ?? profile.rsiLoopId),
              "rsi-run-id": sanitizeLabel(runId)
            }
          }
        }
      ]
    }
  }
}

export function buildGrabNotificationEmail(opts: {
  readonly project: string
  readonly grab: ActiveGrabRecord
  readonly profile: CapacityProfile
  readonly state: HunterState
  readonly maxMonthlyUsd: number
}): { readonly subject: string; readonly text: string; readonly html: string } {
  const { project, grab, profile, state, maxMonthlyUsd } = opts
  const isTpuQr = isTpuQueuedResourceProfile(profile) || grab.resourceKind === "tpu_queued_resource"
  const holdOnExit = isHoldOnExitProfile(profile)
  const sshCmd = isTpuQr
    ? `gcloud compute tpus tpu-vm ssh ${grab.vmName} --zone=${grab.zone} --project=${project}`
    : `gcloud compute ssh ${grab.vmName} --zone=${grab.zone} --project=${project}`
  const deleteCmd = isTpuQr
    ? `gcloud alpha compute tpus queued-resources delete ${grab.vmName} --zone=${grab.zone} --project=${project} --force --async --quiet`
    : `gcloud compute instances delete ${grab.vmName} --zone=${grab.zone} --project=${project} --quiet`
  const workload = grab.jobTitle
    ? `${grab.jobTitle} (job ${grab.jobId}, loop ${grab.loopId})`
    : `${profile.rsiObjective} (loop ${grab.loopId})`
  const maxHrs = (grab.maxRunSeconds / 3600).toFixed(1)
  const lifecycleLineText = holdOnExit
    ? `Lifecycle:     HOLD MODE: VM stays alive up to ${maxHrs}h (no shutdown on script exit); hypervisor auto-delete at ${maxHrs}h`
    : `Auto-Delete:   ${maxHrs}h hard hypervisor limit (instanceTerminationAction=DELETE)`
  const lifecycleCellHtml = holdOnExit
    ? `<strong>HOLD MODE:</strong> VM stays alive up to ${maxHrs}h (no shutdown on script exit); hypervisor <code>DELETE</code> at ${maxHrs}h`
    : `${maxHrs}h (<code>instanceTerminationAction=DELETE</code>)`

  const subject = `[OpenAgents RSI] GRABBED ${profile.displayName} (${grab.zone}) — ${grab.loopId}`
  const text = [
    `OpenAgents GCP RSI Capacity Hunter grabbed Flex-Start capacity!`,
    ``,
    `Device:        ${profile.displayName} (${grab.machineType})`,
    `Accelerator:   ${profile.acceleratorSummary}`,
    `Zone / VM:     ${grab.zone} / ${grab.vmName}`,
    `RSI Loop:      ${grab.loopId}`,
    `Workload:      ${workload}`,
    lifecycleLineText,
    `Est. Max Cost: $${grab.estMaxCostUsd.toFixed(2)} (Month total: $${state.monthEstimatedSpendUsd.toFixed(2)} / $${maxMonthlyUsd.toFixed(2)})`,
    `GCS Output:    ${grab.outputGcs}`,
    ``,
    `SSH into live node:`,
    `  ${sshCmd}`,
    ``,
    `Kill early if needed:`,
    `  ${deleteCmd}`
  ].join("\n")

  const html = `
<div style="font-family:'Psionic Sans',sans-serif;max-width:640px;color:#111;">
  <h2 style="margin:0 0 12px;">Flex-Start Capacity Grabbed: ${profile.displayName}</h2>
  <p style="margin:0 0 14px;color:#333;">OpenAgents RSI Capacity Hunter secured a live slot in <strong>${grab.zone}</strong> and launched your workload automatically.</p>
  <table style="border-collapse:collapse;width:100%;font-size:14px;margin-bottom:16px;">
    <tr><td style="padding:6px 8px;border-bottom:1px solid #eee;color:#666;">VM / Machine</td><td style="padding:6px 8px;border-bottom:1px solid #eee;"><code>${grab.vmName}</code> (<code>${grab.machineType}</code>)</td></tr>
    <tr><td style="padding:6px 8px;border-bottom:1px solid #eee;color:#666;">Accelerator</td><td style="padding:6px 8px;border-bottom:1px solid #eee;">${profile.acceleratorSummary}</td></tr>
    <tr><td style="padding:6px 8px;border-bottom:1px solid #eee;color:#666;">RSI Loop & Workload</td><td style="padding:6px 8px;border-bottom:1px solid #eee;"><strong>${grab.loopId}</strong> — ${workload}</td></tr>
    <tr><td style="padding:6px 8px;border-bottom:1px solid #eee;color:#666;">Lifecycle</td><td style="padding:6px 8px;border-bottom:1px solid #eee;">${lifecycleCellHtml}</td></tr>
    <tr><td style="padding:6px 8px;border-bottom:1px solid #eee;color:#666;">Budget Guard</td><td style="padding:6px 8px;border-bottom:1px solid #eee;">~$${grab.estMaxCostUsd.toFixed(2)} max · Month: $${state.monthEstimatedSpendUsd.toFixed(2)} / $${maxMonthlyUsd.toFixed(2)}</td></tr>
    <tr><td style="padding:6px 8px;border-bottom:1px solid #eee;color:#666;">GCS Artifacts</td><td style="padding:6px 8px;border-bottom:1px solid #eee;"><code>${grab.outputGcs}</code></td></tr>
  </table>
  <p style="margin:0 0 6px;font-size:13px;color:#555;"><strong>SSH:</strong></p>
  <pre style="background:#f5f5f5;padding:10px;border-radius:6px;font-size:12px;overflow:auto;">${sshCmd}</pre>
  <p style="margin:12px 0 6px;font-size:13px;color:#555;"><strong>Terminate early:</strong></p>
  <pre style="background:#f5f5f5;padding:10px;border-radius:6px;font-size:12px;overflow:auto;">${deleteCmd}</pre>
</div>`

  return { subject, text, html }
}

// ---- GCP REST + Resend Runtime Helpers ----

async function getGcpAccessToken(): Promise<string> {
  // 1. Metadata server (fast path inside GCP Cloud Run Job / GCE VM)
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1500)
    const res = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
        signal: controller.signal
      }
    )
    clearTimeout(timer)
    if (res.ok) {
      const json = (await res.json()) as { access_token?: string }
      if (json.access_token) return json.access_token
    }
  } catch {
    // Not running on GCP metadata server; fall back to local gcloud ADC.
  }

  const token = execFileSync("gcloud", ["auth", "print-access-token"], {
    encoding: "utf8",
    timeout: 15_000
  }).trim()
  if (!token) throw new Error("Failed to obtain GCP access token")
  return token
}

async function gcsReadJson<T>(token: string, bucket: string, objectPath: string): Promise<T | null> {
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}?alt=media`
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (res.status === 404) return null
  if (!res.ok) {
    throw new Error(`GCS read ${objectPath} failed: HTTP ${res.status} ${await res.text()}`)
  }
  return (await res.json()) as T
}

async function gcsWriteJson(
  token: string,
  bucket: string,
  objectPath: string,
  data: unknown
): Promise<void> {
  const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(objectPath)}`
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(data, null, 2)
  })
  if (!res.ok) {
    throw new Error(`GCS write ${objectPath} failed: HTTP ${res.status} ${await res.text()}`)
  }
}

async function gcsListQueuedJobs(
  token: string,
  bucket: string,
  prefix: string
): Promise<Array<{ readonly objectName: string; readonly job: QueuedRsiJob }>> {
  const prefixes = [`${prefix}/queue/`, `${DEFAULT_FLEET_QUEUE_PREFIX}/`]
  const jobs: Array<{ readonly objectName: string; readonly job: QueuedRsiJob }> = []
  const seenIds = new Set<string>()
  for (const queuePrefix of prefixes) {
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o?prefix=${encodeURIComponent(queuePrefix)}`
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) continue
    const json = (await res.json()) as { items?: Array<{ name: string }> }
    const items = (json.items ?? []).filter((it) => it.name.endsWith(".json"))
    for (const it of items) {
      try {
        const parsed = await gcsReadJson<QueuedRsiJob>(token, bucket, it.name)
        if (parsed && parsed.jobId && Array.isArray(parsed.preferredProfiles) && !seenIds.has(parsed.jobId)) {
          seenIds.add(parsed.jobId)
          jobs.push({ objectName: it.name, job: parsed })
        }
      } catch {
        // Skip malformed queue item
      }
    }
  }
  return jobs
}

async function gcsDeleteObject(token: string, bucket: string, objectPath: string): Promise<void> {
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}`
  await fetch(url, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } })
}

async function listHunterVms(
  token: string,
  project: string,
  zones: ReadonlyArray<string>
): Promise<Array<{ readonly name: string; readonly zone: string; readonly status: string }>> {
  const uniqueZones = [...new Set(zones)]
  const found: Array<{ readonly name: string; readonly zone: string; readonly status: string }> = []
  for (const zone of uniqueZones) {
    const filter = encodeURIComponent("labels.managed-by=oa-rsi-capacity-hunter")
    const url = `https://compute.googleapis.com/compute/beta/projects/${project}/zones/${zone}/instances?filter=${filter}`
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) continue
    const json = (await res.json()) as { items?: Array<{ name: string; status: string }> }
    for (const vm of json.items ?? []) {
      found.push({ name: vm.name, zone, status: vm.status })
    }
  }
  return found
}

async function getZoneOperation(
  token: string,
  project: string,
  zone: string,
  opName: string
): Promise<{
  readonly status: string
  readonly errorCode: string | null
  readonly errorMessage: string | null
}> {
  const url = `https://compute.googleapis.com/compute/beta/projects/${project}/zones/${zone}/operations/${encodeURIComponent(opName)}`
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (!res.ok) {
    return { status: "DONE", errorCode: `HTTP_${res.status}`, errorMessage: await res.text() }
  }
  const json = (await res.json()) as {
    status?: string
    error?: { errors?: Array<{ code?: string; message?: string }> }
  }
  const firstErr = json.error?.errors?.[0]
  return {
    status: json.status ?? "PENDING",
    errorCode: firstErr?.code ?? null,
    errorMessage: firstErr?.message ?? null
  }
}

async function deleteInstance(
  token: string,
  project: string,
  zone: string,
  vmName: string
): Promise<void> {
  const url = `https://compute.googleapis.com/compute/beta/projects/${project}/zones/${zone}/instances/${encodeURIComponent(vmName)}`
  await fetch(url, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } })
}

interface TpuQrSummary {
  readonly qrId: string
  readonly nodeId: string
  readonly zone: string
  readonly state: string
}

async function listHunterTpuQueuedResources(
  token: string,
  project: string,
  zones: ReadonlyArray<string>
): Promise<Array<TpuQrSummary>> {
  const uniqueZones = [...new Set(zones)]
  const found: Array<TpuQrSummary> = []
  for (const zone of uniqueZones) {
    const url = `https://tpu.googleapis.com/v2alpha1/projects/${project}/locations/${zone}/queuedResources`
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) continue
    const json = (await res.json()) as {
      queuedResources?: Array<{
        name?: string
        state?: { state?: string }
        tpu?: {
          nodeSpec?: Array<{
            nodeId?: string
            node?: { labels?: Record<string, string> }
          }>
        }
      }>
    }
    for (const qr of json.queuedResources ?? []) {
      const spec = qr.tpu?.nodeSpec?.[0]
      if (spec?.node?.labels?.["managed-by"] !== "oa-rsi-capacity-hunter") continue
      const qrId = (qr.name ?? "").split("/").pop() ?? ""
      if (!qrId) continue
      found.push({
        qrId,
        nodeId: spec.nodeId ?? qrId,
        zone,
        state: qr.state?.state ?? "STATE_UNSPECIFIED"
      })
    }
  }
  return found
}

async function deleteTpuQueuedResource(
  token: string,
  project: string,
  zone: string,
  qrId: string
): Promise<void> {
  const url = `https://tpu.googleapis.com/v2alpha1/projects/${project}/locations/${zone}/queuedResources/${encodeURIComponent(qrId)}?force=true`
  await fetch(url, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } })
}

async function sendResendEmail(opts: {
  readonly apiKey: string
  readonly from: string
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly html: string
}): Promise<{ readonly sent: boolean; readonly id?: string; readonly error?: string }> {
  if (!opts.apiKey) {
    return { sent: false, error: "RESEND_API_KEY not configured" }
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: opts.from,
      to: [opts.to],
      subject: opts.subject,
      text: opts.text,
      html: opts.html
    })
  })
  if (!res.ok) {
    return { sent: false, error: `HTTP ${res.status}: ${await res.text()}` }
  }
  const json = (await res.json()) as { id?: string }
  return json.id !== undefined ? { sent: true, id: json.id } : { sent: true }
}

export function loadConfigFromEnv(
  argv: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>> = process.env
): HunterConfig {
  const hasFlag = (flag: string) => argv.includes(flag)
  const flagVal = (flag: string): string | null => {
    const idx = argv.indexOf(flag)
    return idx >= 0 && argv[idx + 1] ? argv[idx + 1]! : null
  }
  const rawMaxActive = env["MAX_ACTIVE_VMS"]
  const parsedMaxActive =
    rawMaxActive !== undefined && rawMaxActive.trim() !== ""
      ? Number(rawMaxActive)
      : Number.NaN
  const maxActiveVms =
    Number.isFinite(parsedMaxActive) && parsedMaxActive >= 0
      ? Math.floor(parsedMaxActive)
      : 1

  const rawMaxMonthly = env["MAX_MONTHLY_USD"]
  const parsedMaxMonthly =
    rawMaxMonthly !== undefined && rawMaxMonthly.trim() !== ""
      ? Number(rawMaxMonthly)
      : Number.NaN
  const maxMonthlyUsd =
    Number.isFinite(parsedMaxMonthly) && parsedMaxMonthly >= 0
      ? parsedMaxMonthly
      : 300

  const rawCooldown = env["PROFILE_COOLDOWN_HOURS"]
  const parsedCooldown =
    rawCooldown !== undefined && rawCooldown.trim() !== ""
      ? Number(rawCooldown)
      : Number.NaN
  const profileCooldownHours =
    Number.isFinite(parsedCooldown) && parsedCooldown >= 0 ? parsedCooldown : 12

  return {
    project: (env["GCP_PROJECT"] ?? "openagentsgemini").trim(),
    bucket: (env["HUNTER_GCS_BUCKET"] ?? DEFAULT_GCS_BUCKET).trim(),
    prefix: (env["HUNTER_GCS_PREFIX"] ?? DEFAULT_HUNTER_PREFIX).trim(),
    serviceAccountEmail: (
      env["HUNTER_VM_SERVICE_ACCOUNT"] ??
      "oa-mvp-automation@openagentsgemini.iam.gserviceaccount.com"
    ).trim(),
    notifyEmail: (env["HUNTER_NOTIFY_EMAIL"] ?? "chris@openagents.com").trim(),
    fromEmail: (
      env["HUNTER_FROM_EMAIL"] ?? "OpenAgents RSI <no-reply@openagents.com>"
    ).trim(),
    resendApiKey: (
      env["RESEND_API_KEY"] ??
      env["OA_RESEND_API_KEY"] ??
      ""
    ).trim(),
    enabled: (env["HUNTER_ENABLED"] ?? "true").toLowerCase() !== "false",
    dryRun: hasFlag("--dry-run") || env["HUNTER_DRY_RUN"] === "true",
    maxActiveVms,
    maxMonthlyUsd,
    profileCooldownHours,
    forceProfileId: flagVal("--force-profile") ?? (env["FORCE_PROFILE_ID"]?.trim() || null),
    sendTestEmail: hasFlag("--send-test-email") || env["SEND_TEST_EMAIL"] === "true"
  }
}

export async function runHunterTick(config: HunterConfig): Promise<void> {
  const now = new Date()
  console.log(
    `[oa-rsi-capacity-hunter] tick at ${now.toISOString()} project=${config.project} dryRun=${config.dryRun} maxActive=${config.maxActiveVms} budget=$${config.maxMonthlyUsd}/mo resendKeyLoaded=${config.resendApiKey.length > 0} state=gs://${config.bucket}/${config.prefix}/state.json`
  )

  if (config.sendTestEmail) {
    const emailRes = await sendResendEmail({
      apiKey: config.resendApiKey,
      from: config.fromEmail,
      to: config.notifyEmail,
      subject: "[OpenAgents RSI] GCP Flex-Start Capacity Hunter is LIVE",
      text: [
        "OpenAgents GCP Flex-Start Capacity Hunter is deployed and scheduled (every 15 min in us-central1).",
        "",
        `Monitored Scarce Profiles (auto-grab):`,
        ...CAPACITY_PROFILES.filter((p) => p.triggerMode === "scarce_autograb").map(
          (p) => `  - ${p.id}: ${p.displayName} in ${p.zone} (${p.rsiLoopId}, max ${(p.maxRunSeconds / 3600).toFixed(1)}h, ~$${p.estMaxCostUsd})`
        ),
        "",
        `Queue-Driven Profiles (auto-grab when job JSON is added to gs://${config.bucket}/${config.prefix}/queue/):`,
        ...CAPACITY_PROFILES.filter((p) => p.triggerMode === "queue_only").map(
          (p) => `  - ${p.id}: ${p.displayName} in ${p.zone} (${p.rsiLoopId}, max ${(p.maxRunSeconds / 3600).toFixed(1)}h, ~$${p.estMaxCostUsd})`
        ),
        "",
        `Guardrails: MAX_ACTIVE_VMS=${config.maxActiveVms}, MAX_MONTHLY_USD=$${config.maxMonthlyUsd}, PROFILE_COOLDOWN_HOURS=${config.profileCooldownHours}h.`,
        `State ledger: gs://${config.bucket}/${config.prefix}/state.json`
      ].join("\n"),
      html: `<div style="font-family:'Psionic Sans',sans-serif;max-width:640px;color:#111;">
        <h2 style="margin:0 0 10px;">OpenAgents GCP RSI Capacity Hunter is Live</h2>
        <p>Running every 15 minutes in <code>${config.project}</code> (<code>us-central1</code>) watching for DWS Flex-Start capacity across our RSI-as-a-Service &amp; Sarah Voice Coding profiles.</p>
        <ul>
          ${CAPACITY_PROFILES.map((p) => `<li><strong>${p.displayName}</strong> (<code>${p.zone}</code>) — <em>${p.triggerMode === "scarce_autograb" ? "auto-grab" : "queue-driven"}</em> · Loop <code>${p.rsiLoopId}</code></li>`).join("")}
        </ul>
        <p style="font-size:13px;color:#555;">Guardrails: max <strong>${config.maxActiveVms}</strong> active VM · budget cap <strong>$${config.maxMonthlyUsd}/mo</strong> · hard hypervisor auto-delete on every grab · state at <code>gs://${config.bucket}/${config.prefix}/state.json</code>.</p>
      </div>`
    })
    console.log("[oa-rsi-capacity-hunter] test email result:", JSON.stringify(emailRes))
    if (!emailRes.sent) {
      throw new Error(`Failed to send test email: ${emailRes.error}`)
    }
    if (config.dryRun) return
  }

  if (!config.enabled) {
    console.log("[oa-rsi-capacity-hunter] HUNTER_ENABLED=false; exiting.")
    return
  }

  const token = await getGcpAccessToken()
  const statePath = `${config.prefix}/state.json`
  const loadedState =
    (await gcsReadJson<HunterState>(token, config.bucket, statePath)) ?? makeInitialState(now)
  let state = rolloverMonthIfNeeded(loadedState, now)

  const gceZones = CAPACITY_PROFILES.filter((p) => !isTpuQueuedResourceProfile(p)).map((p) => p.zone)
  const tpuQrZones = CAPACITY_PROFILES.filter((p) => isTpuQueuedResourceProfile(p)).map((p) => p.zone)
  const liveVms = await listHunterVms(token, config.project, gceZones)
  const liveQrs = await listHunterTpuQueuedResources(token, config.project, tpuQrZones)

  // 1. Reap any TERMINATED hunter GCE tombstones or FAILED/SUSPENDED TPU QueuedResources cleanly.
  // Skip project-wide reaping when MAX_ACTIVE_VMS === 0 (isolated non-prod dry-run stages).
  if (config.maxActiveVms > 0) {
    for (const vm of liveVms.filter((v) => v.status === "TERMINATED" || v.status === "STOPPED")) {
      console.log(`[oa-rsi-capacity-hunter] Reaping terminated VM ${vm.name} (${vm.zone})`)
      if (!config.dryRun) {
        await deleteInstance(token, config.project, vm.zone, vm.name)
      }
    }
    for (const qr of liveQrs.filter((q) => q.state === "FAILED" || q.state === "SUSPENDED")) {
      console.log(`[oa-rsi-capacity-hunter] Reaping ${qr.state} TPU QueuedResource ${qr.qrId} (${qr.zone})`)
      if (!config.dryRun) {
        await deleteTpuQueuedResource(token, config.project, qr.zone, qr.qrId)
      }
    }
  }
  const runningVms = [
    ...liveVms.filter((v) => v.status !== "TERMINATED" && v.status !== "STOPPED"),
    ...liveQrs
      .filter((q) => q.state === "ACTIVE" || q.state === "PROVISIONING")
      .map((q) => ({ name: q.nodeId, zone: q.zone, status: q.state }))
  ]
  const qrById = new Map(liveQrs.map((q) => [q.qrId, q]))

  // 2. Reconcile pending Flex-Start operations from previous ticks.
  const stillPending: Array<PendingFlexOp> = []
  let activeGrabs = [...state.activeGrabs]
  let lastGrabByProfile: Record<string, string> = { ...state.lastGrabByProfile }
  const stockoutCountsByProfile = { ...state.stockoutCountsByProfile }
  let monthEstimatedSpendUsd = state.monthEstimatedSpendUsd
  let totalGrabs = state.totalGrabs

  for (const op of state.pendingOps) {
    let opStatus: { status: string; errorCode: string | null; errorMessage: string | null }
    if (op.resourceKind === "tpu_queued_resource") {
      const qr = qrById.get(op.opName)
      if (!qr) {
        opStatus = { status: "DONE", errorCode: "QR_NOT_FOUND_OR_EXPIRED", errorMessage: "QueuedResource expired or deleted" }
      } else if (qr.state === "ACTIVE") {
        opStatus = { status: "DONE", errorCode: null, errorMessage: null }
      } else if (qr.state === "FAILED" || qr.state === "SUSPENDED") {
        opStatus = { status: "DONE", errorCode: `TPU_QR_${qr.state}`, errorMessage: `QueuedResource entered ${qr.state}` }
      } else {
        opStatus = { status: qr.state, errorCode: null, errorMessage: null }
      }
    } else {
      opStatus = await getZoneOperation(token, config.project, op.zone, op.opName)
    }
    if (opStatus.status !== "DONE") {
      stillPending.push(op)
      console.log(
        `[oa-rsi-capacity-hunter] Flex-Start op ${op.opName} (${op.profileId}) still ${opStatus.status}`
      )
      continue
    }
    if (opStatus.errorCode) {
      stockoutCountsByProfile[op.profileId] = (stockoutCountsByProfile[op.profileId] ?? 0) + 1
      console.log(
        `[oa-rsi-capacity-hunter] Pending op ${op.opName} (${op.profileId}) ended with ${opStatus.errorCode}: ${opStatus.errorMessage ?? ""}`
      )
      continue
    }
    // Capacity GRABBED!
    const profile = findProfile(op.profileId)
    if (!profile) continue
    const grab: ActiveGrabRecord = {
      vmName: op.vmName,
      runId: op.runId,
      profileId: op.profileId,
      zone: op.zone,
      resourceKind: op.resourceKind ?? "gce_instance",
      machineType: profile.machineType,
      grabbedAtIso: now.toISOString(),
      estMaxCostUsd: op.estMaxCostUsd,
      maxRunSeconds: profile.maxRunSeconds,
      loopId: op.loopId,
      ...(op.jobId ? { jobId: op.jobId } : {}),
      ...(op.jobTitle ? { jobTitle: op.jobTitle } : {}),
      outputGcs: `gs://${config.bucket}/${config.prefix}/runs/${op.runId}`,
      notifiedGrab: true
    }
    activeGrabs.push(grab)
    lastGrabByProfile[op.profileId] = now.toISOString()
    monthEstimatedSpendUsd += op.estMaxCostUsd
    totalGrabs += 1

    const nextStatePreview: HunterState = {
      ...state,
      monthEstimatedSpendUsd,
      totalGrabs
    }
    const email = buildGrabNotificationEmail({
      project: config.project,
      grab,
      profile,
      state: nextStatePreview,
      maxMonthlyUsd: config.maxMonthlyUsd
    })
    const emailRes = await sendResendEmail({
      apiKey: config.resendApiKey,
      from: config.fromEmail,
      to: config.notifyEmail,
      ...email
    })
    console.log(
      `[oa-rsi-capacity-hunter] GRABBED ${op.vmName} (${op.profileId}); email=${JSON.stringify(emailRes)}`
    )
  }

  // 3. Detect completed grabs (no longer in runningVms) and send completion email with receipt.
  const stillActiveGrabs: Array<ActiveGrabRecord> = []
  const runningNames = new Set(runningVms.map((v) => v.name))
  for (const grab of activeGrabs) {
    if (runningNames.has(grab.vmName)) {
      stillActiveGrabs.push(grab)
      continue
    }
    const receiptPath = `${config.prefix}/runs/${grab.runId}/receipt.json`
    const receipt = await gcsReadJson<Record<string, unknown>>(token, config.bucket, receiptPath)
    const exitCode = receipt?.["exitCode"] ?? "unknown"
    const hadCooldown = Boolean(lastGrabByProfile[grab.profileId])
    lastGrabByProfile = reconcileCompletedGrabCooldown({
      lastGrabByProfile,
      profileId: grab.profileId,
      receipt
    })
    if (hadCooldown && !lastGrabByProfile[grab.profileId]) {
      console.log(
        `[oa-rsi-capacity-hunter] Cleared 12h cooldown for ${grab.profileId} after failed run ${grab.runId} (exitCode=${String(exitCode)})`
      )
    }
    await sendResendEmail({
      apiKey: config.resendApiKey,
      from: config.fromEmail,
      to: config.notifyEmail,
      subject: `[OpenAgents RSI] COMPLETED ${grab.profileId} (${grab.vmName}) — exit=${String(exitCode)}`,
      text: [
        `Flex-Start VM ${grab.vmName} (${grab.zone}) has completed and terminated cleanly.`,
        `Loop: ${grab.loopId}`,
        `Exit Code: ${String(exitCode)}`,
        `Artifacts: ${grab.outputGcs}`,
        receipt ? `\nReceipt:\n${JSON.stringify(receipt, null, 2)}` : ""
      ].join("\n"),
      html: `<div style="font-family:'Psionic Sans',sans-serif;max-width:640px;">
        <h3>RSI Flex-Start Run Completed: <code>${grab.vmName}</code></h3>
        <p>Loop: <strong>${grab.loopId}</strong> · Exit Code: <strong>${String(exitCode)}</strong></p>
        <p>Artifacts: <code>${grab.outputGcs}</code></p>
        ${receipt ? `<pre style="background:#f5f5f5;padding:10px;border-radius:6px;font-size:12px;">${JSON.stringify(receipt, null, 2)}</pre>` : ""}
      </div>`
    })
  }

  state = {
    ...state,
    lastRunAtIso: now.toISOString(),
    monthEstimatedSpendUsd,
    totalGrabs,
    pendingOps: stillPending,
    activeGrabs: stillActiveGrabs,
    lastGrabByProfile,
    stockoutCountsByProfile
  }

  // 4. Load queued RSI jobs and pick eligible Flex-Start candidates.
  const queuedItems = await gcsListQueuedJobs(token, config.bucket, config.prefix)
  const candidates = selectCandidates({
    state,
    queuedJobs: queuedItems.map((q) => q.job),
    activeVmCount: runningVms.length,
    config,
    now
  })

  if (candidates.length === 0) {
    console.log(
      `[oa-rsi-capacity-hunter] No new Flex-Start request needed (running=${runningVms.length}, pendingOps=${state.pendingOps.length}, monthSpend=$${state.monthEstimatedSpendUsd.toFixed(2)}/$${config.maxMonthlyUsd}).`
    )
    if (!config.dryRun) {
      await gcsWriteJson(token, config.bucket, statePath, state)
    }
    return
  }

  for (const cand of candidates) {
    const runId = `${cand.profile.id.slice(0, 12)}-${now.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14)}`
    const vmName = `oa-rsi-${cand.profile.id.slice(0, 10)}-${now.getTime().toString(36)}`.slice(0, 62)
    const isTpuQr = isTpuQueuedResourceProfile(cand.profile)
    const body = isTpuQr
      ? buildTpuQueuedResourceBody({
          project: config.project,
          vmName,
          qrId: vmName,
          runId,
          profile: cand.profile,
          serviceAccountEmail: config.serviceAccountEmail,
          bucket: config.bucket,
          prefix: config.prefix,
          ...(cand.job !== undefined ? { job: cand.job } : {})
        })
      : buildFlexStartInstanceBody({
          project: config.project,
          vmName,
          runId,
          profile: cand.profile,
          serviceAccountEmail: config.serviceAccountEmail,
          bucket: config.bucket,
          prefix: config.prefix,
          ...(cand.job !== undefined ? { job: cand.job } : {})
        })

    if (config.dryRun) {
      console.log(
        `[oa-rsi-capacity-hunter] [DRY-RUN] Would request FLEX_START (${isTpuQr ? "tpu.v2alpha1.queuedResources" : "compute.beta.instances"}) ${cand.profile.machineType} (${cand.profile.zone}) as ${vmName} for ${cand.reason}`
      )
      break
    }

    const createUrl = isTpuQr
      ? `https://tpu.googleapis.com/v2alpha1/projects/${config.project}/locations/${cand.profile.zone}/queuedResources?queuedResourceId=${encodeURIComponent(vmName)}`
      : `https://compute.googleapis.com/compute/beta/projects/${config.project}/zones/${cand.profile.zone}/instances`
    const res = await fetch(createUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    })
    const resJson = (await res.json()) as {
      name?: string
      error?: { message?: string; code?: number }
    }

    if (!res.ok || !resJson.name) {
      stockoutCountsByProfile[cand.profile.id] =
        (stockoutCountsByProfile[cand.profile.id] ?? 0) + 1
      console.log(
        `[oa-rsi-capacity-hunter] Immediate reject for ${cand.profile.id} (${cand.profile.zone}): HTTP ${res.status} ${resJson.error?.message ?? ""}`
      )
      continue
    }

    if (isTpuQr) {
      if (cand.job) {
        const matchQueue = queuedItems.find((q) => q.job.jobId === cand.job?.jobId)
        if (matchQueue) await gcsDeleteObject(token, config.bucket, matchQueue.objectName)
      }
      const pendingQr: PendingFlexOp = {
        opName: vmName,
        vmName,
        runId,
        profileId: cand.profile.id,
        zone: cand.profile.zone,
        resourceKind: "tpu_queued_resource",
        submittedAtIso: now.toISOString(),
        estMaxCostUsd: cand.profile.estMaxCostUsd,
        ...(cand.job?.jobId ? { jobId: cand.job.jobId } : {}),
        ...(cand.job?.title ? { jobTitle: cand.job.title } : {}),
        loopId: cand.job?.loopId ?? cand.profile.rsiLoopId
      }
      state = {
        ...state,
        pendingOps: [...state.pendingOps, pendingQr],
        stockoutCountsByProfile
      }
      console.log(
        `[oa-rsi-capacity-hunter] Queued Cloud TPU v2alpha1 FLEX_START (${cand.profile.requestValidForSeconds}s window): qr=${vmName} profile=${cand.profile.id}`
      )
      break
    }

    // Brief 6s check: if it immediately stocks out, fall through to next profile; if grabbed or queued, stop!
    await new Promise((r) => setTimeout(r, 6000))
    const check = await getZoneOperation(token, config.project, cand.profile.zone, resJson.name)
    if (check.status === "DONE" && check.errorCode) {
      stockoutCountsByProfile[cand.profile.id] =
        (stockoutCountsByProfile[cand.profile.id] ?? 0) + 1
      console.log(
        `[oa-rsi-capacity-hunter] Quick stockout for ${cand.profile.id}: ${check.errorCode}`
      )
      continue
    }

    if (cand.job) {
      const matchQueue = queuedItems.find((q) => q.job.jobId === cand.job?.jobId)
      if (matchQueue) {
        await gcsDeleteObject(token, config.bucket, matchQueue.objectName)
      }
    }

    if (check.status === "DONE" && !check.errorCode) {
      // Grabbed immediately (< 6s)!
      const grab: ActiveGrabRecord = {
        vmName,
        runId,
        profileId: cand.profile.id,
        zone: cand.profile.zone,
        machineType: cand.profile.machineType,
        grabbedAtIso: now.toISOString(),
        estMaxCostUsd: cand.profile.estMaxCostUsd,
        maxRunSeconds: cand.job?.maxRunSeconds ?? cand.profile.maxRunSeconds,
        loopId: cand.job?.loopId ?? cand.profile.rsiLoopId,
        ...(cand.job?.jobId ? { jobId: cand.job.jobId } : {}),
        ...(cand.job?.title ? { jobTitle: cand.job.title } : {}),
        outputGcs: `gs://${config.bucket}/${config.prefix}/runs/${runId}`,
        notifiedGrab: true
      }
      state = {
        ...state,
        monthEstimatedSpendUsd: state.monthEstimatedSpendUsd + cand.profile.estMaxCostUsd,
        totalGrabs: state.totalGrabs + 1,
        activeGrabs: [...state.activeGrabs, grab],
        lastGrabByProfile: { ...state.lastGrabByProfile, [cand.profile.id]: now.toISOString() },
        stockoutCountsByProfile
      }
      const email = buildGrabNotificationEmail({
        project: config.project,
        grab,
        profile: cand.profile,
        state,
        maxMonthlyUsd: config.maxMonthlyUsd
      })
      const emailRes = await sendResendEmail({
        apiKey: config.resendApiKey,
        from: config.fromEmail,
        to: cand.job?.notifyEmail ?? config.notifyEmail,
        ...email
      })
      console.log(
        `[oa-rsi-capacity-hunter] GRABBED IMMEDIATELY ${vmName} (${cand.profile.id}); email=${JSON.stringify(emailRes)}`
      )
      break
    }

    // Queued in DWS Flex-Start for the 14m window! Track in state.pendingOps so next tick notifies on grant.
    const pending: PendingFlexOp = {
      opName: resJson.name,
      vmName,
      runId,
      profileId: cand.profile.id,
      zone: cand.profile.zone,
      submittedAtIso: now.toISOString(),
      estMaxCostUsd: cand.profile.estMaxCostUsd,
      ...(cand.job?.jobId ? { jobId: cand.job.jobId } : {}),
      ...(cand.job?.title ? { jobTitle: cand.job.title } : {}),
      loopId: cand.job?.loopId ?? cand.profile.rsiLoopId
    }
    state = {
      ...state,
      pendingOps: [...state.pendingOps, pending],
      stockoutCountsByProfile
    }
    console.log(
      `[oa-rsi-capacity-hunter] Queued in DWS Flex-Start (${cand.profile.requestValidForSeconds}s window): op=${resJson.name} vm=${vmName} profile=${cand.profile.id}`
    )
    break
  }

  if (!config.dryRun) {
    await gcsWriteJson(token, config.bucket, statePath, state)
  }
}

const isDirectMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  (process.argv[1].endsWith("/hunter.ts") || process.argv[1].endsWith("\\hunter.ts"))

if (isDirectMain) {
  const cfg = loadConfigFromEnv(process.argv.slice(2))
  runHunterTick(cfg).catch((err) => {
    console.error("[oa-rsi-capacity-hunter] fatal:", err)
    process.exit(1)
  })
}
