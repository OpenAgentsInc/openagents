/**
 * Layer 2 — Primary Model Cycle Order & Switching Helper (`Shift+Tab` + `/model`).
 *
 * Builds the deterministic ordered list of ready primary models for `Shift+Tab`
 * cycling and `/model` picker presentation:
 *   - Local-Psionic `v0.2` (`!cloudCapabilities.cloudEnabled`): local running
 *     Psionic models ONLY (zero cloud models, zero cloud endpoints).
 *   - Cloud-enabled `v0.3+` (`cloudCapabilities.cloudEnabled`): running local
 *     Psionic models + OpenAgents Cloud **Gemini 4 Neon** (`google/gemini-4-neon`)
 *     & **Gemini 4 Carbon** (`google/gemini-4-carbon`) whenever `cloudAuth` is
 *     available, plus any other live/cloud catalog models.
 */
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import {
  filterModelsForUserVisibility, isOpenAgentsFullCatalogAdmin, isSupportedLocalPq4aModel, isSupportedLocalZeratulModel, OPENAGENTS_CARBON_MODEL_ID, OPENAGENTS_HELIUM_MODEL_ID, OPENAGENTS_NEON_MODEL_ID, optionToEndpoint, PSIONIC_ZERATUL_MODEL_ID, PSIONIC_ZERATUL_PICKER_LABEL, type AvailableModelOption, type ChatEndpoint
} from "./provider.ts"

export interface PrimaryModelCycleCandidate {
  readonly id: string
  readonly label: string
  readonly provider: string
  readonly endpoint: ChatEndpoint
}

function candidateKey(provider: string, model: string, baseUrl: string): string {
  return `${provider.trim().toLowerCase()}::${model.trim().toLowerCase()}::${baseUrl.trim().replace(/\/+$/, "").toLowerCase()}`
}

function modelIdentityKey(provider: string, model: string): string {
  return `${provider.trim().toLowerCase()}::${model.trim().toLowerCase()}`
}

/**
 * Return the catalog augmented with Gemini 4 Neon & Gemini 4 Carbon when
 * OpenAgents Cloud is enabled and authenticated, so `/model` and `Shift+Tab`
 * can always switch the primary model to Neon or Carbon even when booted on
 * local PQ4A.
 */
export function ensureCloudPrimaryModelsInCatalog(
  catalog: ReadonlyArray<AvailableModelOption>,
  cloudAuth: OpenAgentsStoredAuth | undefined
): ReadonlyArray<AvailableModelOption> {
  if (!cloudCapabilities.cloudEnabled || !cloudAuth) {
    return filterModelsForUserVisibility(catalog, cloudAuth)
  }
  const out = [...filterModelsForUserVisibility(catalog, cloudAuth)]
  const hasModel = (id: string): boolean =>
    out.some((m) => m.provider === "openagents" && m.id.trim().toLowerCase() === id.toLowerCase())

  if (!hasModel(OPENAGENTS_HELIUM_MODEL_ID)) {
    const ep = cloudCapabilities.buildOpenAgentsCloudEndpoint(cloudAuth, OPENAGENTS_HELIUM_MODEL_ID)
    out.push({
      id: OPENAGENTS_HELIUM_MODEL_ID,
      label: "Gemini Helium",
      provider: ep.provider,
      protocol: ep.protocol,
      baseUrl: ep.baseUrl,
      apiKey: ep.apiKey,
      status: "cloud",
      aliases: ["helium", "gemini-helium", "openagents/helium"]
    })
  }
  if (!isOpenAgentsFullCatalogAdmin(cloudAuth)) {
    return out
  }
  if (!hasModel(OPENAGENTS_NEON_MODEL_ID)) {
    const ep = cloudCapabilities.buildOpenAgentsCloudEndpoint(cloudAuth, OPENAGENTS_NEON_MODEL_ID)
    out.push({
      id: OPENAGENTS_NEON_MODEL_ID,
      label: "Gemini 4 Neon",
      provider: ep.provider,
      protocol: ep.protocol,
      baseUrl: ep.baseUrl,
      apiKey: ep.apiKey,
      status: "cloud",
      aliases: ["neon", "gemini-4-neon", "gemini-neon", "openagents/neon"]
    })
  }
  if (!hasModel(OPENAGENTS_CARBON_MODEL_ID)) {
    const ep = cloudCapabilities.buildOpenAgentsCloudEndpoint(cloudAuth, OPENAGENTS_CARBON_MODEL_ID)
    out.push({
      id: OPENAGENTS_CARBON_MODEL_ID,
      label: "Gemini 4 Carbon",
      provider: ep.provider,
      protocol: ep.protocol,
      baseUrl: ep.baseUrl,
      apiKey: ep.apiKey,
      status: "cloud",
      aliases: ["carbon", "gemini-4-carbon", "gemini-carbon", "openagents/carbon"]
    })
  }
  return out
}

/**
 * Build the deduplicated cycle order of ready primary models for `Shift+Tab`.
 * Excludes unbooted `local-installed` packs so `Shift+Tab` never blocks on a
 * cold multi-GB model load; includes the active endpoint first/in-place so
 * cycling always wraps cleanly back to the starting model.
 */
export function buildPrimaryModelCycleList(input: {
  readonly currentEndpoint: ChatEndpoint
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly checkModelAllowed?:
    | ((model: string, provider?: string) => { readonly allowed: boolean })
    | undefined
}): ReadonlyArray<PrimaryModelCycleCandidate> {
  const augmentedCatalog = ensureCloudPrimaryModelsInCatalog(input.catalog, input.cloudAuth)
  const seen = new Set<string>()
  const out: Array<PrimaryModelCycleCandidate> = []

  const pushIfAllowed = (candidate: PrimaryModelCycleCandidate): void => {
    const key = modelIdentityKey(candidate.provider, candidate.id)
    if (seen.has(key)) return
    if (
      input.checkModelAllowed &&
      !input.checkModelAllowed(candidate.id, candidate.provider).allowed
    ) {
      return
    }
    seen.add(key)
    out.push(candidate)
  }

  // 1. When local PQ4A is ready (live or installed & auto-bootable), `psionic/zeratul` MUST
  //    appear FIRST (index 0), immediately followed by raw `local/pq4a` (`kv-append`).
  const readyZeratulOpt = augmentedCatalog.find(
    (o) =>
      (o.id === PSIONIC_ZERATUL_MODEL_ID || isSupportedLocalZeratulModel(o.id)) &&
      (o.status === "live" || (o.status === "local-installed" && o.localPsionic?.kind === "pq4a"))
  )
  const readyPq4aOpt = augmentedCatalog.find(
    (o) =>
      (o.id === "local/pq4a" || isSupportedLocalPq4aModel(o.id)) &&
      (o.status === "live" || (o.status === "local-installed" && o.localPsionic?.kind === "pq4a"))
  )
  const currentIsReadyPq4a =
    (input.currentEndpoint.model === "local/pq4a" ||
      isSupportedLocalPq4aModel(input.currentEndpoint.model) ||
      isSupportedLocalZeratulModel(input.currentEndpoint.model)) &&
    (input.currentEndpoint.provider === "psionic-pq4a" ||
      input.currentEndpoint.provider === "psionic-local")

  if (readyZeratulOpt || readyPq4aOpt || currentIsReadyPq4a) {
    const pq4aBaseUrl =
      readyZeratulOpt?.baseUrl ?? readyPq4aOpt?.baseUrl ?? input.currentEndpoint.baseUrl
    const pq4aContextLimit =
      readyZeratulOpt?.contextLimit ??
      readyPq4aOpt?.contextLimit ??
      input.currentEndpoint.contextLimit
    const pq4aMaxSlots =
      readyZeratulOpt?.maxSlots ?? readyPq4aOpt?.maxSlots ?? input.currentEndpoint.maxSlots

    pushIfAllowed({
      id: PSIONIC_ZERATUL_MODEL_ID,
      label: readyZeratulOpt?.label ?? PSIONIC_ZERATUL_PICKER_LABEL,
      provider: "psionic-local",
      endpoint: {
        provider: "psionic-local",
        protocol: "openai",
        baseUrl: pq4aBaseUrl,
        model: PSIONIC_ZERATUL_MODEL_ID,
        executionStrategy: "zeratul-crafted",
        ...(pq4aContextLimit !== undefined ? { contextLimit: pq4aContextLimit } : {}),
        ...(pq4aMaxSlots !== undefined ? { maxSlots: pq4aMaxSlots } : {})
      }
    })

    pushIfAllowed({
      id: "local/pq4a",
      label: readyPq4aOpt?.label ?? "PQ4A",
      provider: "psionic-pq4a",
      endpoint: {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: pq4aBaseUrl,
        model: "local/pq4a",
        executionStrategy: "kv-append",
        ...(pq4aContextLimit !== undefined ? { contextLimit: pq4aContextLimit } : {}),
        ...(pq4aMaxSlots !== undefined ? { maxSlots: pq4aMaxSlots } : {})
      }
    })
  }

  // 2. Any other live local Psionic models
  for (const opt of augmentedCatalog) {
    if (
      opt.status === "local-installed" ||
      opt.status === "not-installed" ||
      opt.status === "login-required"
    ) {
      continue
    }
    if (opt.status === "cloud") continue
    if (
      opt.id === PSIONIC_ZERATUL_MODEL_ID ||
      isSupportedLocalZeratulModel(opt.id) ||
      opt.id === "local/pq4a" ||
      isSupportedLocalPq4aModel(opt.id)
    ) {
      continue
    }
    pushIfAllowed({
      id: opt.id,
      label: opt.label,
      provider: opt.provider,
      endpoint: optionToEndpoint(opt)
    })
  }

  // 2. Cloud models (Neon -> Carbon -> remaining cloud models) when enabled
  if (cloudCapabilities.cloudEnabled) {
    const cloudOpts = augmentedCatalog.filter((o) => o.status === "cloud")
    const priorityRank = (id: string): number => {
      const lower = id.trim().toLowerCase()
      if (lower === OPENAGENTS_NEON_MODEL_ID) return 0
      if (lower === OPENAGENTS_CARBON_MODEL_ID) return 1
      if (lower === "openagents/pq4a-confidential") return 2
      if (lower === "openagents/pq4a") return 3
      return 4
    }
    const sortedCloud = [...cloudOpts].sort((a, b) => priorityRank(a.id) - priorityRank(b.id))
    for (const opt of sortedCloud) {
      pushIfAllowed({
        id: opt.id,
        label: opt.label,
        provider: opt.provider,
        endpoint: optionToEndpoint(opt)
      })
    }
  }

  // 3. Always ensure the currently active endpoint is in the cycle
  const currentKey = modelIdentityKey(input.currentEndpoint.provider, input.currentEndpoint.model)
  if (!seen.has(currentKey)) {
    out.unshift({
      id: input.currentEndpoint.model,
      label: input.currentEndpoint.model,
      provider: input.currentEndpoint.provider,
      endpoint: input.currentEndpoint
    })
  }

  return out
}

export interface CyclePrimaryModelResult {
  readonly changed: boolean
  readonly next: PrimaryModelCycleCandidate
  readonly index: number
  readonly total: number
  readonly candidates: ReadonlyArray<PrimaryModelCycleCandidate>
}

export function selectNextPrimaryModel(input: {
  readonly currentEndpoint: ChatEndpoint
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly checkModelAllowed?:
    | ((model: string, provider?: string) => { readonly allowed: boolean })
    | undefined
}): CyclePrimaryModelResult {
  const candidates = buildPrimaryModelCycleList(input)
  const curFull = candidateKey(
    input.currentEndpoint.provider,
    input.currentEndpoint.model,
    input.currentEndpoint.baseUrl
  )
  const curShort = modelIdentityKey(input.currentEndpoint.provider, input.currentEndpoint.model)
  let currentIdx = candidates.findIndex(
    (c) => candidateKey(c.provider, c.id, c.endpoint.baseUrl) === curFull
  )
  if (currentIdx < 0) {
    currentIdx = candidates.findIndex((c) => modelIdentityKey(c.provider, c.id) === curShort)
  }
  if (currentIdx < 0 && isSupportedLocalZeratulModel(input.currentEndpoint.model)) {
    currentIdx = candidates.findIndex((c) => c.id === PSIONIC_ZERATUL_MODEL_ID)
  }
  if (currentIdx < 0 && isSupportedLocalPq4aModel(input.currentEndpoint.model)) {
    currentIdx = candidates.findIndex((c) => c.id === "local/pq4a")
  }
  if (candidates.length <= 1) {
    const only = candidates[0] ?? {
      id: input.currentEndpoint.model,
      label: input.currentEndpoint.model,
      provider: input.currentEndpoint.provider,
      endpoint: input.currentEndpoint
    }
    return {
      changed: false,
      next: only,
      index: 0,
      total: candidates.length,
      candidates
    }
  }
  const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % candidates.length : 0
  return {
    changed: true,
    next: candidates[nextIdx]!,
    index: nextIdx,
    total: candidates.length,
    candidates
  }
}
