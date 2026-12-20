/**
 * Declarative `effect/cli` flag helpers for Psionic Code.
 * Adapted from `anomalyco/opencode` (`packages/cli/src/framework/flag.ts` @ `611984b651`, MIT).
 */
import * as Flag from "effect/cli/Flag"

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const nonEmpty = (name: string, trim: boolean) => (raw: string): string => {
  const val = trim ? raw.trim() : raw
  if (!val) throw new Error(`non-empty value for --${name}`)
  return val
}

/** `--name` and `--name=` parse as `true`, `--name=value` as `value`; next arg is never consumed. */
export function optionalValue(name: string, metavar: string) {
  return Flag.String(name).pipe(
    Flag.withOptionalValue(""),
    Flag.withMetavar(metavar),
    Flag.map((value): string | true => value || true),
    Flag.optional
  )
}

export const boolOpt = (name: string, desc: string, alias?: string) => {
  const f = Flag.Boolean(name).pipe(Flag.withDescription(desc), Flag.withoutNegation)
  return (alias ? f.pipe(Flag.withAlias(alias)) : f).pipe(Flag.optional)
}

export const boolDef = (name: string, desc: string, alias?: string) => {
  const f = Flag.Boolean(name).pipe(Flag.withDescription(desc), Flag.withoutNegation)
  return (alias ? f.pipe(Flag.withAlias(alias)) : f).pipe(Flag.withDefault(false))
}

export const parsedOpt = <A>(name: string, parse: (raw: string) => A, desc: string, alias?: string) => {
  const f = Flag.String(name).pipe(Flag.mapTryCatch(parse, errMsg), Flag.withDescription(desc))
  return (alias ? f.pipe(Flag.withAlias(alias)) : f).pipe(Flag.optional)
}

export const trimmedOpt = (name: string, desc: string, alias?: string) => parsedOpt(name, nonEmpty(name, true), desc, alias)
export const rawOpt = (name: string, desc: string, alias?: string) => parsedOpt(name, nonEmpty(name, false), desc, alias)

export const trimmedList = (name: string, desc: string, alias?: string) => {
  const f = Flag.String(name).pipe(Flag.mapTryCatch(nonEmpty(name, true), errMsg), Flag.withDescription(desc))
  return (alias ? f.pipe(Flag.withAlias(alias)) : f).pipe(Flag.atMost(256))
}

export const CliFlag = {
  optionalValue,
  boolOpt,
  boolDef,
  parsedOpt,
  trimmedOpt,
  rawOpt,
  trimmedList
} as const
