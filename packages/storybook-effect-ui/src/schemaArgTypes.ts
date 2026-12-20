import type { Control, Controls } from "@openagentsinc/ui/library"
import type { ArgTypesEnhancer, StrictInputType } from "storybook/internal/types"
import type { EffectUiRenderer } from "./types.ts"

export interface SchemaAstCheck {
  readonly _tag?: string | undefined
  readonly annotations?: Readonly<Record<string, unknown>> | undefined
}

export interface SchemaAstLike {
  readonly _tag?: string | undefined
  readonly literal?: unknown
  readonly types?: ReadonlyArray<SchemaAstLike> | undefined
  readonly to?: SchemaAstLike | undefined
  readonly annotations?: Readonly<Record<string, unknown>> | undefined
  readonly checks?: ReadonlyArray<SchemaAstCheck> | undefined
  readonly context?: {
    readonly isOptional?: boolean | undefined
  } | undefined
}

export interface SchemaFieldLike {
  readonly ast: SchemaAstLike
}

export interface SchemaStructLike {
  readonly fields: Readonly<Record<string, SchemaFieldLike>>
}

type PrimitiveLiteral = string | number | boolean

const extractLiterals = (ast: SchemaAstLike): ReadonlyArray<PrimitiveLiteral> | undefined => {
  if (ast._tag === "Literal") {
    const lit = ast.literal
    if (typeof lit === "string" || typeof lit === "number" || typeof lit === "boolean") {
      return [lit]
    }
    return undefined
  }
  if (ast._tag === "Union" && Array.isArray(ast.types)) {
    const members = ast.types.filter(
      (member) =>
        member._tag !== "Undefined" &&
        member._tag !== "Null" &&
        !(member._tag === "Literal" && member.literal === null)
    )
    if (members.length === 0) return undefined
    const collected: Array<PrimitiveLiteral> = []
    for (const member of members) {
      const inner = extractLiterals(member)
      if (inner === undefined) return undefined
      for (const value of inner) {
        if (!collected.includes(value)) collected.push(value)
      }
    }
    return collected.length > 0 ? collected : undefined
  }
  if (ast.to !== undefined) {
    return extractLiterals(ast.to)
  }
  return undefined
}

interface UnwrappedScalar {
  readonly tag: "String" | "Number" | "Boolean"
  readonly checks: ReadonlyArray<SchemaAstCheck>
  readonly annotations: Readonly<Record<string, unknown>>
}

const extractScalar = (ast: SchemaAstLike): UnwrappedScalar | undefined => {
  if (ast._tag === "String" || ast._tag === "Number" || ast._tag === "Boolean") {
    return {
      tag: ast._tag,
      checks: ast.checks ?? [],
      annotations: ast.annotations ?? {}
    }
  }
  if (ast._tag === "Union" && Array.isArray(ast.types)) {
    const members = ast.types.filter(
      (member) =>
        member._tag !== "Undefined" &&
        member._tag !== "Null" &&
        !(member._tag === "Literal" && member.literal === null)
    )
    if (members.length === 1 && members[0] !== undefined) {
      const inner = extractScalar(members[0])
      if (inner !== undefined) {
        return {
          tag: inner.tag,
          checks: [...(ast.checks ?? []), ...inner.checks],
          annotations: { ...inner.annotations, ...(ast.annotations ?? {}) }
        }
      }
    }
  }
  if (ast.to !== undefined) {
    const inner = extractScalar(ast.to)
    if (inner !== undefined) {
      return {
        tag: inner.tag,
        checks: [...(ast.checks ?? []), ...inner.checks],
        annotations: { ...inner.annotations, ...(ast.annotations ?? {}) }
      }
    }
  }
  return undefined
}

interface NumberBounds {
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly step?: number | undefined
}

const readNumberConstraint = (
  record: Readonly<Record<string, unknown>> | undefined,
  key: string
): number | undefined => {
  const value = record?.[key]
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

const extractNumberBounds = (checks: ReadonlyArray<SchemaAstCheck>): NumberBounds => {
  let min: number | undefined
  let max: number | undefined
  let step: number | undefined

  for (const check of checks) {
    const ann = check.annotations
    if (ann === undefined) continue
    const arb =
      typeof ann["arbitraryConstraint"] === "object" && ann["arbitraryConstraint"] !== null
        ? (ann["arbitraryConstraint"] as Readonly<Record<string, unknown>>)
        : undefined
    const rep =
      typeof ann["representation"] === "object" && ann["representation"] !== null
        ? (ann["representation"] as Readonly<Record<string, unknown>>)
        : undefined
    const payload =
      rep !== undefined && typeof rep["payload"] === "object" && rep["payload"] !== null
        ? (rep["payload"] as Readonly<Record<string, unknown>>)
        : undefined

    const foundMin =
      readNumberConstraint(arb, "minimum") ??
      readNumberConstraint(payload, "minimum") ??
      readNumberConstraint(arb, "exclusiveMinimum") ??
      readNumberConstraint(payload, "exclusiveMinimum")
    if (foundMin !== undefined) {
      min = min === undefined ? foundMin : Math.max(min, foundMin)
    }

    const foundMax =
      readNumberConstraint(arb, "maximum") ??
      readNumberConstraint(payload, "maximum") ??
      readNumberConstraint(arb, "exclusiveMaximum") ??
      readNumberConstraint(payload, "exclusiveMaximum")
    if (foundMax !== undefined) {
      max = max === undefined ? foundMax : Math.min(max, foundMax)
    }

    const foundStep =
      readNumberConstraint(arb, "multipleOf") ??
      readNumberConstraint(payload, "multipleOf") ??
      readNumberConstraint(payload, "divisor")
    if (foundStep !== undefined) {
      step = foundStep
    }
    if (rep?.["id"] === "effect/schema/isInt" && step === undefined) {
      step = 1
    }
  }

  return { min, max, step }
}

const readDescription = (ast: SchemaAstLike): string | undefined => {
  const direct = ast.annotations?.["description"]
  if (typeof direct === "string" && direct.trim() !== "") return direct
  if (ast._tag === "Union" && Array.isArray(ast.types)) {
    for (const member of ast.types) {
      const inner = readDescription(member)
      if (inner !== undefined) return inner
    }
  }
  return undefined
}

const readDefaultAnnotation = (ast: SchemaAstLike): unknown => {
  if (ast.annotations !== undefined && "default" in ast.annotations) {
    return ast.annotations["default"]
  }
  return undefined
}

export const inferControlFromSchemaAst = (
  name: string,
  ast: SchemaAstLike
): StrictInputType | undefined => {
  const description = readDescription(ast)
  const defaultValue = readDefaultAnnotation(ast)
  const isOptional = Boolean(
    ast.context?.isOptional === true ||
      (ast._tag === "Union" &&
        Array.isArray(ast.types) &&
        ast.types.some((member) => member._tag === "Undefined"))
  )

  const baseMeta = {
    name,
    ...(description !== undefined ? { description } : {}),
    ...(defaultValue !== undefined ? { defaultValue } : {})
  }

  const literals = extractLiterals(ast)
  if (literals !== undefined) {
    if (
      literals.length === 2 &&
      typeof literals[0] === "boolean" &&
      typeof literals[1] === "boolean"
    ) {
      return {
        ...baseMeta,
        type: { name: "boolean", required: !isOptional },
        control: { type: "boolean" }
      }
    }
    const controlType = literals.length <= 4 ? "inline-radio" : "select"
    return {
      ...baseMeta,
      type: {
        name: "enum",
        value: [...literals] as Array<string | number>,
        required: !isOptional
      },
      options: [...literals],
      control: { type: controlType }
    }
  }

  const scalar = extractScalar(ast)
  if (scalar === undefined) return undefined

  const scalarDescription =
    description ??
    (typeof scalar.annotations["description"] === "string"
      ? scalar.annotations["description"]
      : undefined)
  const withScalarDesc =
    scalarDescription !== undefined ? { ...baseMeta, description: scalarDescription } : baseMeta

  if (scalar.tag === "Boolean") {
    return {
      ...withScalarDesc,
      type: { name: "boolean", required: !isOptional },
      control: { type: "boolean" }
    }
  }

  if (scalar.tag === "Number") {
    const bounds = extractNumberBounds(scalar.checks)
    return {
      ...withScalarDesc,
      type: { name: "number", required: !isOptional },
      control: {
        type: "number",
        ...(bounds.min !== undefined ? { min: bounds.min } : {}),
        ...(bounds.max !== undefined ? { max: bounds.max } : {}),
        ...(bounds.step !== undefined ? { step: bounds.step } : {})
      }
    }
  }

  return {
    ...withScalarDesc,
    type: { name: "string", required: !isOptional },
    control: { type: "text" }
  }
}

export const inferArgTypeFromOaControl = (name: string, ctrl: Control): StrictInputType => {
  if (ctrl.kind === "select") {
    const options = [...(ctrl.options ?? [])]
    return {
      name,
      defaultValue: ctrl.default,
      options,
      type: { name: "enum", value: options as Array<string | number>, required: false },
      control: { type: options.length <= 4 ? "inline-radio" : "select" }
    }
  }
  if (ctrl.kind === "boolean") {
    return {
      name,
      defaultValue: ctrl.default,
      type: { name: "boolean", required: false },
      control: { type: "boolean" }
    }
  }
  if (ctrl.kind === "number") {
    return {
      name,
      defaultValue: ctrl.default,
      type: { name: "number", required: false },
      control: {
        type: "number",
        ...(ctrl.min !== undefined ? { min: ctrl.min } : {}),
        ...(ctrl.max !== undefined ? { max: ctrl.max } : {}),
        ...(ctrl.step !== undefined ? { step: ctrl.step } : {})
      }
    }
  }
  return {
    name,
    defaultValue: ctrl.default,
    type: { name: "string", required: false },
    control: { type: "text" }
  }
}

export const argTypesFromOaControls = (controls: Controls): Record<string, StrictInputType> => {
  const out: Record<string, StrictInputType> = {}
  for (const [name, ctrl] of Object.entries(controls)) {
    out[name] = inferArgTypeFromOaControl(name, ctrl)
  }
  return out
}

export const argTypesFromSchemaStruct = (
  schema: SchemaStructLike
): Record<string, StrictInputType> => {
  const out: Record<string, StrictInputType> = {}
  for (const [name, field] of Object.entries(schema.fields)) {
    const inferred = inferControlFromSchemaAst(name, field.ast)
    if (inferred !== undefined) {
      out[name] = inferred
    }
  }
  return out
}

const isObjectOrFn = (value: unknown): value is Record<string, unknown> =>
  (typeof value === "object" && value !== null) || typeof value === "function"

const readComponentSchemaFields = (
  component: unknown
): Readonly<Record<string, SchemaFieldLike>> | undefined => {
  if (!isObjectOrFn(component)) return undefined
  const definition = component["definition"]
  if (!isObjectOrFn(definition)) return undefined
  const props = definition["props"]
  if (!isObjectOrFn(props)) return undefined
  const fields = props["fields"]
  if (!isObjectOrFn(fields)) return undefined
  return fields as Readonly<Record<string, SchemaFieldLike>>
}

export const effectSchemaArgTypesEnhancer: ArgTypesEnhancer<EffectUiRenderer> = (context) => {
  const derived: Record<string, StrictInputType> = { ...context.argTypes }

  const oaControls = context.parameters?.["oaControls"] as Controls | undefined
  if (isObjectOrFn(oaControls)) {
    for (const [name, ctrl] of Object.entries(oaControls)) {
      if (derived[name]?.control !== undefined) continue
      derived[name] = { ...derived[name], ...inferArgTypeFromOaControl(name, ctrl) }
    }
  }

  const explicitSchema = context.parameters?.["schema"] as SchemaStructLike | undefined
  const fields =
    readComponentSchemaFields(context.component) ??
    (isObjectOrFn(explicitSchema) ? explicitSchema.fields : undefined)
  if (fields !== undefined) {
    for (const [name, field] of Object.entries(fields)) {
      if (derived[name]?.control !== undefined) continue
      const inferred = inferControlFromSchemaAst(name, field.ast)
      if (inferred !== undefined) {
        derived[name] = { ...derived[name], ...inferred }
      }
    }
  }

  return derived
}
