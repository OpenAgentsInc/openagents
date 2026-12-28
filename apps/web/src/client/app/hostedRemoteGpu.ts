/**
 * Issue `#15127` (`M6`) — Hosted Web Remote Local-GPU Control (`PairedHost`),
 * `HybridOffloadRouter` `Saved $X.XX` USD Telemetry, `CloudMirrorStore` Sync,
 * and Client-Encrypted Browser BYOK Vault (`WebLocalCrypto`).
 */
import type { PsionicExecutionTier } from "@openagentsinc/coalesce"
import { InlinePair, InspectorCard, RingGlyph, applyColorTheme } from "@openagentsinc/ui"
import { Button } from "@openagentsinc/ui/primitives"
import { Data, Effect, Schema, Stream } from "effect"
import { Command, Subscription } from "effect/ui"
import type { Html } from "effect/ui/html"
import { fetchSchemaJsonEffect } from "../services/fetchSchemaJson.ts"
import {
  decryptWebLocalString,
  deriveSessionStorageKey,
  encryptWebLocalString,
  isWebLocalEncryptedEnvelope
} from "../services/WebLocalCrypto.ts"
import {
  AppRemoteHostGpuState,
  INITIAL_APP_REMOTE_HOST_GPU_STATE
} from "./localModelSchemas.ts"
import { AppMsg } from "./msg.ts"
import { defineAppUpdateHandlers } from "./update/types.ts"

export { AppRemoteHostGpuState, INITIAL_APP_REMOTE_HOST_GPU_STATE }

export const REMOTE_GPU_EXECUTION_TIER: PsionicExecutionTier = "PairedHost"
export const BROWSER_BYOK_VAULT_NAMESPACE = "openagents.byok.vault.v1"

export class BrowserByokVaultError extends Data.TaggedError("BrowserByokVaultError")<{
  readonly message: string
}> {}

/**
 * Formats integer `usd_micros` strictly as USD buyer credits (`"Saved $X.XX"`, `0` crypto terms).
 */
export const formatClientSavedUsdPill = (savedUsdMicros: number): string | null => {
  if (!Number.isFinite(savedUsdMicros) || savedUsdMicros <= 0) return null
  const dollars = Math.round(savedUsdMicros) / 1_000_000
  return `Saved $${dollars.toFixed(2)}`
}

/**
 * Encrypts a browser BYOK API key client-side via `AES-256-GCM` (`oa_web1:` envelope)
 * so raw BYOK secrets never enter `CloudMirrorStore` or leave the browser unencrypted.
 */
export const sealBrowserByokSecret = async (input: {
  readonly accountId: string
  readonly sessionSecretBytes: Uint8Array
  readonly providerId: string
  readonly apiKey: string
}): Promise<string> => {
  const cryptoKey = await deriveSessionStorageKey(input.sessionSecretBytes, input.accountId)
  return await encryptWebLocalString(
    cryptoKey,
    BROWSER_BYOK_VAULT_NAMESPACE,
    input.providerId.trim().toLowerCase(),
    input.apiKey.trim()
  )
}

export const openBrowserByokSecret = async (input: {
  readonly accountId: string
  readonly sessionSecretBytes: Uint8Array
  readonly providerId: string
  readonly envelope: string
}): Promise<string> => {
  if (!isWebLocalEncryptedEnvelope(input.envelope)) {
    throw new BrowserByokVaultError({ message: "Expected encrypted oa_web1: BYOK envelope" })
  }
  const cryptoKey = await deriveSessionStorageKey(input.sessionSecretBytes, input.accountId)
  return await decryptWebLocalString(
    cryptoKey,
    BROWSER_BYOK_VAULT_NAMESPACE,
    input.providerId.trim().toLowerCase(),
    input.envelope
  )
}

// ---- Wire Schemas for Remote GPU Proxy & Savings Endpoints ----

const OffloadSavingsResponseSchema = Schema.Struct({
  summary: Schema.Struct({
    totalEstimatedSavedUsdMicros: Schema.Number
  }),
  savedUsdLabel: Schema.String
})

const RemoteSetupStatusSchema = Schema.Struct({
  local: Schema.optional(
    Schema.Struct({
      hardwareTier: Schema.optional(
        Schema.Literals(["pq4a-ready", "compact-only", "cloud-only"])
      ),
      recommendedPackId: Schema.optional(Schema.String),
      recommendedPackName: Schema.optional(Schema.String),
      zeratulStack: Schema.optional(
        Schema.Struct({
          s2Loaded: Schema.optional(Schema.Boolean)
        })
      )
    })
  )
})

const RemoteJobsResponseSchema = Schema.Struct({
  activeJob: Schema.NullOr(
    Schema.Struct({
      jobId: Schema.String,
      stage: Schema.Literals([
        "engine",
        "models",
        "paused",
        "ready",
        "completed",
        "failed",
        "cancelled"
      ]),
      percent: Schema.Number,
      error: Schema.NullOr(Schema.String)
    })
  )
})

export const RefreshRemoteHostGpuCmd = Command.make(
  "openagents/RefreshRemoteHostGpu",
  {
    args: {
      hostId: Schema.String,
      hostName: Schema.String
    },
    mode: "switch"
  },
  ({ hostId, hostName }) =>
    Effect.gen(function* () {
      const encHost = encodeURIComponent(hostId)
      const [setup, jobs, savings] = yield* Effect.all([
        fetchSchemaJsonEffect(`/api/desktop/hosts/${encHost}/setup/status`, RemoteSetupStatusSchema),
        fetchSchemaJsonEffect(`/api/desktop/hosts/${encHost}/local-models/jobs`, RemoteJobsResponseSchema),
        fetchSchemaJsonEffect("/api/desktop/offload-savings", OffloadSavingsResponseSchema)
      ])
      const loc = setup.local
      const activeJob = jobs.activeJob
      const mappedStage: AppRemoteHostGpuState["jobStage"] =
        activeJob === null
          ? "idle"
          : activeJob.stage === "cancelled"
            ? "idle"
            : activeJob.stage
      return AppMsg.RemoteGpuStateSynced({
        hostId,
        hostName,
        hardwareTier: loc?.hardwareTier ?? "pq4a-ready",
        recommendedPackId: loc?.recommendedPackId ?? "pq4a-1224-zeratul-3tier",
        recommendedPackName: loc?.recommendedPackName ?? "PQ4A 1224",
        s2Loaded: loc?.zeratulStack?.s2Loaded === true,
        activeJobId: activeJob?.jobId ?? null,
        jobStage: mappedStage,
        jobPercent: activeJob ? Math.round(activeJob.percent) : 0,
        savedUsdMicros: savings.summary.totalEstimatedSavedUsdMicros
      })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(AppMsg.RemoteGpuOpFailed({ error: err.message }))
      )
    )
)

export const RunRemoteHostLocalModelOpCmd = Command.make(
  "openagents/RunRemoteHostLocalModelOp",
  {
    args: {
      hostId: Schema.String,
      hostName: Schema.String,
      op: Schema.Literals(["quickstart", "pause", "resume", "eject"]),
      jobId: Schema.optional(Schema.String),
      packId: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ hostId, hostName, op, jobId, packId }) =>
    Effect.gen(function* () {
      const encHost = encodeURIComponent(hostId)
      const path =
        op === "quickstart"
          ? `/api/desktop/hosts/${encHost}/local-models/quickstart`
          : op === "eject"
            ? `/api/desktop/hosts/${encHost}/local-models/eject`
            : `/api/desktop/hosts/${encHost}/local-models/jobs/${encodeURIComponent(jobId ?? "")}/${op}`
      const bodyObj = op === "quickstart" && packId ? { packId } : {}
      yield* fetchSchemaJsonEffect(path, Schema.Unknown, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bodyObj)
      })
      const [setup, jobs, savings] = yield* Effect.all([
        fetchSchemaJsonEffect(`/api/desktop/hosts/${encHost}/setup/status`, RemoteSetupStatusSchema),
        fetchSchemaJsonEffect(`/api/desktop/hosts/${encHost}/local-models/jobs`, RemoteJobsResponseSchema),
        fetchSchemaJsonEffect("/api/desktop/offload-savings", OffloadSavingsResponseSchema)
      ])
      const loc = setup.local
      const activeJob = jobs.activeJob
      const mappedStage: AppRemoteHostGpuState["jobStage"] =
        activeJob === null || activeJob.stage === "cancelled" ? "idle" : activeJob.stage
      return AppMsg.RemoteGpuStateSynced({
        hostId,
        hostName,
        hardwareTier: loc?.hardwareTier ?? "pq4a-ready",
        recommendedPackId: loc?.recommendedPackId ?? "pq4a-1224-zeratul-3tier",
        recommendedPackName: loc?.recommendedPackName ?? "PQ4A 1224",
        s2Loaded: loc?.zeratulStack?.s2Loaded === true,
        activeJobId: activeJob?.jobId ?? null,
        jobStage: mappedStage,
        jobPercent: activeJob ? Math.round(activeJob.percent) : 0,
        savedUsdMicros: savings.summary.totalEstimatedSavedUsdMicros
      })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(AppMsg.RemoteGpuOpFailed({ error: err.message }))
      )
    )
)

export const SyncMirroredSetupPrefsCmd = Command.make(
  "openagents/SyncMirroredSetupPrefs",
  {
    args: {
      syncMode: Schema.Literals(["cloud_sync", "local_only"]),
      pinnedProvider: Schema.NullOr(Schema.String),
      pinnedModel: Schema.NullOr(Schema.String),
      firstRunSkipped: Schema.Boolean
    },
    mode: "switch"
  },
  (payload) =>
    fetchSchemaJsonEffect("/api/desktop/preferences/mirror", Schema.Unknown, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    }).pipe(
      Effect.map(() =>
        AppMsg.RemoteGpuMirrorSynced({
          syncMode: payload.syncMode,
          firstRunSkipped: payload.firstRunSkipped
        })
      ),
      Effect.catch((err) =>
        Effect.succeed(AppMsg.RemoteGpuOpFailed({ error: err.message }))
      )
    )
)

const PairApproveResponseSchema = Schema.Struct({
  ok: Schema.optional(Schema.Boolean),
  hostId: Schema.optional(Schema.String),
  hostname: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String)
})

export const SubmitDesktopPairCodeCmd = Command.make(
  "openagents/SubmitDesktopPairCode",
  {
    args: {
      code: Schema.String
    },
    mode: "switch"
  },
  ({ code }) =>
    fetchSchemaJsonEffect("/api/desktop/pair/approve", PairApproveResponseSchema, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: code.trim() })
    }).pipe(
      Effect.map((res) =>
        AppMsg.RemoteGpuPairApproved({
          hostId: res.hostId?.trim() || null,
          hostName: res.label?.trim() || res.hostname?.trim() || res.hostId?.trim() || "Workstation"
        })
      ),
      Effect.catch((err) =>
        Effect.succeed(AppMsg.RemoteGpuOpFailed({ error: err.message }))
      )
    )
)

export const makeAppRemoteGpuAutoRefreshSubscription = (
  hostId: string,
  hostName: string
) =>
  Subscription.make(
    `openagents/RemoteGpuAutoRefresh/${hostId}`,
    Stream.make(AppMsg.RemoteGpuRequestedRefresh({ hostId, hostName }))
  )

// ---- Coalesce Darklit v2 UI Renderers (`0` hex literals, `0` raw HTML controls) ----

export const renderSavedUsdOffloadPill = <Msg>(
  h: Html.H<Msg>,
  savedUsdMicros: number
) => {
  const label = formatClientSavedUsdPill(savedUsdMicros)
  if (!label) return null
  return h.span
    .class("inline-flex items-center gap-1.5 text-[12px] leading-[16px] text-[var(--oa-ink-muted)]")
    .attrs({ "data-testid": "app-hybrid-saved-usd-pill" })
    .children(
      RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
      InlinePair(h, {
        primary: label,
        muted: "Local GPU"
      })
    )
}

export const renderRemoteHostGpuInspectorSection = (
  h: Html.H<AppMsg>,
  remoteGpu: AppRemoteHostGpuState
) => {
  if (!remoteGpu.hostId && remoteGpu.savedUsdMicros <= 0) return null
  const savedLabel = formatClientSavedUsdPill(remoteGpu.savedUsdMicros)
  const isRunning = remoteGpu.jobStage === "engine" || remoteGpu.jobStage === "models"
  const isPaused = remoteGpu.jobStage === "paused"
  const isReady =
    remoteGpu.jobStage === "ready" ||
    remoteGpu.jobStage === "completed" ||
    remoteGpu.s2Loaded

  return h.div
    .class("flex flex-col gap-2 px-3 py-2")
    .attrs({ "data-testid": "app-remote-gpu-inspector" })
    .children(
      savedLabel
        ? InlinePair(h, {
            primary: savedLabel,
            muted: remoteGpu.hostName ?? "Local GPU",
            testId: "inspector-saved-usd-pair"
          })
        : null,
      remoteGpu.hostId
        ? InspectorCard(h, {
            name: remoteGpu.recommendedPackName,
            ring: isRunning
              ? { state: "working" }
              : isReady
                ? { state: "semantic", tone: "ok" }
                : { state: "idle" },
            bullets: [
              `Host ${remoteGpu.hostName ?? remoteGpu.hostId}`,
              isRunning
                ? `Progress ${remoteGpu.jobPercent}%`
                : isPaused
                  ? "Paused"
                  : isReady
                    ? "Resident"
                    : "Not installed"
            ],
            summary: remoteGpu.error ?? "Remote workstation model residency.",
            testId: "app-remote-gpu-card"
          })
        : null,
      remoteGpu.hostId
        ? h.div.class("flex flex-wrap items-center gap-2").children(
            isRunning && remoteGpu.activeJobId
              ? Button(h, {
                  variant: "outline",
                  color: "secondary",
                  size: "xs",
                  loading: remoteGpu.busy,
                  onClick: AppMsg.RemoteGpuRequestedOp({
                    op: "pause",
                    jobId: remoteGpu.activeJobId
                  }),
                  attrs: { "data-testid": "app-remote-gpu-pause-btn" },
                  children: "Pause"
                })
              : isPaused && remoteGpu.activeJobId
                ? Button(h, {
                    variant: "solid",
                    color: "primary",
                    size: "xs",
                    loading: remoteGpu.busy,
                    onClick: AppMsg.RemoteGpuRequestedOp({
                      op: "resume",
                      jobId: remoteGpu.activeJobId
                    }),
                    attrs: { "data-testid": "app-remote-gpu-resume-btn" },
                    children: "Resume"
                  })
                : Button(h, {
                    variant: "solid",
                    color: "primary",
                    size: "xs",
                    loading: remoteGpu.busy,
                    onClick: AppMsg.RemoteGpuRequestedOp({ op: "quickstart" }),
                    attrs: { "data-testid": "app-remote-gpu-quickstart-btn" },
                    children: "Start setup"
                  }),
            isReady
              ? Button(h, {
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  loading: remoteGpu.busy,
                  onClick: AppMsg.RemoteGpuRequestedOp({ op: "eject" }),
                  attrs: { "data-testid": "app-remote-gpu-eject-btn" },
                  children: "Eject"
                })
              : null
          )
        : null
    )
}

export const hostedRemoteGpuHandlers = defineAppUpdateHandlers({
  RemoteGpuToggledOnboardingSheet: ($, { open, path }) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    return $.evolve({
      remoteGpu: {
        ...cur,
        onboardingOpen: open,
        ...(path ? { onboardingPath: path } : {}),
        error: null
      }
    })
  },
  RemoteGpuChangedTheme: ($, { theme }) => {
    applyColorTheme(theme, { persist: true })
    return $.evolve({ colorTheme: theme })
  },
  RemoteGpuPairCodeChanged: ($, { value }) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    return $.evolve({
      remoteGpu: { ...cur, onboardingPairCodeDraft: value, error: null }
    })
  },
  RemoteGpuSubmittedPairCode: ($) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    const cleanCode = cur.onboardingPairCodeDraft.trim()
    if (cleanCode.length === 0) {
      return $.evolve({
        remoteGpu: { ...cur, error: "Enter your 6-digit workstation pair code." }
      })
    }
    return $.evolve({
      remoteGpu: { ...cur, busy: true, error: null }
    }).run(SubmitDesktopPairCodeCmd.make({ code: cleanCode }))
  },
  RemoteGpuPairApproved: ($, { hostId, hostName }) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    const next = $.evolve({
      remoteGpu: {
        ...cur,
        hostId: hostId ?? cur.hostId,
        hostName: hostName ?? cur.hostName,
        onboardingPairCodeDraft: "",
        onboardingOpen: false,
        busy: Boolean(hostId),
        error: null
      }
    })
    if (hostId) {
      return next.run(
        RefreshRemoteHostGpuCmd.make({
          hostId,
          hostName: hostName ?? "Workstation"
        })
      )
    }
    return next
  },
  RemoteGpuToggledAdvanced: ($, { open }) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    return $.evolve({
      remoteGpu: { ...cur, onboardingAdvancedOpen: open }
    })
  },
  RemoteGpuToggledCloudMirror: ($, { enabled }) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    const syncMode = enabled ? ("cloud_sync" as const) : ("local_only" as const)
    return $.evolve({
      remoteGpu: { ...cur, cloudMirrorSyncMode: syncMode, busy: true }
    }).run(
      SyncMirroredSetupPrefsCmd.make({
        syncMode,
        pinnedProvider: "openagents-cloud",
        pinnedModel: $.model.selectedModel,
        firstRunSkipped: cur.firstRunSkipped
      })
    )
  },
  RemoteGpuSkippedOnboarding: ($) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    return $.evolve({
      remoteGpu: {
        ...cur,
        onboardingOpen: false,
        firstRunSkipped: true
      }
    })
  },
  RemoteGpuRequestedRefresh: ($, { hostId, hostName }) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    return $.evolve({
      remoteGpu: { ...cur, hostId, hostName, busy: true, error: null }
    }).run(RefreshRemoteHostGpuCmd.make({ hostId, hostName }))
  },
  RemoteGpuRequestedOp: ($, { op, jobId }) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    const hostId = cur.hostId
    const hostName = cur.hostName ?? "Workstation"
    if (!hostId) return $.model
    return $.evolve({
      remoteGpu: { ...cur, busy: true, error: null }
    }).run(
      RunRemoteHostLocalModelOpCmd.make({
        hostId,
        hostName,
        op,
        ...(jobId ? { jobId } : {}),
        packId: cur.recommendedPackId
      })
    )
  },
  RemoteGpuStateSynced: ($, msg) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    return $.evolve({
      remoteGpu: {
        ...cur,
        hostId: msg.hostId,
        hostName: msg.hostName,
        hardwareTier: msg.hardwareTier,
        recommendedPackId: msg.recommendedPackId,
        recommendedPackName: msg.recommendedPackName,
        s2Loaded: msg.s2Loaded,
        activeJobId: msg.activeJobId,
        jobStage: msg.jobStage,
        jobPercent: msg.jobPercent,
        savedUsdMicros: msg.savedUsdMicros,
        busy: false,
        error: null
      }
    })
  },
  RemoteGpuMirrorSynced: ($, { syncMode, firstRunSkipped }) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    return $.evolve({
      remoteGpu: {
        ...cur,
        cloudMirrorSyncMode: syncMode,
        firstRunSkipped,
        busy: false,
        error: null
      }
    })
  },
  RemoteGpuOpFailed: ($, { error }) => {
    const cur = $.model.remoteGpu ?? INITIAL_APP_REMOTE_HOST_GPU_STATE
    return $.evolve({
      remoteGpu: { ...cur, busy: false, error }
    })
  }
})
