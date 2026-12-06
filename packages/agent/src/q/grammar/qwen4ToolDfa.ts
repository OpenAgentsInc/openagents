// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q1 Ch 53 XML tool-call grammar & DFA validator)
/**
 * Agent Q Constrained Qwen4 XML `<tool_call>` Grammar Compiler & Deterministic DFA Validator
 * (`packages/agent/src/q/grammar/qwen4ToolDfa.ts`).
 *
 * Implements the Phase Q1 Ch 53 constrained tool-call contract from `docs/agent-q/MASTER_SPEC.md`:
 * 1. Compiles active Tier-1 + admitted Tier-2 OpenAI tool schemas into a canonical GBNF grammar
 *    (`compileQwen4XmlToolsGbnf`) admitting `<tool_call>\n<function=NAME>\n<parameter=KEY>\n...`
 *    and `<exec_call module="NAME">...</exec_call>` Class-E exact-core control spans.
 * 2. Runs a zero-regex-backtracking deterministic state machine (`Qwen4XmlToolDfa`) that steps
 *    byte/character streams through `TEXT -> TOOL_OPEN -> FN_HEADER -> FN_BODY -> PARAM_HEADER ->
 *    PARAM_VALUE -> TOOL_CLOSE`, validates tool & parameter names, coerces scalar JSON types,
 *    checks required fields, and enforces the `<= 220`-line chunked-write guardrail (`MASTER_SPEC` Q6).
 */
import {
  coerceQwen4XmlParameterValue,
  type Qwen4ParamPrimitiveType
} from "../../providers/qwen4XmlToolCalls.ts"

export interface Qwen4CompiledParamSpec {
  readonly name: string
  readonly type: Qwen4ParamPrimitiveType
  readonly required: boolean
  readonly enumValues?: ReadonlyArray<string> | undefined
}

export interface Qwen4CompiledToolSpec {
  readonly name: string
  readonly parameters: ReadonlyMap<string, Qwen4CompiledParamSpec>
  readonly requiredParams: ReadonlyArray<string>
}

export type Qwen4DfaState =
  | "TEXT"
  | "TOOL_OPENED"
  | "FUNCTION_OPENED"
  | "PARAM_VALUE"
  | "FUNCTION_CLOSED"
  | "REJECTED"

export interface Qwen4ValidatedToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: Record<string, unknown>
  readonly argumentsJson: string
  readonly valid: boolean
  readonly violations: ReadonlyArray<string>
}

export interface Qwen4DfaParseResult {
  readonly state: Qwen4DfaState
  readonly accepts: boolean
  readonly calls: ReadonlyArray<Qwen4ValidatedToolCall>
  readonly cleanedContent: string
  readonly syntaxErrorCount: number
}

const DEFAULT_MAX_WRITE_CHUNK_LINES = 220

const normalizeJsonSchemaPrimitive = (raw: unknown): Qwen4ParamPrimitiveType => {
  if (typeof raw === "string") {
    const clean = raw.trim().toLowerCase()
    if (
      clean === "string" ||
      clean === "number" ||
      clean === "integer" ||
      clean === "boolean" ||
      clean === "object" ||
      clean === "array"
    ) {
      return clean
    }
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item === "null") continue
      return normalizeJsonSchemaPrimitive(item)
    }
  }
  return "string"
}

export const compileQwen4ToolSpecs = (rawTools: unknown): ReadonlyMap<string, Qwen4CompiledToolSpec> => {
  const specs = new Map<string, Qwen4CompiledToolSpec>()
  if (!Array.isArray(rawTools)) return specs

  for (const entry of rawTools) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    const fnObj =
      typeof rec["function"] === "object" && rec["function"] !== null && !Array.isArray(rec["function"])
        ? (rec["function"] as Record<string, unknown>)
        : rec
    const fnName = typeof fnObj["name"] === "string" ? fnObj["name"].trim() : ""
    if (!fnName) continue

    const paramsObj =
      typeof fnObj["parameters"] === "object" &&
      fnObj["parameters"] !== null &&
      !Array.isArray(fnObj["parameters"])
        ? (fnObj["parameters"] as Record<string, unknown>)
        : null
    const requiredSet = new Set<string>(
      Array.isArray(paramsObj?.["required"])
        ? (paramsObj["required"] as Array<unknown>).filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0
          )
        : []
    )
    const propsObj =
      paramsObj &&
      typeof paramsObj["properties"] === "object" &&
      paramsObj["properties"] !== null &&
      !Array.isArray(paramsObj["properties"])
        ? (paramsObj["properties"] as Record<string, unknown>)
        : {}

    const paramMap = new Map<string, Qwen4CompiledParamSpec>()
    for (const [paramName, rawProp] of Object.entries(propsObj)) {
      const propRec =
        typeof rawProp === "object" && rawProp !== null && !Array.isArray(rawProp)
          ? (rawProp as Record<string, unknown>)
          : {}
      const enumValues = Array.isArray(propRec["enum"])
        ? (propRec["enum"] as Array<unknown>)
            .filter((x): x is string | number | boolean =>
              typeof x === "string" || typeof x === "number" || typeof x === "boolean"
            )
            .map(String)
        : undefined
      paramMap.set(paramName, {
        name: paramName,
        type: normalizeJsonSchemaPrimitive(propRec["type"]),
        required: requiredSet.has(paramName),
        ...(enumValues && enumValues.length > 0 ? { enumValues } : {})
      })
    }

    specs.set(fnName, {
      name: fnName,
      parameters: paramMap,
      requiredParams: [...requiredSet]
    })
  }
  return specs
}

const gbnfRuleId = (raw: string): string =>
  raw.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-").toLowerCase()

const escapeGbnfLiteral = (lit: string): string =>
  `"${lit.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`

/**
 * Compiles active OpenAI tool schemas + optional Class-E module names into a deterministic
 * GBNF grammar admitting Qwen4 XML `<tool_call>` blocks and `<exec_call>` exact subroutines.
 */
export const compileQwen4XmlToolsGbnf = (
  rawTools: unknown,
  options?: {
    readonly allowFreeTextPrefix?: boolean | undefined
    readonly classEModules?: ReadonlyArray<string> | undefined
  }
): string => {
  const specs = compileQwen4ToolSpecs(rawTools)
  const allowText = options?.allowFreeTextPrefix !== false
  const classE = options?.classEModules ?? []
  const lines: Array<string> = []

  const callRuleNames: Array<string> = []
  for (const spec of specs.values()) {
    const fnRule = `fn-${gbnfRuleId(spec.name)}`
    callRuleNames.push(fnRule)

    const paramRuleNames: Array<string> = []
    for (const p of spec.parameters.values()) {
      const pRule = `${fnRule}-param-${gbnfRuleId(p.name)}`
      paramRuleNames.push(pRule)
      let valExpr = "param-text"
      if (p.enumValues && p.enumValues.length > 0) {
        valExpr = `( ${p.enumValues.map(escapeGbnfLiteral).join(" | ")} )`
      } else if (p.type === "boolean") {
        valExpr = `( "true" | "false" )`
      } else if (p.type === "integer") {
        valExpr = "int-val"
      } else if (p.type === "number") {
        valExpr = "num-val"
      }
      lines.push(
        `${pRule} ::= "<parameter=${p.name}>\\n" ${valExpr} "\\n</parameter>\\n"`
      )
    }

    const bodyExpr =
      paramRuleNames.length > 0 ? `( ${paramRuleNames.join(" | ")} )*` : `""`
    lines.push(
      `${fnRule} ::= "<function=${spec.name}>\\n" ${bodyExpr} "</function>\\n"`
    )
  }

  const toolAlt = callRuleNames.length > 0 ? callRuleNames.join(" | ") : `"<function=noop>\\n</function>\\n"`
  lines.push(`tool-call ::= "<tool_call>\\n" ( ${toolAlt} ) "</tool_call>"`)

  if (classE.length > 0) {
    const modAlt = classE.map(escapeGbnfLiteral).join(" | ")
    lines.push(
      `exec-call ::= "<exec_call module=" ( ${modAlt} ) ">" param-text "</exec_call>"`
    )
  }

  const blockAlt = classE.length > 0 ? `( tool-call | exec-call )` : `tool-call`
  const rootExpr = allowText
    ? `free-text ( ${blockAlt} free-text )*`
    : `${blockAlt} ( "\\n" ${blockAlt} )*`

  return [
    `root ::= ${rootExpr}`,
    ...lines,
    `free-text ::= ( [^<] | "<" [^t/e] )*`,
    `param-text ::= ( [^<] | "<" [^/] )*`,
    `int-val ::= "-"? ( "0" | [1-9] [0-9]* )`,
    `num-val ::= int-val ( "." [0-9]+ )? ( [eE] [+-]? [0-9]+ )?`
  ].join("\n")
}

export interface CheckWriteChunkResult {
  readonly ok: boolean
  readonly lineCount: number
  readonly maxLines: number
  readonly guidance?: string | undefined
}

/**
 * Enforces `MASTER_SPEC.md` Q6 Skeleton-Then-Append / Section-Edit ceiling so single-shot `write`
 * calls do not stall local decode or hit stream cutoffs.
 */
export const checkWriteChunkCeiling = (
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  maxLines = DEFAULT_MAX_WRITE_CHUNK_LINES
): CheckWriteChunkResult => {
  const lower = toolName.trim().toLowerCase()
  if (lower !== "write" && lower !== "write_file") {
    return { ok: true, lineCount: 0, maxLines }
  }
  const content =
    typeof args["content"] === "string"
      ? args["content"]
      : typeof args["Content"] === "string"
        ? args["Content"]
        : ""
  if (!content) return { ok: true, lineCount: 0, maxLines }
  const lineCount = content.split(/\r?\n/).length
  if (lineCount <= maxLines) {
    return { ok: true, lineCount, maxLines }
  }
  return {
    ok: false,
    lineCount,
    maxLines,
    guidance: `Single-shot write (${lineCount} lines) exceeds ${maxLines}-line Q6 chunk ceiling; write a <=150-line skeleton first and append/edit sections.`
  }
}

export class Qwen4XmlToolDfa {
  readonly specs: ReadonlyMap<string, Qwen4CompiledToolSpec>
  readonly maxWriteChunkLines: number

  constructor(
    rawTools: unknown,
    options?: { readonly maxWriteChunkLines?: number | undefined }
  ) {
    this.specs = compileQwen4ToolSpecs(rawTools)
    this.maxWriteChunkLines = options?.maxWriteChunkLines ?? DEFAULT_MAX_WRITE_CHUNK_LINES
  }

  allowedFunctionNames(): ReadonlyArray<string> {
    return [...this.specs.keys()]
  }

  allowedParameterNames(fnName: string): ReadonlyArray<string> {
    const spec = this.specs.get(fnName)
    return spec ? [...spec.parameters.keys()] : []
  }

  validateToolCall(
    name: string,
    rawParams: Readonly<Record<string, string>>,
    callId: string
  ): Qwen4ValidatedToolCall {
    const cleanName = name.trim()
    const violations: Array<string> = []
    const spec = this.specs.get(cleanName)

    if (this.specs.size > 0 && !spec) {
      violations.push(`unknown_tool:${cleanName}`)
    }

    const coercedArgs: Record<string, unknown> = {}
    for (const [k, rawVal] of Object.entries(rawParams)) {
      const pSpec = spec?.parameters.get(k)
      if (spec && spec.parameters.size > 0 && !pSpec) {
        violations.push(`unknown_parameter:${cleanName}.${k}`)
        continue
      }
      const coerced = coerceQwen4XmlParameterValue(rawVal, pSpec?.type)
      if (
        pSpec?.enumValues &&
        pSpec.enumValues.length > 0 &&
        !pSpec.enumValues.includes(String(coerced))
      ) {
        violations.push(`invalid_enum:${cleanName}.${k}=${String(coerced)}`)
      }
      coercedArgs[k] = coerced
    }

    if (spec) {
      for (const reqKey of spec.requiredParams) {
        if (!(reqKey in coercedArgs)) {
          violations.push(`missing_required:${cleanName}.${reqKey}`)
        }
      }
    }

    return {
      id: callId,
      name: cleanName,
      arguments: coercedArgs,
      argumentsJson: JSON.stringify(coercedArgs),
      valid: violations.length === 0,
      violations
    }
  }

  /**
   * Deterministically steps through `input` in linear `O(N)` time without catastrophic regex
   * backtracking, extracting and schema-validating every `<tool_call>...</tool_call>` span.
   */
  parseStreamContent(input: string, startCallIndex = 0): Qwen4DfaParseResult {
    const OPEN_TOOL = "<tool_call>"
    const CLOSE_TOOL = "</tool_call>"
    const OPEN_FN = "<function="
    const CLOSE_FN = "</function>"
    const OPEN_PARAM = "<parameter="
    const CLOSE_PARAM = "</parameter>"

    let state: Qwen4DfaState = "TEXT"
    let cursor = 0
    let cleaned = ""
    let syntaxErrorCount = 0
    const calls: Array<Qwen4ValidatedToolCall> = []

    while (cursor < input.length) {
      const toolStart = input.indexOf(OPEN_TOOL, cursor)
      if (toolStart === -1) {
        cleaned += input.slice(cursor)
        break
      }
      cleaned += input.slice(cursor, toolStart)
      state = "TOOL_OPENED"

      const toolEnd = input.indexOf(CLOSE_TOOL, toolStart + OPEN_TOOL.length)
      if (toolEnd === -1) {
        state = "REJECTED"
        syntaxErrorCount += 1
        cleaned += input.slice(toolStart)
        break
      }

      const blockInner = input.slice(toolStart + OPEN_TOOL.length, toolEnd)
      const fnStart = blockInner.indexOf(OPEN_FN)
      if (fnStart === -1) {
        state = "REJECTED"
        syntaxErrorCount += 1
        cursor = toolEnd + CLOSE_TOOL.length
        continue
      }
      const fnGt = blockInner.indexOf(">", fnStart + OPEN_FN.length)
      const fnEnd = blockInner.lastIndexOf(CLOSE_FN)
      if (fnGt === -1 || fnEnd === -1 || fnEnd < fnGt) {
        state = "REJECTED"
        syntaxErrorCount += 1
        cursor = toolEnd + CLOSE_TOOL.length
        continue
      }

      state = "FUNCTION_OPENED"
      const rawFnName = blockInner
        .slice(fnStart + OPEN_FN.length, fnGt)
        .trim()
        .replace(/^"|"$/g, "")
      const fnBody = blockInner.slice(fnGt + 1, fnEnd)

      const rawParams: Record<string, string> = {}
      let pCursor = 0
      let paramMalformed = false
      while (pCursor < fnBody.length) {
        const pOpen = fnBody.indexOf(OPEN_PARAM, pCursor)
        if (pOpen === -1) {
          if (fnBody.slice(pCursor).trim().length > 0) {
            paramMalformed = true
          }
          break
        }
        if (fnBody.slice(pCursor, pOpen).trim().length > 0) {
          paramMalformed = true
        }
        const pGt = fnBody.indexOf(">", pOpen + OPEN_PARAM.length)
        if (pGt === -1) {
          paramMalformed = true
          break
        }
        state = "PARAM_VALUE"
        const pKey = fnBody
          .slice(pOpen + OPEN_PARAM.length, pGt)
          .trim()
          .replace(/^"|"$/g, "")
        const pClose = fnBody.indexOf(CLOSE_PARAM, pGt + 1)
        if (pClose === -1 || !pKey) {
          paramMalformed = true
          break
        }
        rawParams[pKey] = fnBody.slice(pGt + 1, pClose)
        pCursor = pClose + CLOSE_PARAM.length
      }

      if (paramMalformed || !rawFnName) {
        state = "REJECTED"
        syntaxErrorCount += 1
        cursor = toolEnd + CLOSE_TOOL.length
        continue
      }

      state = "FUNCTION_CLOSED"
      const validated = this.validateToolCall(
        rawFnName,
        rawParams,
        `call_qwen4_${startCallIndex + calls.length + 1}`
      )
      if (!validated.valid) {
        syntaxErrorCount += 1
      }
      calls.push(validated)
      state = "TEXT"
      cursor = toolEnd + CLOSE_TOOL.length
    }

    return {
      state,
      accepts: state === "TEXT" && syntaxErrorCount === 0,
      calls,
      cleanedContent: cleaned,
      syntaxErrorCount
    }
  }
}
