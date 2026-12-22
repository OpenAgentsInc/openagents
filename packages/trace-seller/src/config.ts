import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  TraceAttributionSchema,
  TraceVisibilitySchema,
  type TraceAttribution,
  type TraceVisibility
} from "@openagentsinc/shared/trace-broker.ts"
import { Schema } from "effect"

export const TRACE_SELLER_CONFIG_SCHEMA_VERSION = "openagents.trace-seller-config.v1" as const

export const TraceSellerConfigV1Schema = Schema.Struct({
  schemaVersion: Schema.Literal(TRACE_SELLER_CONFIG_SCHEMA_VERSION),
  enabled: Schema.Boolean,
  brokerBaseUrl: Schema.String,
  defaultVisibility: TraceVisibilitySchema,
  defaultAttribution: TraceAttributionSchema,
  network: Schema.Literals(["bitcoin", "regtest"]),
  acceptedTermsVersion: Schema.NullOr(Schema.String),
  acceptedTermsSha256: Schema.NullOr(Schema.String),
  acceptedTermsAtMs: Schema.NullOr(Schema.Number),
  agentPubkeyHex: Schema.NullOr(Schema.String),
  agentNpub: Schema.NullOr(Schema.String),
  updatedAtMs: Schema.Number
})
export interface TraceSellerConfigV1 {
  readonly schemaVersion: typeof TRACE_SELLER_CONFIG_SCHEMA_VERSION
  readonly enabled: boolean
  readonly brokerBaseUrl: string
  readonly defaultVisibility: TraceVisibility
  readonly defaultAttribution: TraceAttribution
  readonly network: "bitcoin" | "regtest"
  readonly acceptedTermsVersion: string | null
  readonly acceptedTermsSha256: string | null
  readonly acceptedTermsAtMs: number | null
  readonly agentPubkeyHex: string | null
  readonly agentNpub: string | null
  readonly updatedAtMs: number
}

export const TraceLedgerReceiptSchema = Schema.Struct({
  purchaseId: Schema.String,
  quoteId: Schema.String,
  soldAtMs: Schema.Number,
  visibility: TraceVisibilitySchema,
  attribution: TraceAttributionSchema,
  totalPayoutSats: Schema.Number,
  paymentHash: Schema.String,
  paymentPreimage: Schema.NullOr(Schema.String),
  agreementEventId: Schema.String,
  stepsDigests: Schema.Array(Schema.String),
  trajectoryIds: Schema.Array(Schema.String)
})
export type TraceLedgerReceipt = typeof TraceLedgerReceiptSchema.Type

export const resolveTraceSellerDir = (explicitDir?: string): string =>
  explicitDir ??
  process.env["OA_TRACE_SELLER_HOME"] ??
  path.join(os.homedir(), ".openagents", "trace-seller")

export const defaultTraceSellerConfig = (
  overrides?: Partial<TraceSellerConfigV1>
): TraceSellerConfigV1 => ({
  schemaVersion: TRACE_SELLER_CONFIG_SCHEMA_VERSION,
  enabled: false,
  brokerBaseUrl: process.env["OPENAGENTS_BROKER_URL"] ?? "https://openagents.com",
  defaultVisibility: "private",
  defaultAttribution: "none",
  network: "bitcoin",
  acceptedTermsVersion: null,
  acceptedTermsSha256: null,
  acceptedTermsAtMs: null,
  agentPubkeyHex: null,
  agentNpub: null,
  updatedAtMs: Date.now(),
  ...overrides
})

export const readTraceSellerConfig = async (
  traceSellerDir?: string
): Promise<TraceSellerConfigV1> => {
  const dir = resolveTraceSellerDir(traceSellerDir)
  const filePath = path.join(dir, "config.json")
  try {
    const rawText = await fsp.readFile(filePath, "utf8")
    return Schema.decodeUnknownSync(TraceSellerConfigV1Schema)(JSON.parse(rawText))
  } catch {
    return defaultTraceSellerConfig()
  }
}

export const writeTraceSellerConfig = async (
  config: TraceSellerConfigV1,
  traceSellerDir?: string
): Promise<TraceSellerConfigV1> => {
  const dir = resolveTraceSellerDir(traceSellerDir)
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
  const filePath = path.join(dir, "config.json")
  const next: TraceSellerConfigV1 = { ...config, updatedAtMs: Date.now() }
  const tmpPath = `${filePath}.${process.pid}.tmp`
  await fsp.writeFile(tmpPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  await fsp.rename(tmpPath, filePath)
  return next
}

export const isTraceSellerEnabledOnDisk = async (
  traceSellerDir?: string
): Promise<boolean> => {
  const cfg = await readTraceSellerConfig(traceSellerDir)
  return cfg.enabled === true
}

export const appendTraceLedgerReceipt = async (
  receipt: TraceLedgerReceipt,
  traceSellerDir?: string
): Promise<void> => {
  const dir = resolveTraceSellerDir(traceSellerDir)
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
  const ledgerPath = path.join(dir, "ledger.jsonl")
  await fsp.appendFile(ledgerPath, `${JSON.stringify(receipt)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
}

export const readTraceLedgerReceipts = async (
  traceSellerDir?: string
): Promise<ReadonlyArray<TraceLedgerReceipt>> => {
  const dir = resolveTraceSellerDir(traceSellerDir)
  const ledgerPath = path.join(dir, "ledger.jsonl")
  let content: string
  try {
    content = await fsp.readFile(ledgerPath, "utf8")
  } catch {
    return []
  }
  const lines = content
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  const out: Array<TraceLedgerReceipt> = []
  for (const line of lines) {
    try {
      out.push(Schema.decodeUnknownSync(TraceLedgerReceiptSchema)(JSON.parse(line)))
    } catch (err) {
      if (err) continue
    }
  }
  return out
}

export const readImportedSessionDirs = async (
  traceSellerDir?: string
): Promise<ReadonlyArray<string>> => {
  const dir = resolveTraceSellerDir(traceSellerDir)
  const filePath = path.join(dir, "import-dirs.json")
  try {
    const raw = JSON.parse(await fsp.readFile(filePath, "utf8")) as unknown
    if (!Array.isArray(raw)) return []
    return Array.from(
      new Set(
        raw
          .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          .map((v) => path.resolve(v.trim()))
      )
    )
  } catch {
    return []
  }
}

export const registerImportedSessionDir = async (
  importDir: string,
  traceSellerDir?: string
): Promise<ReadonlyArray<string>> => {
  const resolved = path.resolve(importDir.trim())
  const existing = await readImportedSessionDirs(traceSellerDir)
  if (existing.includes(resolved)) return existing
  const next = [...existing, resolved]
  const dir = resolveTraceSellerDir(traceSellerDir)
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
  const filePath = path.join(dir, "import-dirs.json")
  const tmpPath = `${filePath}.${process.pid}.tmp`
  await fsp.writeFile(tmpPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  await fsp.rename(tmpPath, filePath)
  return next
}
