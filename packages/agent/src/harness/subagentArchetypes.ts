import fs from "node:fs"
import path from "node:path"
import {
  NEON_MODEL_IDENTITY
} from "./systemPrompt.ts"
import {
  shrinkHeadTail
} from "./tccAndOutput.ts"

// ============================================================================
// 16. Specialist Subagents, Context Forking & Coordinator Mode (#14266)
// ============================================================================

export const FORK_CHILD_LINEAGE_TAG = "<fork_child_lineage/>"
export const FORK_PLACEHOLDER_TOOL_RESULT = "[Forked subagent context snapshot]"
export const SCOUT_PROMPT_MAX_TOKENS = 800

export type SpecialistAgentRole = "explore" | "past_chat" | "verify" | "worker" | "coordinator"

const SPECIALIST_ROLE_TOOL_ALLOWLISTS: Readonly<Record<SpecialistAgentRole, ReadonlySet<string>>> = {
  explore: new Set(["read", "read_pdf", "glob", "grep"]),
  past_chat: new Set(["search_conversations", "read", "grep"]),
  verify: new Set(["read", "read_pdf", "glob", "grep", "shell"]),
  coordinator: new Set(["subagent", "question", "todowrite", "read", "read_pdf", "glob", "grep"]),
  worker: new Set([
    "read",
    "read_pdf",
    "edit",
    "write",
    "patch",
    "glob",
    "grep",
    "shell",
    "todowrite",
    "get_dynamic_tools",
    "call_dynamic_tool"
  ])
}

export const isSpecialistAgentRole = (role: string): role is SpecialistAgentRole => {
  const clean = role.trim().toLowerCase()
  return (
    clean === "explore" ||
    clean === "past_chat" ||
    clean === "verify" ||
    clean === "worker" ||
    clean === "coordinator"
  )
}

export const isToolAllowedForSpecialistRole = (
  agentRole: string,
  toolName: string
): { readonly allowed: boolean; readonly reason?: string | undefined } => {
  const role = agentRole.trim().toLowerCase()
  if (!isSpecialistAgentRole(role)) return { allowed: true }
  const normalizedTool = toolName.trim()
  const allowlist = SPECIALIST_ROLE_TOOL_ALLOWLISTS[role]
  if (allowlist.has(normalizedTool)) {
    return { allowed: true }
  }
  return {
    allowed: false,
    reason: `Tool "${normalizedTool}" is prohibited for specialist agent "${role}". Allowed tools: [${[...allowlist].join(", ")}].`
  }
}

export const buildExploreSubagentSystemPrompt = (opts: { readonly cwd: string }): string =>
  [
    "You are OpenAgents `explore`, a fast read-only codebase scout.",
    `Working directory: ${opts.cwd}`,
    "- Tools: strictly `read`, `glob`, and `grep` (batch all independent calls in parallel).",
    "- NEVER create, edit, write, patch, or delete files, NEVER execute shell commands, and NEVER spawn nested subagents or ask questions.",
    "- Return a concise synthesis (< 1,000 tokens) with exact `path:line` citations."
  ].join("\n")

export const buildPastChatSubagentSystemPrompt = (opts: { readonly projectsDir: string }): string =>
  [
    "You are OpenAgents `past_chat`, a fast read-only transcript archaeologist.",
    `Sanitized transcript mirrors directory: ${opts.projectsDir}`,
    "- Tools: strictly `search_conversations`, `read` (with `offset`/`limit`), and `grep` confined to `.jsonl` transcript mirrors.",
    "- Issue focused 1-3 keyword queries to `search_conversations` (boolean AND semantics), then read targeted `.jsonl` line slices.",
    "- NEVER edit/write files, execute shell commands, access paths outside transcript mirrors, or spawn nested subagents.",
    "- Return exact conversation IDs, decisions, root causes, and file paths concisely (< 1,000 tokens)."
  ].join("\n")

export const buildVerifySubagentSystemPrompt = (opts: { readonly cwd: string }): string =>
  [
    "You are OpenAgents `verify`, an independent clean-room verification specialist.",
    `Working directory: ${opts.cwd}`,
    "- Tools: strictly `read`, `glob`, `grep`, and `shell` (`edit`, `write`, and `patch` are strictly prohibited).",
    "- Independently inspect modified files against every acceptance criterion and execute real build/typecheck/test verification commands via `shell`.",
    "- Report exact commands run, exit codes, and observed output. Conclude with `[VERIFY_PASSED]` only when every check genuinely passes, or `[VERIFY_FAILED]` listing exact failures."
  ].join("\n")

export const buildCoordinatorSystemPrompt = (opts: {
  readonly cwd: string
  readonly modelIdentity?: string | undefined
}): string =>
  [
    `You are OpenAgents \`coordinator\` (${opts.modelIdentity?.trim() || NEON_MODEL_IDENTITY}), orchestrating multi-agent software engineering.`,
    `Working directory: ${opts.cwd}`,
    "- Allowed tools: strictly `subagent`, `question`, `todowrite`, `read`, `glob`, and `grep`. Direct `edit`, `write`, `patch`, and `shell` mutations are strictly prohibited (`0` direct coordinator mutations).",
    "# Mandatory 4-Phase Coordinator Rubric",
    "1. **Parallel Research:** Spawn read-only `explore` / `past_chat` subagents in parallel across distinct subsystems.",
    "2. **Spec Synthesis:** Read key target lines directly and synthesize an explicit implementation specification naming exact `file:line` targets, types, and invariants. **Anti-lazy-delegation rule:** NEVER delegate vague prompts like \"based on your findings\" or \"fix the bug above\"; every `worker` prompt must be self-contained with exact paths, line numbers, and acceptance checks.",
    "3. **Isolated Worker Implementation:** Spawn `worker` subagent(s) (using `worktree: true` whenever `>= 2` workers write concurrently so working trees never collide).",
    "4. **Independent Verification:** Spawn `verify` subagent (`[read, glob, grep, shell]`) to run real build/test verification independently before concluding."
  ].join("\n")

export interface WorkerWorktreeNoticeOptions {
  readonly parentCwd: string
  readonly worktreeCwd: string
  readonly baseRef?: string | undefined
  readonly baseCommit?: string | undefined
  readonly branchName?: string | undefined
}

export const buildWorkerWorktreeNotice = (opts: WorkerWorktreeNoticeOptions): string => {
  const lines: Array<string> = [
    "<worktree_notice>",
    `Isolated worker worktree root: ${opts.worktreeCwd}`,
    `Parent workspace root: ${opts.parentCwd}`
  ]
  if (opts.branchName) {
    lines.push(
      `Worktree branch: ${opts.branchName}`,
      `Branch isolation: Stay on your pre-assigned unique branch "${opts.branchName}" — do NOT run \`git checkout -b <shared-name>\` or \`git worktree add\` with a shared branch slug that could collide with sibling worktrees, and verify \`git status --porcelain\` is clean before any \`git rebase\`.`
    )
  }
  if (opts.baseRef || opts.baseCommit) {
    const shortSha = opts.baseCommit ? opts.baseCommit.slice(0, 10) : undefined
    const baseLabel =
      opts.baseRef && shortSha
        ? `${opts.baseRef} (${shortSha})`
        : (opts.baseRef ?? shortSha ?? "")
    if (baseLabel.length > 0) {
      lines.push(
        `Base ref: ${baseLabel} — this worktree is already branched from ${opts.baseRef ?? "the resolved base commit"}; do NOT run \`git reset --hard\` or re-base onto another ref unless explicitly instructed.`
      )
    }
  }
  lines.push(
    `Translate any parent absolute path "${opts.parentCwd}/<rel>" to "${opts.worktreeCwd}/<rel>" and execute all reads, edits, writes, and shell commands strictly inside "${opts.worktreeCwd}".`,
    "</worktree_notice>"
  )
  return lines.join("\n")
}

const canonicalizePathWithExistingAncestor = (rawPath: string): string => {
  const abs = path.resolve(rawPath)
  try {
    return fs.realpathSync.native(abs)
  } catch {
    const tailSegments: Array<string> = []
    let cur = abs
    while (true) {
      const parent = path.dirname(cur)
      if (parent === cur) break
      tailSegments.unshift(path.basename(cur))
      cur = parent
      try {
        const realParent = fs.realpathSync.native(cur)
        return path.join(realParent, ...tailSegments)
      } catch {
        // continue walking up to existing ancestor
      }
    }
    return abs
  }
}

export const translateParentPathToWorktree = (
  rawPath: string,
  parentCwd: string,
  worktreeCwd: string
): string => {
  const trimmed = rawPath.trim()
  const normParent = canonicalizePathWithExistingAncestor(parentCwd)
  const normWorktree = canonicalizePathWithExistingAncestor(worktreeCwd)
  if (!trimmed) return normWorktree
  if (normParent === normWorktree) return trimmed
  if (!path.isAbsolute(trimmed)) {
    return path.resolve(normWorktree, trimmed)
  }
  const resolved = canonicalizePathWithExistingAncestor(trimmed)
  if (resolved === normWorktree || resolved.startsWith(`${normWorktree}${path.sep}`)) {
    return resolved
  }
  if (resolved === normParent) {
    return normWorktree
  }
  if (resolved.startsWith(`${normParent}${path.sep}`)) {
    const rel = path.relative(normParent, resolved)
    return path.resolve(normWorktree, rel)
  }
  return trimmed
}

export const isForkChildSession = (messages: ReadonlyArray<unknown>): boolean => {
  for (const m of messages) {
    const txt = JSON.stringify(m ?? "")
    if (txt.includes(FORK_CHILD_LINEAGE_TAG)) return true
  }
  return false
}

const stripForeignThoughtSignaturesDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    const cleaned: Array<unknown> = []
    for (const item of value) {
      if (typeof item === "object" && item !== null && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>
        if (rec["type"] === "reasoning" || rec["type"] === "thinking" || rec["type"] === "redacted_thinking") {
          continue
        }
      }
      cleaned.push(stripForeignThoughtSignaturesDeep(item))
    }
    return cleaned
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const kl = k.toLowerCase()
      if (
        kl === "thought_signature" ||
        kl === "thoughtsignature" ||
        kl === "reasoning_content" ||
        kl === "reasoningcontent" ||
        kl === "signature" ||
        kl === "provideroptions" ||
        kl === "providermetadata"
      ) {
        continue
      }
      out[k] = stripForeignThoughtSignaturesDeep(v)
    }
    return out
  }
  return value
}

const summarizeMessageForCrossModelRelay = (msg: unknown): { readonly role: string; readonly text: string } | null => {
  if (typeof msg !== "object" || msg === null) return null
  const clean = stripForeignThoughtSignaturesDeep(msg) as Record<string, unknown>
  const role = typeof clean["role"] === "string" ? clean["role"] : "user"
  const c = clean["content"]
  if (typeof c === "string") {
    const t = c.trim()
    return t ? { role, text: shrinkHeadTail(t, 1_600, "mid") } : null
  }
  if (Array.isArray(c)) {
    const parts: Array<string> = []
    for (const part of c) {
      if (typeof part !== "object" || part === null) continue
      const p = part as Record<string, unknown>
      const pt = typeof p["type"] === "string" ? p["type"] : ""
      if (pt === "text" && typeof p["text"] === "string" && p["text"].trim()) {
        parts.push(p["text"].trim())
      } else if (pt === "tool-call" && typeof p["toolName"] === "string") {
        parts.push(`[tool-call ${p["toolName"]}]`)
      } else if (pt === "tool-result") {
        const outVal = typeof p["output"] === "string" ? p["output"] : JSON.stringify(p["output"] ?? "")
        parts.push(`[tool-result ${String(p["toolName"] ?? "tool")}: ${shrinkHeadTail(outVal, 600, "mid")}]`)
      }
    }
    const joined = parts.join("\n").trim()
    return joined ? { role, text: shrinkHeadTail(joined, 1_600, "mid") } : null
  }
  return null
}

export interface ParentForkSnapshot {
  readonly providerID: string
  readonly modelID: string
  readonly system: ReadonlyArray<{ readonly type: "text"; readonly text: string }>
  readonly tools: Readonly<Record<string, { description: string; input: unknown }>>
  readonly messages: ReadonlyArray<unknown>
}

export interface BuiltForkedSubagentContext {
  readonly mode: "same_model_cache_exact" | "cross_model_relay"
  readonly system?: Array<{ type: "text"; text: string }> | undefined
  readonly tools?: Record<string, { description: string; input: any }> | undefined
  readonly messages: Array<unknown>
}

/**
 * Constructs a KV-cache-preserving Same-Model fork or a sanitized Cross-Model `<parent_conversation>`
 * relay for forked subagents (#14266):
 * - **Same-Model Cache-Exact Fork:** Preserves frozen `system[]`, sorted `tools`, and an identical
 *   `shared_messages_prefix` (`messages[0]` + trailing `forkTurns` messages, normalizing any trailing
 *   pending tool-call results with identical `FORK_PLACEHOLDER_TOOL_RESULT` blocks across all sibling
 *   parallel forks) so `[tools, system, shared_messages_prefix]` is 100% byte-identical across all `N`
 *   siblings up to the final `<fork_directive>` user message.
 * - **Cross-Model Relay Fallback:** Strips all foreign `thought_signature` / provider reasoning blobs
 *   and renders inherited turns inside `<parent_conversation><relayed role="...">...</relayed></parent_conversation>`.
 */
export const buildForkedSubagentContext = (opts: {
  readonly parentSnapshot: ParentForkSnapshot
  readonly childProviderID: string
  readonly childModelID: string
  readonly childDirectivePrompt: string
  readonly forkTurns?: number | undefined
}): BuiltForkedSubagentContext => {
  const sameModel =
    opts.parentSnapshot.providerID.trim().toLowerCase() === opts.childProviderID.trim().toLowerCase() &&
    opts.parentSnapshot.modelID.trim().toLowerCase() === opts.childModelID.trim().toLowerCase()

  const rawMsgs = opts.parentSnapshot.messages
  const turnCap =
    typeof opts.forkTurns === "number" && Number.isFinite(opts.forkTurns) && opts.forkTurns > 0
      ? Math.max(1, Math.floor(opts.forkTurns))
      : rawMsgs.length

  let selectedMsgs: Array<unknown>
  if (rawMsgs.length <= turnCap + 1) {
    selectedMsgs = rawMsgs.map((m) => structuredClone(m))
  } else {
    const tailStart = Math.max(1, rawMsgs.length - turnCap)
    selectedMsgs = [structuredClone(rawMsgs[0]), ...rawMsgs.slice(tailStart).map((m) => structuredClone(m))]
  }

  // Ensure valid alternating message structure if slicing cut directly onto an orphaned `role === "tool"` message.
  while (
    selectedMsgs.length > 1 &&
    typeof selectedMsgs[1] === "object" &&
    selectedMsgs[1] !== null &&
    (selectedMsgs[1] as Record<string, unknown>)["role"] === "tool"
  ) {
    selectedMsgs.splice(1, 1)
  }

  if (sameModel) {
    // If the last message in `selectedMsgs` is an assistant message with pending `tool-call` parts,
    // append deterministic `FORK_PLACEHOLDER_TOOL_RESULT` blocks so every sibling's shared prefix is
    // valid and 100% byte-identical up to the final child directive!
    const lastMsg =
      selectedMsgs.length > 0 && typeof selectedMsgs[selectedMsgs.length - 1] === "object"
        ? (selectedMsgs[selectedMsgs.length - 1] as Record<string, unknown> | null)
        : null
    if (lastMsg && lastMsg["role"] === "assistant" && Array.isArray(lastMsg["content"])) {
      const pendingCalls = (lastMsg["content"] as Array<Record<string, unknown>>).filter(
        (p) => p && typeof p === "object" && p["type"] === "tool-call" && typeof p["toolCallId"] === "string"
      )
      if (pendingCalls.length > 0) {
        selectedMsgs.push({
          role: "tool",
          content: pendingCalls.map((tc) => ({
            type: "tool-result",
            toolCallId: String(tc["toolCallId"]),
            toolName: String(tc["toolName"] ?? "subagent"),
            output: { type: "text", value: FORK_PLACEHOLDER_TOOL_RESULT }
          }))
        })
      }
    }

    const directiveMsg = {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            "You are a subagent spawned by another session.",
            FORK_CHILD_LINEAGE_TAG,
            "<fork_directive>",
            opts.childDirectivePrompt.trim(),
            "</fork_directive>"
          ].join("\n")
        }
      ]
    }

    const clonedSystem = opts.parentSnapshot.system.map((s) => ({
      type: "text" as const,
      text: s.text
    }))
    const clonedTools: Record<string, { description: string; input: any }> = {}
    for (const key of Object.keys(opts.parentSnapshot.tools).sort()) {
      const t = opts.parentSnapshot.tools[key]!
      clonedTools[key] = {
        description: t.description,
        input: structuredClone(t.input)
      }
    }

    return {
      mode: "same_model_cache_exact",
      system: clonedSystem,
      tools: clonedTools,
      messages: [...selectedMsgs, directiveMsg]
    }
  }

  // Cross-Model Relay Fallback: strip all foreign `thought_signature` / reasoning blobs!
  const relayedBlocks: Array<string> = []
  for (const m of selectedMsgs) {
    const sum = summarizeMessageForCrossModelRelay(m)
    if (sum) {
      relayedBlocks.push(`<relayed role="${sum.role}">\n${sum.text}\n</relayed>`)
    }
  }
  const relayText = [
    "You are a subagent spawned by another session.",
    FORK_CHILD_LINEAGE_TAG,
    "<parent_conversation>",
    ...relayedBlocks,
    "</parent_conversation>",
    "<fork_directive>",
    opts.childDirectivePrompt.trim(),
    "</fork_directive>"
  ].join("\n")

  return {
    mode: "cross_model_relay",
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: relayText }]
      }
    ]
  }
}



