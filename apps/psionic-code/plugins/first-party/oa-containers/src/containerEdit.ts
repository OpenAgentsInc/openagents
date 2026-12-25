/**
 * Container `edit` execution supporting both exact `oldString`/`newString` replacement and
 * Hashline `edits[]` hunks (`psionic/oa-containers`).
 */
import {
  isForbiddenTBenchContainerPath,
  resolveContainerPosixPath,
  syncContainerMirrorIfUnderWorkdir,
  type SessionContainerBinding
} from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import {
  applyHashlineEdits,
  type HashlineEditInput
} from "@openagentsinc/agent/tools/workspace/hashline.ts"
import type { WorkspaceToolOutput } from "../../../../src/tools/workspaceTools.ts"
import {
  execInContainer,
  parseContainerArgsRecord,
  pickContainerStr,
  type ContainerExecFn
} from "./paginationAndSpill.ts"

export async function runContainerEdit(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn = execInContainer
): Promise<WorkspaceToolOutput> {
  const args = parseContainerArgsRecord(rawArgs)
  const rawPath = pickContainerStr(args, "filePath", "path", "file_path")
  const rawHashlineEdits = Array.isArray(args["edits"]) ? args["edits"] : undefined
  const oldString =
    typeof args["oldString"] === "string"
      ? args["oldString"]
      : typeof args["old_string"] === "string"
        ? args["old_string"]
        : ""
  const newString =
    typeof args["newString"] === "string"
      ? args["newString"]
      : typeof args["new_string"] === "string"
        ? args["new_string"]
        : undefined
  const replaceAll = args["replaceAll"] === true || args["replace_all"] === true
  const hasHashlineEdits = rawHashlineEdits !== undefined && rawHashlineEdits.length > 0
  if (!rawPath || (!hasHashlineEdits && (oldString.length === 0 || newString === undefined))) {
    return {
      ok: false,
      preview: "invalid arguments",
      content:
        "edit requires `path` (or `filePath`) and either `edits` (hashline hunks) or non-empty `oldString` + `newString`."
    }
  }
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const readRes = await execFn({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -f "$1" ]; then exit 44; fi; cat "$1"',
      "sh",
      target
    ]
  })
  if (readRes.exitCode === 44) {
    return { ok: false, preview: "not found", content: `File not found in container: ${target}` }
  }
  if (readRes.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${readRes.exitCode}`,
      content: `edit(${target}) failed reading file: ${readRes.stderr.trim()}`
    }
  }
  const original = readRes.stdout.toString("utf8")
  let updated: string
  let occurrences = 1
  if (hasHashlineEdits) {
    const parsedHunks: Array<HashlineEditInput> = []
    for (const item of rawHashlineEdits!) {
      if (typeof item !== "object" || item === null) continue
      const r = item as Record<string, unknown>
      if (typeof r["startAnchor"] !== "string" || typeof r["op"] !== "string") continue
      parsedHunks.push({
        startAnchor: r["startAnchor"],
        ...(typeof r["endAnchor"] === "string" ? { endAnchor: r["endAnchor"] } : {}),
        op: r["op"] as HashlineEditInput["op"],
        ...(typeof r["content"] === "string" ? { content: r["content"] } : {})
      })
    }
    const applied = applyHashlineEdits(original, parsedHunks)
    if (!applied.ok) {
      return {
        ok: false,
        preview: applied.preview,
        content: applied.error
      }
    }
    updated = applied.content
    occurrences = applied.appliedCount
  } else {
    if (!original.includes(oldString)) {
      return {
        ok: false,
        preview: "no match",
        content: `oldString was not found in ${target}. Read the file first to verify exact text.`
      }
    }
    occurrences = original.split(oldString).length - 1
    if (!replaceAll && occurrences > 1) {
      return {
        ok: false,
        preview: `${occurrences} matches`,
        content: `oldString matched ${occurrences} times in ${target}. Provide more surrounding context or pass replaceAll: true.`
      }
    }
    updated = replaceAll
      ? original.split(oldString).join(newString!)
      : original.replace(oldString, () => newString!)
  }
  const buf = Buffer.from(updated, "utf8")
  const writeRes = await execFn({
    binding,
    args: [
      "exec",
      "-i",
      binding.containerName,
      "/bin/sh",
      "-c",
      'cat > "$1"',
      "sh",
      target
    ],
    stdinBuffer: buf
  })
  if (writeRes.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${writeRes.exitCode}`,
      content: `edit(${target}) failed writing file: ${writeRes.stderr.trim()}`
    }
  }
  syncContainerMirrorIfUnderWorkdir(binding, target, buf)
  return {
    ok: true,
    mutated: true,
    preview: `replaced ${replaceAll ? occurrences : 1}`,
    content: `Updated ${target} in container ${binding.containerName} (${replaceAll ? occurrences : 1} replacement${occurrences === 1 || !replaceAll ? "" : "s"}).`
  }
}
