import { Result, Schema, SchemaIssue } from "effect"

export const PrecognitionTierSchema = Schema.Literals(["starter", "pro", "enterprise"])
export type PrecognitionTier = typeof PrecognitionTierSchema.Type

export interface PrecognitionTierOption {
  readonly id: PrecognitionTier
  readonly label: string
  readonly priceUsd: string
}

export const PRECOGNITION_TIERS: ReadonlyArray<PrecognitionTierOption> = [
  { id: "starter", label: "Starter", priceUsd: "$0.00" },
  { id: "pro", label: "Pro", priceUsd: "$20.00" },
  { id: "enterprise", label: "Enterprise", priceUsd: "$200.00" }
]

export const RESERVED_DEMO_HANDLES: ReadonlySet<string> = new Set([
  "@admin",
  "@root",
  "@coalesce"
])

export const PrecognitionDemoFormSchema = Schema.Struct({
  handle: Schema.String.check(
    Schema.isPattern(/^@[a-z0-9_]{3,24}$/, {
      message: "Start with @ and use 3–24 lowercase letters, digits, or underscores."
    })
  ),
  projectSlug: Schema.String.check(
    Schema.isMinLength(3, {
      message: "Use at least 3 characters."
    }),
    Schema.isMaxLength(36, {
      message: "Keep slug under 36 characters."
    }),
    Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
      message: "Use 3–36 lowercase letters, digits, and single hyphens."
    })
  ),
  tier: PrecognitionTierSchema
})

export type PrecognitionDemoForm = typeof PrecognitionDemoFormSchema.Type

export const INITIAL_PRECOGNITION_FORM: PrecognitionDemoForm = {
  handle: "@ada",
  projectSlug: "voice-orb-v2",
  tier: "pro"
}

export const PrecognitionReceiptSchema = Schema.Struct({
  status: Schema.Literals([201, 204, 422]),
  precognition: Schema.Boolean,
  precognitionSuccess: Schema.Boolean,
  validateOnly: Schema.String,
  message: Schema.String,
  errors: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  handlerRuns: Schema.Number,
  transport: Schema.Literals(["server-http", "isomorphic-schema"])
})

export type PrecognitionReceipt = typeof PrecognitionReceiptSchema.Type

export function formatSchemaErrorsClient(
  issue: SchemaIssue.Issue
): Record<string, ReadonlyArray<string>> {
  const formatted = SchemaIssue.makeFormatterStandardSchemaV1()(issue)
  const grouped = new Map<string, Array<string>>()

  for (const item of formatted.issues) {
    const segs: Array<string> = []
    for (const seg of item.path ?? []) {
      if (typeof seg === "object" && seg !== null && "key" in seg) {
        segs.push(String(seg.key))
      } else {
        segs.push(String(seg))
      }
    }
    const key = segs.length > 0 ? segs.join(".") : "_root"
    const existing = grouped.get(key)
    if (existing) {
      if (!existing.includes(item.message)) {
        existing.push(item.message)
      }
    } else {
      grouped.set(key, [item.message])
    }
  }

  const out: Record<string, ReadonlyArray<string>> = {}
  for (const [k, v] of grouped.entries()) {
    out[k] = v
  }
  return out
}

export function filterErrorsByValidateOnly(
  errors: Readonly<Record<string, ReadonlyArray<string>>>,
  validateOnly: string
): Record<string, ReadonlyArray<string>> {
  const trimmed = validateOnly.trim()
  if (trimmed.length === 0 || trimmed === "*") {
    return { ...errors }
  }
  const allowed = new Set(
    trimmed
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  )
  const out: Record<string, ReadonlyArray<string>> = {}
  for (const [k, msgs] of Object.entries(errors)) {
    if (allowed.has(k)) {
      out[k] = msgs
    }
  }
  return out
}

export function summarizeFieldErrorMap(
  errors: Readonly<Record<string, ReadonlyArray<string>>>
): string {
  const flat: Array<string> = []
  for (const list of Object.values(errors)) {
    for (const m of list) {
      flat.push(m)
    }
  }
  const first = flat[0] ?? "Validation failed."
  if (flat.length <= 1) return first
  const rest = flat.length - 1
  return `${first} (and ${rest} more error${rest === 1 ? "" : "s"})`
}

/**
 * Pure isomorphic client-side Precognition evaluator backed by the exact same
 * `PrecognitionDemoFormSchema` + reserved-handle rule used by `bootstrap/app.ts`.
 */
export function evaluatePrecognitionIsomorphic(
  form: PrecognitionDemoForm,
  options: {
    readonly validateOnly: string
    readonly isSubmit: boolean
    readonly prevHandlerRuns: number
    readonly transport?: "server-http" | "isomorphic-schema"
  }
): PrecognitionReceipt {
  const res = Schema.decodeUnknownResult(PrecognitionDemoFormSchema)(form, {
    errors: "all"
  })

  let collected: Record<string, ReadonlyArray<string>> = {}
  if (Result.isFailure(res)) {
    collected = formatSchemaErrorsClient(res.failure.issue)
  } else if (RESERVED_DEMO_HANDLES.has(res.success.handle.toLowerCase())) {
    collected = {
      handle: [`Handle ${res.success.handle} is reserved.`]
    }
  }

  const validateOnly = options.isSubmit ? "*" : options.validateOnly
  const relevant = filterErrorsByValidateOnly(collected, validateOnly)
  const transport = options.transport ?? "isomorphic-schema"

  if (Object.keys(relevant).length > 0) {
    return {
      status: 422,
      precognition: !options.isSubmit,
      precognitionSuccess: false,
      validateOnly,
      message: summarizeFieldErrorMap(relevant),
      errors: relevant,
      handlerRuns: options.prevHandlerRuns,
      transport
    }
  }

  if (options.isSubmit) {
    const tierInfo = PRECOGNITION_TIERS.find((t) => t.id === form.tier) ?? PRECOGNITION_TIERS[0]!
    return {
      status: 201,
      precognition: false,
      precognitionSuccess: true,
      validateOnly: "*",
      message: `Created ${form.handle}/${form.projectSlug} on ${tierInfo.label} (${tierInfo.priceUsd}).`,
      errors: {},
      handlerRuns: options.prevHandlerRuns + 1,
      transport
    }
  }

  return {
    status: 204,
    precognition: true,
    precognitionSuccess: true,
    validateOnly,
    message: "204 No Content · Precognition-Success: true",
    errors: {},
    handlerRuns: options.prevHandlerRuns,
    transport
  }
}
