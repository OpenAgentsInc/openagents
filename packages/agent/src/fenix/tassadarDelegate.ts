import {
  dragoonCompileTassadar,
  type DragoonTassadarCompileResult
} from "../psionic-engine/zeratul/dragoonClient.js"
import type { FenixCowfsWorkspace } from "./fenixCowfs.js"
import {
  evalClassEWasmCore,
  evalExecVmWithBind,
  type ClassEWasmCoreId,
  type FenixBindProjection,
  type FenixExecReceiptV1,
  type FenixTassadarEvalOutcome
} from "./tassadarBind.js"

export interface FenixTassadarDelegationInput {
  readonly task: string
  readonly domain?: string | undefined
  readonly workspace?: FenixCowfsWorkspace | undefined
  readonly branchId?: string | undefined
  readonly bindProjection?: FenixBindProjection | undefined
  readonly bindSummary?: string | undefined
  /** Optional direct Ch. 226 assembly (bypasses network compile or acts as deterministic fallback). */
  readonly directAsm?: string | undefined
  /** Optional Class-E Wasm core to execute directly over `bindProjection`. */
  readonly wasmCoreId?: ClassEWasmCoreId | undefined
  readonly wasmParams?: ReadonlyArray<number> | undefined
  readonly fuelMax?: number | undefined
  readonly dumpOnTrap?: boolean | undefined
  readonly dragoonBaseUrl?: string | undefined
  readonly dragoonTimeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface FenixTassadarDelegationResult {
  readonly ok: boolean
  readonly source: "dragoon_tassadar_v4" | "direct_asm" | "class_e_wasm" | "compile_failed"
  readonly program?: string | undefined
  readonly compileResult?: DragoonTassadarCompileResult | undefined
  readonly evalOutcome?: FenixTassadarEvalOutcome | undefined
  readonly receipt?: FenixExecReceiptV1 | undefined
  readonly error?: string | undefined
}

/**
 * Zeratul -> Fenix `/bind` -> `Dragoon-Tassadar-300M v4` -> `<exec_call>` ->
 * `/dev/tassadar` deterministic execution pipeline emitting Ch. 234 `fenix_exec_receipt.v1`
 * (`loss_mask = 0`) + optional `--dump-on-trap` diagnostic snapshot.
 */
export async function delegateFenixTassadar(
  input: FenixTassadarDelegationInput
): Promise<FenixTassadarDelegationResult> {
  if (input.wasmCoreId) {
    if (!input.bindProjection) {
      return {
        ok: false,
        source: "class_e_wasm",
        error: "Class-E Wasm delegation requires a Fenix /bind projection"
      }
    }
    const evalOpts = {
      ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
      ...(input.branchId !== undefined ? { branchId: input.branchId } : {}),
      ...(input.fuelMax !== undefined ? { fuelMax: input.fuelMax } : {}),
      ...(input.dumpOnTrap !== undefined ? { dumpOnTrap: input.dumpOnTrap } : {})
    }
    const evalOutcome = evalClassEWasmCore(
      input.wasmCoreId,
      input.bindProjection,
      input.wasmParams ?? [],
      evalOpts
    )
    return {
      ok: evalOutcome.ok,
      source: "class_e_wasm",
      evalOutcome,
      receipt: evalOutcome.receipt
    }
  }

  let program = input.directAsm?.trim()
  let source: "dragoon_tassadar_v4" | "direct_asm" = "direct_asm"
  let compileResult: DragoonTassadarCompileResult | undefined

  if (!program) {
    compileResult = await dragoonCompileTassadar({
      task: input.task,
      ...(input.domain !== undefined ? { domain: input.domain } : {}),
      bindSummary: input.bindSummary,
      baseUrl: input.dragoonBaseUrl,
      timeoutMs: input.dragoonTimeoutMs,
      fetchImpl: input.fetchImpl
    })
    if (!compileResult.ok || !compileResult.program) {
      return {
        ok: false,
        source: "compile_failed",
        compileResult,
        error: `Dragoon-Tassadar compile failed: ${compileResult.fallbackReason ?? "unknown"}`
      }
    }
    program = compileResult.program
    source = "dragoon_tassadar_v4"
  }

  const evalOutcome = evalExecVmWithBind(program, input.bindProjection, {
    ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
    ...(input.branchId !== undefined ? { branchId: input.branchId } : {}),
    fuelMax: input.fuelMax ?? 4096,
    dumpOnTrap: input.dumpOnTrap ?? false
  })

  return {
    ok: evalOutcome.ok,
    source,
    program,
    compileResult,
    evalOutcome,
    receipt: evalOutcome.receipt
  }
}
