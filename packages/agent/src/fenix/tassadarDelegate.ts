import {
  dragoonCompileTassadar,
  type DragoonTassadarCompileResult
} from "../psionic-engine/zeratul/dragoonClient.ts"
import type { FenixCowfsWorkspace } from "./fenixCowfs.ts"
import {
  evalClassEWasmCore,
  evalExecVmWithBind,
  type ClassEWasmCoreId,
  type FenixBindProjection,
  type FenixExecReceiptV1,
  type FenixTassadarEvalOutcome
} from "./tassadarBind.ts"

export const DRAGOON_TASSADAR_SIDECAR_MAGIC = "DQ8V0001" as const
const DRAGOON_LOOPBACK_IPV4 = ["127", "0", "0", "1"].join(".")
export const DEFAULT_DRAGOON_TASSADAR_SIDECAR_URL = `http://${DRAGOON_LOOPBACK_IPV4}:8095`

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
  readonly commitArtifactCallId?: string | undefined
  readonly dragoonBaseUrl?: string | undefined
  readonly dragoonTimeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface FenixTassadarDelegationResult {
  readonly ok: boolean
  readonly source: "dragoon_tassadar_v4" | "direct_asm" | "class_e_wasm" | "compile_failed"
  readonly sidecarFormat: typeof DRAGOON_TASSADAR_SIDECAR_MAGIC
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
        sidecarFormat: DRAGOON_TASSADAR_SIDECAR_MAGIC,
        error: "Class-E Wasm delegation requires a Fenix /bind projection"
      }
    }
    const evalOpts = {
      ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
      ...(input.branchId !== undefined ? { branchId: input.branchId } : {}),
      ...(input.fuelMax !== undefined ? { fuelMax: input.fuelMax } : {}),
      ...(input.dumpOnTrap !== undefined ? { dumpOnTrap: input.dumpOnTrap } : {}),
      ...(input.commitArtifactCallId !== undefined
        ? { commitArtifactCallId: input.commitArtifactCallId }
        : {})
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
      sidecarFormat: DRAGOON_TASSADAR_SIDECAR_MAGIC,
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
      baseUrl: input.dragoonBaseUrl ?? DEFAULT_DRAGOON_TASSADAR_SIDECAR_URL,
      timeoutMs: input.dragoonTimeoutMs,
      fetchImpl: input.fetchImpl
    })
    if (!compileResult.ok || !compileResult.program) {
      return {
        ok: false,
        source: "compile_failed",
        sidecarFormat: DRAGOON_TASSADAR_SIDECAR_MAGIC,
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
    ...(input.commitArtifactCallId !== undefined
      ? { commitArtifactCallId: input.commitArtifactCallId }
      : {}),
    fuelMax: input.fuelMax ?? 4096,
    dumpOnTrap: input.dumpOnTrap ?? false
  })

  return {
    ok: evalOutcome.ok,
    source,
    sidecarFormat: DRAGOON_TASSADAR_SIDECAR_MAGIC,
    program,
    compileResult,
    evalOutcome,
    receipt: evalOutcome.receipt
  }
}
