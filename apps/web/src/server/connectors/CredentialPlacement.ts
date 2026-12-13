import { Schema } from "effect"

/**
 * Declarative, non-stringifiable Credential Placement DSL (Effect v4).
 *
 * Adapted from MIT-licensed `UsefulSoftwareCo/executor` (`v2`, commit `39fbe4c1b`,
 * `packages/apps/src/implementation/placement.ts` & `contracts/placement.ts`).
 *
 * Security invariant: field references (`FieldRef`) and template values (`PlacementValue`)
 * are opaque objects whose `toString`, `toJSON`, and `Symbol.toPrimitive` throw `TypeError`,
 * ensuring secret fields cannot be accidentally interpolated into arbitrary strings or logs.
 */

export const PlacementFieldRefSchema = Schema.Struct({
  field: Schema.String
})

export const PlacementTextPartSchema = Schema.Union([
  Schema.String,
  PlacementFieldRefSchema
])
export type PlacementTextPart = typeof PlacementTextPartSchema.Type

export const PlacementBase64PartSchema = Schema.Struct({
  base64: Schema.Array(PlacementTextPartSchema)
})

export const PlacementPartSchema = Schema.Union([
  Schema.String,
  PlacementFieldRefSchema,
  PlacementBase64PartSchema
])
export type PlacementPart = typeof PlacementPartSchema.Type

export const CredentialPlacementSchema = Schema.Struct({
  in: Schema.Literals(["header", "query"]),
  name: Schema.String,
  value: Schema.Array(PlacementPartSchema)
})
export type CredentialPlacement = typeof CredentialPlacementSchema.Type

export const CredentialPlacementsSchema = Schema.Array(CredentialPlacementSchema)
export type CredentialPlacements = typeof CredentialPlacementsSchema.Type

const misuseMessage = (label: string): string =>
  `${label} is a credential placement, not a string. Build placement values with t\`...\`, such as t\`Bearer \${token}\`, instead of untagged template literals or string concatenation.`

class NotAString {
  readonly #described: string
  constructor(described: string) {
    this.#described = described
  }
  [Symbol.toPrimitive](): never {
    throw new TypeError(misuseMessage(this.#described))
  }
  toString(): never {
    throw new TypeError(misuseMessage(this.#described))
  }
  toJSON(): never {
    throw new TypeError(misuseMessage(this.#described))
  }
}

export class FieldRef<Name extends string = string> extends NotAString {
  readonly field: Name
  constructor(field: Name) {
    super(`The field reference ${JSON.stringify(field)}`)
    this.field = field
  }
}

export class PlacementValue extends NotAString {
  readonly parts: ReadonlyArray<PlacementPart>
  constructor(parts: ReadonlyArray<PlacementPart>) {
    super("A t`...` placement value")
    this.parts = parts
  }
}

export type PlacementInput = string | FieldRef | PlacementValue

const partsOf = (input: unknown): ReadonlyArray<PlacementPart> => {
  if (typeof input === "string") return input === "" ? [] : [input]
  if (input instanceof FieldRef) return [{ field: input.field }]
  if (input instanceof PlacementValue) return input.parts
  throw new TypeError(
    `A credential placement interpolates text, a FieldRef, t\`...\`, or base64(...), not ${typeof input}.`
  )
}

const joinAdjacentText = (parts: ReadonlyArray<PlacementPart>): Array<PlacementPart> => {
  const out: Array<PlacementPart> = []
  for (const part of parts) {
    const prev = out[out.length - 1]
    if (typeof part === "string" && typeof prev === "string") {
      out[out.length - 1] = prev + part
    } else {
      out.push(part)
    }
  }
  return out
}

/** Tagged template literal for safe credential placement composition. */
export const t = (
  strings: TemplateStringsArray,
  ...values: ReadonlyArray<PlacementInput>
): PlacementValue =>
  new PlacementValue(
    joinAdjacentText(
      strings.flatMap((text, idx) => [
        ...partsOf(text),
        ...(idx < values.length ? partsOf(values[idx]) : [])
      ])
    )
  )

/** Base64-encode a UTF-8 placement value (e.g. Basic auth `user:password`). */
export const base64 = (value: PlacementInput): PlacementValue => {
  const inner: Array<PlacementTextPart> = []
  for (const part of partsOf(value)) {
    if (typeof part === "object" && "base64" in part) {
      throw new TypeError("base64(...) cannot contain another base64(...).")
    }
    inner.push(part)
  }
  if (inner.length === 0) throw new TypeError("base64(...) requires a non-empty value.")
  return new PlacementValue([{ base64: inner }])
}

const requireValueParts = (input: unknown): Array<PlacementPart> => {
  const parts = joinAdjacentText(partsOf(input))
  if (parts.length === 0) throw new TypeError("A credential placement requires a non-empty value.")
  return parts
}

/** Place a credential value in an HTTP header (case-insensitive name normalized to lowercase). */
export const header = (name: string, input: PlacementInput): CredentialPlacement => {
  const clean = name.trim().toLowerCase()
  if (clean.length === 0) throw new TypeError("Header placement requires a non-empty header name.")
  return { in: "header", name: clean, value: requireValueParts(input) }
}

/** Place a credential value in a URL query parameter. */
export const query = (name: string, input: PlacementInput): CredentialPlacement => {
  const clean = name.trim()
  if (clean.length === 0) throw new TypeError("Query placement requires a non-empty parameter name.")
  return { in: "query", name: clean, value: requireValueParts(input) }
}

/** Standard `Authorization: Bearer <token>` placement. */
export const bearer = (token: PlacementInput): CredentialPlacement =>
  header("authorization", t`Bearer ${token}`)

/** Standard `Authorization: Basic <base64(user:password)>` placement. */
export const basic = (user: PlacementInput, password: PlacementInput): CredentialPlacement =>
  header("authorization", t`Basic ${base64(t`${user}:${password}`)}`)

export type FieldRefs<Names extends string> = { readonly [K in Names]: FieldRef<K> }

/**
 * Evaluate a placement builder once with opaque `FieldRef`s and return normalized
 * serializable `CredentialPlacement` data.
 */
export const declarePlacements = <Names extends string>(
  fieldNames: ReadonlyArray<Names>,
  builder: (fields: FieldRefs<Names>) => CredentialPlacement | ReadonlyArray<CredentialPlacement>
): ReadonlyArray<CredentialPlacement> => {
  const refs = Object.create(null) as Record<string, FieldRef<string>>
  for (const name of fieldNames) {
    refs[name] = new FieldRef(name)
  }
  const built = builder(refs as FieldRefs<Names>)
  return Array.isArray(built) ? [...built] : [built as CredentialPlacement]
}

/** Render a `CredentialPlacement` template with concrete field values. */
export const renderPlacement = (
  placement: CredentialPlacement,
  fields: Readonly<Record<string, string>>
): string => {
  const renderTextPart = (part: PlacementTextPart): string => {
    if (typeof part === "string") return part
    const val = fields[part.field]
    if (val === undefined) {
      throw new TypeError(`Missing credential field '${part.field}' for placement '${placement.in}:${placement.name}'`)
    }
    return val
  }

  let out = ""
  for (const part of placement.value) {
    if (typeof part === "string") {
      out += part
    } else if ("field" in part) {
      out += renderTextPart(part)
    } else {
      const inner = part.base64.map(renderTextPart).join("")
      out += Buffer.from(inner, "utf8").toString("base64")
    }
  }
  return out
}

/** Extract all field names referenced by a placement. */
export const placementFieldNames = (placement: CredentialPlacement): ReadonlySet<string> => {
  const names = new Set<string>()
  for (const part of placement.value) {
    if (typeof part === "string") continue
    if ("field" in part) names.add(part.field)
    else {
      for (const inner of part.base64) {
        if (typeof inner === "object" && "field" in inner) names.add(inner.field)
      }
    }
  }
  return names
}
