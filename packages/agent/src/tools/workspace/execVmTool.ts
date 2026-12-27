import fs from "node:fs"
import path from "node:path"
import * as Schema from "effect/Schema"
import { FenixCowfsWorkspace } from "../../fenix/fenixCowfs.ts"
import {
  FENIX_CORE_EXEC_VM_V1,
  FENIX_CORE_WASM_EXEC_V1
} from "../../fenix/fenixPolicy.ts"
import {
  bindAstTokens,
  bindBytes,
  bindInts,
  type ClassEWasmCoreId,
  type FenixBindProjection
} from "../../fenix/tassadarBind.ts"
import { delegateFenixTassadar } from "../../fenix/tassadarDelegate.ts"
import { DEFAULT_DRAGOON_BASE_URL } from "../../psionic-engine/zeratul/dragoonClient.ts"
import { resolveToolPath } from "./pathConfinement.ts"
import { makeWorkspaceTool, type WorkspaceTool } from "./types.ts"

const ExecVmInputSchema = Schema.Struct({
  task: Schema.optionalKey(Schema.String),
  domain: Schema.optionalKey(Schema.String),
  asm: Schema.optionalKey(Schema.String),
  wasm_core: Schema.optionalKey(
    Schema.Literals(["ast-delim-balance", "secret-entropy-luhn", "conservation-check"])
  ),
  wasm_params: Schema.optionalKey(Schema.Array(Schema.Number)),
  bind_path: Schema.optionalKey(Schema.String),
  bind_kind: Schema.optionalKey(
    Schema.Literals(["bytes", "bytes_pack3", "ints", "ast_tokens"])
  ),
  bind_offset: Schema.optionalKey(Schema.Number),
  bind_len: Schema.optionalKey(Schema.Number),
  fuel_max: Schema.optionalKey(Schema.Number),
  dump_on_trap: Schema.optionalKey(Schema.Boolean)
})

export const execVmTool: WorkspaceTool = makeWorkspaceTool({
  name: "exec_vm",
  description:
    "Deterministic Tier-0A /dev/tassadar verifier: compiles a math, diff-hunk offset, C struct layout, binary header checksum, or credit conservation task via Dragoon-Tassadar-300M v4 (:8095/v1/tassadar) or runs direct Ch. 226 exec-vm-v1 assembly / Class-E Wasm over optional Fenix /bind file slices, emitting <exec_result> (loss_mask=0) and a verified fenix_exec_receipt.v1.",
  parameters: {
    type: "object",
    properties: {
      task: {
        type: "string",
        description: "Exact computation problem to compile via Dragoon-Tassadar-300M v4 (:8095/v1/tassadar)."
      },
      domain: {
        type: "string",
        description:
          "Optional Tassadar domain hint (e.g. w4_general_vm, diff_hunk_offsets_hard, c_struct_nested_offset, milp_slack_audit_16, sqlite_varint_page_chain, ledger_replay_16tx, memory_patch_overlay_32)."
      },
      asm: {
        type: "string",
        description: "Optional direct Ch. 226 exec-vm-v1 assembly (e.g. 'push 7; push 6; mul; out; ret')."
      },
      wasm_core: {
        type: "string",
        enum: ["ast-delim-balance", "secret-entropy-luhn", "conservation-check"],
        description: "Optional Class-E Wasm verifier core to run over bind_path."
      },
      wasm_params: {
        type: "array",
        items: { type: "number" },
        description: "Optional integer parameters for wasm_core."
      },
      bind_path: {
        type: "string",
        description: "Optional workspace-relative file path to project via Fenix /bind into VM memory cells."
      },
      bind_kind: {
        type: "string",
        enum: ["bytes", "bytes_pack3", "ints", "ast_tokens"],
        description: "Fenix /bind projection kind for bind_path (default: bytes)."
      },
      bind_offset: {
        type: "integer",
        description: "Byte offset into bind_path (default: 0)."
      },
      bind_len: {
        type: "integer",
        description: "Slice length in bytes/items for bind_path."
      },
      fuel_max: {
        type: "integer",
        description: "Maximum VM instruction fuel (default: 4096)."
      },
      dump_on_trap: {
        type: "boolean",
        description: "Capture sanitized trap diagnostic snapshot on VM trap."
      }
    }
  },
  inputSchema: ExecVmInputSchema,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: (input) =>
    input.wasm_core
      ? `exec_vm(${input.wasm_core}${input.bind_path ? ` on ${input.bind_path}` : ""})`
      : input.task
        ? `exec_vm("${input.task.slice(0, 60)}")`
        : `exec_vm(asm)`,
  run: async (input, ctx) => {
    let workspace: FenixCowfsWorkspace | undefined
    let bindProjection: FenixBindProjection | undefined
    let bindSummary: string | undefined

    if (input.bind_path && input.bind_path.trim().length > 0) {
      let resolvedPath: string
      try {
        resolvedPath = resolveToolPath(
          ctx.cwd,
          input.bind_path,
          ctx.confineWorkspace ?? true,
          ctx.allowedRoots
        )
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          content: `Fenix /bind path denied: ${msg}`,
          preview: `exec_vm bind denied: ${input.bind_path}`
        }
      }
      if (!fs.existsSync(resolvedPath)) {
        return {
          ok: false,
          content: `Fenix /bind file not found: ${input.bind_path}`,
          preview: `exec_vm file not found: ${input.bind_path}`
        }
      }
      const rawBuf = fs.readFileSync(resolvedPath)
      const canonicalCwd = fs.existsSync(ctx.cwd) ? fs.realpathSync(ctx.cwd) : path.resolve(ctx.cwd)
      const canonicalFile = fs.realpathSync(resolvedPath)
      const rel = path.relative(canonicalCwd, canonicalFile).split(path.sep).join("/")
      const safeRel = !rel || rel.startsWith("..") || path.isAbsolute(rel) ? path.basename(resolvedPath) : rel
      workspace = new FenixCowfsWorkspace({ [safeRel]: new Uint8Array(rawBuf) })
      const targetCore = input.wasm_core ? FENIX_CORE_WASM_EXEC_V1 : FENIX_CORE_EXEC_VM_V1
      const kindStr = input.bind_kind ?? "bytes"
      const off = Math.max(0, Math.floor(input.bind_offset ?? 0))
      const maxDefaultLen =
        targetCore === FENIX_CORE_WASM_EXEC_V1
          ? 240
          : kindStr === "bytes_pack3"
            ? 180
            : 60
      const len = Math.max(
        0,
        Math.floor(input.bind_len ?? Math.min(Math.max(0, rawBuf.byteLength - off), maxDefaultLen))
      )
      try {
        if (kindStr === "ast_tokens") {
          bindProjection = bindAstTokens(rawBuf.toString("utf8"), targetCore)
        } else if (kindStr === "ints") {
          const parsedInts = (rawBuf.toString("utf8").match(/-?\d+/g) ?? [])
            .slice(0, targetCore === FENIX_CORE_WASM_EXEC_V1 ? 250 : 60)
            .map((s) => Number.parseInt(s, 10))
            .filter((n) => Number.isSafeInteger(n))
          bindProjection = bindInts(parsedInts, targetCore)
        } else {
          bindProjection = bindBytes(
            new Uint8Array(rawBuf),
            off,
            len,
            kindStr === "bytes_pack3" ? "packed3" : "unpacked",
            targetCore
          )
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          content: `Fenix /bind projection failed: ${msg}`,
          preview: `exec_vm /bind failed`
        }
      }
      bindSummary = `BIND path=${safeRel} kind=${kindStr} off=${off} len=${len} cells=${bindProjection.cells.length} sha256=${bindProjection.bindSpecSha256.slice(0, 12)}`
    }

    const taskText = (input.task ?? "").trim()
    const directAsm = (input.asm ?? "").trim()
    if (!taskText && !directAsm && !input.wasm_core) {
      return {
        ok: false,
        content: "exec_vm requires at least one of: task, asm, or wasm_core.",
        preview: "exec_vm missing task/asm/wasm_core"
      }
    }

    const rawDragoonEnv = process.env["OA_DRAGOON_BASE_URL"]
    const dragoonBaseUrl = rawDragoonEnv !== undefined ? rawDragoonEnv : DEFAULT_DRAGOON_BASE_URL

    const result = await delegateFenixTassadar({
      task: taskText || "direct_asm",
      ...(input.domain ? { domain: input.domain } : {}),
      ...(workspace ? { workspace } : {}),
      ...(bindProjection ? { bindProjection } : {}),
      ...(bindSummary ? { bindSummary } : {}),
      ...(directAsm ? { directAsm } : {}),
      ...(input.wasm_core ? { wasmCoreId: input.wasm_core as ClassEWasmCoreId } : {}),
      ...(input.wasm_params ? { wasmParams: input.wasm_params } : {}),
      ...(input.fuel_max !== undefined ? { fuelMax: Math.floor(input.fuel_max) } : {}),
      ...(input.dump_on_trap !== undefined ? { dumpOnTrap: input.dump_on_trap } : {}),
      dragoonBaseUrl
    })

    if (!result.evalOutcome || !result.receipt) {
      return {
        ok: false,
        content: result.error ?? "exec_vm delegation failed",
        preview: result.error ?? "exec_vm failed"
      }
    }

    const r = result.receipt
    const lines = [
      result.evalOutcome.resultXml,
      `source: ${result.source}${result.program ? ` | asm: ${result.program}` : ""}`,
      `[fenix_exec_receipt.v1] ${JSON.stringify(r)}`
    ]
    return {
      ok: result.ok,
      content: lines.join("\n"),
      preview: `exec_vm (${result.source}) -> ${result.ok ? result.evalOutcome.stdout : r.trap_kind} (${r.vm_commit_sha256.slice(0, 12)})`
    }
  }
})
