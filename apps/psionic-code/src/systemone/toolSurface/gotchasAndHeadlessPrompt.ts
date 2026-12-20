/**
 * Subdirectory `gotchas.md` Discovery, Nemotron `gotcha_*` Selection & Headless Prompt Builder.
 */
import fs from "node:fs"
import path from "node:path"
import {
  isNoulAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint,
  type SystemOneQuestion
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  type DecisionGateSettings
} from "../../chat/decisionGate.ts"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type RuntimeIdentityContext
} from "../../chat/provider.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../../version.ts"

const GOTCHA_FILENAMES = ["gotchas.md", path.join(".openagents", "gotchas.md")] as const
const MAX_GOTCHA_CHARS = 3_000

export interface DiscoveredGotchaFile {
  readonly filePath: string
  readonly relativePath: string
  readonly directory: string
  readonly content: string
}

export interface GotchaSelectionResult {
  readonly selected: ReadonlyArray<DiscoveredGotchaFile>
  readonly formattedBlock: string
  readonly fallback: boolean
}

function findWorkspaceRepoRoot(startDir: string): string {
  let current = path.resolve(startDir)
  for (let depth = 0; depth < 12; depth += 1) {
    if (fs.existsSync(path.join(current, ".git"))) return current
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return path.resolve(startDir)
}

export function discoverSubdirectoryGotchas(
  cwd: string,
  touchedRelativePaths: ReadonlyArray<string> = []
): ReadonlyArray<DiscoveredGotchaFile> {
  const resolvedCwd = path.resolve(cwd)
  const repoRoot = findWorkspaceRepoRoot(resolvedCwd)
  const candidateDirs = new Set<string>()

  const addAncestors = (startDir: string): void => {
    let cursor = path.resolve(startDir)
    while (true) {
      if (cursor !== repoRoot && !cursor.startsWith(`${repoRoot}${path.sep}`)) break
      candidateDirs.add(cursor)
      if (cursor === repoRoot) break
      const parent = path.dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
  }

  addAncestors(resolvedCwd)
  for (const rel of touchedRelativePaths) {
    const abs = path.resolve(resolvedCwd, rel)
    if (abs !== repoRoot && !abs.startsWith(`${repoRoot}${path.sep}`)) continue
    addAncestors(path.dirname(abs))
  }

  const found: Array<DiscoveredGotchaFile> = []
  const seenFiles = new Set<string>()
  let remainingChars = MAX_GOTCHA_CHARS

  const orderedDirs = [...candidateDirs].sort((a, b) => a.length - b.length)
  for (const dir of orderedDirs) {
    for (const name of GOTCHA_FILENAMES) {
      if (remainingChars < 80) break
      const full = path.join(dir, name)
      if (seenFiles.has(full) || !fs.existsSync(full)) continue
      try {
        const stat = fs.statSync(full)
        if (!stat.isFile()) continue
        const raw = fs.readFileSync(full, "utf8").trim()
        if (raw.length === 0) continue
        seenFiles.add(full)
        const clipped =
          raw.length > remainingChars
            ? `${raw.slice(0, remainingChars)}\n…[truncated gotchas]`
            : raw
        remainingChars -= clipped.length
        found.push({
          filePath: full,
          relativePath: path.relative(resolvedCwd, full) || name,
          directory: path.relative(resolvedCwd, dir) || ".",
          content: clipped
        })
      } catch {
        // Ignore unreadable gotcha file.
      }
    }
  }

  return found
}

export function formatCompactionImmuneGotchasBlock(
  gotchas: ReadonlyArray<DiscoveredGotchaFile>
): string {
  if (gotchas.length === 0) return ""
  const inner = gotchas
    .map((g) => `### ${g.relativePath}\n${g.content}`)
    .join("\n\n")
  return `<compaction_immune_gotchas>\n${inner}\n</compaction_immune_gotchas>`
}

export const selectRelevantGotchasDecision = (
  endpoint: DecisionEndpoint | undefined,
  input: {
    readonly userPrompt: string
    readonly gotchas: ReadonlyArray<DiscoveredGotchaFile>
    readonly threshold?: number | undefined
  },
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS
): Effect.Effect<GotchaSelectionResult> =>
  Effect.gen(function* () {
    const threshold = input.threshold ?? 0.45
    const gotchas = input.gotchas.slice(0, 8)
    if (gotchas.length === 0) {
      return { selected: [], formattedBlock: "", fallback: false }
    }
    if (!settings.enabled || !endpoint || gotchas.length === 1) {
      return {
        selected: gotchas,
        formattedBlock: formatCompactionImmuneGotchasBlock(gotchas),
        fallback: !endpoint
      }
    }

    const questions: Record<string, SystemOneQuestion> = {}
    for (let i = 0; i < gotchas.length; i++) {
      const g = gotchas[i]
      if (!g) continue
      questions[`gotcha_${i}`] = {
        type: "noul",
        instructions: `Are the repository gotchas in '${g.relativePath}' relevant to keep pinned for this user request?`
      }
    }

    const response = yield* requestSystemOneDecision(
      endpoint,
      {
        model: settings.model ?? endpoint.model,
        state: {
          user_request: input.userPrompt.slice(0, 1_000),
          gotchas: gotchas.map((g) => ({
            path: g.relativePath,
            preview: g.content.slice(0, 320)
          }))
        },
        questions
      },
      { timeoutMs: settings.timeoutMs, layout: "state_sees_no_questions" }
    ).pipe(Effect.option)

    if (Option.isNone(response)) {
      return {
        selected: gotchas,
        formattedBlock: formatCompactionImmuneGotchasBlock(gotchas),
        fallback: true
      }
    }

    const res = response.value
    const selected: Array<DiscoveredGotchaFile> = []
    for (let i = 0; i < gotchas.length; i++) {
      const g = gotchas[i]
      if (!g) continue
      const ans = res.answers[`gotcha_${i}`]
      const prob = isNoulAnswer(ans) ? ans.noul : 0
      if (prob >= threshold) selected.push(g)
    }
    return {
      selected,
      formattedBlock: formatCompactionImmuneGotchasBlock(selected),
      fallback: false
    }
  })

export function buildHeadlessSystemPrompt(
  cwd: string,
  identity?: RuntimeIdentityContext
): string {
  const lines = [
    "You are Psionic Code (headless CLI mode), a concise, systems-minded coding agent built by OpenAgents.",
    "Use workspace tools (`bash`, `read`, `edit`, `write`, `glob`, `grep` and any attached tools) directly to inspect, edit, and verify code.",
    "Batch independent read-only calls in parallel; read files before editing so `oldString` matches verbatim.",
    "Never treat an empty or failing Git check as a clean repository: verify `git rev-parse --is-inside-work-tree` exits 0 with `true` and confirm files are committed and unmodified in `HEAD` before assuming Git recovery. When rebuilding and comparing against an existing draft/baseline file, preserve the existing file until the new output is built and compared.",
    "Return direct, verified engineering answers with no TUI chatter.",
    PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
    `Application: ${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION} (headless)`,
    `Workspace root: ${cwd}`
  ]
  if (identity) {
    lines.push(`Active model: ${identity.model}`)
    lines.push(`Provider: ${identity.provider}${identity.mode ? ` (mode: ${identity.mode})` : ""}`)
  }
  return lines.join("\n")
}
