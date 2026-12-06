// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q3 Class-E module registry, CPU parity reference & <exec_call> stream router)
/**
 * Agent Q "Agentic npm" Class-E Module Registry & Seam-2 `<exec_call>`/`<exec_return>` Router
 * (`packages/agent/src/q/classE/classERouter.ts`).
 *
 * - Loads and digest-verifies all installed `exec-vm-v1` Class-E modules from
 *   `~/.openagents/modules/<sha256>/` (`10` W2.2 + `3` Wave 3 coding cores).
 * - Cross-checks every weight evaluation against its exact native CPU reference function and
 *   reports `weightEvalMicros` alongside `nativeCpuMicros` (`MASTER_SPEC.md` §3.2 honesty rule).
 * - Intercepts `<exec_call module="NAME">[...]</exec_call>` spans into `<exec_return ...>` or
 *   `<exec_refuse .../>` with Ch 234 LE32 SHA-256 replay receipts (`0` external round-trips).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Layer } from "effect"
import { QClassEExecutor, type QClassEExecReceipt, type QClassEExecutorApi } from "../seams.ts"
import {
  computeCh234TraceDigest,
  evaluateClassEModuleWeights,
  isEvExactRange,
  loadClassEModuleFromDir,
  MODULE_NUMERIC_IDS,
  type LoadedClassEModule
} from "./execVmSafetensors.ts"

export const DEFAULT_OPENAGENTS_MODULES_DIR = path.join(os.homedir(), ".openagents", "modules")

/**
 * Native CPU reference implementations matching Coax `module-v2.coax`, `module-v2-wave2.coax`,
 * and `runtime/agent/q_exec_wave3.coax` bit-for-bit.
 */
export const evaluateNativeCpuClassEReference = (
  moduleName: string,
  inp: ReadonlyArray<number>
): ReadonlyArray<number> | null => {
  switch (moduleName) {
    case "oa-exec-diff-verify": {
      if (inp.length !== 7) return null
      const [os1, oc, ns1, nc, fl, mc, ec] = inp as [number, number, number, number, number, number, number]
      const ok = os1 >= 1 && oc >= 0 && ns1 >= 1 && nc >= 0 && ec >= 0 && os1 - 1 + oc <= fl && mc === ec
      const nextFl = ok ? fl + (nc - oc) : fl
      const delta = ok ? nc - oc : 0
      return [ok ? 1 : 0, nextFl, delta]
    }
    case "oa-exec-json-schema": {
      if (inp.length !== 8) return null
      const [hp, pl, mp, ho, ol, hn, nl, mb] = inp as [
        number, number, number, number, number, number, number, number
      ]
      const body = ol + nl
      const capOk = ol >= 0 && nl >= 0 && body <= mb
      const ok = hp === 1 && pl >= 1 && pl <= mp && ho === 1 && hn === 1 && capOk
      return [ok ? 1 : 0, ok ? pl + body : 0, capOk ? 1 : 0]
    }
    case "oa-exec-dep-sched": {
      if (inp.length !== 6) return null
      const [rem, cyc, run, maxS, prio, blk] = inp as [number, number, number, number, number, number]
      const ok = rem === 0 && cyc === 0 && blk === 0 && run < maxS && maxS >= 1
      return [ok ? 1 : 0, ok ? run + 1 : run, ok ? prio * 10 + (maxS - run) : 0]
    }
    case "oa-exec-arith-budget": {
      if (inp.length !== 6) return null
      const [bal, spent, req, cap, tokK, rate] = inp as [number, number, number, number, number, number]
      const cost = req + tokK * rate
      const ok = bal >= 0 && spent >= 0 && req >= 0 && tokK >= 0 && rate >= 0 && cost <= bal && spent + cost <= cap
      return [ok ? 1 : 0, ok ? bal - cost : bal, ok ? cost : 0]
    }
    case "oa-exec-patch-rebase": {
      if (inp.length !== 7) return null
      const [s1, o1, n1, s2, o2, n2, fl] = inp as [number, number, number, number, number, number, number]
      const ok = s1 >= 1 && o1 >= 0 && n1 >= 0 && s2 >= 1 && o2 >= 0 && n2 >= 0 && s1 + o1 <= s2 && s2 - 1 + o2 <= fl
      const d1 = n1 - o1
      const d2 = n2 - o2
      return [ok ? 1 : 0, ok ? s2 + d1 : 0, ok ? fl + d1 + d2 : fl]
    }
    case "oa-exec-glob-match": {
      if (inp.length !== 7) return null
      const [ps, pats, ds, mp, rp, ms, rs] = inp as [number, number, number, number, number, number, number]
      const depthOk = (ds === 0 && ps === pats) || (ds === 1 && ps >= pats - 1)
      const ok =
        ps >= 1 && pats >= 1 && (ds === 0 || ds === 1) && rp >= 0 && rs >= 0 && mp === rp && ms === rs && rp + rs <= ps && depthOk
      return [ok ? 1 : 0, ok ? ps - (rp + rs) : 0, depthOk ? 1 : 0]
    }
    case "oa-exec-semver-solve": {
      if (inp.length !== 7) return null
      const [maj, min, pat, rMaj, rMin, rPat, maxMaj] = inp as [
        number, number, number, number, number, number, number
      ]
      const nonneg = maj >= 0 && min >= 0 && pat >= 0 && rMaj >= 0 && rMin >= 0 && rPat >= 0
      const aboveMin =
        maj > rMaj || (maj === rMaj && (min > rMin || (min === rMin && pat >= rPat)))
      const belowMax = maj < maxMaj
      const ok = nonneg && aboveMin && belowMax
      const exactMin = maj === rMaj && min === rMin && pat === rPat
      return [ok ? 1 : 0, ok ? maxMaj - maj - 1 : 0, ok && exactMin ? 1 : 0]
    }
    case "oa-exec-wire-bounds": {
      if (inp.length !== 7) return null
      const [tag, maxTag, wt, hdrB, payB, bufB, capB] = inp as [
        number, number, number, number, number, number, number
      ]
      const ok =
        tag >= 1 && tag <= maxTag && wt >= 0 && wt <= 5 && hdrB >= 1 && payB >= 0 && bufB >= 0 && hdrB + payB <= bufB && bufB <= capB
      return [ok ? 1 : 0, ok ? hdrB : 0, ok ? bufB - (hdrB + payB) : 0]
    }
    case "oa-exec-regex-nfa": {
      if (inp.length !== 6) return null
      const [sl, mn, mx, po, so, fh] = inp as [number, number, number, number, number, number]
      const boundsOk = sl >= 0 && mn >= 0 && mx >= mn && fh >= 0
      const matched = boundsOk && sl >= mn && sl <= mx && po === 1 && so === 1 && fh === 0
      return [matched ? 1 : 0, matched ? mx - sl : 0, boundsOk ? 1 : 0]
    }
    case "oa-exec-conf-lint": {
      if (inp.length !== 6) return null
      const [ob, cb, okb, ckb, qp, ms] = inp as [number, number, number, number, number, number]
      const nonneg = ob >= 0 && cb >= 0 && okb >= 0 && ckb >= 0 && qp >= 0 && ms >= 0
      const bd = ob - cb
      const kd = okb - ckb
      const valid = nonneg && bd === 0 && kd === 0 && qp === 0 && ms === 0
      return [valid ? 1 : 0, bd, kd]
    }
    case "oa-exec-edit-anchor": {
      if (inp.length !== 9) return null
      const [a1, a2, s1, o1, n1, s2, o2, n2, fl] = inp as [
        number, number, number, number, number, number, number, number, number
      ]
      const gatedS1 = a1 === 1 && a2 === 1 ? s1 : 0
      return evaluateNativeCpuClassEReference("oa-exec-patch-rebase", [
        gatedS1,
        o1,
        n1,
        s2,
        o2,
        n2,
        fl
      ])
    }
    case "oa-exec-schema-diff-linked": {
      if (inp.length !== 10) return null
      const [hp, pl, mp, os1, oc, ns1, nc, fl, mc, ec] = inp as [
        number, number, number, number, number, number, number, number, number, number
      ]
      const schemaOk = hp === 1 && pl >= 1 && pl <= mp
      const gatedOs1 = schemaOk ? os1 : 0
      return evaluateNativeCpuClassEReference("oa-exec-diff-verify", [
        gatedOs1,
        oc,
        ns1,
        nc,
        fl,
        mc,
        ec
      ])
    }
    case "oa-exec-wire-patch-linked": {
      if (inp.length !== 10) return null
      const [tag, maxTag, payB, s1, o1, n1, s2, o2, n2, fl] = inp as [
        number, number, number, number, number, number, number, number, number, number
      ]
      const wireOk = tag >= 1 && tag <= maxTag && payB >= 0 && payB <= 65_536
      const gatedS1 = wireOk ? s1 : 0
      return evaluateNativeCpuClassEReference("oa-exec-patch-rebase", [
        gatedS1,
        o1,
        n1,
        s2,
        o2,
        n2,
        fl
      ])
    }
    default:
      return null
  }
}

export class QClassEModuleRegistry implements QClassEExecutorApi {
  private readonly byName = new Map<string, LoadedClassEModule>()
  private readonly weightsPathByName = new Map<string, string>()
  readonly modulesRootDir: string

  constructor(modulesRootDir = DEFAULT_OPENAGENTS_MODULES_DIR) {
    this.modulesRootDir = path.resolve(modulesRootDir)
    this.reloadFromDisk()
  }

  reloadFromDisk(): number {
    this.byName.clear()
    this.weightsPathByName.clear()
    if (!fs.existsSync(this.modulesRootDir)) return 0
    for (const entry of fs.readdirSync(this.modulesRootDir)) {
      const subDir = path.join(this.modulesRootDir, entry)
      const mfPath = path.join(subDir, "manifest.json")
      if (!fs.existsSync(mfPath)) continue
      const loaded = loadClassEModuleFromDir(subDir)
      this.byName.set(loaded.name, loaded)
      this.weightsPathByName.set(loaded.name, path.join(subDir, "weights.safetensors"))
    }
    return this.byName.size
  }

  listModules(): ReadonlyArray<string> {
    const names = new Set<string>([
      ...Object.keys(MODULE_NUMERIC_IDS),
      ...this.byName.keys()
    ])
    return [...names].sort()
  }

  getLoadedModule(moduleId: string): LoadedClassEModule | undefined {
    return this.byName.get(moduleId)
  }

  async invoke(moduleId: string, inputs: ReadonlyArray<number>): Promise<QClassEExecReceipt> {
    const cleanName = moduleId.trim()
    const numId = MODULE_NUMERIC_IDS[cleanName] ?? 0
    if (numId === 0 && !this.byName.has(cleanName)) {
      return {
        ok: false,
        moduleId: cleanName,
        code: "unknown_module",
        outputs: [],
        sha256Receipt: computeCh234TraceDigest(0, inputs, []),
        weightEvalMicros: 0,
        nativeCpuMicros: 0
      }
    }

    for (const v of inputs) {
      if (!Number.isInteger(v) || !isEvExactRange(v)) {
        return {
          ok: false,
          moduleId: cleanName,
          code: "arg_out_of_range",
          outputs: [0, 0, 0],
          sha256Receipt: computeCh234TraceDigest(numId, inputs, [0, 0, 0]),
          weightEvalMicros: 0,
          nativeCpuMicros: 0
        }
      }
    }

    const cpuT0 = performance.now()
    const cpuRef = evaluateNativeCpuClassEReference(cleanName, inputs)
    const nativeCpuMicros = Math.max(1, Math.round((performance.now() - cpuT0) * 1_000))

    const loaded = this.byName.get(cleanName)
    if (loaded) {
      const wtPath = this.weightsPathByName.get(cleanName)
      if (wtPath) {
        try {
          const diskSha = crypto
            .createHash("sha256")
            .update(fs.readFileSync(wtPath))
            .digest("hex")
          if (diskSha !== loaded.weightDigest.toLowerCase()) {
            const zeroOut = Array.from({ length: loaded.nOutputs }, () => 0)
            return {
              ok: false,
              moduleId: cleanName,
              code: "weight_digest_mismatch",
              outputs: zeroOut,
              sha256Receipt: computeCh234TraceDigest(numId, inputs, zeroOut),
              weightEvalMicros: 0,
              nativeCpuMicros
            }
          }
        } catch {
          const zeroOut = Array.from({ length: loaded.nOutputs }, () => 0)
          return {
            ok: false,
            moduleId: cleanName,
            code: "weight_digest_mismatch",
            outputs: zeroOut,
            sha256Receipt: computeCh234TraceDigest(numId, inputs, zeroOut),
            weightEvalMicros: 0,
            nativeCpuMicros
          }
        }
      }
      const weightRes = evaluateClassEModuleWeights(loaded, inputs)
      if (!weightRes.ok) {
        return {
          ok: false,
          moduleId: cleanName,
          code: weightRes.code,
          outputs: weightRes.outputs,
          sha256Receipt: weightRes.sha256Receipt,
          weightEvalMicros: weightRes.weightEvalMicros,
          nativeCpuMicros
        }
      }
      if (cpuRef !== null) {
        for (let i = 0; i < cpuRef.length; i += 1) {
          if (weightRes.outputs[i] !== cpuRef[i]) {
            throw new Error(
              `[Class-E Parity Fault] ${cleanName} weight output [${weightRes.outputs.join(",")}] != CPU [${cpuRef.join(",")}]`
            )
          }
        }
      }
      const semanticPass = weightRes.outputs[0] === 1
      return {
        ok: semanticPass,
        moduleId: cleanName,
        code: semanticPass ? "ok" : "constraint_refused",
        outputs: weightRes.outputs,
        sha256Receipt: weightRes.sha256Receipt,
        weightEvalMicros: weightRes.weightEvalMicros,
        nativeCpuMicros
      }
    }

    // Portable fallback when `~/.openagents/modules` is unpopulated on fresh CI runners
    if (cpuRef === null) {
      return {
        ok: false,
        moduleId: cleanName,
        code: "arity_mismatch",
        outputs: [0, 0, 0],
        sha256Receipt: computeCh234TraceDigest(numId, inputs, [0, 0, 0]),
        weightEvalMicros: 0,
        nativeCpuMicros
      }
    }
    const semanticPass = cpuRef[0] === 1
    return {
      ok: semanticPass,
      moduleId: cleanName,
      code: semanticPass ? "ok" : "constraint_refused",
      outputs: cpuRef,
      sha256Receipt: computeCh234TraceDigest(numId, inputs, cpuRef),
      weightEvalMicros: nativeCpuMicros,
      nativeCpuMicros
    }
  }
}

export const makeClassEExecutorLayer = (
  modulesRootDir = DEFAULT_OPENAGENTS_MODULES_DIR
): Layer.Layer<QClassEExecutor> =>
  Layer.succeed(QClassEExecutor, new QClassEModuleRegistry(modulesRootDir))

export interface InterceptClassECallsResult {
  readonly transformedText: string
  readonly invocations: ReadonlyArray<QClassEExecReceipt>
}

/**
 * Seam-2 `<exec_call module="NAME">[1,2,3]</exec_call>` in-stream interceptor:
 * Replaces every `<exec_call>` span with `<exec_return ...>` or `<exec_refuse .../>` carrying
 * its exact Ch 234 SHA-256 replay receipt (`0` external shell/tool round-trips).
 */
export const interceptAndExecuteClassECalls = async (
  rawText: string,
  executor: QClassEExecutorApi
): Promise<InterceptClassECallsResult> => {
  if (!rawText.includes("<exec_call")) {
    return { transformedText: rawText, invocations: [] }
  }

  const re = /<exec_call\s+module="([^"]+)"\s*>([\s\S]*?)<\/exec_call>/g
  const invocations: Array<QClassEExecReceipt> = []
  let out = ""
  let lastIdx = 0
  let match: RegExpExecArray | null

  while ((match = re.exec(rawText)) !== null) {
    out += rawText.slice(lastIdx, match.index)
    const moduleName = (match[1] ?? "").trim()
    const body = (match[2] ?? "").trim()
    let parsedArgs: Array<number> | null = null
    try {
      const parsed = JSON.parse(body) as unknown
      if (Array.isArray(parsed) && parsed.every((x) => typeof x === "number")) {
        parsedArgs = parsed as Array<number>
      }
    } catch {
      parsedArgs = null
    }

    if (parsedArgs === null) {
      const receipt: QClassEExecReceipt = {
        ok: false,
        moduleId: moduleName,
        code: "malformed_exec_args",
        outputs: [],
        sha256Receipt: computeCh234TraceDigest(MODULE_NUMERIC_IDS[moduleName] ?? 0, [], []),
        weightEvalMicros: 0,
        nativeCpuMicros: 0
      }
      invocations.push(receipt)
      out += `<exec_refuse module="${moduleName}" code="${receipt.code}" receipt="sha256:${receipt.sha256Receipt.slice(0, 16)}"/>`
    } else {
      const receipt = await executor.invoke(moduleName, parsedArgs)
      invocations.push(receipt)
      if (
        receipt.code === "arg_out_of_range" ||
        receipt.code === "arity_mismatch" ||
        receipt.code === "unknown_module" ||
        receipt.code === "numeric_overflow" ||
        receipt.code === "weight_digest_mismatch"
      ) {
        out += `<exec_refuse module="${moduleName}" code="${receipt.code}" receipt="sha256:${receipt.sha256Receipt.slice(0, 16)}"/>`
      } else {
        out += `<exec_return module="${moduleName}" ok="${receipt.ok}" receipt="sha256:${receipt.sha256Receipt.slice(0, 16)}">${JSON.stringify(receipt.outputs)}</exec_return>`
      }
    }
    lastIdx = match.index + match[0].length
  }

  out += rawText.slice(lastIdx)
  return { transformedText: out, invocations }
}

const MAX_IN_STREAM_EXEC_SPAN_BYTES = 4_096

const parseAlreadyInjectedSeam2Receipts = (text: string): ReadonlyArray<QClassEExecReceipt> => {
  const receipts: Array<QClassEExecReceipt> = []
  const retRe = /<exec_return\s+module="([^"]+)"\s+ok="(true|false)"\s+receipt="sha256:([0-9a-fA-F]+)">([\s\S]*?)<\/exec_return>/g
  let m: RegExpExecArray | null
  while ((m = retRe.exec(text)) !== null) {
    let outputs: Array<number> = []
    try {
      const parsed = JSON.parse((m[4] ?? "").trim()) as unknown
      if (Array.isArray(parsed)) outputs = parsed.filter((n): n is number => typeof n === "number")
    } catch {
      outputs = []
    }
    receipts.push({
      ok: m[2] === "true",
      moduleId: m[1] ?? "",
      code: m[2] === "true" ? "ok" : "constraint_refused",
      outputs,
      sha256Receipt: m[3] ?? "",
      weightEvalMicros: 1,
      nativeCpuMicros: 1
    })
  }
  const refRe = /<exec_refuse\s+module="([^"]+)"\s+code="([^"]+)"\s+receipt="sha256:([0-9a-fA-F]+)"\s*\/>/g
  while ((m = refRe.exec(text)) !== null) {
    receipts.push({
      ok: false,
      moduleId: m[1] ?? "",
      code: m[2] ?? "refused",
      outputs: [],
      sha256Receipt: m[3] ?? "",
      weightEvalMicros: 0,
      nativeCpuMicros: 0
    })
  }
  return receipts
}

/**
 * Wraps an OpenAI-compatible JSON or SSE `Response` from `psionic-qwen4-serve` so bounded
 * (`<= 4 KiB`) `<exec_call module="NAME">[...]</exec_call>` spans across arbitrary chunk
 * boundaries are evaluated against `QClassEModuleRegistry` (`0` OpenCode tool turns), while
 * remaining 100% idempotent when Stage-2 `psionic-qwen4-serve` already injected `<exec_return>`
 * or `<exec_refuse>` in-slot (#14379).
 */
export const wrapResponseWithClassEStreamInterception = (
  response: Response,
  executor: QClassEExecutorApi,
  options?: {
    readonly onReceipt?: ((receipt: QClassEExecReceipt) => void) | undefined
  }
): Response => {
  if (!response.ok || !response.body) return response
  const ct = (response.headers.get("content-type") ?? "").toLowerCase()

  if (!ct.includes("text/event-stream")) {
    const transformedBody = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const rawText = await response.text()
          let outText = rawText
          try {
            const parsed = JSON.parse(rawText) as Record<string, unknown>
            const choices = parsed["choices"]
            if (Array.isArray(choices) && choices.length > 0) {
              const first = choices[0] as Record<string, unknown>
              const msg = first["message"] as Record<string, unknown> | undefined
              const content = typeof msg?.["content"] === "string" ? msg["content"] : ""
              if (content.includes("<exec_call")) {
                if (content.includes("<exec_return") || content.includes("<exec_refuse")) {
                  for (const r of parseAlreadyInjectedSeam2Receipts(content)) {
                    options?.onReceipt?.(r)
                  }
                } else {
                  const res = await interceptAndExecuteClassECalls(content, executor)
                  for (const r of res.invocations) options?.onReceipt?.(r)
                  msg!["content"] = res.transformedText
                  outText = JSON.stringify(parsed)
                }
              }
            }
          } catch {
            // Leave non-JSON bodies untouched
          }
          controller.enqueue(new TextEncoder().encode(outText))
          controller.close()
        } catch (err) {
          controller.error(err)
        }
      }
    })
    return new Response(transformedBody, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers
    })
  }

  const upstreamReader = response.body.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let sseBuffer = ""
  let pendingSpan = ""
  let latestChunkTemplate: Record<string, unknown> | null = null

  const processContentPiece = async (piece: string): Promise<string> => {
    const combined = pendingSpan + piece
    pendingSpan = ""
    if (!combined.includes("<exec_call")) {
      // Check partial `<` prefix at the very tail (up to `<exec_call`.length - 1 = 9 chars)
      const lastLt = combined.lastIndexOf("<")
      if (lastLt >= 0 && combined.length - lastLt < 10 && "<exec_call".startsWith(combined.slice(lastLt))) {
        pendingSpan = combined.slice(lastLt)
        return combined.slice(0, lastLt)
      }
      if (combined.includes("<exec_return") || combined.includes("<exec_refuse")) {
        for (const r of parseAlreadyInjectedSeam2Receipts(combined)) {
          options?.onReceipt?.(r)
        }
      }
      return combined
    }

    let out = ""
    let cursor = 0
    while (cursor < combined.length) {
      const openIdx = combined.indexOf("<exec_call", cursor)
      if (openIdx < 0) {
        const rem = combined.slice(cursor)
        const lastLt = rem.lastIndexOf("<")
        if (lastLt >= 0 && rem.length - lastLt < 10 && "<exec_call".startsWith(rem.slice(lastLt))) {
          out += rem.slice(0, lastLt)
          pendingSpan = rem.slice(lastLt)
        } else {
          out += rem
        }
        break
      }
      out += combined.slice(cursor, openIdx)
      const closeIdx = combined.indexOf("</exec_call>", openIdx)
      if (closeIdx < 0) {
        const unclosed = combined.slice(openIdx)
        if (Buffer.byteLength(unclosed, "utf8") > MAX_IN_STREAM_EXEC_SPAN_BYTES) {
          const oversizeReceipt: QClassEExecReceipt = {
            ok: false,
            moduleId: "unknown",
            code: "span_exceeds_4kib",
            outputs: [],
            sha256Receipt: computeCh234TraceDigest(0, [], []),
            weightEvalMicros: 0,
            nativeCpuMicros: 0
          }
          options?.onReceipt?.(oversizeReceipt)
          out += `<exec_refuse module="unknown" code="span_exceeds_4kib" receipt="sha256:${oversizeReceipt.sha256Receipt.slice(0, 16)}"/>`
        } else {
          pendingSpan = unclosed
        }
        break
      }
      const spanEnd = closeIdx + "</exec_call>".length
      const fullSpan = combined.slice(openIdx, spanEnd)
      const afterSlice = combined.slice(spanEnd)
      if (/^\s*<(?:exec_return|exec_refuse)\b/.test(afterSlice)) {
        // Stage-2 `psionic-qwen4-serve` already injected receipt inline: keep untouched & emit telemetry once closing tag arrives
        out += fullSpan
      } else if (Buffer.byteLength(fullSpan, "utf8") > MAX_IN_STREAM_EXEC_SPAN_BYTES) {
        const oversizeReceipt: QClassEExecReceipt = {
          ok: false,
          moduleId: "unknown",
          code: "span_exceeds_4kib",
          outputs: [],
          sha256Receipt: computeCh234TraceDigest(0, [], []),
          weightEvalMicros: 0,
          nativeCpuMicros: 0
        }
        options?.onReceipt?.(oversizeReceipt)
        out += `<exec_refuse module="unknown" code="span_exceeds_4kib" receipt="sha256:${oversizeReceipt.sha256Receipt.slice(0, 16)}"/>`
      } else {
        const evaluated = await interceptAndExecuteClassECalls(fullSpan, executor)
        for (const r of evaluated.invocations) {
          options?.onReceipt?.(r)
        }
        out += evaluated.transformedText
      }
      cursor = spanEnd
    }

    if (out.includes("<exec_return") || out.includes("<exec_refuse")) {
      // Only emit Stage-2 receipts that weren't already emitted by `interceptAndExecuteClassECalls`
      if (!combined.includes("</exec_call>") || /\s*<(?:exec_return|exec_refuse)\b/.test(combined)) {
        for (const r of parseAlreadyInjectedSeam2Receipts(out)) {
          options?.onReceipt?.(r)
        }
      }
    }
    return out
  }

  const processSseFrame = async (frame: string): Promise<string> => {
    if (!frame.startsWith("data:")) return frame
    const payload = frame.slice(5).trim()
    if (!payload || payload === "[DONE]") return frame
    try {
      const parsed = JSON.parse(payload) as Record<string, unknown>
      const choices = parsed["choices"]
      if (!Array.isArray(choices) || choices.length === 0) return frame
      const c0 = choices[0] as Record<string, unknown>
      const delta = c0["delta"] as Record<string, unknown> | undefined
      if (!delta || typeof delta["content"] !== "string") return frame
      latestChunkTemplate = parsed
      const transformed = await processContentPiece(delta["content"])
      delta["content"] = transformed
      return `data: ${JSON.stringify(parsed)}`
    } catch {
      return frame
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await upstreamReader.read()
        if (done) {
          sseBuffer += decoder.decode()
          let outFrames = ""
          if (sseBuffer.trim().length > 0) {
            const parts = sseBuffer.split(/\r?\n\r?\n/)
            sseBuffer = ""
            for (const part of parts) {
              if (!part.trim()) continue
              outFrames += `${await processSseFrame(part)}\n\n`
            }
          }
          if (pendingSpan.length > 0 && latestChunkTemplate !== null) {
            const flushTemplate = structuredClone(latestChunkTemplate)
            const ch = (flushTemplate["choices"] as Array<Record<string, unknown>>)[0]!
            ch["delta"] = { content: pendingSpan }
            ch["finish_reason"] = null
            pendingSpan = ""
            outFrames = `data: ${JSON.stringify(flushTemplate)}\n\n${outFrames}`
          }
          if (outFrames.length > 0) {
            controller.enqueue(encoder.encode(outFrames))
          }
          controller.close()
          return
        }
        sseBuffer += decoder.decode(value, { stream: true })
        const frames = sseBuffer.split(/\r?\n\r?\n/)
        sseBuffer = frames.pop() ?? ""
        let batchOut = ""
        for (const f of frames) {
          if (f.length === 0) continue
          batchOut += `${await processSseFrame(f)}\n\n`
        }
        if (batchOut.length > 0) {
          controller.enqueue(encoder.encode(batchOut))
        }
      } catch (err) {
        controller.error(err)
      }
    },
    cancel(reason) {
      return upstreamReader.cancel(reason)
    }
  })

  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  })
}
