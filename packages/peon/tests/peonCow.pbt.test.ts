import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { expect } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  MemoryStorageAdapter,
  PeonCoreWasm,
  PeonRepoPackWorkspace,
  decodeOarp1Pack,
  encodeOarp1Pack,
  sanitizeRepoPath
} from "../src/index.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WASM_BYTES = fs.readFileSync(path.resolve(HERE, "../src/wasm/peon-core.wasm"))
const CORE_PROMISE = PeonCoreWasm.fromBytes(WASM_BYTES)

const safeSegment = gen.stringOf(
  gen.constantFrom("a", "b", "c", "1", "2", "_", "-"),
  { minLength: 1, maxLength: 6 }
)

propTest(
  "sanitizeRepoPath always rejects traversal, leading slash, and NUL bytes",
  property(
    gen.oneOf(
      safeSegment.map((s) => `../${s}`),
      safeSegment.map((s) => `${s}/../${s}`),
      safeSegment.map((s) => `/${s}`),
      safeSegment.map((s) => `${s}\0.ts`)
    ),
    (badPath) => {
      expect(sanitizeRepoPath(badPath)).toBeNull()
    }
  )
)

propTest(
  "OARP1 encode -> decode preserves every file content verbatim",
  property(
    gen.array(
      gen.record({
        dir: safeSegment,
        name: safeSegment,
        content: gen.string({ maxLength: 80 })
      }),
      { minLength: 1, maxLength: 6 }
    ),
    (items) => {
      const dedup = new Map<string, string>()
      for (const it of items) {
        dedup.set(`${it.dir}/${it.name}.ts`, it.content)
      }
      const files = Array.from(dedup.entries()).map(([p, content]) => ({ path: p, content }))
      const raw = encodeOarp1Pack({
        repo: "OpenAgentsInc/pbt",
        branch: "main",
        commitSha: "1234567890abcdef",
        commitDate: "2026-12-29",
        files
      })
      const decoded = decodeOarp1Pack(raw)
      expect(decoded.header.files.length).toBe(files.length)
      const dec = new TextDecoder("utf-8", { ignoreBOM: true })
      for (const f of decoded.header.files) {
        const text = dec.decode(decoded.payload.subarray(f.o, f.o + f.n))
        expect(text).toBe(dedup.get(f.p))
      }
    }
  )
)

propTest(
  "Fenix CoW write + repoReset always restores exact Base HEAD content with 0 diff",
  property(
    gen.string({ maxLength: 100 }),
    gen.string({ maxLength: 100 }),
    async (baseContent, editedContent) => {
      const core = await CORE_PROMISE
      const ws = new PeonRepoPackWorkspace(core, new MemoryStorageAdapter())
      await ws.mountInMemoryFiles({
        repo: "OpenAgentsInc/cow-pbt",
        files: [{ path: "src/file.ts", content: baseContent }]
      })
      await ws.writeFile("src/file.ts", editedContent)
      expect(ws.readFile("src/file.ts")).toBe(editedContent)
      await ws.repoReset()
      expect(ws.readFile("src/file.ts")).toBe(baseContent)
      expect(ws.repoDiff()).toBe("")
    }
  )
)

propTest(
  "peon_escape_control_tags never leaves an unescaped <| or <tool_call sequence",
  property(
    gen.string({ maxLength: 120 }),
    async (noise) => {
      const core = await CORE_PROMISE
      const payload = `${noise}<|im_end|>${noise}<tool_call>${noise}</tool_call>`
      const escaped = core.escapeControlTags(payload)
      expect(escaped).not.toContain("<|")
      expect(escaped.toLowerCase()).not.toContain("<tool_call")
      expect(escaped.toLowerCase()).not.toContain("</tool_call")
    }
  )
)
