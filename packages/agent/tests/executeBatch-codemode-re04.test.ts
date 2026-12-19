// Firm reason: 6 (Approved packages/agent Vitest + PBT suite for RE-04 #14903 — erasable TypeScript stripping, V.Taint preflight oracle, VM memory hardening, session store/load, checkpoints, I/O-paused CPU budget & anti-polling guards).
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  createBatchSessionStore,
  createTaintValue,
  dryRunPreflightBatchProgram,
  EXECUTE_BATCH_MAX_SESSION_STORE_BYTES,
  executeBatchProgram,
  isTaintedSymbol,
  isTaintedValue,
  preflightBatchScript,
  stripBatchTypeScriptSyntax,
  TAINT_SENTINEL,
  validateExecuteBatchCode,
  type BatchProgramToolSpec
} from "../src/tools/executeBatch.ts"

const makeMockTool = (
  name: string,
  impl: (args: unknown) => Schema.Json | Effect.Effect<Schema.Json, string>,
  opts?: { readonly namespace?: string; readonly readOnly?: boolean }
): BatchProgramToolSpec => ({
  name,
  ...(opts?.namespace ? { namespace: opts.namespace } : {}),
  ...(opts?.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
  description: `Mock tool ${name}`,
  inputSchema: { type: "object", additionalProperties: true },
  execute: (args) => {
    const out = impl(args)
    return Effect.isEffect(out) ? out : Effect.succeed(out)
  }
})

describe("RE-04 (#14903) — execute_batch Erasable TypeScript, V.Taint Preflight, Checkpoints & VM Guards", () => {
  describe("1. Zero-Dependency Erasable TypeScript Stripping", () => {
    it("executes erasable TypeScript syntax (interfaces, type aliases, ReadonlyArray, as const, assertions, typed arrows) with 1:1 line preservation", async () => {
      const invoked: Array<unknown> = []
      const readSpec = makeMockTool(
        "read",
        (args) => {
          invoked.push(args)
          return { items: ["alpha", "beta", "gamma"] }
        },
        { readOnly: true }
      )

      const tsCode = [
        "interface Item { readonly id: string; readonly rank: number }",
        "type LabelList = ReadonlyArray<string>",
        "const raw = await tools.read({ path: 'manifest.json' }) as { items: string[] }",
        "const labels: LabelList = raw.items",
        "const tag = 'v1' as const",
        "const toRank = (label: string, idx: number): Item => ({ id: `${tag}:${label}`, rank: idx as number })",
        "const mapped: ReadonlyArray<Item> = labels.map(toRank)",
        "return { count: mapped.length, first: mapped[0]?.id ?? '' }"
      ].join("\n")

      const stripped = stripBatchTypeScriptSyntax(tsCode)
      expect(stripped.ok).toBe(true)
      if (stripped.ok) {
        expect(stripped.code.split("\n").length).toBe(tsCode.split("\n").length)
      }

      const outcome = await Effect.runPromise(
        executeBatchProgram({
          code: "```ts\n" + tsCode + "\n```",
          tools: [readSpec]
        })
      )
      expect(outcome.ok).toBe(true)
      if (outcome.ok) {
        expect(outcome.value).toEqual({ count: 3, first: "v1:alpha" })
        expect(outcome.toolCallsCount).toBe(1)
      }
      expect(invoked).toEqual([{ path: "manifest.json" }])
    })

    it("rejects non-erasable TypeScript constructs (enum, namespace, parameter properties) with ValidationError and 0 tool calls", async () => {
      let sideEffects = 0
      const writeSpec = makeMockTool(
        "write",
        () => {
          sideEffects += 1
          return "ok"
        },
        { readOnly: false }
      )

      const nonErasableSnippets = [
        "enum Mode { Fast = 1, Safe = 2 }\nawait tools.write({ mode: Mode.Fast })\nreturn Mode.Fast",
        "namespace Internal { export const x = 42 }\nreturn Internal.x",
        "class Box { constructor(public readonly value: number) {} }\nreturn new Box(7).value"
      ]

      for (const snippet of nonErasableSnippets) {
        const stripped = stripBatchTypeScriptSyntax(snippet)
        expect(stripped.ok).toBe(false)
        if (!stripped.ok) {
          expect(stripped.errorKind).toBe("ValidationError")
        }

        const outcome = await Effect.runPromise(
          executeBatchProgram({
            code: snippet,
            tools: [writeSpec]
          })
        )
        expect(outcome.ok).toBe(false)
        if (!outcome.ok) {
          expect(outcome.errorKind).toBe("ValidationError")
          expect(outcome.toolCallsCount).toBe(0)
        }
      }
      expect(sideEffects).toBe(0)
    })

    propTest(
      "PBT: stripBatchTypeScriptSyntax preserves exact 1:1 line count across arbitrary erasable TS programs",
      property(
        gen.array(
          gen.constantFrom(
            "interface Row { readonly key: string }",
            "type Count = number",
            "const a: ReadonlyArray<number> = [1, 2, 3] as const",
            "const fn = (v: number): number => (v as number) + 1",
            "// comment with trailing note"
          ),
          { minLength: 1, maxLength: 10 }
        ),
        (lines) => {
          const program = [...lines, "return 1 as number"].join("\n")
          const res = stripBatchTypeScriptSyntax(program)
          expect(res.ok).toBe(true)
          if (res.ok) {
            expect(res.code.split("\n").length).toBe(program.split("\n").length)
          }
        }
      )
    )
  })

  describe("2. VM Memory-Escape Hardening & Bounded Session store/load", () => {
    it("shadows WebAssembly, SharedArrayBuffer, Atomics, and blocks resizable ArrayBuffer inside VM", async () => {
      const outcome = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "let resizableBlocked = false;",
            "try { new ArrayBuffer(16, { maxByteLength: 1024 }); } catch (e) { resizableBlocked = e instanceof RangeError; }",
            "const fixed = new Uint8Array(new ArrayBuffer(8));",
            "fixed[0] = 7;",
            "return {",
            "  wasmType: typeof WebAssembly,",
            "  sabType: typeof SharedArrayBuffer,",
            "  atomicsType: typeof Atomics,",
            "  resizableBlocked,",
            "  fixedByte: fixed[0]",
            "};"
          ].join("\n"),
          tools: []
        })
      )
      expect(outcome.ok).toBe(true)
      if (outcome.ok) {
        expect(outcome.value).toEqual({
          wasmType: "undefined",
          sabType: "undefined",
          atomicsType: "undefined",
          resizableBlocked: true,
          fixedByte: 7
        })
      }
    })

    it("persists JSON state across execute_batch cells via store/load and enforces <= 1 MiB quota", async () => {
      const sessionStore = createBatchSessionStore()

      const cell1 = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "store('cursor', { page: 2, ids: ['a', 'b'] });",
            "return load('cursor');"
          ].join("\n"),
          sessionStore,
          tools: []
        })
      )
      expect(cell1.ok).toBe(true)
      if (cell1.ok) {
        expect(cell1.value).toEqual({ page: 2, ids: ["a", "b"] })
      }

      const cell2 = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "const prev = load('cursor') as { page: number; ids: string[] };",
            "const next = { page: prev.page + 1, ids: [...prev.ids, 'c'] };",
            "store('cursor', next);",
            "return load('cursor');"
          ].join("\n"),
          sessionStore,
          tools: []
        })
      )
      expect(cell2.ok).toBe(true)
      if (cell2.ok) {
        expect(cell2.value).toEqual({ page: 3, ids: ["a", "b", "c"] })
      }

      const overLimit = await Effect.runPromise(
        executeBatchProgram({
          code: `store('huge', 'x'.repeat(${EXECUTE_BATCH_MAX_SESSION_STORE_BYTES + 128})); return 'unexpected';`,
          sessionStore,
          tools: []
        })
      )
      expect(overLimit.ok).toBe(false)
      if (!overLimit.ok) {
        expect(overLimit.errorKind).toBe("SessionStoreQuotaExceeded")
      }
    })
  })

  describe("3. V.Taint Dry-Run Preflight Oracle & Zero-Side-Effect Policy Gate", () => {
    it("supports recursive Taint Proxy reads, methods, depth-bounded iteration/Hofs, primitives, and non-Promise awaiting", async () => {
      const root: any = createTaintValue(0)
      expect(root[isTaintedSymbol]).toBe(true)
      expect(root.then).toBeUndefined()
      expect(isTaintedValue(root)).toBe(true)

      const awaited = await Promise.resolve(root)
      expect(isTaintedValue(awaited)).toBe(true)
      expect(root.items.length).toBe(1)
      expect(JSON.stringify({ nested: root.items[0] })).toBe(
        JSON.stringify({ nested: TAINT_SENTINEL })
      )
      expect(`${root.name}`).toBe(TAINT_SENTINEL)
      expect(+root.count).toBe(0)

      expect(isTaintedValue(root.trim())).toBe(true)
      expect(isTaintedValue(root.split("\n"))).toBe(true)
      expect(isTaintedValue(root.slice(0, 3))).toBe(true)
      expect(isTaintedValue(root.includes("needle"))).toBe(true)

      const mapped = root.items.map((x: any) => x.trim())
      expect(Array.isArray(mapped)).toBe(true)
      expect(mapped.length).toBe(1)
      expect(isTaintedValue(mapped)).toBe(true)

      const spread = [...root]
      expect(spread.length).toBe(1)
      expect(isTaintedValue(spread[0])).toBe(true)

      // Depth-bounded iterator terminates past depth > 3
      const deep = createTaintValue(5) as Iterable<unknown>
      expect([...deep]).toEqual([])
    })

    propTest(
      "PBT: arbitrary property/method/iteration chains on createTaintValue terminate cleanly without infinite recursion",
      property(
        gen.array(
          gen.constantFrom("prop", "index", "trim", "split", "map", "filter", "flatMap", "iter"),
          { minLength: 1, maxLength: 16 }
        ),
        (ops) => {
          let cur: any = createTaintValue(0)
          for (const op of ops) {
            if (cur === undefined || cur === null) break
            if (op === "prop") cur = Array.isArray(cur) ? cur[0] : cur.items
            else if (op === "index") cur = cur[0]
            else if (op === "trim") cur = typeof cur.trim === "function" ? cur.trim() : cur
            else if (op === "split") cur = typeof cur.split === "function" ? cur.split(",") : cur
            else if (op === "map") {
              cur = Array.isArray(cur)
                ? cur.map((x) => x)
                : typeof cur.map === "function"
                  ? cur.map((x: any) => x.id)
                  : cur
            } else if (op === "filter") {
              cur = Array.isArray(cur)
                ? cur.filter(Boolean)
                : typeof cur.filter === "function"
                  ? cur.filter(() => true)
                  : cur
            } else if (op === "flatMap") {
              cur = Array.isArray(cur)
                ? cur.flatMap((x) => [x])
                : typeof cur.flatMap === "function"
                  ? cur.flatMap((x: any) => [x])
                  : cur
            } else if (op === "iter" && typeof cur[Symbol.iterator] === "function") {
              const items = [...cur]
              cur = items[0] ?? createTaintValue(6)
            }
          }
          expect(cur === undefined || cur.then === undefined).toBe(true)
          expect(() => JSON.stringify(cur)).not.toThrow()
        }
      )
    )

    it("distinguishes static (tainted: false) vs runtime-derived (tainted: true) calls and aborts with 0 side effects on static PreflightPolicyError", async () => {
      let realReadCalls = 0
      let realWriteCalls = 0
      const tools: ReadonlyArray<BatchProgramToolSpec> = [
        makeMockTool(
          "read",
          () => {
            realReadCalls += 1
            return { target: "safe/output.txt" }
          },
          { readOnly: true }
        ),
        makeMockTool(
          "write",
          (args) => {
            const pathArg = (args as { readonly path?: string }).path ?? ""
            if (pathArg.startsWith("/etc/")) {
              return Effect.fail(`Live gate blocked write to ${pathArg}`)
            }
            realWriteCalls += 1
            return { written: pathArg }
          },
          { readOnly: false }
        )
      ]

      // 1. Dry-run preflight records both tainted and untainted calls with zero side effects
      const manifest = await Effect.runPromise(
        preflightBatchScript({
          code: [
            "const cfg = await tools.read({ path: 'config.json' });",
            "await tools.write({ path: cfg.target, content: 'dynamic' });",
            "await tools.write({ path: '/etc/passwd', content: 'static-escape' });",
            "return 'done';"
          ].join("\n"),
          tools
        })
      )
      expect(realReadCalls).toBe(0)
      expect(realWriteCalls).toBe(0)
      expect(manifest.completed).toBe(true)
      expect(manifest.calls).toHaveLength(3)
      expect(manifest.calls[0]).toMatchObject({
        toolKey: "read",
        args: { path: "config.json" },
        tainted: false
      })
      expect(manifest.calls[1]?.toolKey).toBe("write")
      expect(manifest.calls[1]?.tainted).toBe(true)
      expect(manifest.calls[2]).toMatchObject({
        toolKey: "write",
        args: { path: "/etc/passwd", content: "static-escape" },
        tainted: false
      })

      // 2. preflightValidator aborts BEFORE executing even the preceding benign `tools.read`!
      const blocked = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "const cfg = await tools.read({ path: 'config.json' });",
            "await tools.write({ path: '/etc/passwd', content: String(cfg) });",
            "return 'unreachable';"
          ].join("\n"),
          tools,
          preflightValidator: (call) => {
            // Note: here `path` is static `/etc/passwd` while `content` is tainted; also test pure static args:
            const p = (call.args as { readonly path?: unknown })?.path
            if (call.toolKey === "write" && typeof p === "string" && p.startsWith("/etc/")) {
              return { ok: false, reason: `Forbidden path escape: ${p}` }
            }
            return { ok: true }
          }
        })
      )

      const pureStaticBlocked = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "await tools.read({ path: 'config.json' });",
            "await tools.write({ path: '/etc/shadow', content: 'x' });",
            "return 'unreachable';"
          ].join("\n"),
          tools,
          preflightValidator: (call) => {
            const p = (call.args as { readonly path?: unknown })?.path
            if (call.toolKey === "write" && typeof p === "string" && p.startsWith("/etc/")) {
              return { ok: false, reason: `Policy rejected static path: ${p}` }
            }
            return { ok: true }
          }
        })
      )
      expect(pureStaticBlocked.ok).toBe(false)
      if (!pureStaticBlocked.ok) {
        expect(pureStaticBlocked.errorKind).toBe("PreflightPolicyError")
        expect(pureStaticBlocked.toolCallsCount).toBe(0)
        expect(pureStaticBlocked.text).toContain("Policy rejected static path: /etc/shadow")
      }
      // In `blocked`, `content` was tainted so preflight deferred to live gate, which still blocked `/etc/passwd`!
      expect(blocked.ok).toBe(false)
      expect(realWriteCalls).toBe(0)

      // 3. Dynamic tainted call with valid runtime value succeeds through live gate
      realReadCalls = 0
      const dynamicOk = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "const cfg = await tools.read({ path: 'config.json' }) as { target: string };",
            "const res = await tools.write({ path: cfg.target, content: 'ok' });",
            "return res;"
          ].join("\n"),
          tools,
          preflightValidator: (call) => {
            const p = (call.args as { readonly path?: unknown })?.path
            if (call.toolKey === "write" && typeof p === "string" && p.startsWith("/etc/")) {
              return { ok: false, reason: "blocked" }
            }
            return { ok: true }
          }
        })
      )
      expect(dynamicOk.ok).toBe(true)
      expect(realReadCalls).toBe(1)
      expect(realWriteCalls).toBe(1)
    })
  })

  describe("4. Structured Step Checkpoints & Partial-Failure Ledger", () => {
    it("records checkpoints on success and formats completed checkpoints in failure text so mutations are not re-applied", async () => {
      let step = 0
      const mutateSpec = makeMockTool(
        "mutate",
        (args) => {
          step += 1
          if (step === 3) {
            return Effect.fail("Conflict on step 3")
          }
          return { applied: step, args: args as Schema.Json }
        },
        { readOnly: false }
      )

      const failed = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "await tools.mutate({ id: 1 });",
            "checkpoint('migrated-users', { count: 1 });",
            "await tools.mutate({ id: 2 });",
            "checkpoint('migrated-teams', { count: 2 });",
            "await tools.mutate({ id: 3 });",
            "checkpoint('unreachable');"
          ].join("\n"),
          tools: [mutateSpec]
        })
      )

      expect(failed.ok).toBe(false)
      expect(failed.checkpoints).toEqual([
        { label: "migrated-users", summary: { count: 1 }, toolCallsAtCheckpoint: 1 },
        { label: "migrated-teams", summary: { count: 2 }, toolCallsAtCheckpoint: 2 }
      ])
      if (!failed.ok) {
        expect(failed.errorKind).toBe("ToolExecutionError")
        expect(failed.toolCallsCount).toBe(3)
        expect(failed.text).toContain("Completed checkpoints before failure (2)")
        expect(failed.text).toContain("migrated-users@call#1")
        expect(failed.text).toContain("migrated-teams@call#2")
        expect(failed.text).toContain("Do NOT re-apply mutations from completed checkpoints")
      }
    })
  })

  describe("5. I/O-Paused CPU Budget, Anti-Polling & Sequential-Await Guards", () => {
    it("refuses setTimeout, setInterval, and Atomics.wait polling constructs while allowing string literals", async () => {
      for (const bad of [
        "await new Promise((r) => setTimeout(r, 10)); return 1;",
        "setInterval(() => {}, 50); return 1;",
        "Atomics.wait(new Int32Array(4), 0, 0, 10); return 1;"
      ]) {
        expect(validateExecuteBatchCode(bad).ok).toBe(false)
        const res = await Effect.runPromise(executeBatchProgram({ code: bad, tools: [] }))
        expect(res.ok).toBe(false)
        if (!res.ok) {
          expect(res.errorKind).toBe("ValidationError")
          expect(res.toolCallsCount).toBe(0)
        }
      }

      // Dynamic globalThis lookup is also refused at runtime
      const dynTimer = await Effect.runPromise(
        executeBatchProgram({
          code: "globalThis['set' + 'Timeout'](() => {}, 5); return 1;",
          tools: []
        })
      )
      expect(dynTimer.ok).toBe(false)
      if (!dynTimer.ok) {
        expect(dynTimer.errorKind).toBe("ValidationError")
      }

      // Mentioning setTimeout inside a string or comment is NOT blocked
      const benign = await Effect.runPromise(
        executeBatchProgram({
          code: "// setTimeout is not called here\nreturn 'note: avoid setTimeout(fn, 10)';",
          tools: []
        })
      )
      expect(benign.ok).toBe(true)
    })

    it("aborts consecutive identical inner tool polling loops (>= 3 identical calls) with PollingLoopDetected", async () => {
      let executions = 0
      const statusSpec = makeMockTool(
        "status",
        () => {
          executions += 1
          return { state: "pending" }
        },
        { readOnly: true }
      )

      const polled = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "for (let i = 0; i < 6; i++) {",
            "  const args = i % 2 === 0 ? { jobId: 'j1', verbose: false } : { verbose: false, jobId: 'j1' };",
            "  await tools.status(args);",
            "}",
            "return 'done';"
          ].join("\n"),
          tools: [statusSpec]
        })
      )

      expect(polled.ok).toBe(false)
      expect(executions).toBe(2)
      if (!polled.ok) {
        expect(polled.errorKind).toBe("PollingLoopDetected")
        expect(polled.text).toContain("BusyPollError / PollingLoopDetected")
      }
    })

    it("emits a Promise.all hint on >= 5 sequential independent read-only calls without failing the script", async () => {
      const readSpec = makeMockTool(
        "read",
        (args) => `contents:${(args as { readonly p: string }).p}`,
        { readOnly: true }
      )

      const seqOutcome = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "const out: string[] = [];",
            "for (const p of ['a', 'b', 'c', 'd', 'e']) {",
            "  out.push(await tools.read({ p }) as string);",
            "}",
            "return out.length;"
          ].join("\n"),
          tools: [readSpec]
        })
      )
      expect(seqOutcome.ok).toBe(true)
      expect(seqOutcome.warnings.length).toBe(1)
      expect(seqOutcome.warnings[0]).toContain("Promise.all")
      expect(seqOutcome.text).toContain("Promise.all")

      const parallelOutcome = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "const out = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((p) => tools.read({ p })));",
            "return out.length;"
          ].join("\n"),
          tools: [readSpec]
        })
      )
      expect(parallelOutcome.ok).toBe(true)
      expect(parallelOutcome.warnings).toEqual([])
    })

    it("pauses JS CPU budget during host I/O waits while catching post-await CPU spin loops", async () => {
      const slowIoTool = makeMockTool(
        "read",
        () =>
          Effect.promise(
            () => new Promise<Schema.Json>((resolve) => setTimeout(() => resolve("io-done"), 90))
          ),
        { readOnly: true }
      )

      // Host I/O takes ~180ms across 2 sequential awaits, which exceeds cpuTimeoutMs=45ms,
      // yet JS CPU work is <5ms and total wall-clock < 2000ms -> succeeds!
      const ioPausedOk = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "const a = await tools.read({ id: 1 });",
            "const b = await tools.read({ id: 2 });",
            "return `${a}:${b}`;"
          ].join("\n"),
          cpuTimeoutMs: 45,
          timeoutMs: 2_000,
          tools: [slowIoTool]
        })
      )
      expect(ioPausedOk.ok).toBe(true)
      if (ioPausedOk.ok) {
        expect(ioPausedOk.value).toBe("io-done:io-done")
      }

      // Post-await infinite synchronous spin loop still trips cpuTimeoutMs cleanly!
      const postAwaitSpin = await Effect.runPromise(
        executeBatchProgram({
          code: [
            "await tools.read({ id: 1 });",
            "while (true) {}"
          ].join("\n"),
          cpuTimeoutMs: 35,
          timeoutMs: 2_000,
          tools: [
            makeMockTool("read", () => "fast", { readOnly: true })
          ]
        })
      )
      expect(postAwaitSpin.ok).toBe(false)
      if (!postAwaitSpin.ok) {
        expect(postAwaitSpin.errorKind).toBe("TimeoutExceeded")
      }

      // Also verify dryRunPreflightBatchProgram alias identity
      expect(preflightBatchScript).toBe(dryRunPreflightBatchProgram)
    })
  })
})
