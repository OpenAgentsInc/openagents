/**
 * Shared OpenAgents Discount Inference Gateway Contracts & Pure Translators
 * (`https://openagents.com/api/v1` — `#14712`, `GW-01..GW-07`).
 *
 * Strictly isomorphic (browser + WKWebView + Worker + Electron + Node safe; zero `node:*`).
 * Strictly USD-only for v1.0 (integer `usd_micros`, fixed 6-decimal wire strings, zero Bitcoin/sats).
 * Mirrors the `#authority` pricing and budget invariants in `runtime/pay/usd-credit-policy.coax`.
 */
import * as Schema from "effect/Schema"
import { IMAGE_GENERATION_MODELS } from "./image-generation.ts"
import type { GatewayPromptCacheMode } from "./mesh.ts"

// ---------------------------------------------------------------------------
// Constants & Formatting
// ---------------------------------------------------------------------------

export const GATEWAY_BASE_URL = "https://openagents.com/api/v1" as const
export const GATEWAY_BPS_SCALE = 10_000 as const
export const GATEWAY_DEDICATED_UPSELL_MONTHLY_USD_MICROS = 2_000_000_000 as const // $2,000/mo

export const GATEWAY_RANKING_MODES = [
  "balance",
  "discount",
  "speed",
  "throughput",
  "privacy",
  "local_first"
] as const

export const GatewayRankingModeSchema = Schema.Literals(GATEWAY_RANKING_MODES)
export type GatewayRankingMode = typeof GatewayRankingModeSchema.Type

export const GATEWAY_KNOWN_QUANTIZATIONS = [
  "bf16",
  "fp16",
  "fp32",
  "fp8",
  "mxfp8",
  "fp6",
  "fp4",
  "mxfp4",
  "nvfp4",
  "int8",
  "int4",
  "q4_k_m",
  "iq4_nl"
] as const

export type GatewayQuantization = (typeof GATEWAY_KNOWN_QUANTIZATIONS)[number]

const QUANTIZATION_SET: ReadonlySet<string> = new Set(GATEWAY_KNOWN_QUANTIZATIONS)

/**
 * Formats integer USD micros (`1 USD = 1_000_000 micros`) as an exact 6-decimal string
 * (`"0.012345"`) so JSON floats never lose micro-dollar precision.
 */
export const formatUsdMicrosFixed6 = (micros: number): string => {
  const safe = Number.isFinite(micros) ? Math.max(0, Math.trunc(micros)) : 0
  const dollars = Math.floor(safe / 1_000_000)
  const rem = safe % 1_000_000
  return `${dollars}.${String(rem).padStart(6, "0")}`
}

/**
 * Formats USD micros per 1M tokens as a 6-decimal USD/1M string (`"0.500000"`).
 */
export const formatPerMillionUsd6 = (microsPerMillion: number): string =>
  formatUsdMicrosFixed6(microsPerMillion)

// ---------------------------------------------------------------------------
// Catalog & Reference List Pricing (`GW-02` / `#14706`)
// ---------------------------------------------------------------------------

export type GatewayZdrRouteKind = "discounted" | "rail_only" | "none"

export interface GatewayCatalogModel {
  readonly id: string
  readonly upstreamModel: string
  readonly providerName: string
  readonly label: string
  readonly modelType: "text" | "embedding" | "transcription" | "speech" | "image"
  readonly endpoint: string
  readonly supportedEndpoints: ReadonlyArray<string>
  readonly aliases: ReadonlyArray<string>
  readonly contextLength: number
  readonly maxOutputTokens: number
  /** OpenAgents live rate in USD micros per 1M input tokens */
  readonly inputPerMillionMicros: number
  /** OpenAgents live rate in USD micros per 1M output tokens */
  readonly outputPerMillionMicros: number
  /** OpenAgents live rate in USD micros per 1M cached input tokens */
  readonly cacheReadPerMillionMicros: number
  /** OpenAgents live rate in USD micros per 1M cache write tokens */
  readonly cacheWritePerMillionMicros: number
  /** Published official/reference list rate in USD micros per 1M input tokens */
  readonly referenceInputPerMillionMicros: number
  /** Published official/reference list rate in USD micros per 1M output tokens */
  readonly referenceOutputPerMillionMicros: number
  /** Optional 512px live rate in USD micros per generated image (for `modelType: "image"`) */
  readonly perImage512Micros?: number | undefined
  /** Optional 512px reference list rate in USD micros per generated image */
  readonly referencePerImage512Micros?: number | undefined
  /** OpenAgents live rate in USD micros per generated image (for `modelType: "image"`) */
  readonly perImageMicros?: number | undefined
  /** Published official/reference list rate in USD micros per generated image */
  readonly referencePerImageMicros?: number | undefined
  /** Optional 2K live rate in USD micros per generated image */
  readonly perImage2kMicros?: number | undefined
  /** Optional 2K reference list rate in USD micros per generated image */
  readonly referencePerImage2kMicros?: number | undefined
  /** Optional 4K / high-resolution live rate in USD micros per generated image */
  readonly perImage4kMicros?: number | undefined
  /** Optional 4K / high-resolution reference list rate in USD micros per generated image */
  readonly referencePerImage4kMicros?: number | undefined
  /** Hardware-attested ZDR availability (`AtLevel 4` Plane 0 / Plane 1 TEE / TEE Pylons) */
  readonly zdr: boolean
  readonly zdrRoute: GatewayZdrRouteKind
  /** Maximum attested privacy level (1=open/standard, 2=hardened-os, 3=bare-metal, 4=TEE) */
  readonly atLevel: 1 | 2 | 3 | 4
  /** Verified weight precision builds served by OpenAgents Psionic / Pylon / upstream */
  readonly verifiedQuantizations: ReadonlyArray<string>
  /** Pinned BEP-52 / weight Merkle root when served on OpenAgents Psionic/Pylon planes */
  readonly modelMerkleRoot: string | null
  /** Signed QzCard SHA-256 digest when served on an admitted lossy quantization profile (e.g. Maya-S) */
  readonly qzCardSha256?: string | null | undefined
  /** Whether prompt caching is verified on at least one route */
  readonly promptCacheVerified: boolean
  /** Eligible planes (0=local, 1=TEE, 2=TPU, 3=Pylon Swarm, 4=Authorized Frontier/BYOK) */
  readonly planes: ReadonlyArray<0 | 1 | 2 | 3 | 4>
  readonly supportsVision: boolean
  readonly supportsReasoning: boolean
  readonly supportsStreaming: boolean
  readonly supportsTools: boolean
  readonly byokSupported: boolean
  readonly updatedAtIso: string
}

const CATALOG_UPDATED_ISO = "2026-12-14T00:00:00Z"

export const GATEWAY_MODEL_CATALOG: ReadonlyArray<GatewayCatalogModel> = [
  {
    id: "openagents/pq4a-confidential",
    upstreamModel: "qwen4-35b-a3b",
    providerName: "OpenAgents Psionic",
    label: "Confidential PQ4A (TEE)",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: [
      "pq4a-confidential",
      "confidential/pq4a",
      "confidential/psionic-qwen4",
      "confidential/psionic-qwen4-35b-a3b",
      "pq4a-tee",
      "qwen4-35b-a3b-tee",
      "psionic/qwen4-tee"
    ],
    contextLength: 1_048_576,
    maxOutputTokens: 65_536,
    inputPerMillionMicros: 27_000,
    outputPerMillionMicros: 162_000,
    cacheReadPerMillionMicros: 1_350,
    cacheWritePerMillionMicros: 27_000,
    referenceInputPerMillionMicros: 60_000,
    referenceOutputPerMillionMicros: 360_000,
    zdr: true,
    zdrRoute: "discounted",
    atLevel: 4,
    verifiedQuantizations: ["bf16", "fp8", "q4_k_m"],
    modelMerkleRoot: "bep52:psionic-qwen4-35b-a3b-v1",
    promptCacheVerified: true,
    planes: [0, 1, 3],
    supportsVision: false,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openagents/pq4a",
    upstreamModel: "qwen4-35b-a3b",
    providerName: "OpenAgents Psionic",
    label: "PQ4A (TPU & Swarm)",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: [
      "pq4a",
      "psionic-qwen4",
      "openagents/psionic-qwen4",
      "qwen4-35b-a3b",
      "psionic/qwen4"
    ],
    contextLength: 1_048_576,
    maxOutputTokens: 65_536,
    inputPerMillionMicros: 21_600,
    outputPerMillionMicros: 129_600,
    cacheReadPerMillionMicros: 1_080,
    cacheWritePerMillionMicros: 21_600,
    referenceInputPerMillionMicros: 60_000,
    referenceOutputPerMillionMicros: 360_000,
    zdr: true,
    zdrRoute: "discounted",
    atLevel: 4,
    verifiedQuantizations: ["bf16", "fp8", "q4_k_m"],
    modelMerkleRoot: "bep52:psionic-qwen4-35b-a3b-v1",
    promptCacheVerified: true,
    planes: [0, 1, 2, 3],
    supportsVision: false,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openagents/muse-glimmer-1.5",
    upstreamModel: "openagents/muse-glimmer-1.5",
    providerName: "OpenAgents Psionic",
    label: "Confidential Muse Glimmer 1.5 (Blackwell NVFP4 TEE)",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: [
      "openagents/muse-glimmer-1.5-confidential",
      "muse-glimmer-1.5",
      "muse-glimmer-1.5-confidential",
      "confidential/muse-glimmer-1.5",
      "openagents/muse-glimmer",
      "muse-glimmer",
      "openagents/glimmer-1.5",
      "openagents/glimmer"
    ],
    contextLength: 32_768,
    maxOutputTokens: 16_384,
    inputPerMillionMicros: 30_000,
    outputPerMillionMicros: 180_000,
    cacheReadPerMillionMicros: 1_500,
    cacheWritePerMillionMicros: 30_000,
    referenceInputPerMillionMicros: 60_000,
    referenceOutputPerMillionMicros: 360_000,
    zdr: true,
    zdrRoute: "discounted",
    atLevel: 4,
    verifiedQuantizations: ["nvfp4", "int4", "q4_k_m"],
    modelMerkleRoot: "bep52:muse-glimmer-1.5-30b-nvfp4-v1",
    promptCacheVerified: true,
    planes: [0, 1, 3],
    supportsVision: true,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openagents/psionic-deepseek-v41-1214-confidential",
    upstreamModel: "openagents/psionic-deepseek-v41-1214-confidential",
    providerName: "OpenAgents Psionic",
    label: "DeepSeek V4.1 Flash 1214 Confidential (PP=4 TEE)",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: [
      "psionic-deepseek-v41-1214-confidential",
      "confidential/psionic-deepseek-v41-1214",
      "openagents/psionic-deepseek-v41-confidential",
      "psionic-deepseek-v41-confidential",
      "deepseek-v4.1-flash-1214-confidential"
    ],
    contextLength: 131_072,
    maxOutputTokens: 16_384,
    inputPerMillionMicros: 95_000,
    outputPerMillionMicros: 380_000,
    cacheReadPerMillionMicros: 1_900,
    cacheWritePerMillionMicros: 95_000,
    referenceInputPerMillionMicros: 100_000,
    referenceOutputPerMillionMicros: 400_000,
    zdr: true,
    zdrRoute: "discounted",
    atLevel: 4,
    verifiedQuantizations: ["fp4", "fp8", "bf16"],
    modelMerkleRoot: "sha256:ce7afeb52cd10814",
    promptCacheVerified: true,
    planes: [1],
    supportsVision: false,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openagents/psionic-deepseek-v41-1214-maya-confidential",
    upstreamModel: "openagents/psionic-deepseek-v41-1214-maya-confidential",
    providerName: "OpenAgents Psionic",
    label: "DeepSeek V4.1 Flash 1214 Maya-S Confidential (TEE)",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: [
      "psionic-deepseek-v41-1214-maya-confidential",
      "confidential/psionic-deepseek-v41-1214-maya",
      "openagents/psionic-deepseek-v41-maya-confidential",
      "psionic-deepseek-v41-maya-confidential",
      "deepseek-v4.1-flash-1214-maya-confidential",
      "deepseek-v4.1-flash-1214-maya"
    ],
    contextLength: 131_072,
    maxOutputTokens: 16_384,
    inputPerMillionMicros: 92_000,
    outputPerMillionMicros: 368_000,
    cacheReadPerMillionMicros: 1_840,
    cacheWritePerMillionMicros: 92_000,
    referenceInputPerMillionMicros: 100_000,
    referenceOutputPerMillionMicros: 400_000,
    zdr: true,
    zdrRoute: "discounted",
    atLevel: 4,
    verifiedQuantizations: ["iq3_s", "q6_k", "q8_0"],
    modelMerkleRoot: "sha256:7200788b2efb89e9",
    qzCardSha256: "934b104f1861365d6e2d58f4d04c25c35a5c637b74d1f13b1899c4c132da87ef",
    promptCacheVerified: true,
    planes: [1],
    supportsVision: false,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openagents/psionic-deepseek-v41-1214",
    upstreamModel: "deepseek-v4.1-flash-1214",
    providerName: "OpenAgents Psionic",
    label: "DeepSeek V4.1 Flash 1214",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: [
      "psionic-deepseek-v41-1214",
      "openagents/psionic-deepseek-v41",
      "psionic-deepseek-v41",
      "deepseek-v4.1-flash-1214",
      "psionic/deepseek-v4.1-flash-1214",
      "deepseek-ai/DeepSeek-V4.1-Flash-1214",
      "deepseek-v4.1-flash",
      "deepseek-v41",
      "deepseek-v4.1-flash-1017",
      "psionic/deepseek-v4.1-flash-1017"
    ],
    contextLength: 1_048_576,
    maxOutputTokens: 16_384,
    inputPerMillionMicros: 90_000,
    outputPerMillionMicros: 360_000,
    cacheReadPerMillionMicros: 1_800,
    cacheWritePerMillionMicros: 90_000,
    referenceInputPerMillionMicros: 100_000,
    referenceOutputPerMillionMicros: 400_000,
    zdr: true,
    zdrRoute: "discounted",
    atLevel: 4,
    verifiedQuantizations: ["fp4", "fp8", "mxfp4", "int8", "bf16"],
    modelMerkleRoot: "bep52:psionic-deepseek-v41-flash-1214-v1",
    promptCacheVerified: true,
    planes: [1, 2],
    supportsVision: false,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openagents/psionic-deepseek-v41-1214-uncensored",
    upstreamModel: "deepseek-v4.1-flash-1214",
    providerName: "OpenAgents Psionic",
    label: "DeepSeek V4.1 Flash 1214 Uncensored",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: [
      "psionic-deepseek-v41-1214-uncensored",
      "openagents/deepseek-v4.1-flash-1214-uncensored",
      "deepseek-v4.1-flash-1214-uncensored",
      "benthecarman/DeepSeek-V4.1-Flash-1214-uncensored",
      "benthecarman/deepseek-v4.1-flash-1214-uncensored",
      "openagents/psionic-deepseek-v41-uncensored",
      "psionic-deepseek-v41-uncensored",
      "deepseek-v4.1-flash-uncensored",
      "deepseek-v41-flash-uncensored",
      "deepseek-v41-uncensored",
      "psionic/deepseek-v4.1-flash-1214-uncensored"
    ],
    contextLength: 1_048_576,
    maxOutputTokens: 16_384,
    inputPerMillionMicros: 90_000,
    outputPerMillionMicros: 360_000,
    cacheReadPerMillionMicros: 1_800,
    cacheWritePerMillionMicros: 90_000,
    referenceInputPerMillionMicros: 100_000,
    referenceOutputPerMillionMicros: 400_000,
    zdr: false,
    zdrRoute: "none",
    atLevel: 1,
    verifiedQuantizations: ["fp4", "fp8", "bf16"],
    modelMerkleRoot: "sha256:41862813448db45d",
    promptCacheVerified: true,
    planes: [2],
    supportsVision: false,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openagents/inkling-2-mini-64k",
    upstreamModel: "inkling-2-mini-64k",
    providerName: "OpenAgents Psionic",
    label: "Inkling 2 Mini 64K",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: [
      "inkling-2-mini-64k",
      "openagents/inkling-2-mini",
      "inkling-2-mini",
      "psionic/inkling-2-mini-64k"
    ],
    contextLength: 65_536,
    maxOutputTokens: 16_384,
    inputPerMillionMicros: 0,
    outputPerMillionMicros: 0,
    cacheReadPerMillionMicros: 0,
    cacheWritePerMillionMicros: 0,
    referenceInputPerMillionMicros: 24_100,
    referenceOutputPerMillionMicros: 96_500,
    zdr: true,
    zdrRoute: "discounted",
    atLevel: 4,
    verifiedQuantizations: ["bf16", "iq4_nl"],
    modelMerkleRoot: "bep52:psionic-inkling-2-mini-v1",
    promptCacheVerified: true,
    planes: [0, 1, 2, 3],
    supportsVision: false,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openagents/inkling-2-mini-1m",
    upstreamModel: "inkling-2-mini-1m",
    providerName: "OpenAgents Psionic",
    label: "Inkling 2 Mini 1M",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: ["inkling-2-mini-1m", "psionic/inkling-2-mini-1m"],
    contextLength: 1_048_576,
    maxOutputTokens: 32_768,
    inputPerMillionMicros: 0,
    outputPerMillionMicros: 0,
    cacheReadPerMillionMicros: 0,
    cacheWritePerMillionMicros: 0,
    referenceInputPerMillionMicros: 24_100,
    referenceOutputPerMillionMicros: 96_500,
    zdr: true,
    zdrRoute: "discounted",
    atLevel: 4,
    verifiedQuantizations: ["bf16", "iq4_nl"],
    modelMerkleRoot: "bep52:psionic-inkling-2-mini-1m-v1",
    promptCacheVerified: true,
    planes: [0, 1],
    supportsVision: false,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openagents/inkling-2-mini-base",
    upstreamModel: "inkling-2-mini-base",
    providerName: "OpenAgents Psionic",
    label: "Inkling 2 Mini Base (/api/v1/completions)",
    modelType: "text",
    endpoint: "/api/v1/completions",
    supportedEndpoints: ["/api/v1/completions"],
    aliases: ["inkling-2-mini-base", "psionic/inkling-2-mini-base"],
    contextLength: 524_288,
    maxOutputTokens: 16_384,
    inputPerMillionMicros: 0,
    outputPerMillionMicros: 0,
    cacheReadPerMillionMicros: 0,
    cacheWritePerMillionMicros: 0,
    referenceInputPerMillionMicros: 24_100,
    referenceOutputPerMillionMicros: 96_500,
    zdr: true,
    zdrRoute: "discounted",
    atLevel: 4,
    verifiedQuantizations: ["bf16", "iq4_nl"],
    modelMerkleRoot: "bep52:psionic-inkling-2-mini-base-v1",
    promptCacheVerified: true,
    planes: [0, 1],
    supportsVision: false,
    supportsReasoning: false,
    supportsStreaming: true,
    supportsTools: false,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openagents",
    upstreamModel: "google/gemini-4-neon",
    providerName: "OpenAgents Router",
    label: "OpenAgents Auto Router",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: ["openagents/auto"],
    contextLength: 1_048_576,
    maxOutputTokens: 65_536,
    inputPerMillionMicros: 1_500_000,
    outputPerMillionMicros: 6_000_000,
    cacheReadPerMillionMicros: 375_000,
    cacheWritePerMillionMicros: 1_500_000,
    referenceInputPerMillionMicros: 2_500_000,
    referenceOutputPerMillionMicros: 10_000_000,
    zdr: true,
    zdrRoute: "discounted",
    atLevel: 4,
    verifiedQuantizations: ["bf16", "fp8"],
    modelMerkleRoot: null,
    promptCacheVerified: true,
    planes: [0, 1, 2, 3, 4],
    supportsVision: true,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "google/gemini-4-neon",
    upstreamModel: "google/gemini-4-neon",
    providerName: "Google",
    label: "Gemini 4 Neon",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: ["gemini-4-neon"],
    contextLength: 1_048_576,
    maxOutputTokens: 65_536,
    inputPerMillionMicros: 1_350_000,
    outputPerMillionMicros: 6_750_000,
    cacheReadPerMillionMicros: 67_500,
    cacheWritePerMillionMicros: 1_350_000,
    referenceInputPerMillionMicros: 3_000_000,
    referenceOutputPerMillionMicros: 15_000_000,
    zdr: false,
    zdrRoute: "rail_only",
    atLevel: 2,
    verifiedQuantizations: ["bf16"],
    modelMerkleRoot: null,
    promptCacheVerified: true,
    planes: [4],
    supportsVision: true,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: true,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "google/gemini-4-carbon",
    upstreamModel: "google/gemini-4-carbon",
    providerName: "Google",
    label: "Gemini 4 Carbon",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: ["gemini-4-carbon"],
    contextLength: 1_048_576,
    maxOutputTokens: 65_536,
    inputPerMillionMicros: 2_550_000,
    outputPerMillionMicros: 10_200_000,
    cacheReadPerMillionMicros: 637_500,
    cacheWritePerMillionMicros: 2_550_000,
    referenceInputPerMillionMicros: 3_000_000,
    referenceOutputPerMillionMicros: 12_000_000,
    zdr: false,
    zdrRoute: "rail_only",
    atLevel: 2,
    verifiedQuantizations: ["bf16"],
    modelMerkleRoot: null,
    promptCacheVerified: true,
    planes: [4],
    supportsVision: true,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: true,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "google/gemini-helium",
    upstreamModel: "google/gemini-helium",
    providerName: "Google",
    label: "Gemini Helium",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: ["gemini-helium", "helium"],
    contextLength: 1_048_576,
    maxOutputTokens: 65_536,
    inputPerMillionMicros: 1_350_000,
    outputPerMillionMicros: 6_750_000,
    cacheReadPerMillionMicros: 67_500,
    cacheWritePerMillionMicros: 1_350_000,
    referenceInputPerMillionMicros: 1_500_000,
    referenceOutputPerMillionMicros: 7_500_000,
    zdr: false,
    zdrRoute: "rail_only",
    atLevel: 2,
    verifiedQuantizations: ["bf16"],
    modelMerkleRoot: null,
    promptCacheVerified: true,
    planes: [4],
    supportsVision: true,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: true,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "google/gemini-4-hydrogen",
    upstreamModel: "google/gemini-4-hydrogen",
    providerName: "Google",
    label: "Gemini 4 Hydrogen",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: ["gemini-4-hydrogen"],
    contextLength: 1_048_576,
    maxOutputTokens: 65_536,
    inputPerMillionMicros: 850_000,
    outputPerMillionMicros: 3_400_000,
    cacheReadPerMillionMicros: 212_500,
    cacheWritePerMillionMicros: 850_000,
    referenceInputPerMillionMicros: 1_000_000,
    referenceOutputPerMillionMicros: 4_000_000,
    zdr: false,
    zdrRoute: "rail_only",
    atLevel: 2,
    verifiedQuantizations: ["bf16"],
    modelMerkleRoot: null,
    promptCacheVerified: true,
    planes: [4],
    supportsVision: true,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: true,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "google/gemini-3.8-flash",
    upstreamModel: "google/gemini-3.8-flash",
    providerName: "Google",
    label: "Gemini 3.8 Flash",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: ["gemini-3.8-flash"],
    contextLength: 1_048_576,
    maxOutputTokens: 65_536,
    inputPerMillionMicros: 425_000,
    outputPerMillionMicros: 1_700_000,
    cacheReadPerMillionMicros: 106_250,
    cacheWritePerMillionMicros: 425_000,
    referenceInputPerMillionMicros: 500_000,
    referenceOutputPerMillionMicros: 2_000_000,
    zdr: false,
    zdrRoute: "rail_only",
    atLevel: 2,
    verifiedQuantizations: ["bf16"],
    modelMerkleRoot: null,
    promptCacheVerified: true,
    planes: [4],
    supportsVision: true,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: true,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "anthropic/claude-sonnet-5.5",
    upstreamModel: "claude-sonnet-5.5",
    providerName: "Anthropic",
    label: "Claude Sonnet 5.5 (Plane 4 Authorized / BYOK)",
    modelType: "text",
    endpoint: "/api/v1/messages",
    supportedEndpoints: [
      "/api/v1/messages",
      "/api/v1/chat/completions",
      "/api/v1/responses"
    ],
    aliases: ["claude-sonnet-5.5"],
    contextLength: 1_000_000,
    maxOutputTokens: 64_000,
    inputPerMillionMicros: 2_000_000,
    outputPerMillionMicros: 10_000_000,
    cacheReadPerMillionMicros: 200_000,
    cacheWritePerMillionMicros: 2_500_000,
    referenceInputPerMillionMicros: 2_000_000,
    referenceOutputPerMillionMicros: 10_000_000,
    zdr: false,
    zdrRoute: "rail_only",
    atLevel: 2,
    verifiedQuantizations: ["bf16"],
    modelMerkleRoot: null,
    promptCacheVerified: true,
    planes: [4],
    supportsVision: true,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: true,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "anthropic/claude-opus-5.5",
    upstreamModel: "claude-opus-5.5",
    providerName: "Anthropic",
    label: "Claude Opus 5.5 (Plane 4 Authorized / BYOK)",
    modelType: "text",
    endpoint: "/api/v1/messages",
    supportedEndpoints: [
      "/api/v1/messages",
      "/api/v1/chat/completions",
      "/api/v1/responses"
    ],
    aliases: ["claude-opus-5.5"],
    contextLength: 1_000_000,
    maxOutputTokens: 64_000,
    inputPerMillionMicros: 4_000_000,
    outputPerMillionMicros: 20_000_000,
    cacheReadPerMillionMicros: 400_000,
    cacheWritePerMillionMicros: 5_000_000,
    referenceInputPerMillionMicros: 4_000_000,
    referenceOutputPerMillionMicros: 20_000_000,
    zdr: false,
    zdrRoute: "rail_only",
    atLevel: 2,
    verifiedQuantizations: ["bf16"],
    modelMerkleRoot: null,
    promptCacheVerified: true,
    planes: [4],
    supportsVision: true,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: true,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "openai/gpt-5.4",
    upstreamModel: "gpt-5.4",
    providerName: "OpenAI",
    label: "GPT-5.4 (Plane 4 Authorized / BYOK)",
    modelType: "text",
    endpoint: "/api/v1/responses",
    supportedEndpoints: [
      "/api/v1/responses",
      "/api/v1/chat/completions",
      "/api/v1/messages"
    ],
    aliases: ["gpt-5.4"],
    contextLength: 1_000_000,
    maxOutputTokens: 64_000,
    inputPerMillionMicros: 3_000_000,
    outputPerMillionMicros: 15_000_000,
    cacheReadPerMillionMicros: 300_000,
    cacheWritePerMillionMicros: 3_000_000,
    referenceInputPerMillionMicros: 3_000_000,
    referenceOutputPerMillionMicros: 15_000_000,
    zdr: false,
    zdrRoute: "rail_only",
    atLevel: 2,
    verifiedQuantizations: ["bf16"],
    modelMerkleRoot: null,
    promptCacheVerified: true,
    planes: [4],
    supportsVision: true,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: true,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  {
    id: "mesh-moa",
    upstreamModel: "mesh-moa",
    providerName: "OpenAgents Swarm",
    label: "Mesh Mixture-of-Agents (Plane 3 Swarm)",
    modelType: "text",
    endpoint: "/api/v1/chat/completions",
    supportedEndpoints: [
      "/api/v1/chat/completions",
      "/api/v1/messages",
      "/api/v1/responses"
    ],
    aliases: ["openagents/mesh-moa"],
    contextLength: 1_048_576,
    maxOutputTokens: 65_536,
    inputPerMillionMicros: 600_000,
    outputPerMillionMicros: 2_400_000,
    cacheReadPerMillionMicros: 150_000,
    cacheWritePerMillionMicros: 600_000,
    referenceInputPerMillionMicros: 2_500_000,
    referenceOutputPerMillionMicros: 10_000_000,
    zdr: false,
    zdrRoute: "none",
    atLevel: 1,
    verifiedQuantizations: ["bf16", "fp8", "q4_k_m"],
    modelMerkleRoot: "bep52:psionic-qwen4-35b-a3b-v1",
    promptCacheVerified: false,
    planes: [3],
    supportsVision: false,
    supportsReasoning: true,
    supportsStreaming: true,
    supportsTools: true,
    byokSupported: false,
    updatedAtIso: CATALOG_UPDATED_ISO
  },
  ...IMAGE_GENERATION_MODELS.map(
    (spec): GatewayCatalogModel => ({
      id: spec.id,
      upstreamModel: spec.upstreamModel,
      providerName: spec.providerName,
      label: `${spec.label} (Image Generation)`,
      modelType: "image",
      endpoint: "/api/v1/images/generations",
      supportedEndpoints: ["/api/v1/images/generations"],
      aliases: spec.aliases,
      contextLength: spec.supportsReferenceImages
        ? spec.supports4k
          ? 65_536
          : 32_768
        : 4_000,
      maxOutputTokens: 0,
      inputPerMillionMicros: 0,
      outputPerMillionMicros: 0,
      cacheReadPerMillionMicros: 0,
      cacheWritePerMillionMicros: 0,
      referenceInputPerMillionMicros: 0,
      referenceOutputPerMillionMicros: 0,
      ...(spec.perImage512Micros !== undefined ? { perImage512Micros: spec.perImage512Micros } : {}),
      ...(spec.referencePerImage512Micros !== undefined
        ? { referencePerImage512Micros: spec.referencePerImage512Micros }
        : {}),
      perImageMicros: spec.perImageMicros,
      referencePerImageMicros: spec.referencePerImageMicros,
      ...(spec.perImage2kMicros !== undefined ? { perImage2kMicros: spec.perImage2kMicros } : {}),
      ...(spec.referencePerImage2kMicros !== undefined
        ? { referencePerImage2kMicros: spec.referencePerImage2kMicros }
        : {}),
      ...(spec.perImage4kMicros !== undefined ? { perImage4kMicros: spec.perImage4kMicros } : {}),
      ...(spec.referencePerImage4kMicros !== undefined
        ? { referencePerImage4kMicros: spec.referencePerImage4kMicros }
        : {}),
      zdr: false,
      zdrRoute: "rail_only",
      atLevel: 2,
      verifiedQuantizations: ["bf16"],
      modelMerkleRoot: null,
      promptCacheVerified: false,
      planes: [4],
      supportsVision: spec.supportsReferenceImages,
      supportsReasoning: spec.supports4k,
      supportsStreaming: false,
      supportsTools: false,
      byokSupported: false,
      updatedAtIso: CATALOG_UPDATED_ISO
    })
  )
]

const MODEL_BY_LOWER_ID: ReadonlyMap<string, GatewayCatalogModel> = (() => {
  const m = new Map<string, GatewayCatalogModel>()
  for (const entry of GATEWAY_MODEL_CATALOG) {
    m.set(entry.id.toLowerCase(), entry)
    for (const alias of entry.aliases) {
      if (!m.has(alias.toLowerCase())) {
        m.set(alias.toLowerCase(), entry)
      }
    }
  }
  return m
})()

export const findGatewayCatalogModel = (rawModel: string): GatewayCatalogModel | null => {
  const clean = rawModel.trim().toLowerCase()
  if (clean.length === 0) return null
  const tierIdx = clean.indexOf("@tier:")
  const base = tierIdx === -1 ? clean : clean.slice(0, tierIdx).trim()
  return (
    MODEL_BY_LOWER_ID.get(base) ??
    (base.startsWith("openagents/")
      ? MODEL_BY_LOWER_ID.get(base.slice("openagents/".length))
      : MODEL_BY_LOWER_ID.get(`openagents/${base}`)) ??
    null
  )
}

// ---------------------------------------------------------------------------
// `#authority`-Mirrored Rate-Lock, Never-Above-List & Discount Helpers
// ---------------------------------------------------------------------------

/** Mirrors `usd_discount_bps` in `runtime/pay/usd-credit-policy.coax`. */
export const computeDiscountBps = (listRate: number, offerRate: number): number => {
  const list = Math.trunc(listRate)
  const offer = Math.trunc(offerRate)
  if (!Number.isFinite(list) || !Number.isFinite(offer) || list <= 0 || offer < 0 || offer > list) {
    return -1
  }
  return Math.floor(((list - offer) * GATEWAY_BPS_SCALE) / list)
}

export const computeModelDiscountPercent = (model: GatewayCatalogModel): number => {
  if (
    model.perImageMicros !== undefined &&
    model.referencePerImageMicros !== undefined &&
    model.referencePerImageMicros > 0
  ) {
    const imgBps = computeDiscountBps(model.referencePerImageMicros, model.perImageMicros)
    const safeBps = imgBps < 0 ? 0 : imgBps
    return Number((safeBps / 100).toFixed(2))
  }
  const inBps = computeDiscountBps(model.referenceInputPerMillionMicros, model.inputPerMillionMicros)
  const outBps = computeDiscountBps(
    model.referenceOutputPerMillionMicros,
    model.outputPerMillionMicros
  )
  const minBps = Math.max(0, Math.min(inBps < 0 ? 0 : inBps, outBps < 0 ? 0 : outBps))
  return Number((minBps / 100).toFixed(2))
}

/** Mirrors `usd_effective_rate_micros` in `runtime/pay/usd-credit-policy.coax`. */
export const computeEffectiveGatewayRateMicros = (
  admittedRate: number,
  listRate: number,
  fallbackRate: number
): number => {
  const admitted = Math.trunc(admittedRate)
  const list = Math.trunc(listRate)
  const fallback = Math.trunc(fallbackRate)
  if (admitted < 0 || list <= 0 || fallback < 0) return -1
  const cap = admitted < list ? admitted : list
  return fallback < cap ? fallback : cap
}

export interface GatewayPriceCeiling {
  readonly minDiscountPercent?: number | undefined
  readonly maxInputPerMillionMicros?: number | undefined
  readonly maxOutputPerMillionMicros?: number | undefined
}

/** Mirrors `usd_price_ceiling_admits` in `runtime/pay/usd-credit-policy.coax`. */
export const evaluateGatewayPriceCeiling = (input: {
  readonly listInputPerMillionMicros: number
  readonly listOutputPerMillionMicros: number
  readonly offerInputPerMillionMicros: number
  readonly offerOutputPerMillionMicros: number
  readonly ceiling: GatewayPriceCeiling
}): boolean => {
  const listIn = Math.trunc(input.listInputPerMillionMicros)
  const listOut = Math.trunc(input.listOutputPerMillionMicros)
  const offerIn = Math.trunc(input.offerInputPerMillionMicros)
  const offerOut = Math.trunc(input.offerOutputPerMillionMicros)
  const minDiscBps =
    input.ceiling.minDiscountPercent !== undefined
      ? Math.round(input.ceiling.minDiscountPercent * 100)
      : 0
  const maxIn =
    input.ceiling.maxInputPerMillionMicros !== undefined
      ? Math.trunc(input.ceiling.maxInputPerMillionMicros)
      : 0
  const maxOut =
    input.ceiling.maxOutputPerMillionMicros !== undefined
      ? Math.trunc(input.ceiling.maxOutputPerMillionMicros)
      : 0

  if (listIn <= 0 || listOut <= 0 || offerIn < 0 || offerOut < 0) return false
  if (minDiscBps < 0 || minDiscBps > GATEWAY_BPS_SCALE) return false
  if (maxIn < 0 || maxOut < 0) return false

  const keepBps = GATEWAY_BPS_SCALE - minDiscBps
  if (offerIn * GATEWAY_BPS_SCALE > listIn * keepBps) return false
  if (offerOut * GATEWAY_BPS_SCALE > listOut * keepBps) return false
  if (maxIn > 0 && offerIn > maxIn) return false
  if (maxOut > 0 && offerOut > maxOut) return false
  return true
}

import type { GatewayBillingReceipt } from "./gateway-translators.ts"
export type { GatewayBillingReceipt } from "./gateway-translators.ts"

export const computeGatewayBillingReceipt = (input: {
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number | undefined
  /** Plane-0 local or BYOK requests settle at $0.00 */
  readonly zeroCharge?: boolean | undefined
  /** Admitted rate override (for rate-lock across failover) */
  readonly admittedInputPerMillionMicros?: number | undefined
  readonly admittedOutputPerMillionMicros?: number | undefined
  readonly fallbackInputPerMillionMicros?: number | undefined
  readonly fallbackOutputPerMillionMicros?: number | undefined
  readonly ceiling?: GatewayPriceCeiling | undefined
}): GatewayBillingReceipt => {
  const safeIn = Math.max(0, Math.trunc(Number.isFinite(input.inputTokens) ? input.inputTokens : 0))
  const safeOut = Math.max(
    0,
    Math.trunc(Number.isFinite(input.outputTokens) ? input.outputTokens : 0)
  )
  const safeCached = Math.min(
    safeIn,
    Math.max(
      0,
      Math.trunc(
        Number.isFinite(input.cachedInputTokens ?? 0) ? (input.cachedInputTokens ?? 0) : 0
      )
    )
  )
  const uncachedIn = Math.max(0, safeIn - safeCached)

  const catalog = findGatewayCatalogModel(input.model)
  const listIn = catalog?.referenceInputPerMillionMicros ?? 2_000_000
  const listOut = catalog?.referenceOutputPerMillionMicros ?? 8_000_000
  const listCached = Math.floor(listIn / 4)

  const listMicros = Math.max(
    0,
    Math.floor((uncachedIn * listIn + safeCached * listCached + safeOut * listOut) / 1_000_000)
  )

  if (input.zeroCharge) {
    return {
      status: "settled",
      billed_cost_usd: formatUsdMicrosFixed6(0),
      list_cost_usd: formatUsdMicrosFixed6(listMicros),
      saved_usd: formatUsdMicrosFixed6(listMicros),
      billed_cost_usd_micros: 0,
      list_cost_usd_micros: listMicros,
      saved_usd_micros: listMicros,
      currency: "USD"
    }
  }

  const admittedIn = input.admittedInputPerMillionMicros ?? catalog?.inputPerMillionMicros ?? listIn
  const admittedOut =
    input.admittedOutputPerMillionMicros ?? catalog?.outputPerMillionMicros ?? listOut
  const fallbackIn = input.fallbackInputPerMillionMicros ?? admittedIn
  const fallbackOut = input.fallbackOutputPerMillionMicros ?? admittedOut

  let effIn = computeEffectiveGatewayRateMicros(admittedIn, listIn, fallbackIn)
  let effOut = computeEffectiveGatewayRateMicros(admittedOut, listOut, fallbackOut)
  if (effIn < 0) effIn = listIn
  if (effOut < 0) effOut = listOut

  // Also honor per-request ceiling cap if set
  if (input.ceiling?.minDiscountPercent !== undefined && input.ceiling.minDiscountPercent > 0) {
    const keepBps = GATEWAY_BPS_SCALE - Math.round(input.ceiling.minDiscountPercent * 100)
    effIn = Math.min(effIn, Math.floor((listIn * keepBps) / GATEWAY_BPS_SCALE))
    effOut = Math.min(effOut, Math.floor((listOut * keepBps) / GATEWAY_BPS_SCALE))
  }
  if (
    input.ceiling?.maxInputPerMillionMicros !== undefined &&
    input.ceiling.maxInputPerMillionMicros > 0
  ) {
    effIn = Math.min(effIn, Math.trunc(input.ceiling.maxInputPerMillionMicros))
  }
  if (
    input.ceiling?.maxOutputPerMillionMicros !== undefined &&
    input.ceiling.maxOutputPerMillionMicros > 0
  ) {
    effOut = Math.min(effOut, Math.trunc(input.ceiling.maxOutputPerMillionMicros))
  }

  const effCached = catalog
    ? Math.min(catalog.cacheReadPerMillionMicros, effIn)
    : Math.floor(effIn / 4)

  const billedMicros = Math.min(
    listMicros,
    Math.max(
      0,
      Math.floor((uncachedIn * effIn + safeCached * effCached + safeOut * effOut) / 1_000_000)
    )
  )
  const savedMicros = Math.max(0, listMicros - billedMicros)

  return {
    status: "settled",
    billed_cost_usd: formatUsdMicrosFixed6(billedMicros),
    list_cost_usd: formatUsdMicrosFixed6(listMicros),
    saved_usd: formatUsdMicrosFixed6(savedMicros),
    billed_cost_usd_micros: billedMicros,
    list_cost_usd_micros: listMicros,
    saved_usd_micros: savedMicros,
    currency: "USD"
  }
}

// ---------------------------------------------------------------------------
// Per-Task Budget Conservation (`GW-07` / `#14711`)
// ---------------------------------------------------------------------------

export const admitTaskBudget = (input: {
  readonly capMicros: number
  readonly spentMicros: number
  readonly reservedMicros: number
  readonly estMicros: number
  readonly isClosed: boolean
}): "allow" | "deny_cap" | "deny_invalid" => {
  const cap = Math.trunc(input.capMicros)
  const spent = Math.trunc(input.spentMicros)
  const reserved = Math.trunc(input.reservedMicros)
  const est = Math.trunc(input.estMicros)
  if (cap <= 0 || spent < 0 || reserved < 0 || est < 0) return "deny_invalid"
  if (input.isClosed) return "deny_cap"
  if (spent + reserved + est > cap) return "deny_cap"
  return "allow"
}

export const settleTaskBudget = (input: {
  readonly capMicros: number
  readonly spentMicros: number
  readonly reservedMicros: number
  readonly holdMicros: number
  readonly actualMicros: number
}):
  | {
      readonly ok: true
      readonly newSpentMicros: number
      readonly newReservedMicros: number
      readonly remainingMicros: number
    }
  | { readonly ok: false } => {
  const cap = Math.trunc(input.capMicros)
  const spent = Math.trunc(input.spentMicros)
  const reserved = Math.trunc(input.reservedMicros)
  const hold = Math.trunc(input.holdMicros)
  const actual = Math.trunc(input.actualMicros)
  if (cap <= 0 || spent < 0 || reserved < 0 || hold < 0 || actual < 0 || hold > reserved) {
    return { ok: false }
  }
  const newSpentMicros = spent + actual
  const newReservedMicros = reserved - hold
  const remainingMicros = Math.max(0, cap - newSpentMicros - newReservedMicros)
  return { ok: true, newSpentMicros, newReservedMicros, remainingMicros }
}

// ---------------------------------------------------------------------------
// Declarative Per-Request Routing Controls (`GW-04` / `#14708`)
// ---------------------------------------------------------------------------

export interface ParsedGatewayRoutingControls {
  readonly ranking: GatewayRankingMode
  readonly zdr: boolean
  readonly ceiling: GatewayPriceCeiling
  readonly quantizations: ReadonlyArray<string> | null
  readonly promptCacheMode: GatewayPromptCacheMode
  readonly promptCacheSession: string | null
  readonly streamReceipt: boolean
  readonly taskBudgetId: string | null
  readonly experimentSlug: string | null
  readonly endUser: string | null
  readonly whiteLabel: boolean
}

export type ParseGatewayControlsResult =
  | { readonly ok: true; readonly value: ParsedGatewayRoutingControls }
  | {
      readonly ok: false
      readonly status: 400
      readonly code: string
      readonly param: string
      readonly message: string
    }

const RANKING_ALIASES: Readonly<Record<string, GatewayRankingMode>> = {
  balance: "balance",
  discount: "discount",
  cost: "discount",
  speed: "speed",
  ttft: "speed",
  throughput: "throughput",
  tps: "throughput",
  privacy: "privacy",
  local_first: "local_first",
  local: "local_first"
}

export const parseGatewayRoutingControls = (input: {
  readonly body: Readonly<Record<string, unknown>>
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly keyPromptCacheMode?: GatewayPromptCacheMode | undefined
  readonly keyWhiteLabel?: boolean | undefined
}): ParseGatewayControlsResult => {
  const { body, headers } = input

  // 1. ranking
  let ranking: GatewayRankingMode = "balance"
  if (body["ranking"] !== undefined && body["ranking"] !== null) {
    if (typeof body["ranking"] !== "string") {
      return {
        ok: false,
        status: 400,
        code: "invalid_ranking",
        param: "ranking",
        message:
          "ranking must be one of: balance, discount, cost, speed, ttft, throughput, tps, privacy, local_first."
      }
    }
    const mapped = RANKING_ALIASES[body["ranking"].trim().toLowerCase()]
    if (!mapped) {
      return {
        ok: false,
        status: 400,
        code: "invalid_ranking",
        param: "ranking",
        message: `Unsupported ranking "${body["ranking"]}". Expected one of: balance, discount, cost, speed, ttft, throughput, tps, privacy, local_first.`
      }
    }
    ranking = mapped
  }

  // 2. zdr
  let zdr = false
  if (body["zdr"] !== undefined && body["zdr"] !== null) {
    if (typeof body["zdr"] !== "boolean") {
      return {
        ok: false,
        status: 400,
        code: "invalid_zdr",
        param: "zdr",
        message: "zdr must be a boolean."
      }
    }
    zdr = body["zdr"]
  } else if (headers["x-oa-zdr"] === "1" || headers["x-oa-zdr"] === "true") {
    zdr = true
  }

  // 3. Price ceiling (`min_discount_percent`, `max_input_usd_per_million`, `max_output_usd_per_million`)
  let minDiscountPercent: number | undefined
  if (body["min_discount_percent"] !== undefined && body["min_discount_percent"] !== null) {
    const raw = body["min_discount_percent"]
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 99.99) {
      return {
        ok: false,
        status: 400,
        code: "invalid_min_discount",
        param: "min_discount_percent",
        message: "min_discount_percent must be a finite number between 0 and 99.99."
      }
    }
    minDiscountPercent = raw
  }

  let maxInputPerMillionMicros: number | undefined
  if (
    body["max_input_usd_per_million"] !== undefined &&
    body["max_input_usd_per_million"] !== null
  ) {
    const raw = body["max_input_usd_per_million"]
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
      return {
        ok: false,
        status: 400,
        code: "invalid_price_ceiling",
        param: "max_input_usd_per_million",
        message: "max_input_usd_per_million must be a positive finite number."
      }
    }
    maxInputPerMillionMicros = Math.floor(raw * 1_000_000)
  }

  let maxOutputPerMillionMicros: number | undefined
  if (
    body["max_output_usd_per_million"] !== undefined &&
    body["max_output_usd_per_million"] !== null
  ) {
    const raw = body["max_output_usd_per_million"]
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
      return {
        ok: false,
        status: 400,
        code: "invalid_price_ceiling",
        param: "max_output_usd_per_million",
        message: "max_output_usd_per_million must be a positive finite number."
      }
    }
    maxOutputPerMillionMicros = Math.floor(raw * 1_000_000)
  }

  // 4. provider.quantizations (verified precision builds only)
  let quantizations: ReadonlyArray<string> | null = null
  const providerObj =
    typeof body["provider"] === "object" && body["provider"] !== null && !Array.isArray(body["provider"])
      ? (body["provider"] as Record<string, unknown>)
      : null
  if (providerObj && providerObj["quantizations"] !== undefined) {
    if (!Array.isArray(providerObj["quantizations"]) || providerObj["quantizations"].length === 0) {
      return {
        ok: false,
        status: 400,
        code: "invalid_quantizations",
        param: "provider.quantizations",
        message: "provider.quantizations must be a non-empty array of supported precision tags."
      }
    }
    const normalized: Array<string> = []
    for (const item of providerObj["quantizations"]) {
      if (typeof item !== "string") {
        return {
          ok: false,
          status: 400,
          code: "invalid_quantizations",
          param: "provider.quantizations",
          message: "Every item in provider.quantizations must be a string."
        }
      }
      const clean = item.trim().toLowerCase() === "bfloat16" ? "bf16" : item.trim().toLowerCase()
      if (!QUANTIZATION_SET.has(clean)) {
        return {
          ok: false,
          status: 400,
          code: "invalid_quantizations",
          param: "provider.quantizations",
          message: `Unsupported quantization "${item}" in provider.quantizations.`
        }
      }
      if (!normalized.includes(clean)) normalized.push(clean)
    }
    quantizations = normalized
  }

  // 5. Prompt cache mode & sticky session
  const rawCacheHeader = (headers["x-oa-prompt-cache"] ?? "").trim().toLowerCase()
  let promptCacheMode: GatewayPromptCacheMode = input.keyPromptCacheMode ?? "passthrough"
  if (rawCacheHeader.length > 0) {
    if (
      rawCacheHeader !== "on" &&
      rawCacheHeader !== "off" &&
      rawCacheHeader !== "passthrough" &&
      rawCacheHeader !== "require"
    ) {
      return {
        ok: false,
        status: 400,
        code: "invalid_prompt_cache_mode",
        param: "x-oa-prompt-cache",
        message: "x-oa-prompt-cache must be one of: on, off, passthrough, require."
      }
    }
    // Key-level `require` cannot be weakened unless caller explicitly sets `off`
    if (input.keyPromptCacheMode === "require" && rawCacheHeader !== "off") {
      promptCacheMode = "require"
    } else {
      promptCacheMode = rawCacheHeader
    }
  }

  const rawSessionHeader = (headers["x-oa-prompt-cache-session"] ?? "").trim()
  const rawBodyCacheKey =
    typeof body["prompt_cache_key"] === "string" ? body["prompt_cache_key"].trim() : ""
  const promptCacheSession = rawSessionHeader || rawBodyCacheKey || null

  const streamReceipt =
    headers["x-oa-stream-receipt"] === "1" || headers["x-oa-stream-receipt"] === "true"
  const taskBudgetId = (headers["x-oa-task-budget"] ?? "").trim() || null
  const experimentSlug = (headers["x-oa-experiment"] ?? "").trim() || null
  const endUser = (headers["x-oa-end-user"] ?? "").trim() || null

  return {
    ok: true,
    value: {
      ranking,
      zdr,
      ceiling: {
        ...(minDiscountPercent !== undefined ? { minDiscountPercent } : {}),
        ...(maxInputPerMillionMicros !== undefined ? { maxInputPerMillionMicros } : {}),
        ...(maxOutputPerMillionMicros !== undefined ? { maxOutputPerMillionMicros } : {})
      },
      quantizations,
      promptCacheMode,
      promptCacheSession,
      streamReceipt,
      taskBudgetId,
      experimentSlug,
      endUser,
      whiteLabel: Boolean(input.keyWhiteLabel)
    }
  }
}

const GATEWAY_ONLY_BODY_KEYS: ReadonlySet<string> = new Set([
  "min_discount_percent",
  "max_input_usd_per_million",
  "max_output_usd_per_million",
  "ranking",
  "zdr",
  "provider"
])

/** Removes OpenAgents gateway-only routing fields before forwarding to upstream engines. */
export const stripGatewayRequestFields = (
  body: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(body)) {
    if (!GATEWAY_ONLY_BODY_KEYS.has(k)) {
      out[k] = v
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Candidate Scoring & Preflight Supply Evaluation (`GW-04`)
// ---------------------------------------------------------------------------

export interface GatewayRoutingCandidate {
  readonly id: string
  readonly plane: 0 | 1 | 2 | 3 | 4
  readonly atLevel: 1 | 2 | 3 | 4
  readonly zdrCapable: boolean
  readonly inputPerMillionMicros: number
  readonly outputPerMillionMicros: number
  readonly estimatedTtftMs: number
  readonly estimatedTps: number
  readonly reliabilityScore: number // 0..1
  readonly quantizations: ReadonlyArray<string>
  readonly promptCacheVerified: boolean
}

export const filterAndRankGatewayCandidates = (input: {
  readonly model: GatewayCatalogModel
  readonly candidates: ReadonlyArray<GatewayRoutingCandidate>
  readonly controls: ParsedGatewayRoutingControls
}):
  | { readonly ok: true; readonly ranked: ReadonlyArray<GatewayRoutingCandidate> }
  | {
      readonly ok: false
      readonly status: 400 | 503
      readonly code: string
      readonly param: string | null
      readonly message: string
    } => {
  let eligible = [...input.candidates]

  // 1. ZDR filter (strict AtLevel 4 / ZDR-capable, zero downgrade)
  if (input.controls.zdr) {
    eligible = eligible.filter((c) => c.zdrCapable && c.atLevel >= 4)
    if (eligible.length === 0) {
      return {
        ok: false,
        status: 503,
        code: "zdr_unavailable",
        param: "zdr",
        message: `No AtLevel-4 ZDR supply is currently eligible for ${input.model.id}.`
      }
    }
  }

  // 2. Verified quantization filter (fail closed 400, never silently downgrade)
  if (input.controls.quantizations !== null) {
    const allowed = new Set(input.controls.quantizations)
    eligible = eligible.filter((c) => c.quantizations.some((q) => allowed.has(q.toLowerCase())))
    if (eligible.length === 0) {
      return {
        ok: false,
        status: 400,
        code: "no_capable_providers_available",
        param: "provider.quantizations",
        message: `No verified host for ${input.model.id} matches provider.quantizations=${input.controls.quantizations.join(",")}.`
      }
    }
  }

  // 3. Prompt cache `require` mode
  if (input.controls.promptCacheMode === "require") {
    eligible = eligible.filter((c) => c.promptCacheVerified)
    if (eligible.length === 0) {
      return {
        ok: false,
        status: 503,
        code: "prompt_cache_unavailable",
        param: "prompt_cache_mode",
        message: `No verified prompt-cache route is currently available for ${input.model.id}.`
      }
    }
  }

  // 4. Hard price ceiling (`min_discount_percent` / `max_*_usd_per_million`)
  const hasCeiling =
    input.controls.ceiling.minDiscountPercent !== undefined ||
    input.controls.ceiling.maxInputPerMillionMicros !== undefined ||
    input.controls.ceiling.maxOutputPerMillionMicros !== undefined

  if (hasCeiling) {
    eligible = eligible.filter((c) =>
      evaluateGatewayPriceCeiling({
        listInputPerMillionMicros: input.model.referenceInputPerMillionMicros,
        listOutputPerMillionMicros: input.model.referenceOutputPerMillionMicros,
        offerInputPerMillionMicros: c.inputPerMillionMicros,
        offerOutputPerMillionMicros: c.outputPerMillionMicros,
        ceiling: input.controls.ceiling
      })
    )
    if (eligible.length === 0) {
      return {
        ok: false,
        status: 503,
        code: "min_discount_unavailable",
        param: "min_discount_percent",
        message: `No supply for ${input.model.id} currently meets the requested price ceiling.`
      }
    }
  }

  // 5. Score & rank (30% reliability + 70% mode objective)
  const maxPrice = Math.max(
    1,
    ...eligible.map((c) => c.inputPerMillionMicros + c.outputPerMillionMicros)
  )
  const maxTtft = Math.max(1, ...eligible.map((c) => c.estimatedTtftMs))
  const maxTps = Math.max(1, ...eligible.map((c) => c.estimatedTps))

  const scoreCandidate = (c: GatewayRoutingCandidate): number => {
    const rel = Math.max(0, Math.min(1, c.reliabilityScore))
    const priceNorm = 1 - (c.inputPerMillionMicros + c.outputPerMillionMicros) / (maxPrice + 1)
    const speedNorm = 1 - c.estimatedTtftMs / (maxTtft + 1)
    const tpsNorm = c.estimatedTps / maxTps
    const privacyNorm = c.atLevel / 4

    let obj = 0
    switch (input.controls.ranking) {
      case "discount":
        obj = priceNorm
        break
      case "speed":
        obj = speedNorm
        break
      case "throughput":
        obj = tpsNorm
        break
      case "privacy":
        obj = privacyNorm
        break
      case "local_first":
        obj = c.plane === 0 ? 1.0 : 0.4 * priceNorm + 0.3 * speedNorm
        break
      case "balance":
      default:
        obj = 0.9 * priceNorm + 0.1 * speedNorm
        break
    }
    return 0.3 * rel + 0.7 * obj
  }

  eligible.sort((a, b) => scoreCandidate(b) - scoreCandidate(a))
  return { ok: true, ranked: eligible }
}

// ---------------------------------------------------------------------------
// Deterministic Sticky A/B Experiment Bucketing (`GW-07` / `#14711`)
// ---------------------------------------------------------------------------

export interface GatewayExperimentVariant {
  readonly name: string
  readonly weight: number
  readonly model?: string | undefined
  readonly systemPromptPrefix?: string | undefined
  readonly cartridgeId?: string | undefined
  readonly ranking?: GatewayRankingMode | undefined
}

const fnv1a32 = (input: string): number => {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Deterministically assigns a sticky variant from `(experimentSlug, stickyKey)`. */
export const selectStickyExperimentVariant = (
  experimentSlug: string,
  stickyKey: string,
  variants: ReadonlyArray<GatewayExperimentVariant>
): GatewayExperimentVariant | null => {
  const valid = variants.filter((v) => Number.isFinite(v.weight) && v.weight > 0)
  if (valid.length === 0) return null
  const totalWeight = valid.reduce((acc, v) => acc + v.weight, 0)
  const bucket = (fnv1a32(`${experimentSlug}:${stickyKey}`) % 10_000) / 10_000
  let cursor = 0
  for (const variant of valid) {
    cursor += variant.weight / totalWeight
    if (bucket < cursor) return variant
  }
  return valid[valid.length - 1] ?? null
}

export {
  createAnthropicSseTranslator,
  createResponsesSseTranslator,
  estimateAnthropicInputTokens,
  translateAnthropicMessagesToChat,
  translateChatResponseToAnthropicMessage,
  translateChatResponseToOpenAiResponse,
  translateResponsesToChat,
  type TranslatedSseController
} from "./gateway-translators.ts"

// ---------------------------------------------------------------------------
// API Request/Response Schemas (`GW-03`, `GW-06`, `GW-07`)
// ---------------------------------------------------------------------------

export const UpdateAutoRechargeRequestSchema = Schema.Struct({
  enabled: Schema.Boolean,
  threshold_usd: Schema.Number,
  recharge_amount_usd: Schema.Number
})
export type UpdateAutoRechargeRequest = typeof UpdateAutoRechargeRequestSchema.Type

export const CreateTaskBudgetRequestSchema = Schema.Struct({
  label: Schema.optional(Schema.String),
  cap_usd: Schema.Number
})
export type CreateTaskBudgetRequest = typeof CreateTaskBudgetRequestSchema.Type

export const PatchTaskBudgetRequestSchema = Schema.Struct({
  label: Schema.optional(Schema.String),
  cap_usd: Schema.optional(Schema.Number)
})
export type PatchTaskBudgetRequest = typeof PatchTaskBudgetRequestSchema.Type

export const CreateExperimentRequestSchema = Schema.Struct({
  slug: Schema.String,
  name: Schema.optional(Schema.String),
  variants: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      weight: Schema.Number,
      model: Schema.optional(Schema.String),
      systemPromptPrefix: Schema.optional(Schema.String),
      cartridgeId: Schema.optional(Schema.String),
      ranking: Schema.optional(GatewayRankingModeSchema)
    })
  )
})
export type CreateExperimentRequest = typeof CreateExperimentRequestSchema.Type

export const CreateFeedbackRequestSchema = Schema.Struct({
  request_id: Schema.String,
  score: Schema.Number,
  passed: Schema.optional(Schema.Boolean),
  comment: Schema.optional(Schema.String)
})
export type CreateFeedbackRequest = typeof CreateFeedbackRequestSchema.Type
