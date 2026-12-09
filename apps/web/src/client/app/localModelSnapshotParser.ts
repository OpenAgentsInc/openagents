// Firm reason: 6 (Extracted LocalModelSnapshot client parser and formatting leaf helpers #14358 #14359 #14360).
import { Option, Schema } from "effect"
import { SurgeryScorecardDisplaySummary } from "@openagentsinc/shared/behavioral-surgery.ts"
import type {
  AppLocalModelCompanion,
  AppLocalModelHardware,
  AppLocalModelQwen4,
  AppLocalModelSnapshot,
  AppLocalModelSwarmSeeding,
  AppLocalModelVariant,
  AppQwen4CompanionId
} from "./localModelSchemas.ts"
import {
  type AppSwarmTorrentRow,
  parseClientSwarmDiscovery,
  parseClientSwarmPeers,
  parseClientSwarmTorrentRows,
  parseClientSwarmTrackers
} from "./swarmSchemas.ts"

const decodeSurgicalScorecardOption = Schema.decodeUnknownOption(SurgeryScorecardDisplaySummary)

export const parseLocalModelSnapshot = (raw: unknown): AppLocalModelSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const outer = raw as Record<string, unknown>
  const src =
    typeof outer["snapshot"] === "object" &&
    outer["snapshot"] !== null &&
    !Array.isArray(outer["snapshot"])
      ? (outer["snapshot"] as Record<string, unknown>)
      : outer
  if (
    typeof src["hardware"] !== "object" ||
    src["hardware"] === null ||
    !Array.isArray(src["variants"])
  ) {
    return null
  }
  const hw = src["hardware"] as Record<string, unknown>
  const rawBackend = String(hw["backend"] ?? "none")
  const backend: "metal" | "cuda" | "none" =
    rawBackend === "metal" || rawBackend === "cuda" ? rawBackend : "none"
  const variants: Array<AppLocalModelVariant> = src["variants"]
    .filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null)
    .map((v) => {
      const rawState = String(v["state"] ?? "not_installed")
      const state: AppLocalModelVariant["state"] =
        rawState === "downloading" ||
        rawState === "paused" ||
        rawState === "verifying" ||
        rawState === "ready" ||
        rawState === "error"
          ? rawState
          : "not_installed"
      const rawOverlay = v["overlayKind"]
      const overlayKind: "lora" | "maple" | null =
        rawOverlay === "lora" || rawOverlay === "maple" ? rawOverlay : null
      const id = String(v["id"] ?? "")
      const rawFamily = v["modelFamily"]
      const modelFamily: "inkling-2-mini" | "qwen4-35b-a3b" =
        rawFamily === "qwen4-35b-a3b" || id.startsWith("qwen4-")
          ? "qwen4-35b-a3b"
          : "inkling-2-mini"
      const gpuResidentBytes =
        typeof v["gpuResidentBytes"] === "number" &&
        Number.isFinite(v["gpuResidentBytes"]) &&
        v["gpuResidentBytes"] > 0
          ? v["gpuResidentBytes"]
          : undefined
      const pleMmapBytes =
        typeof v["pleMmapBytes"] === "number" &&
        Number.isFinite(v["pleMmapBytes"]) &&
        v["pleMmapBytes"] > 0
          ? v["pleMmapBytes"]
          : undefined
      const shardCount =
        typeof v["shardCount"] === "number" &&
        Number.isFinite(v["shardCount"]) &&
        v["shardCount"] > 1
          ? Math.trunc(v["shardCount"])
          : undefined
      const estimatedDeviceGiB =
        typeof v["estimatedDeviceGiB"] === "number" && Number.isFinite(v["estimatedDeviceGiB"])
          ? v["estimatedDeviceGiB"]
          : undefined
      const estimatedHostGiB =
        typeof v["estimatedHostGiB"] === "number" && Number.isFinite(v["estimatedHostGiB"])
          ? v["estimatedHostGiB"]
          : undefined
      const measuredTokPerSec =
        typeof v["measuredTokPerSec"] === "number" &&
        Number.isFinite(v["measuredTokPerSec"]) &&
        v["measuredTokPerSec"] > 0
          ? v["measuredTokPerSec"]
          : undefined
      const verifiedTools =
        typeof v["verifiedTools"] === "boolean" ? v["verifiedTools"] : undefined
      const verifiedVision =
        typeof v["verifiedVision"] === "boolean" ? v["verifiedVision"] : undefined
      const qualificationPassed =
        typeof v["qualificationPassed"] === "boolean" ? v["qualificationPassed"] : undefined
      return {
        id,
        name: String(v["name"] ?? ""),
        shortLabel: String(v["shortLabel"] ?? v["name"] ?? ""),
        quantization: String(v["quantization"] ?? ""),
        fileName: String(v["fileName"] ?? ""),
        expectedBytes: Number(v["expectedBytes"] ?? 0) || 0,
        minRamGB: Number(v["minRamGB"] ?? 12) || 12,
        minVramGB: Number(v["minVramGB"] ?? 8) || 8,
        isCustom: v["isCustom"] === true,
        baseVariantId: typeof v["baseVariantId"] === "string" ? v["baseVariantId"] : null,
        requiresHFToken: v["requiresHFToken"] === true,
        overlayKind,
        modelFamily,
        ...(gpuResidentBytes !== undefined ? { gpuResidentBytes } : {}),
        ...(pleMmapBytes !== undefined ? { pleMmapBytes } : {}),
        ...(shardCount !== undefined ? { shardCount } : {}),
        state,
        installed: v["installed"] === true,
        supportedOnHardware: v["supportedOnHardware"] !== false,
        hardwareReason: String(v["hardwareReason"] ?? ""),
        downloadedBytes: Number(v["downloadedBytes"] ?? 0) || 0,
        totalBytes: Number(v["totalBytes"] ?? 0) || 0,
        verifyPct: Number(v["verifyPct"] ?? 0) || 0,
        error: typeof v["error"] === "string" && v["error"].length > 0 ? v["error"] : null,
        ...(estimatedDeviceGiB !== undefined ? { estimatedDeviceGiB } : {}),
        ...(estimatedHostGiB !== undefined ? { estimatedHostGiB } : {}),
        ...(measuredTokPerSec !== undefined ? { measuredTokPerSec } : {}),
        ...(verifiedTools !== undefined ? { verifiedTools } : {}),
        ...(verifiedVision !== undefined ? { verifiedVision } : {}),
        ...(qualificationPassed !== undefined ? { qualificationPassed } : {})
      }
    })
    .filter((v) => v.id.length > 0)

  const dl = (typeof src["download"] === "object" && src["download"] !== null
    ? src["download"]
    : {}) as Record<string, unknown>
  const rawPhase = String(dl["phase"] ?? "idle")
  const phase: "idle" | "downloading" | "verifying" | "paused" =
    rawPhase === "downloading" || rawPhase === "verifying" || rawPhase === "paused"
      ? rawPhase
      : "idle"

  const dspark = (typeof src["dspark"] === "object" && src["dspark"] !== null
    ? src["dspark"]
    : {}) as Record<string, unknown>
  const srv = (typeof src["server"] === "object" && src["server"] !== null
    ? src["server"]
    : {}) as Record<string, unknown>
  const rawSrvState = String(srv["state"] ?? "idle")
  const srvState: "idle" | "starting" | "ready" | "failed" =
    rawSrvState === "starting" || rawSrvState === "ready" || rawSrvState === "failed"
      ? rawSrvState
      : "idle"
  const rawEffort = String(src["reasoningEffort"] ?? "medium")
  const reasoningEffort: "low" | "medium" | "high" =
    rawEffort === "low" || rawEffort === "high" ? rawEffort : "medium"
  const rawDsparkState = String(dspark["state"] ?? (dspark["installed"] === true ? "ready" : "not_installed"))
  const dsparkState: AppLocalModelVariant["state"] =
    rawDsparkState === "downloading" ||
    rawDsparkState === "paused" ||
    rawDsparkState === "verifying" ||
    rawDsparkState === "ready" ||
    rawDsparkState === "error"
      ? rawDsparkState
      : "not_installed"
  const rawTel =
    typeof src["telemetry"] === "object" && src["telemetry"] !== null && !Array.isArray(src["telemetry"])
      ? (src["telemetry"] as Record<string, unknown>)
      : null
  const telemetry =
    rawTel !== null && typeof rawTel["decodeTokPerSec"] === "number"
      ? {
          decodeTokPerSec: Number(rawTel["decodeTokPerSec"]) || 0,
          promptTokens: Number(rawTel["promptTokens"] ?? 0) || 0,
          cachedTokens: Number(rawTel["cachedTokens"] ?? 0) || 0,
          cacheHitRate: Math.max(0, Math.min(1, Number(rawTel["cacheHitRate"] ?? 0) || 0)),
          completionTokens: Number(rawTel["completionTokens"] ?? 0) || 0,
          reasoningTokens: Number(rawTel["reasoningTokens"] ?? 0) || 0,
          prefillMs: Number(rawTel["prefillMs"] ?? 0) || 0,
          decodeMs: Number(rawTel["decodeMs"] ?? 0) || 0,
          elapsedMs: Number(rawTel["elapsedMs"] ?? 0) || 0,
          dsparkActive: rawTel["dsparkActive"] === true,
          costUsd: 0,
          atMs: Number(rawTel["atMs"] ?? 0) || 0
        }
      : null

  const parseQwen4Companion = (
    rawComp: unknown,
    fallbackId: AppQwen4CompanionId,
    fallbackName: string,
    fallbackFileName: string,
    fallbackExpectedBytes: number,
    fallbackDescription: string
  ): AppLocalModelCompanion => {
    const c = (typeof rawComp === "object" && rawComp !== null && !Array.isArray(rawComp)
      ? rawComp
      : {}) as Record<string, unknown>
    const installed = c["installed"] === true
    const rawCompState = String(c["state"] ?? (installed ? "ready" : "not_installed"))
    const compState: AppLocalModelVariant["state"] =
      rawCompState === "downloading" ||
      rawCompState === "paused" ||
      rawCompState === "verifying" ||
      rawCompState === "ready" ||
      rawCompState === "error"
        ? rawCompState
        : "not_installed"
    return {
      id: fallbackId,
      name: String(c["name"] ?? fallbackName),
      enabled: c["enabled"] !== false,
      installed,
      active: c["active"] === true,
      state: compState,
      fileName: String(c["fileName"] ?? fallbackFileName),
      expectedBytes: Number(c["expectedBytes"] ?? fallbackExpectedBytes) || fallbackExpectedBytes,
      downloadedBytes: Number(c["downloadedBytes"] ?? 0) || 0,
      verifyPct: Math.max(0, Math.min(100, Number(c["verifyPct"] ?? (installed ? 100 : 0)) || 0)),
      sha256: String(c["sha256"] ?? ""),
      description: String(c["description"] ?? fallbackDescription),
      error: typeof c["error"] === "string" && c["error"].length > 0 ? c["error"] : null
    }
  }

  const qwen4VariantsInSnap = variants.filter((v) => v.modelFamily === "qwen4-35b-a3b")
  const rawQwen4 =
    typeof src["qwen4"] === "object" && src["qwen4"] !== null && !Array.isArray(src["qwen4"])
      ? (src["qwen4"] as Record<string, unknown>)
      : null
  let qwen4: AppLocalModelQwen4 | undefined
  if (rawQwen4 !== null || qwen4VariantsInSnap.length > 0) {
    const q4 = rawQwen4 ?? {}
    const defaultActiveQwen4Id = String(
      q4["activeVariantId"] ?? qwen4VariantsInSnap[0]?.id ?? "qwen4-35b-a3b-q4km"
    )
    const activeQwen4Var = qwen4VariantsInSnap.find((v) => v.id === defaultActiveQwen4Id) ?? null
    const hwSupported = hw["supported"] === true || hw["ok"] === true
    const sysRam = Number(hw["systemRamGB"] ?? 0) || 0
    const vram = Number(hw["gpuVramTotalGB"] ?? 0) || 0
    const fallbackMaxCtx =
      backend === "cuda"
        ? vram >= 48
          ? 1_048_576
          : vram >= 24
            ? 262_144
            : vram >= 16
              ? 131_072
              : 65_536
        : sysRam >= 64
          ? 1_048_576
          : sysRam >= 36
            ? 262_144
            : sysRam >= 24
              ? 131_072
              : 65_536
    const fallbackRecCtx =
      backend === "cuda"
        ? vram >= 80
          ? 262_144
          : vram >= 48
            ? 131_072
            : vram >= 32
              ? 65_536
              : 32_768
        : sysRam >= 96
          ? 262_144
          : sysRam >= 64
            ? 131_072
            : sysRam >= 48
              ? 65_536
              : 32_768
    const mtp = parseQwen4Companion(
      q4["mtp"],
      "qwen4-mtp-q4km",
      "Qwen4 MTP Speculative Drafter (Q4_K_M)",
      "mtp-Qwen4-35B-A3B-Q4_K_M.gguf",
      1_288_913_120,
      "Optional Qwen4 Multi-Token Prediction draft head for faster decoding (+1.29 GB)"
    )
    const mmproj = parseQwen4Companion(
      q4["mmproj"],
      "qwen4-mmproj-bf16",
      "Qwen4 Vision Projector (BF16)",
      "mmproj-Qwen4-35B-A3B-BF16.gguf",
      902_822_368,
      "Optional Qwen4 BF16 multimodal vision projector for image attachments (+0.90 GB)"
    )
    const rawQ4Srv = (typeof q4["server"] === "object" && q4["server"] !== null
      ? q4["server"]
      : {}) as Record<string, unknown>
    const rawQ4SrvState = String(rawQ4Srv["state"] ?? "idle")
    const q4SrvState: "idle" | "starting" | "ready" | "failed" =
      rawQ4SrvState === "starting" || rawQ4SrvState === "ready" || rawQ4SrvState === "failed"
        ? rawQ4SrvState
        : "idle"
    const q4Installed =
      typeof q4["installed"] === "boolean"
        ? q4["installed"]
        : Boolean(hwSupported && activeQwen4Var?.installed)
    const mtpActive =
      typeof rawQ4Srv["mtpActive"] === "boolean"
        ? rawQ4Srv["mtpActive"]
        : Boolean(q4Installed && mtp.installed && mtp.enabled)
    const visionReady =
      typeof rawQ4Srv["visionReady"] === "boolean"
        ? rawQ4Srv["visionReady"]
        : Boolean(q4Installed && mmproj.installed && mmproj.enabled)

    qwen4 = {
      supported:
        typeof q4["supported"] === "boolean"
          ? q4["supported"]
          : Boolean(hwSupported && (activeQwen4Var ? activeQwen4Var.supportedOnHardware : true)),
      binaryAvailable: q4["binaryAvailable"] !== false,
      activeVariantId: defaultActiveQwen4Id,
      selectedVariantId: String(q4["selectedVariantId"] ?? ""),
      contextTokens: Number(q4["contextTokens"] ?? 0) || 0,
      effectiveContextTokens:
        Number(q4["effectiveContextTokens"] ?? fallbackRecCtx) || fallbackRecCtx,
      recommendedCtx: Number(q4["recommendedCtx"] ?? fallbackRecCtx) || fallbackRecCtx,
      maxContextTokens: Number(q4["maxContextTokens"] ?? fallbackMaxCtx) || fallbackMaxCtx,
      installed: q4Installed,
      mtp: { ...mtp, active: mtp.active || mtpActive },
      mmproj: { ...mmproj, active: mmproj.active || visionReady },
      server: {
        state: q4SrvState,
        port:
          typeof rawQ4Srv["port"] === "number" && Number.isFinite(rawQ4Srv["port"])
            ? rawQ4Srv["port"]
            : null,
        baseUrl: typeof rawQ4Srv["baseUrl"] === "string" ? rawQ4Srv["baseUrl"] : null,
        engine: typeof rawQ4Srv["engine"] === "string" ? rawQ4Srv["engine"] : null,
        ctx:
          typeof rawQ4Srv["ctx"] === "number" && Number.isFinite(rawQ4Srv["ctx"])
            ? rawQ4Srv["ctx"]
            : null,
        modelFile: typeof rawQ4Srv["modelFile"] === "string" ? rawQ4Srv["modelFile"] : null,
        mtpActive,
        visionReady,
        activeLoraPath:
          typeof rawQ4Srv["activeLoraPath"] === "string" && rawQ4Srv["activeLoraPath"].length > 0
            ? rawQ4Srv["activeLoraPath"]
            : null,
        activeSurgicalScorecard: Option.getOrNull(
          decodeSurgicalScorecardOption(rawQ4Srv["activeSurgicalScorecard"])
        ),
        startupPhase:
          typeof rawQ4Srv["startupPhase"] === "string" && rawQ4Srv["startupPhase"].length > 0
            ? rawQ4Srv["startupPhase"]
            : null,
        startupDetail:
          typeof rawQ4Srv["startupDetail"] === "string" && rawQ4Srv["startupDetail"].length > 0
            ? rawQ4Srv["startupDetail"]
            : null,
        error:
          typeof rawQ4Srv["error"] === "string" && rawQ4Srv["error"].length > 0
            ? rawQ4Srv["error"]
            : null
      }
    }
  }

  const parsedDevices = Array.isArray(hw["devices"])
    ? hw["devices"]
        .filter((d): d is Record<string, unknown> => typeof d === "object" && d !== null)
        .map((d) => {
          const rawV = String(d["vendor"] ?? "unknown")
          const vendor: "apple" | "nvidia" | "amd" | "intel" | "unknown" =
            rawV === "apple" || rawV === "nvidia" || rawV === "amd" || rawV === "intel"
              ? rawV
              : "unknown"
          const rawMem = String(d["memoryType"] ?? "none")
          const memoryType: "discrete" | "unified" | "none" =
            rawMem === "discrete" || rawMem === "unified" ? rawMem : "none"
          return {
            index: Number(d["index"] ?? 0) || 0,
            vendor,
            name: String(d["name"] ?? ""),
            ...(typeof d["pciDeviceId"] === "string" ? { pciDeviceId: d["pciDeviceId"] } : {}),
            memoryType,
            vramTotalMB: Number(d["vramTotalMB"] ?? 0) || 0,
            vramFreeMB: Number(d["vramFreeMB"] ?? 0) || 0,
            vramUsedByOthersMB: Number(d["vramUsedByOthersMB"] ?? 0) || 0,
            contentionWarning: d["contentionWarning"] === true,
            smMajor: Number(d["smMajor"] ?? 0) || 0,
            smMinor: Number(d["smMinor"] ?? 0) || 0,
            appleFamily: Number(d["appleFamily"] ?? 0) || 0,
            integratedIgpu: d["integratedIgpu"] === true,
            interconnectRank: Number(d["interconnectRank"] ?? 0) || 0,
            supportedByEngine: d["supportedByEngine"] !== false,
            diagnosticCode:
              typeof d["diagnosticCode"] === "string" && d["diagnosticCode"].length > 0
                ? d["diagnosticCode"]
                : null
          }
        })
    : undefined

  const rawBootstrap =
    typeof src["bootstrap"] === "object" &&
    src["bootstrap"] !== null &&
    !Array.isArray(src["bootstrap"])
      ? (src["bootstrap"] as Record<string, unknown>)
      : null
  const rawBsPhase = String(rawBootstrap?.["phase"] ?? "idle")
  const bsPhase:
    | "idle"
    | "downloading_starter"
    | "serving_starter_downloading_target"
    | "awaiting_turn_settle"
    | "swapping_to_target"
    | "ready"
    | "failed" =
    rawBsPhase === "downloading_starter" ||
    rawBsPhase === "serving_starter_downloading_target" ||
    rawBsPhase === "awaiting_turn_settle" ||
    rawBsPhase === "swapping_to_target" ||
    rawBsPhase === "ready" ||
    rawBsPhase === "failed"
      ? rawBsPhase
      : "idle"
  const bootstrap =
    rawBootstrap !== null
      ? {
          enabled: rawBootstrap["enabled"] !== false,
          phase: bsPhase,
          starterVariantId:
            typeof rawBootstrap["starterVariantId"] === "string"
              ? rawBootstrap["starterVariantId"]
              : null,
          targetVariantId:
            typeof rawBootstrap["targetVariantId"] === "string"
              ? rawBootstrap["targetVariantId"]
              : null,
          statusText:
            typeof rawBootstrap["statusText"] === "string" ? rawBootstrap["statusText"] : null,
          error: typeof rawBootstrap["error"] === "string" ? rawBootstrap["error"] : null
        }
      : undefined

  const rawRb =
    typeof src["rollbackNotice"] === "object" &&
    src["rollbackNotice"] !== null &&
    !Array.isArray(src["rollbackNotice"])
      ? (src["rollbackNotice"] as Record<string, unknown>)
      : null
  const rollbackNotice =
    rawRb !== null &&
    typeof rawRb["failedVariantId"] === "string" &&
    typeof rawRb["restoredVariantId"] === "string"
      ? {
          failedVariantId: rawRb["failedVariantId"],
          restoredVariantId: rawRb["restoredVariantId"],
          reason: String(rawRb["reason"] ?? ""),
          atMs: Number(rawRb["atMs"] ?? 0) || 0
        }
      : null

  const rawDlSource = dl["source"]
  const dlSource: "lan" | "swarm" | "swarm+hf" | "huggingface" | undefined =
    rawDlSource === "lan" ||
    rawDlSource === "swarm" ||
    rawDlSource === "swarm+hf" ||
    rawDlSource === "huggingface"
      ? rawDlSource
      : undefined

  const rawSwarm =
    typeof src["swarmSeeding"] === "object" &&
    src["swarmSeeding"] !== null &&
    !Array.isArray(src["swarmSeeding"])
      ? (src["swarmSeeding"] as Record<string, unknown>)
      : null
  const swarmSeeding: AppLocalModelSwarmSeeding | undefined =
    rawSwarm !== null
      ? (() => {
          const parsedDiscovery = parseClientSwarmDiscovery(rawSwarm["discovery"])
          const parsedTrackers = Array.isArray(rawSwarm["trackers"])
            ? [...parseClientSwarmTrackers(rawSwarm["trackers"])]
            : undefined
          let parsedTorrents = Array.isArray(rawSwarm["torrents"])
            ? [...parseClientSwarmTorrentRows(rawSwarm["torrents"])]
            : undefined
          const parsedPeers = Array.isArray(rawSwarm["peers"])
            ? [...parseClientSwarmPeers(rawSwarm["peers"])]
            : undefined

          // Reflect active catalog variant downloads in `torrents` when not already listed:
          const activeDlVarId = typeof dl["variantId"] === "string" ? dl["variantId"] : null
          if (
            (phase === "downloading" || phase === "verifying" || phase === "paused") &&
            activeDlVarId &&
            !(parsedTorrents ?? []).some((t) => t.id === activeDlVarId)
          ) {
            const matchedVar = variants.find((v) => v.id === activeDlVarId)
            const totalB = Number(dl["totalBytes"] ?? matchedVar?.expectedBytes ?? 0) || 0
            const doneB = Number(dl["downloadedBytes"] ?? 0) || 0
            const pCount = totalB > 0 ? Math.max(1, Math.min(256, Math.ceil(totalB / 1_048_576))) : 0
            const donePieces = totalB > 0 ? Math.floor((doneB / totalB) * pCount) : 0
            const fullBytes = Math.floor(donePieces / 8)
            const remBits = donePieces % 8
            let bfHex = "ff".repeat(fullBytes)
            if (remBits > 0) {
              bfHex += ((0xff << (8 - remBits)) & 0xff).toString(16).padStart(2, "0")
            }
            const synthRow: AppSwarmTorrentRow = {
              id: activeDlVarId,
              displayName: matchedVar?.name ?? activeDlVarId,
              filePath: matchedVar?.fileName ?? activeDlVarId,
              edition: "v2",
              totalBytes: totalB,
              verifiedBytes: doneB,
              pieceLength: 1_048_576,
              pieceCount: pCount,
              bitfieldHex: bfHex,
              activePieces:
                phase === "downloading" && donePieces < pCount
                  ? [
                      {
                        index: donePieces,
                        source: dlSource === "huggingface" ? "hf" : "swarm",
                        receivedBlocks: 1,
                        totalBlocks: 2
                      }
                    ]
                  : [],
              headerGate: doneB >= 65_536 ? "admitted" : "pending",
              state: phase === "paused" ? "paused" : phase === "verifying" ? "verifying" : "downloading",
              downloadBytesPerSec: phase === "downloading" ? Number(dl["bytesPerSec"] ?? 0) || 0 : 0,
              uploadBytesPerSec: 0,
              uploadedBytes: 0,
              swarmBytes: Math.max(0, Number(dl["swarmBytes"] ?? 0) || 0),
              hfBytes: Math.max(0, Number(dl["hfBytes"] ?? 0) || 0),
              lanBytes: dlSource === "lan" ? Math.max(0, Number(dl["swarmBytes"] ?? 0) || 0) : 0,
              piecesRoot: "",
              btih: "",
              btmh: "",
              sha256: "",
              magnet: "",
              seeders: Math.max(0, Number(dl["seeders"] ?? 0) || 0),
              leechers: 0,
              connectedPeers: Math.max(0, Number(dl["connectedPeers"] ?? 0) || 0),
              lanPeers: Math.max(0, Number(dl["lanPeers"] ?? 0) || 0),
              error: "",
              files: [
                {
                  path: matchedVar?.fileName ?? activeDlVarId,
                  relativePath: matchedVar?.fileName ?? activeDlVarId,
                  bytes: totalB,
                  sha256: "",
                  piecesRoot: "",
                  verified: phase === "verifying" && Number(dl["verifyPct"] ?? 0) >= 100
                }
              ]
            }
            parsedTorrents = [synthRow, ...(parsedTorrents ?? [])]
          }

          return {
            enabled: rawSwarm["enabled"] !== false,
            pausedOnBattery: rawSwarm["pausedOnBattery"] === true,
            activeTorrents: Math.max(0, Number(rawSwarm["activeTorrents"] ?? 0) || 0),
            connectedPeers: Math.max(0, Number(rawSwarm["connectedPeers"] ?? 0) || 0),
            uploadBytesPerSec: Math.max(0, Number(rawSwarm["uploadBytesPerSec"] ?? 0) || 0),
            uploadedBytesTotal: Math.max(0, Number(rawSwarm["uploadedBytesTotal"] ?? 0) || 0),
            maxUploadMbps: Math.max(0, Number(rawSwarm["maxUploadMbps"] ?? 10)),
            ...(typeof rawSwarm["maxDownloadMbps"] === "number"
              ? { maxDownloadMbps: Math.max(0, rawSwarm["maxDownloadMbps"]) }
              : {}),
            hfFirst: rawSwarm["hfFirst"] === true,
            piratefaceKeyConfigured: rawSwarm["piratefaceKeyConfigured"] === true,
            binaryAvailable: rawSwarm["binaryAvailable"] === true,
            ...(typeof rawSwarm["listenPort"] === "number"
              ? { listenPort: Math.max(0, rawSwarm["listenPort"]) }
              : {}),
            ...(typeof rawSwarm["lanPeers"] === "number"
              ? { lanPeers: Math.max(0, rawSwarm["lanPeers"]) }
              : {}),
            ...(typeof rawSwarm["downloadBytesPerSec"] === "number"
              ? { downloadBytesPerSec: Math.max(0, rawSwarm["downloadBytesPerSec"]) }
              : phase === "downloading"
                ? { downloadBytesPerSec: Math.max(0, Number(dl["bytesPerSec"] ?? 0) || 0) }
                : {}),
            ...(typeof rawSwarm["pausedAll"] === "boolean"
              ? { pausedAll: rawSwarm["pausedAll"] }
              : {}),
            ...(parsedDiscovery !== undefined ? { discovery: parsedDiscovery } : {}),
            ...(parsedTrackers !== undefined ? { trackers: parsedTrackers } : {}),
            ...(parsedTorrents !== undefined ? { torrents: parsedTorrents } : {}),
            ...(parsedPeers !== undefined ? { peers: parsedPeers } : {})
          }
        })()
      : undefined

  return {
    hardware: {
      probed: hw["probed"] !== false,
      supported: hw["supported"] === true || hw["ok"] === true,
      verdict: String(hw["verdict"] ?? "LM_HW_NO_GPU"),
      reason: String(hw["reason"] ?? ""),
      backend,
      deviceName: String(hw["deviceName"] ?? ""),
      unifiedMemory: hw["unifiedMemory"] === true,
      systemRamGB: Number(hw["systemRamGB"] ?? 0) || 0,
      gpuVramTotalGB: Number(hw["gpuVramTotalGB"] ?? 0) || 0,
      appleFamily: Number(hw["appleFamily"] ?? 0) || 0,
      smMajor: Number(hw["smMajor"] ?? 0) || 0,
      smMinor: Number(hw["smMinor"] ?? 0) || 0,
      recommendedCtx: Number(hw["recommendedCtx"] ?? 32768) || 32768,
      recommendedVariantId: String(hw["recommendedVariantId"] ?? variants[0]?.id ?? "inkling-2-mini"),
      freeDiskBytes: Number(hw["freeDiskBytes"] ?? 0) || 0,
      binaryAvailable: hw["binaryAvailable"] !== false,
      probeError:
        typeof hw["probeError"] === "string" && hw["probeError"].length > 0
          ? hw["probeError"]
          : null,
      ...(typeof hw["schemaVersion"] === "number" ? { schemaVersion: hw["schemaVersion"] } : {}),
      ...(hw["driverVersion"] !== undefined
        ? { driverVersion: typeof hw["driverVersion"] === "string" ? hw["driverVersion"] : null }
        : {}),
      ...(typeof hw["cudaDriverFloorOk"] === "boolean"
        ? { cudaDriverFloorOk: hw["cudaDriverFloorOk"] }
        : {}),
      ...(typeof hw["temporarilyBlocked"] === "boolean"
        ? { temporarilyBlocked: hw["temporarilyBlocked"] }
        : {}),
      ...(typeof hw["usableDeviceBytes"] === "number"
        ? { usableDeviceBytes: hw["usableDeviceBytes"] }
        : {}),
      ...(typeof hw["displayMarginBytes"] === "number"
        ? { displayMarginBytes: hw["displayMarginBytes"] }
        : {}),
      ...(hw["diagnosticCode"] !== undefined
        ? {
            diagnosticCode:
              typeof hw["diagnosticCode"] === "string" ? hw["diagnosticCode"] : null
          }
        : {}),
      ...(typeof hw["gpuVramFreeMB"] === "number" ? { gpuVramFreeMB: hw["gpuVramFreeMB"] } : {}),
      ...(parsedDevices !== undefined ? { devices: parsedDevices } : {})
    },
    activeVariantId: String(src["activeVariantId"] ?? variants[0]?.id ?? "inkling-2-mini"),
    selectedVariantId: String(src["selectedVariantId"] ?? ""),
    contextTokens: Number(src["contextTokens"] ?? 0) || 0,
    effectiveContextTokens: Number(src["effectiveContextTokens"] ?? 32768) || 32768,
    reasoningEffort,
    prewarm: src["prewarm"] !== false,
    variants,
    download: {
      active: dl["active"] === true,
      variantId: typeof dl["variantId"] === "string" ? dl["variantId"] : null,
      phase,
      downloadedBytes: Number(dl["downloadedBytes"] ?? 0) || 0,
      totalBytes: Number(dl["totalBytes"] ?? 0) || 0,
      pct: Math.max(0, Math.min(100, Number(dl["pct"] ?? 0) || 0)),
      bytesPerSec: Number(dl["bytesPerSec"] ?? 0) || 0,
      etaSeconds:
        typeof dl["etaSeconds"] === "number" && Number.isFinite(dl["etaSeconds"])
          ? Math.max(0, Math.round(dl["etaSeconds"]))
          : null,
      verifyPct: Math.max(0, Math.min(100, Number(dl["verifyPct"] ?? 0) || 0)),
      ...(dlSource !== undefined ? { source: dlSource } : {}),
      ...(typeof dl["connectedPeers"] === "number"
        ? { connectedPeers: Math.max(0, dl["connectedPeers"]) }
        : {}),
      ...(typeof dl["lanPeers"] === "number" ? { lanPeers: Math.max(0, dl["lanPeers"]) } : {}),
      ...(typeof dl["seeders"] === "number" ? { seeders: Math.max(0, dl["seeders"]) } : {}),
      ...(typeof dl["swarmBytes"] === "number"
        ? { swarmBytes: Math.max(0, dl["swarmBytes"]) }
        : {}),
      ...(typeof dl["hfBytes"] === "number" ? { hfBytes: Math.max(0, dl["hfBytes"]) } : {})
    },
    verifyPct: Math.max(0, Math.min(100, Number(src["verifyPct"] ?? dl["verifyPct"] ?? 0) || 0)),
    dspark: {
      enabled: dspark["enabled"] !== false,
      installed: dspark["installed"] === true,
      active: dspark["active"] === true,
      state: dsparkState,
      fileName: String(dspark["fileName"] ?? "mtp.safetensors"),
      expectedBytes: Number(dspark["expectedBytes"] ?? 635_801_416) || 635_801_416,
      downloadedBytes: Number(dspark["downloadedBytes"] ?? 0) || 0,
      verifyPct: Math.max(0, Math.min(100, Number(dspark["verifyPct"] ?? 0) || 0)),
      sha256: String(dspark["sha256"] ?? ""),
      description: String(
        dspark["description"] ?? "Optional DSpark MTP speculative draft head for Inkling 2 Mini"
      ),
      error: typeof dspark["error"] === "string" && dspark["error"].length > 0 ? dspark["error"] : null
    },
    ...(qwen4 !== undefined ? { qwen4 } : {}),
    ...(bootstrap !== undefined ? { bootstrap } : {}),
    ...(swarmSeeding !== undefined ? { swarmSeeding } : {}),
    rollbackNotice,
    server: {
      state: srvState,
      port: typeof srv["port"] === "number" && Number.isFinite(srv["port"]) ? srv["port"] : null,
      baseUrl: typeof srv["baseUrl"] === "string" ? srv["baseUrl"] : null,
      engine: typeof srv["engine"] === "string" ? srv["engine"] : null,
      ctx: typeof srv["ctx"] === "number" && Number.isFinite(srv["ctx"]) ? srv["ctx"] : null,
      modelId: typeof srv["modelId"] === "string" ? srv["modelId"] : null,
      modelFile: typeof srv["modelFile"] === "string" ? srv["modelFile"] : null,
      loraFile: String(srv["loraFile"] ?? ""),
      dsparkActive: srv["dsparkActive"] === true,
      error: typeof srv["error"] === "string" && srv["error"].length > 0 ? srv["error"] : null
    },
    telemetry,
    logPath: String(src["logPath"] ?? ""),
    modelsRootDir: String(src["modelsRootDir"] ?? ""),
    hfTokenConfigured: src["hfTokenConfigured"] === true
  }
}

export const formatLocalBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(0)} KB`
  return `${Math.round(bytes)} B`
}

export const formatLocalSpeed = (bytesPerSec: number): string => {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0 MB/s"
  if (bytesPerSec >= 1_000_000) return `${(bytesPerSec / 1_000_000).toFixed(1)} MB/s`
  return `${Math.round(bytesPerSec / 1_000)} KB/s`
}

export const formatLocalEta = (etaSeconds: number | null): string => {
  if (etaSeconds === null || !Number.isFinite(etaSeconds) || etaSeconds <= 0) return ""
  const total = Math.ceil(etaSeconds)
  const hours = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) return `${hours}h ${mins}m`
  if (mins > 0) return `${mins}m ${secs}s`
  return `${secs}s`
}

export const formatLocalHardwareSummary = (hw: AppLocalModelHardware): string => {
  if (hw.backend === "metal") {
    const dev = hw.deviceName || "Apple Silicon"
    const mem = hw.systemRamGB > 0 ? `${hw.systemRamGB} GB unified` : "Unified memory"
    return `${dev} · ${mem} · Psionic Metal`
  }
  if (hw.backend === "cuda") {
    const dev = hw.deviceName || "NVIDIA GPU"
    const vram = hw.gpuVramTotalGB > 0 ? `${hw.gpuVramTotalGB} GB VRAM` : "CUDA GPU"
    return `${dev} · ${vram} · Psionic CUDA`
  }
  return hw.reason || "No supported local GPU detected."
}

export const formatServerEngineLabel = (engine: string | null, backend: string): string => {
  if (engine === "psionic-metal" || backend === "metal") return "Psionic Metal"
  if (engine === "psionic-cuda" || backend === "cuda") return "Psionic CUDA"
  return "Psionic"
}

export const formatDecimalGb = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.00 GB"
  return `${(bytes / 1_000_000_000).toFixed(2)} GB`
}

export const formatContextK = (ctx: number | null): string => {
  if (!ctx || !Number.isFinite(ctx) || ctx <= 0) return ""
  if (ctx >= 1_000_000) {
    const m = ctx >= 1_048_576 ? ctx / 1_048_576 : ctx / 1_000_000
    const nearestInt = Math.round(m)
    return `${Math.abs(m - nearestInt) < 0.06 ? nearestInt : m.toFixed(1)}M ctx`
  }
  return `${Math.round(ctx / 1024)}K ctx`
}
