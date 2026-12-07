// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path hot-reloadable JSON rulepack loader & quarantine, #14450 Wave F3)
/**
 * Hot-Reloadable Declarative Rulepack Loader (`packages/agent/src/q/fastpath/rulePackLoader.ts`,
 * `FAST_PATH_RESPONSE_SPEC.md` §5.2).
 *
 * Loads `~/.openagents/agent-q/fastpath.d/*.json` and optional workspace `.openagents/fastpath.json`.
 * Strictly decodes through `Effect.Schema` (zero `eval` / zero `!!js`) and quarantines any
 * malformed or anti-hijack-failing pack fail-closed without crashing Desktop.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  decodeQFastPathRulePackSync,
  decodeQFastPathRuleSync,
  Q_FASTPATH_SCHEMA_ID,
  type QFastPathRule,
  type QFastPathRulePack
} from "@openagentsinc/shared/agent-q-fastpath.ts"
import { verifyFastPathRuleSet } from "./antiHijackCorpus.ts"

export interface QuarantinedRulePack {
  readonly filePath: string
  readonly reason: string
}

export interface LoadedRulePacksResult {
  readonly rules: ReadonlyArray<QFastPathRule>
  readonly loadedFiles: ReadonlyArray<string>
  readonly quarantined: ReadonlyArray<QuarantinedRulePack>
}

export const defaultFastPathPacksDir = (): string =>
  path.join(os.homedir(), ".openagents", "agent-q", "fastpath.d")

export const loadFastPathRulePacksFromDisk = (opts?: {
  readonly packsDir?: string | undefined
  readonly workspaceCwd?: string | undefined
}): LoadedRulePacksResult => {
  const packsDir = opts?.packsDir ?? defaultFastPathPacksDir()
  const candidateFiles: Array<string> = []

  try {
    if (fs.existsSync(packsDir)) {
      const entries = fs.readdirSync(packsDir).filter((f) => f.endsWith(".json")).sort()
      for (const file of entries) {
        candidateFiles.push(path.join(packsDir, file))
      }
    }
  } catch {
    // Directory unreadable; skip cleanly
  }

  if (opts?.workspaceCwd) {
    const wsPack = path.join(opts.workspaceCwd, ".openagents", "fastpath.json")
    if (fs.existsSync(wsPack)) {
      candidateFiles.push(wsPack)
    }
  }

  const rules: Array<QFastPathRule> = []
  const loadedFiles: Array<string> = []
  const quarantined: Array<QuarantinedRulePack> = []

  for (const filePath of candidateFiles) {
    try {
      const rawText = fs.readFileSync(filePath, "utf8")
      const parsed: unknown = JSON.parse(rawText)
      let extractedRules: ReadonlyArray<QFastPathRule>
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "rules" in parsed &&
        Array.isArray((parsed as Record<string, unknown>)["rules"])
      ) {
        const pack = decodeQFastPathRulePackSync(parsed)
        extractedRules = pack.rules
      } else {
        extractedRules = [decodeQFastPathRuleSync(parsed)]
      }

      const verify = verifyFastPathRuleSet(extractedRules, { includeShadowAsActive: true })
      if (!verify.ok) {
        quarantined.push({
          filePath,
          reason: `anti_hijack_failed: ${verify.failures.slice(0, 3).join("; ")}`
        })
        continue
      }

      for (const r of extractedRules) {
        rules.push(r)
      }
      loadedFiles.push(filePath)
    } catch (err) {
      quarantined.push({
        filePath,
        reason: err instanceof Error ? err.message : String(err)
      })
    }
  }

  return { rules, loadedFiles, quarantined }
}

export const persistProgrammaticRulePack = (
  rules: ReadonlyArray<QFastPathRule>,
  opts?: { readonly packsDir?: string | undefined; readonly packFileName?: string | undefined }
): string => {
  const packsDir = opts?.packsDir ?? defaultFastPathPacksDir()
  const filePath = path.join(packsDir, opts?.packFileName ?? "programmatic.json")
  fs.mkdirSync(packsDir, { recursive: true })
  const pack: QFastPathRulePack = {
    schema: Q_FASTPATH_SCHEMA_ID,
    version: 1,
    packId: "programmatic.user",
    packVersion: "1.0.0",
    rules: [...rules]
  }
  const tmp = `${filePath}.tmp.${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(pack, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmp, filePath)
  return filePath
}
