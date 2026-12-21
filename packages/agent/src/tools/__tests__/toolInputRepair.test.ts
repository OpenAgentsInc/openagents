import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { FileStateCache } from "../fileStateCache.ts"
import {
  formatToolRepairNote,
  repairRawToolArgs,
  repairToolInput,
  repairToolInputEffect,
  resolveToolNameAlias,
  withToolInputRepair,
  type JsonSchemaLike
} from "../toolInputRepair.ts"
import {
  createWorkspaceTools,
  validateToolParameters,
  type WorkspaceToolParameters
} from "../workspaceTools.ts"

describe("ToolInputRepair — pre-validation JSON-Schema repair & aliases", () => {
  it("repairs stringified numbers, booleans, nested JSON objects/arrays, nullable fields, and tuples", () => {
    const schema: JsonSchemaLike = {
      type: "object",
      additionalProperties: false,
      required: ["query", "limit"],
      properties: {
        query: { type: "string" },
        limit: { type: "integer" },
        ratio: { type: "number" },
        caseSensitive: { type: "boolean" },
        nullableCount: { type: ["integer", "null"] },
        unionFlag: { anyOf: [{ type: "boolean" }, { type: "null" }] },
        tags: { type: "array", items: { type: "string" } },
        pair: {
          type: "array",
          prefixItems: [{ type: "integer" }, { type: "boolean" }],
          items: { type: "string" }
        },
        nested: { $ref: "#/$defs/NestedFilter" },
        counts: {
          type: "object",
          additionalProperties: { type: "integer" }
        }
      },
      $defs: {
        NestedFilter: {
          type: "object",
          additionalProperties: false,
          required: ["depth"],
          properties: {
            depth: { type: "integer" },
            includeHidden: { type: "boolean" }
          }
        }
      }
    }

    const raw = JSON.stringify({
      query: "needle",
      limit: "25",
      ratio: "-0.75",
      caseSensitive: "false",
      nullableCount: "12",
      unionFlag: "true",
      tags: '["alpha","beta"]',
      pair: ["42", "true", "rest-item"],
      nested: '{"depth":"3","includeHidden":"true","bogus":1}',
      counts: { a: "1", b: "2" },
      hallucinatedTopKey: "drop-me"
    })

    const repaired = repairToolInput(raw, schema)
    expect(repaired.value).toEqual({
      query: "needle",
      limit: 25,
      ratio: -0.75,
      caseSensitive: false,
      nullableCount: 12,
      unionFlag: true,
      tags: ["alpha", "beta"],
      pair: [42, true, "rest-item"],
      nested: { depth: 3, includeHidden: true },
      counts: { a: 1, b: 2 }
    })
    expect(repaired.repairs.length).toBeGreaterThan(0)
    expect(repaired.repairNote).toMatch(/^<tool-repair>\n[\s\S]+\n<\/tool-repair>$/)

    // Leaves non-coercible values untouched so strict schema validation catches real errors
    const uncoercible = repairToolInput(
      {
        query: 123,
        limit: "3.14",
        ratio: "   ",
        caseSensitive: "maybe"
      },
      schema
    )
    expect(uncoercible.value).toEqual({
      query: 123,
      limit: "3.14",
      ratio: "   ",
      caseSensitive: "maybe"
    })
    expect(uncoercible.repairs).toEqual([])
  })

  it("drops null and empty-object placeholders on optional fields, wraps scalars into arrays, and preserves closed-object safety", () => {
    const schema: WorkspaceToolParameters = {
      type: "object",
      additionalProperties: false,
      required: ["pattern"],
      properties: {
        pattern: { type: "string" },
        limit: { type: "integer" },
        include: { type: "array", items: { type: "string" } },
        counts: { type: "array", items: { type: "integer" } },
        subOptions: {
          type: "object",
          properties: { verbose: { type: "boolean" } }
        },
        strictFilter: {
          type: "object",
          required: ["kind"],
          properties: { kind: { type: "string" } }
        }
      }
    }

    const res = repairToolInput(
      {
        pattern: "TODO",
        limit: null,
        include: "*.ts",
        counts: "8",
        subOptions: {},
        strictFilter: {},
        extraHallucinated: true
      },
      schema as unknown as JsonSchemaLike
    )

    expect(res.value).toEqual({
      pattern: "TODO",
      include: ["*.ts"],
      counts: [8],
      subOptions: {}
    })
    expect(validateToolParameters(schema, res.value)).toEqual({ ok: true })

    // When a required key is missing on a closed object, extra keys are NOT stripped prematurely
    const missingRequired = repairToolInput(
      { extraHallucinated: true },
      schema as unknown as JsonSchemaLike
    )
    expect(missingRequired.value).toEqual({ extraHallucinated: true })
  })

  it("aliases cwd -> workdir, file_path -> path/filePath, and snake_case edit params without clobbering declared schema keys", async () => {
    const bashSchema: JsonSchemaLike = {
      type: "object",
      additionalProperties: false,
      required: ["command"],
      properties: {
        command: { type: "string" },
        workdir: { type: "string" },
        timeoutMs: { type: "number" }
      }
    }
    const bashRepaired = repairToolInput(
      { command: "pwd", cwd: "/tmp/sub", timeout: "5000", extra: "drop" },
      bashSchema,
      { toolName: "bash" }
    )
    expect(bashRepaired.value).toEqual({
      command: "pwd",
      workdir: "/tmp/sub",
      timeoutMs: 5000
    })

    // Never overwrites explicit `workdir` if both `cwd` and `workdir` were supplied
    const bothSupplied = repairToolInput(
      { command: "pwd", cwd: "/wrong", workdir: "/right" },
      bashSchema,
      { toolName: "bash" }
    )
    expect((bothSupplied.value as Record<string, unknown>)["workdir"]).toBe("/right")

    // `file_path` -> `path` when schema declares `path`
    const pathSchema: JsonSchemaLike = {
      type: "object",
      additionalProperties: false,
      required: ["path"],
      properties: { path: { type: "string" } }
    }
    expect(repairToolInput({ file_path: "src/index.ts" }, pathSchema).value).toEqual({
      path: "src/index.ts"
    })

    // Effect wrapper & tool-name alias helper
    const eff = await Effect.runPromise(
      repairToolInputEffect({ file_path: "a.ts" }, pathSchema)
    )
    expect(eff.value).toEqual({ path: "a.ts" })

    const aliasHit = resolveToolNameAlias("Bash", new Set(["bash", "read"]))
    expect(aliasHit.aliased).toBe(true)
    expect(aliasHit.toolName).toBe("bash")
    expect(aliasHit.repairNote).toContain('no "Bash" tool')

    const exactHit = resolveToolNameAlias("Bash", new Set(["Bash", "bash"]))
    expect(exactHit.aliased).toBe(false)
    expect(exactHit.toolName).toBe("Bash")
    expect(formatToolRepairNote([])).toBeUndefined()
  })

  it("wires automatic input repair across createWorkspaceTools() for read, edit, grep, and bash", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tool-repair-e2e-"))
    try {
      const targetFile = path.join(tmpDir, "demo.ts")
      fs.writeFileSync(targetFile, "export const alpha = 1\nexport const beta = 2\n", "utf8")

      const cache = new FileStateCache()
      const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
      const read = tools.get("read")!
      const edit = tools.get("edit")!
      const bash = tools.get("bash")!

      // Idempotent wrapping check
      expect(withToolInputRepair(read)).toBe(read)

      const ctx = { cwd: tmpDir, sessionId: "s-repair", agentId: "a-repair", fileStateCache: cache }

      // `read` called with `file_path`, stringified `offset`/`limit`, and `null` optional
      const rawReadArgs = JSON.stringify({
        file_path: "demo.ts",
        offset: "1",
        limit: "10"
      })
      expect(read.validateInput?.(JSON.parse(rawReadArgs), ctx)).toEqual({ ok: true })
      expect(read.summarizeArgs(rawReadArgs)).toBe("demo.ts:1-10")
      const readOut = await Effect.runPromise(read.executeRaw(rawReadArgs, ctx))
      expect(readOut.ok).toBe(true)
      expect(readOut.content).toContain("export const alpha = 1")

      // `edit` called with snake_case `file_path`, `old_string`, `new_string`, and stringified `replace_all`
      const rawEditArgs = JSON.stringify({
        file_path: "demo.ts",
        old_string: "export const alpha = 1",
        new_string: "export const alpha = 99",
        replace_all: "false"
      })
      expect(edit.validateInput?.(JSON.parse(rawEditArgs), ctx)).toEqual({ ok: true })
      const editOut = await Effect.runPromise(edit.executeRaw(rawEditArgs, ctx))
      expect(editOut.ok).toBe(true)
      expect(fs.readFileSync(targetFile, "utf8")).toContain("export const alpha = 99")

      // `bash.isReadOnly` / `isConcurrencySafe` recognizes read-only command even with stringified `timeoutMs` & `cwd`
      expect(
        bash.isReadOnly({ command: "git status", cwd: tmpDir, timeoutMs: "5000" })
      ).toBe(true)
      expect(
        bash.isConcurrencySafe({ command: "git status", cwd: tmpDir, timeoutMs: "5000" })
      ).toBe(true)

      const rawRepair = repairRawToolArgs(
        JSON.stringify({ command: "pwd", cwd: tmpDir, timeoutMs: "2000" }),
        bash.parameters as unknown as JsonSchemaLike,
        { toolName: "bash" }
      )
      expect(rawRepair.ok).toBe(true)
      expect(rawRepair.parsed).toEqual({ command: "pwd", workdir: tmpDir, timeoutMs: 2000 })
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  const repairTargetSchema: WorkspaceToolParameters = {
    type: "object",
    additionalProperties: false,
    required: ["workdir", "limit", "enabled", "tags"],
    properties: {
      workdir: { type: "string" },
      limit: { type: "integer" },
      enabled: { type: "boolean" },
      tags: { type: "array", items: { type: "string" } },
      offset: { type: "integer" },
      nested: {
        type: "object",
        additionalProperties: false,
        required: ["retries"],
        properties: {
          retries: { type: "integer" },
          strict: { type: "boolean" }
        }
      }
    }
  }

  const canonicalGen = gen.record({
    workdir: gen.constantFrom("src", "packages/agent", "apps/psionic-code"),
    limit: gen.int({ min: 0, max: 50 }),
    enabled: gen.bool(),
    tags: gen.array(gen.constantFrom("ts", "coax", "test"), { minLength: 1, maxLength: 3 }),
    offset: gen.option(gen.int({ min: 0, max: 20 })),
    nested: gen.option(
      gen.record({
        retries: gen.int({ min: 0, max: 5 }),
        strict: gen.option(gen.bool())
      })
    )
  })

  const damageMaskGen = gen.record({
    aliasCwd: gen.bool(),
    stringifyLimit: gen.bool(),
    stringifyEnabled: gen.bool(),
    tagsMode: gen.constantFrom("exact" as const, "json_string" as const, "scalar_if_single" as const),
    nullOrEmptyOffset: gen.constantFrom("none" as const, "null" as const, "empty_obj" as const),
    stringifyNested: gen.bool(),
    stringifyNestedScalars: gen.bool(),
    addHallucinatedKey: gen.bool(),
    stringifyRoot: gen.bool()
  })

  propTest(
    "repairToolInput round-trips damaged LLM payloads to valid schema-conforming values idempotently",
    property(canonicalGen, damageMaskGen, (canonical, mask, cx) => {
      const expected: Record<string, unknown> = {
        workdir: canonical.workdir,
        limit: canonical.limit,
        enabled: canonical.enabled,
        tags: canonical.tags,
        ...(canonical.offset != null ? { offset: canonical.offset } : {}),
        ...(canonical.nested != null
          ? {
              nested: {
                retries: canonical.nested.retries,
                ...(canonical.nested.strict != null
                  ? { strict: canonical.nested.strict }
                  : {})
              }
            }
          : {})
      }

      const damagedObj: Record<string, unknown> = {}
      if (mask.aliasCwd) {
        damagedObj["cwd"] = canonical.workdir
        cx.collect("cwd-alias")
      } else {
        damagedObj["workdir"] = canonical.workdir
      }

      damagedObj["limit"] = mask.stringifyLimit ? String(canonical.limit) : canonical.limit
      damagedObj["enabled"] = mask.stringifyEnabled ? String(canonical.enabled) : canonical.enabled

      if (mask.tagsMode === "scalar_if_single" && canonical.tags.length === 1) {
        damagedObj["tags"] = canonical.tags[0]
        cx.collect("scalar-to-array")
      } else if (mask.tagsMode === "json_string") {
        damagedObj["tags"] = JSON.stringify(canonical.tags)
        cx.collect("json-array")
      } else {
        damagedObj["tags"] = [...canonical.tags]
      }

      if (canonical.offset != null) {
        damagedObj["offset"] = mask.stringifyLimit ? String(canonical.offset) : canonical.offset
      } else if (mask.nullOrEmptyOffset === "null") {
        damagedObj["offset"] = null
        cx.collect("null-optional")
      } else if (mask.nullOrEmptyOffset === "empty_obj") {
        damagedObj["offset"] = {}
        cx.collect("empty-optional")
      }

      if (canonical.nested != null) {
        const nestedDamaged: Record<string, unknown> = {
          retries: mask.stringifyNestedScalars
            ? String(canonical.nested.retries)
            : canonical.nested.retries,
          ...(canonical.nested.strict != null
            ? {
                strict: mask.stringifyNestedScalars
                  ? String(canonical.nested.strict)
                  : canonical.nested.strict
              }
            : { strict: null }),
          ...(mask.addHallucinatedKey ? { unknownNested: "drop" } : {})
        }
        damagedObj["nested"] = mask.stringifyNested
          ? JSON.stringify(nestedDamaged)
          : nestedDamaged
      }

      if (mask.addHallucinatedKey) {
        damagedObj["hallucinatedExtra"] = 999
        cx.collect("closed-extra-key")
      }

      const snapshotBefore = JSON.stringify(damagedObj)
      const wireInput: unknown = mask.stringifyRoot ? JSON.stringify(damagedObj) : damagedObj

      const firstPass = repairToolInput(
        wireInput,
        repairTargetSchema as unknown as JsonSchemaLike,
        { toolName: "bash" }
      )

      // 1. Original damaged input was never mutated in place
      expect(JSON.stringify(damagedObj)).toBe(snapshotBefore)

      // 2. Exact round-trip recovery of canonical value
      expect(firstPass.value).toEqual(expected)

      // 3. Repaired output strictly passes schema validation
      expect(validateToolParameters(repairTargetSchema, firstPass.value)).toEqual({ ok: true })

      // 4. Idempotence: second pass performs zero additional repairs
      const secondPass = repairToolInput(
        firstPass.value,
        repairTargetSchema as unknown as JsonSchemaLike,
        { toolName: "bash" }
      )
      expect(secondPass.value).toEqual(expected)
      expect(secondPass.repairs).toEqual([])
    }).example([
      {
        workdir: "src",
        limit: 0,
        enabled: false,
        tags: ["ts"],
        offset: 0,
        nested: { retries: 0, strict: false }
      },
      {
        aliasCwd: false,
        stringifyLimit: false,
        stringifyEnabled: false,
        tagsMode: "scalar_if_single",
        nullOrEmptyOffset: "none",
        stringifyNested: false,
        stringifyNestedScalars: false,
        addHallucinatedKey: false,
        stringifyRoot: false
      }
    ])
  )

  it("validateToolParameters handles schemas omitting required, properties, or parameters (#14987)", () => {
    const daveDiscoverSchema = {
      type: "object",
      properties: {
        daveNpub: { type: "string" },
        relayUrls: { type: "array", items: { type: "string" } }
      },
      additionalProperties: false
    } as unknown as WorkspaceToolParameters

    expect(validateToolParameters(daveDiscoverSchema, {})).toEqual({ ok: true })
    expect(
      validateToolParameters(daveDiscoverSchema, {
        daveNpub: "npub1example",
        relayUrls: ["wss://relay.example.com"]
      })
    ).toEqual({ ok: true })
    expect(validateToolParameters(daveDiscoverSchema, { unexpectedKey: 123 })).toEqual({
      ok: false,
      error: "Unexpected parameter 'unexpectedKey'."
    })
    expect(validateToolParameters(daveDiscoverSchema, { relayUrls: [123] })).toEqual({
      ok: false,
      error: "Invalid parameter 'relayUrls[0]': expected string."
    })

    const noPropertiesOpen = {
      type: "object"
    } as unknown as WorkspaceToolParameters
    expect(validateToolParameters(noPropertiesOpen, {})).toEqual({ ok: true })
    expect(validateToolParameters(noPropertiesOpen, { anyKey: "ok" })).toEqual({ ok: true })

    const noPropertiesClosed = {
      type: "object",
      additionalProperties: false
    } as unknown as WorkspaceToolParameters
    expect(validateToolParameters(noPropertiesClosed, {})).toEqual({ ok: true })
    expect(validateToolParameters(noPropertiesClosed, { extra: 1 })).toEqual({
      ok: false,
      error: "Unexpected parameter 'extra'."
    })

    expect(validateToolParameters(undefined, {})).toEqual({ ok: true })
    expect(validateToolParameters(undefined, "not-an-object")).toEqual({
      ok: false,
      error: "Expected a JSON object for tool arguments."
    })
  })
})
