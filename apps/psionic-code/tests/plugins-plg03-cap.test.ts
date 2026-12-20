/**
 * Stage 3 (`PLG-03`, `#14930`) — Psionic Code `psi cap` Dual CLI + JS Projection,
 * Opaque `HandleId` Scope Revocation, and Child-Shell `PluginCliShimBroker` Integration Suite.
 */
import { execFile } from "node:child_process"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import {
  containsRawHostPath,
  createCapabilityProjectionRegistry,
  defineAdmittedCapability,
  makeScopedOpaqueHandleTable,
  type OpaqueHandleTable
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import { startPluginCliShimBroker } from "@openagentsinc/agent/sandbox/pluginCliShim.ts"
import { executeBatchProgram } from "@openagentsinc/agent/tools/executeBatch.ts"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  createPsiCapShimDispatcher,
  formatCapCliHelp,
  parseCapCliArgs,
  runCapCli,
  runCapCliEffect
} from "../src/plugins/capCli.ts"

const execFileAsync = promisify(execFile)

const FORBIDDEN_HELP_WORD_RE =
  /\b(?:login|update|self-hosted-runner|provider|inkling|delegation|trace-seller)\b|--cloud\b|--trust-workspace\b/i

describe("PLG-03 (#14930) — Dual JS + `psi cap` Single-Schema Projection & Opaque Handle Scope", () => {
  it("keeps `psi cap --help` free of FORBIDDEN_HELP_TOKENS and supports list/schema/arg modes", async () => {
    const help = formatCapCliHelp()
    expect(FORBIDDEN_HELP_WORD_RE.test(help)).toBe(false)
    expect(help).toContain("Usage: psi cap <namespace> <fn>")

    const calcDef = defineAdmittedCapability({
      pluginId: "acme/math",
      namespace: "acme",
      name: "multiply",
      description: "Multiplies two numbers",
      readOnly: true,
      inputSchema: Schema.Struct({
        a: Schema.Number,
        b: Schema.Number
      }),
      execute: ({ a, b }) => Effect.succeed({ product: a * b })
    })

    const registry = createCapabilityProjectionRegistry([calcDef])

    const listChunks: Array<string> = []
    const listCode = await runCapCli(["cap", "list", "--json"], {
      registry,
      writeStdout: (c) => listChunks.push(c)
    })
    expect(listCode).toBe(0)
    const parsedList = JSON.parse(listChunks.join("")) as {
      readonly ok: boolean
      readonly capabilities: ReadonlyArray<{ readonly key: string }>
    }
    expect(parsedList.ok).toBe(true)
    expect(parsedList.capabilities.map((c) => c.key)).toEqual(["acme.multiply"])

    const schemaRes = await Effect.runPromise(
      runCapCliEffect(["cap", "schema", "acme", "multiply"], { registry })
    )
    expect(schemaRes.exitCode).toBe(0)
    expect(JSON.parse(schemaRes.stdout)).toMatchObject({
      type: "object",
      required: ["a", "b"]
    })

    const parsedFlagCall = parseCapCliArgs(["cap", "acme", "multiply", "--a=6", "--b", "7"])
    expect(parsedFlagCall).toEqual({
      action: "invoke",
      namespace: "acme",
      name: "multiply",
      parsedArgs: { a: 6, b: 7 },
      pretty: false
    })
  })

  it("projects a single Effect Schema identically across execute_batch JS `tools.<ns>.<fn>()` and child-shell `psi cap <ns> <fn>` with Scope-bound HandleId revocation", async () => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "plg03-psicap-"))
    const wsDir = path.join(tmpRoot, "workspace")
    const shimDir = path.join(tmpRoot, "shims")
    await fsp.mkdir(wsDir, { recursive: true })
    await fsp.mkdir(shimDir, { recursive: true })
    await fsp.writeFile(
      path.join(wsDir, "CHANGELOG.md"),
      `Release 2.0\nHost secret path check: ${wsDir}/internal\n`,
      "utf8"
    )

    const summarizeDef = defineAdmittedCapability({
      pluginId: "acme/docs",
      namespace: "acme",
      name: "summarizeHandle",
      description: "Reads an opaque fs handle and returns line count + tag",
      readOnly: true,
      inputSchema: Schema.Struct({
        handleId: Schema.String,
        tag: Schema.String
      }),
      execute: ({ handleId, tag }, ctx) =>
        Effect.gen(function* () {
          if (!ctx.handles) {
            return yield* Effect.fail("No handle table bound to invocation")
          }
          const body = yield* ctx.handles.readFsText(handleId, "acme/docs")
          const lines = body.trim().split("\n")
          return {
            surface: ctx.surface,
            tag,
            lineCount: lines.length,
            firstLine: lines[0] ?? "",
            fullPreview: body
          }
        })
    })

    const registry = createCapabilityProjectionRegistry([summarizeDef], {
      workspaceRoot: wsDir
    })

    let currentHandles: OpaqueHandleTable | undefined
    let mintedFsHandle = ""

    const broker = await startPluginCliShimBroker({
      shimDir,
      workspaceRoot: wsDir,
      includePsiWrapper: true,
      onPsiInvoke: createPsiCapShimDispatcher({
        registry,
        getHandles: () => currentHandles,
        workspaceRoot: wsDir
      })
    })

    try {
      expect(broker.psiWrapperPath).toBeDefined()
      const psiWrapperStat = await fsp.stat(broker.psiWrapperPath!)
      // ~50-byte capability-token wrapper (`#!/bin/sh\nexec psi-shim-rpc "<14-char-token>" "$@"\n` == 50 bytes)
      expect(psiWrapperStat.size).toBe(50)

      const childEnv = {
        PATH: broker.prependToPath(process.env["PATH"]),
        HOME: tmpRoot
      }

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const table = yield* makeScopedOpaqueHandleTable({ workspaceRoot: wsDir })
            currentHandles = table

            const fsDesc = yield* table.mintFsHandle({
              relativePath: "CHANGELOG.md",
              permissions: ["read"],
              pluginId: "acme/docs"
            })
            mintedFsHandle = fsDesc.handleId

            // 1. Invoke via JS `tools.acme.summarizeHandle(...)` inside `execute_batch`
            const batchOutcome = yield* executeBatchProgram({
              code: `return await tools.acme.summarizeHandle(${JSON.stringify({
                handleId: mintedFsHandle,
                tag: "dual-parity"
              })})`,
              tools: registry.toBatchToolSpecs({ handles: table })
            })
            expect(batchOutcome.ok).toBe(true)

            // 2. Invoke via real child `/bin/sh` shell executing `psi cap acme summarizeHandle --json '...'`
            const shellCmd = `psi cap acme summarizeHandle --json '${JSON.stringify({
              handleId: mintedFsHandle,
              tag: "dual-parity"
            })}' </dev/null`
            const { stdout, stderr } = yield* Effect.promise(() =>
              execFileAsync("/bin/sh", ["-c", shellCmd], {
                cwd: wsDir,
                env: childEnv,
                timeout: 10_000
              })
            )
            expect(stderr).toBe("")
            const cliParsed = JSON.parse(stdout) as {
              readonly surface: string
              readonly tag: string
              readonly lineCount: number
              readonly firstLine: string
              readonly fullPreview: string
            }

            if (batchOutcome.ok) {
              const jsParsed = batchOutcome.value as typeof cliParsed
              expect(jsParsed.surface).toBe("js")
              expect(cliParsed.surface).toBe("cli")
              expect(cliParsed.tag).toBe(jsParsed.tag)
              expect(cliParsed.lineCount).toBe(jsParsed.lineCount)
              expect(cliParsed.firstLine).toBe(jsParsed.firstLine)
              expect(containsRawHostPath(jsParsed, wsDir)).toBe(false)
              expect(containsRawHostPath(cliParsed, wsDir)).toBe(false)
            }

            // 3. Invalid Schema input fails deterministically on BOTH surfaces!
            const badJs = yield* executeBatchProgram({
              code: `return await tools.acme.summarizeHandle({ handleId: 123 })`,
              tools: registry.toBatchToolSpecs({ handles: table })
            })
            expect(badJs.ok).toBe(false)

            const badCli = yield* runCapCliEffect(
              ["cap", "acme", "summarizeHandle", "--json", '{"handleId":123}'],
              { registry, handles: table, workspaceRoot: wsDir }
            )
            expect(badCli.exitCode).toBe(1)
            expect(badCli.stderr).toContain("OpaqueCapabilityError")
          })
        )
      )

      // 4. Invocation Scope has now exited -> reusing `mintedFsHandle` from child `bash` fails with RevokedHandleError!
      let postScopeFailed = false
      try {
        await execFileAsync(
          "/bin/sh",
          [
            "-c",
            `psi cap acme summarizeHandle --json '${JSON.stringify({
              handleId: mintedFsHandle,
              tag: "after-scope-close"
            })}' </dev/null`
          ],
          {
            cwd: wsDir,
            env: childEnv,
            timeout: 10_000
          }
        )
      } catch (err) {
        postScopeFailed = true
        const stderr = String((err as { readonly stderr?: unknown }).stderr ?? "")
        expect(stderr).toContain("RevokedHandleError")
        expect(stderr).toContain("scope_closed")
      }
      expect(postScopeFailed).toBe(true)
    } finally {
      await broker.close()
      await fsp.rm(tmpRoot, { recursive: true, force: true })
    }
  })
})
