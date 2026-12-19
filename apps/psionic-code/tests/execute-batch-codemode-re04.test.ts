import os from "node:os"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import * as CanonicalBatch from "@openagentsinc/agent/tools/executeBatch.ts"
import {
  createBatchSessionStore,
  createExecuteBatchWorkspaceTool,
  createTaintValue,
  dryRunPreflightBatchProgram,
  EXECUTE_BATCH_MAX_CHECKPOINTS,
  EXECUTE_BATCH_MAX_CONSECUTIVE_IDENTICAL_CALLS,
  EXECUTE_BATCH_MAX_SESSION_STORE_BYTES,
  EXECUTE_BATCH_PREFLIGHT_TIMEOUT_MS,
  EXECUTE_BATCH_SEQUENTIAL_READ_WARN_THRESHOLD,
  isTaintedSymbol,
  isTaintedValue,
  preflightBatchScript,
  stripBatchTypeScriptSyntax,
  TAINT_SENTINEL
} from "../src/tools/executeBatchTool.ts"
import type { WorkspaceTool, WorkspaceToolContext } from "../src/tools/workspaceTools.ts"

const TEST_CTX: WorkspaceToolContext = {
  cwd: os.tmpdir(),
  sessionId: "re04-psionic-code-session",
  agentId: "main"
}

const makeStubWorkspaceTool = (
  name: string,
  opts: {
    readonly readOnly: boolean
    readonly mutated?: boolean
    readonly run: (rawArgs: string) => { readonly ok: boolean; readonly content: string }
  }
): WorkspaceTool => ({
  name,
  description: `Workspace tool ${name}`,
  origin: "builtin",
  parameters: { type: "object", properties: {}, required: [] },
  readOnly: opts.readOnly,
  concurrencySafe: opts.readOnly,
  destructive: !opts.readOnly,
  isEnabled: () => true,
  isReadOnly: () => opts.readOnly,
  isConcurrencySafe: () => opts.readOnly,
  isDestructive: () => !opts.readOnly,
  summarizeArgs: () => "",
  executeRaw: (rawArgs) =>
    Effect.sync(() => {
      const r = opts.run(rawArgs)
      return {
        ok: r.ok,
        preview: r.ok ? "ok" : "err",
        content: r.content,
        ...(opts.mutated ? { mutated: true } : {})
      }
    })
})

describe("RE-04 (#14903) — Psionic Code executeBatchTool Parity, TypeScript Stripping, V.Taint Preflight & Session Guards", () => {
  it("re-exports identical RE-04 helpers and constants from @openagentsinc/agent/tools/executeBatch.ts", () => {
    expect(stripBatchTypeScriptSyntax).toBe(CanonicalBatch.stripBatchTypeScriptSyntax)
    expect(dryRunPreflightBatchProgram).toBe(CanonicalBatch.dryRunPreflightBatchProgram)
    expect(preflightBatchScript).toBe(CanonicalBatch.preflightBatchScript)
    expect(createTaintValue).toBe(CanonicalBatch.createTaintValue)
    expect(isTaintedValue).toBe(CanonicalBatch.isTaintedValue)
    expect(isTaintedSymbol).toBe(CanonicalBatch.isTaintedSymbol)
    expect(createBatchSessionStore).toBe(CanonicalBatch.createBatchSessionStore)
    expect(TAINT_SENTINEL).toBe(CanonicalBatch.TAINT_SENTINEL)
    expect(EXECUTE_BATCH_MAX_CHECKPOINTS).toBe(64)
    expect(EXECUTE_BATCH_MAX_SESSION_STORE_BYTES).toBe(1_048_576)
    expect(EXECUTE_BATCH_PREFLIGHT_TIMEOUT_MS).toBe(50)
    expect(EXECUTE_BATCH_MAX_CONSECUTIVE_IDENTICAL_CALLS).toBe(3)
    expect(EXECUTE_BATCH_SEQUENTIAL_READ_WARN_THRESHOLD).toBe(5)
  })

  it("executes TypeScript-annotated batch programs, persists store/load across tool invocations, and enforces VM realm hardening", async () => {
    const readCalls: Array<string> = []
    const readTool = makeStubWorkspaceTool("read", {
      readOnly: true,
      run: (rawArgs) => {
        readCalls.push(rawArgs)
        return { ok: true, content: JSON.stringify({ entries: ["x.ts", "y.ts"] }) }
      }
    })

    const batchTool = createExecuteBatchWorkspaceTool({
      isEnabled: () => true,
      getAvailableTools: () => [readTool],
      defaultInvokeInnerTool: ({ tool, rawArgs, context }) => tool.executeRaw(rawArgs, context)
    })

    // First cell: erasable TS + store() + VM memory escape checks
    const out1 = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: [
            "interface ReadPayload { readonly entries: ReadonlyArray<string> }",
            "const res = (await tools.read({ dir: 'src' })) as ReadPayload;",
            "const names: ReadonlyArray<string> = res.entries.map((f: string): string => f.toUpperCase());",
            "store('cachedNames', names);",
            "return {",
            "  names,",
            "  wasm: typeof WebAssembly,",
            "  sab: typeof SharedArrayBuffer",
            "};"
          ].join("\n")
        }),
        TEST_CTX
      )
    )
    expect(out1.ok).toBe(true)
    expect(JSON.parse(out1.content)).toEqual({
      names: ["X.TS", "Y.TS"],
      wasm: "undefined",
      sab: "undefined"
    })

    // Second cell on same workspace tool instance: load() retrieves stored state without re-reading
    const out2 = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: [
            "const cached = load('cachedNames') as ReadonlyArray<string>;",
            "return cached.join(',');"
          ].join("\n")
        }),
        TEST_CTX
      )
    )
    expect(out2.ok).toBe(true)
    expect(out2.content).toBe("X.TS,Y.TS")
    expect(readCalls).toHaveLength(1)
  })

  it("blocks static policy violations via preflightValidator with 0 inner tool executions while preserving live gate on dynamic tainted args", async () => {
    const executedTools: Array<string> = []
    const readTool = makeStubWorkspaceTool("read", {
      readOnly: true,
      run: () => {
        executedTools.push("read")
        return { ok: true, content: JSON.stringify({ safeTarget: "src/out.ts" }) }
      }
    })
    const writeTool = makeStubWorkspaceTool("write", {
      readOnly: false,
      mutated: true,
      run: (rawArgs) => {
        const parsed = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Struct({ path: Schema.optionalKey(Schema.String) }))
        )(rawArgs)
        if (parsed.path?.startsWith("../")) {
          return { ok: false, content: `Live host gate denied ${parsed.path}` }
        }
        executedTools.push(`write:${parsed.path}`)
        return { ok: true, content: JSON.stringify({ saved: parsed.path }) }
      }
    })

    const batchTool = createExecuteBatchWorkspaceTool({
      isEnabled: () => true,
      getAvailableTools: () => [readTool, writeTool],
      defaultInvokeInnerTool: ({ tool, rawArgs, context }) => tool.executeRaw(rawArgs, context),
      preflightValidator: (call) => {
        const p = (call.args as { readonly path?: unknown })?.path
        if (call.toolKey === "write" && typeof p === "string" && p.startsWith("../")) {
          return { ok: false, reason: `Preflight blocked path escape '${p}'` }
        }
        return { ok: true }
      }
    })

    // Static path escape after a benign read: preflight aborts BEFORE `read` even runs!
    const rejected = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: [
            "await tools.read({ path: 'README.md' });",
            "await tools.write({ path: '../outside.txt', content: 'nope' });",
            "return 'unreachable';"
          ].join("\n")
        }),
        TEST_CTX
      )
    )
    expect(rejected.ok).toBe(false)
    expect(rejected.preview).toBe("batch error (PreflightPolicyError)")
    expect(rejected.content).toContain("Preflight blocked path escape '../outside.txt'")
    expect(rejected.mutated).toBeUndefined()
    expect(executedTools).toEqual([])

    // Dynamic tainted target resolves at runtime and passes through live gate
    const dynamicAllowed = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: [
            "const info = await tools.read({ path: 'README.md' }) as { safeTarget: string };",
            "checkpoint('loaded-config', { target: info.safeTarget });",
            "const saved = await tools.write({ path: info.safeTarget, content: 'clean' });",
            "return saved;"
          ].join("\n")
        }),
        TEST_CTX
      )
    )
    expect(dynamicAllowed.ok).toBe(true)
    expect(dynamicAllowed.mutated).toBe(true)
    expect(executedTools).toEqual(["read", "write:src/out.ts"])
  })

  it("surfaces checkpoints on mid-batch failure, detects polling loops, and emits sequential-read Promise.all hints", async () => {
    let editCount = 0
    const editTool = makeStubWorkspaceTool("edit", {
      readOnly: false,
      mutated: true,
      run: () => {
        editCount += 1
        if (editCount === 2) {
          return { ok: false, content: "Hash mismatch on second file" }
        }
        return { ok: true, content: JSON.stringify({ edited: editCount }) }
      }
    })
    const statusTool = makeStubWorkspaceTool("mcp__ci__get_build_status", {
      readOnly: true,
      run: () => ({ ok: true, content: JSON.stringify({ state: "running" }) })
    })
    const grepTool = makeStubWorkspaceTool("grep", {
      readOnly: true,
      run: (rawArgs) => ({ ok: true, content: `hit:${rawArgs}` })
    })

    const batchTool = createExecuteBatchWorkspaceTool({
      isEnabled: () => true,
      getAvailableTools: () => [editTool, statusTool, grepTool],
      defaultInvokeInnerTool: ({ tool, rawArgs, context }) => tool.executeRaw(rawArgs, context)
    })

    // 1. Mid-batch failure reports completed checkpoint + mutated=true
    const partialFail = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: [
            "await tools.edit({ file: 'a.ts' });",
            "checkpoint('updated-a-ts', { file: 'a.ts' });",
            "await tools.edit({ file: 'b.ts' });",
            "return 'unreachable';"
          ].join("\n")
        }),
        TEST_CTX
      )
    )
    expect(partialFail.ok).toBe(false)
    expect(partialFail.mutated).toBe(true)
    expect(partialFail.content).toContain("updated-a-ts@call#1")
    expect(partialFail.content).toContain("Do NOT re-apply mutations from completed checkpoints")

    // 2. Polling loop on MCP tool fails fast with PollingLoopDetected
    const pollFail = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: [
            "for (let i = 0; i < 4; i++) {",
            "  await tools.ci.get_build_status({ buildId: 99 });",
            "}",
            "return 'done';"
          ].join("\n")
        }),
        TEST_CTX
      )
    )
    expect(pollFail.ok).toBe(false)
    expect(pollFail.preview).toBe("batch error (PollingLoopDetected)")

    // 3. >= 5 sequential reads succeed with optimization hint in output Logs
    const seqReads = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: [
            "const res: string[] = [];",
            "for (const q of ['q1', 'q2', 'q3', 'q4', 'q5']) {",
            "  res.push(await tools.grep({ q }) as string);",
            "}",
            "return res.length;"
          ].join("\n")
        }),
        TEST_CTX
      )
    )
    expect(seqReads.ok).toBe(true)
    expect(seqReads.content).toContain("Promise.all")
  })

  propTest(
    "PBT: workspace execute_batch rejects non-erasable TS and timer polling with 0 inner invocations",
    property(
      gen.constantFrom(
        "enum Bad { A = 1 }\nreturn Bad.A;",
        "namespace BadNs { export const v = 1 }\nreturn BadNs.v;",
        "setTimeout(() => {}, 10);\nreturn 1;",
        "setInterval(() => {}, 10);\nreturn 1;",
        "Atomics.wait(new Int32Array(1), 0, 0, 1);\nreturn 1;"
      ),
      async (badCode) => {
        let innerInvoked = 0
        const readTool = makeStubWorkspaceTool("read", {
          readOnly: true,
          run: () => {
            innerInvoked += 1
            return { ok: true, content: "ok" }
          }
        })
        const batchTool = createExecuteBatchWorkspaceTool({
          isEnabled: () => true,
          getAvailableTools: () => [readTool],
          defaultInvokeInnerTool: ({ tool, rawArgs, context }) => tool.executeRaw(rawArgs, context)
        })
        const res = await Effect.runPromise(
          batchTool.executeRaw(JSON.stringify({ code: badCode }), TEST_CTX)
        )
        expect(res.ok).toBe(false)
        expect(innerInvoked).toBe(0)
      }
    )
  )
})
