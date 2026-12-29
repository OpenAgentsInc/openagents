import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { ZERATUL_LOCAL_SYSTEM_DIRECTIVE, estimateTextTokensFast } from "../contextCompiler.ts"
import {
  ZeratulPromptGate,
  classifyBashMutationForPromptGate,
  extractPromptAcceptanceContract,
  isContainerOrLocalServiceHost,
  isStrictlyReadOnlyForPromptGate
} from "../promptGate.ts"

const ZERATUL_DIR = path.resolve(__dirname, "..")
const PROMPT_GATE_PATH = path.resolve(ZERATUL_DIR, "promptGate.ts")

function countRegexLiteralsInSource(source: string): number {
  let count = 0
  for (const rawLine of source.split("\n")) {
    const s = rawLine.trim()
    if (s.startsWith("//") || s.startsWith("*") || s.startsWith("/*")) continue
    const noStrings = s
      .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '""')
      .replace(/\/\/.*$/, "")
    const hits = noStrings.match(/(?<![A-Za-z0-9_$\)])\/(?![/*])(?:\\.|[^/\\\n])+\/[gimsuyd]*|\bnew\s+RegExp\b/g)
    if (hits) count += hits.length
  }
  return count
}

describe("Zeratul Typed Runtime Verification Invariant Gate (#15161)", () => {
  it("contains zero regex literals, zero new RegExp calls, and zero negative NEVER/do NOT prompt rules in promptGate.ts", () => {
    const source = fs.readFileSync(PROMPT_GATE_PATH, "utf8")
    const codeLines = source
      .split("\n")
      .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/*"))
      .join("\n")

    expect(countRegexLiteralsInSource(source)).toBe(0)
    expect(codeLines).not.toMatch(/\bnew\s+RegExp\b/)
    expect(codeLines).not.toMatch(/\bNEVER\b/)
    expect(codeLines).not.toMatch(/\bdo\s+NOT\b/)
  })

  it("enforces <= 22 total regexes across the entire packages/agent/src/psionic-engine/zeratul/ directory (#15161 Box 2)", () => {
    const tsFiles = fs
      .readdirSync(ZERATUL_DIR)
      .filter((f) => f.endsWith(".ts"))
      .sort()
    let totalRegexes = 0
    for (const file of tsFiles) {
      const src = fs.readFileSync(path.join(ZERATUL_DIR, file), "utf8")
      totalRegexes += countRegexLiteralsInSource(src)
    }
    expect(totalRegexes).toBeLessThanOrEqual(22)
  })

  it("keeps ZERATUL_LOCAL_SYSTEM_DIRECTIVE <= 120 tokens and 100% positive", () => {
    expect(estimateTextTokensFast(ZERATUL_LOCAL_SYSTEM_DIRECTIVE)).toBeLessThanOrEqual(120)
    expect(ZERATUL_LOCAL_SYSTEM_DIRECTIVE).not.toMatch(/\b(?:NEVER|do\s+NOT|DO\s+NOT|STOP)\b/)
  })

  it("returns empty clean-room contract regardless of domain phrasing", () => {
    const contract = extractPromptAcceptanceContract(
      "Deploy git@server:/srv/repo on port 2222 with 10x speedup and 95% match."
    )
    expect(contract.hasActiveContract).toBe(false)
    expect(contract.remoteInterfaces).toEqual([])
    expect(contract.requiredPorts).toEqual([])
    expect(contract.requiredPaths).toEqual([])
    expect(contract.quantitativeThresholds).toEqual([])
  })

  it("rejects masked verification commands after mutations and clears on real unmasked exit 0", () => {
    const gate = new ZeratulPromptGate("Fix bug in src/app.ts and run vitest")
    expect(gate.isSatisfied()).toBe(true)
    expect(gate.evaluateStopGate().allowStop).toBe(true)

    gate.observeFileMutation({ path: "src/app.ts" })
    expect(gate.getMutationEpoch()).toBe(1)

    gate.observeBashExecution({
      command: "pnpm exec vitest run src/app.test.ts || true",
      exitCode: 0,
      ok: true,
      output: "1 failed"
    })
    expect(gate.isSatisfied()).toBe(false)
    const blocked = gate.evaluateStopGate()
    expect(blocked.allowStop).toBe(false)
    expect(blocked.label).toBe("REJECT_PROMPT_GATE")
    expect(blocked.unmetCheckIds).toContain("runtime_masked_verification")

    gate.observeBashExecution({
      command: "pnpm exec vitest run src/app.test.ts",
      exitCode: 0,
      ok: true,
      output: "1 passed"
    })
    expect(gate.isSatisfied()).toBe(true)
    expect(gate.evaluateStopGate().allowStop).toBe(true)
  })

  it("classifies local/container hostnames and read-only vs mutating bash commands deterministically", () => {
    expect(isContainerOrLocalServiceHost("localhost")).toBe(true)
    expect(isContainerOrLocalServiceHost("127.0.0.1")).toBe(true)
    expect(isContainerOrLocalServiceHost("server")).toBe(true)
    expect(isContainerOrLocalServiceHost("db.internal")).toBe(true)
    expect(isContainerOrLocalServiceHost("api.example.com")).toBe(false)

    expect(isStrictlyReadOnlyForPromptGate("git status")).toBe(true)
    expect(isStrictlyReadOnlyForPromptGate("echo hi > out.txt")).toBe(false)

    const empty = extractPromptAcceptanceContract("")
    expect(classifyBashMutationForPromptGate("git status", empty)).toBe("none")
    expect(classifyBashMutationForPromptGate("rm -rf /tmp/foo", empty)).toBe("none")
    expect(classifyBashMutationForPromptGate("rm -rf src/foo.ts", empty)).toBe("substantive")
  })
})
