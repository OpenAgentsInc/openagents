/**
 * Plugin-Owned Slash Command Handlers — Part B (`ZC-05`, `#14972`).
 *
 * Extracted from `chat/commandRegistry.ts` so coding-harness, subagent, memory, skill,
 * MCP, hook, goal/RSI, scheduler, and commerce slash commands are contributed by their
 * owning `psionic/*` plugins.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { cloudCapabilities } from "#capabilities/cloud"
import { walletCapabilities } from "#capabilities/wallet"
import { formatOutputStylesList } from "../outputStyles/loader.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import { formatDoctorReport } from "../modes/doctorCli.ts"
import { getDefaultKeybindingsTemplate, loadUserKeybindings, resolveKeybindingsFilePath } from "../tui/keymap.ts"
import { calculateContextBreakdown, formatContextBreakdownText, type ContextBreakdownReport } from "../chat/contextBreakdown.ts"
import { resolveModelContextWindowTokens } from "../chat/compaction.ts"
import { formatSkillsAndCommandsList } from "../skills/discovery.ts"
import { formatPolicyManifestSummary, formatPolicyTraceTable } from "../systemone/manifest.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import { ALLOWED_SESSION_COLORS, type SessionAccentColor } from "../tools/configTool.ts"
import { createLocalTeamConfig, listLocalTeams } from "../tools/teamTools.ts"
import { aggregateLocalStats, buildStatsModalSummaryText } from "../tui/statsModal.ts"
import { detectTerminalEnvironment } from "../tui/terminalSetupModal.ts"
import { EXECUTE_BATCH_TOOL_NAME } from "../tools/executeBatchTool.ts"
import { formatWorkflowRunInspection, formatWorkflowRunsList, inspectWorkflowRun, listWorkflowRuns } from "../workflows/journal.ts"
import { DECISION_USAGE, formatDecisionStatus } from "../chat/decisionGate.ts"
import { GOAL_USAGE, buildGoalContinuationPrompt, buildGoalObjectiveUpdatedPrompt, formatGoalSummary, parseGoalBudget } from "../chat/goalMode.ts"
import { handleMemorySlashCommand } from "../chat/memoryStore.ts"
import { formatPermissionModeLabel, formatPermissionRulesSummary, parseAgentPermissionMode, type AgentPermissionMode } from "../chat/permissions.ts"
import { RSI_USAGE, buildRsiContinuationPrompt, buildRsiMinePrompt, buildRsiSingleShiftPrompt, buildRsiStartPrompt, formatRsiScorecard, formatRsiSummary, parseRsiCommand } from "../chat/rsiMode.ts"
import type { SessionTranscriptWriter } from "../chat/transcript.ts"
import { REWIND_USAGE, parseRewindArgs } from "../chat/turnSnapshots.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import type { CommandHandler, CommandSessionAdapter, SlashActionResult } from "../chat/commandRegistry.ts"

import { TRUST_COMMAND_HANDLER, collectLocalGitLocDelta, executeDoctorSlashCommand, executeRemoteControlSlashCommand, extractFencedCodeBlocks, formatDurationCompact } from "./coreSessionCommandHandlers.ts"

function getStopTaskRunnerBox(): {
  current: ((runtime: TaskRuntime, targetId: string) => void) | undefined
} {
  const g = globalThis as {
    __psionicStopTaskRunnerBox?: {
      current: ((runtime: TaskRuntime, targetId: string) => void) | undefined
    }
  }
  g.__psionicStopTaskRunnerBox ??= { current: undefined }
  return g.__psionicStopTaskRunnerBox
}

export function registerSlashStopTaskRunner(
  runner: (runtime: TaskRuntime, targetId: string) => void
): void {
  getStopTaskRunnerBox().current = runner
}

export const HARNESS_AND_DOMAIN_COMMAND_HANDLERS: Readonly<Record<string, CommandHandler>> = {
  persistent: (args, _raw, ctx) => {
    const arg = args.trim().toLowerCase()
    if (arg === "status") {
      return {
        kind: "output",
        text: `Persistent mode is ${ctx.isPersistentMode() ? "ON" : "OFF"}. Toggle with /persistent.`
      }
    }
    const shouldEnable =
      arg === "on" || arg === "enable"
        ? true
        : arg === "off" || arg === "disable"
          ? false
          : !ctx.isPersistentMode()
    if (shouldEnable) {
      ctx.enablePersistentMode()
      return {
        kind: "persistent-changed",
        enabled: true,
        text: "Persistent mode enabled — agent will proactively close open loops, verify results, and continue across turns. Run /persistent again to disable."
      }
    }
    const res = ctx.disablePersistentMode()
    const restoredSuffix =
      res.restoredEffort !== undefined ? ` (restored effort: ${res.restoredEffort})` : ""
    return {
      kind: "persistent-changed",
      enabled: false,
      text: `Persistent mode disabled${restoredSuffix}.`
    }
  },

  rsi: (args, _raw, ctx) => {
    const rsiStore = ctx.getRsiStore()
    const cmd = parseRsiCommand(args)
    if (cmd.kind === "help") {
      return { kind: "output", text: RSI_USAGE }
    }
    if (cmd.kind === "invalid") {
      return { kind: "output", text: cmd.message }
    }
    if (cmd.kind === "clear") {
      const existed = rsiStore.getLoop() !== undefined
      rsiStore.clear()
      return {
        kind: "output",
        text: existed ? "Cleared session RSI loop." : "No active RSI loop to clear."
      }
    }
    if (cmd.kind === "status-or-onboard") {
      const existing = rsiStore.getLoop()
      if (existing) {
        return { kind: "output", text: formatRsiSummary(existing) }
      }
      return {
        kind: "rsi-run",
        prompt: cloudCapabilities.cloudEnabled
          ? "Start guided OpenAgents RSI onboarding for this workspace: inspect the repository, propose a 3-split Dev/Confirm/Vault benchmark and reproducible verification command, explain the Cloud USD credit cap ($25.00 default, $5.00 reserve floor), and ask me to confirm the objective or run `/rsi <objective>`."
          : "Start guided local Psionic RSI onboarding for this workspace: inspect the repository, propose a 3-split Dev/Confirm/Vault benchmark and reproducible local verification command, suggest a local `--budget <tokens>` limit, and ask me to confirm the objective or run `/rsi <objective>`.",
        notice: cloudCapabilities.cloudEnabled
          ? "Starting guided OpenAgents RSI onboarding…"
          : "Starting guided local Psionic RSI onboarding…"
      }
    }
    if (cmd.kind === "status") {
      const existing = rsiStore.getLoop()
      const cloudRef = cmd.loopRef ?? existing?.cloudLoopId
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        return { kind: "rsi-cloud-action", verb: "status", loopRef: cloudRef }
      }
      return { kind: "output", text: formatRsiSummary(existing) }
    }
    if (cmd.kind === "scorecard") {
      const existing = rsiStore.getLoop()
      const cloudRef = cmd.loopRef ?? existing?.cloudLoopId
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        return { kind: "rsi-cloud-action", verb: "scorecard", loopRef: cloudRef }
      }
      return { kind: "output", text: formatRsiScorecard(existing) }
    }
    if (cmd.kind === "pause") {
      const existing = rsiStore.getLoop()
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        if (existing) rsiStore.setStatus("paused")
        return {
          kind: "rsi-cloud-action",
          verb: "pause",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId
        }
      }
      if (!existing) {
        return { kind: "output", text: "No active RSI loop to pause." }
      }
      rsiStore.setStatus("paused")
      return { kind: "output", text: `Paused RSI loop (${existing.loopId}): ${existing.objective}` }
    }
    if (cmd.kind === "resume") {
      const existing = rsiStore.getLoop()
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        if (existing) rsiStore.setStatus("active")
        return {
          kind: "rsi-cloud-action",
          verb: "resume",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId
        }
      }
      if (!existing) {
        return {
          kind: "output",
          text: "No RSI loop to resume. Start one with `/rsi <objective>`."
        }
      }
      ctx.enablePersistentMode()
      const resumed = rsiStore.setStatus("active") ?? existing
      return {
        kind: "rsi-run",
        prompt: buildRsiContinuationPrompt(resumed),
        loop: resumed,
        notice: `Resumed RSI loop (${resumed.loopId}): ${resumed.objective}`
      }
    }
    if (cmd.kind === "run-shift") {
      const existing = rsiStore.getLoop()
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        return {
          kind: "rsi-cloud-action",
          verb: "run_shift",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId
        }
      }
      if (!existing) {
        return {
          kind: "output",
          text: cloudCapabilities.cloudEnabled
            ? "No active RSI loop. Start one with `/rsi <objective>` or pass a Cloud loop ID (`/rsi run-shift <loop-id>`)."
            : "No active RSI loop. Start a local RSI loop with `/rsi <objective>`."
        }
      }
      return {
        kind: "rsi-run",
        prompt: buildRsiSingleShiftPrompt(existing),
        loop: existing,
        notice: `Running bounded 5-stage RSI shift on ${existing.loopId}…`
      }
    }
    if (cmd.kind === "cap") {
      if (!cloudCapabilities.cloudEnabled) {
        return {
          kind: "output",
          text: "Cloud USD credit caps are not included in Psionic Code v0.2 (local Psionic build). Use `/rsi --budget <tokens> <objective>` for local token budgets."
        }
      }
      const existing = rsiStore.getLoop()
      if (existing) {
        rsiStore.setCapUsdMicros(cmd.capUsdMicros)
      }
      if (cmd.loopRef || existing?.cloudLoopId) {
        return {
          kind: "rsi-cloud-action",
          verb: "set_cap",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId,
          capUsdMicros: cmd.capUsdMicros,
          capFormatted: cmd.capFormatted
        }
      }
      return {
        kind: "output",
        text: existing
          ? `Updated RSI loop (${existing.loopId}) USD credit cap to ${cmd.capFormatted} ($5.00 reserve floor preserved).`
          : `No active RSI loop yet. Pass a Cloud loop ref (\`/rsi cap ${cmd.capFormatted} <loop-id>\`) or start a loop with \`/rsi --cap ${cmd.capFormatted} <objective>\`.`
      }
    }
    if (cmd.kind === "mine") {
      const useCloudMine = cloudCapabilities.cloudEnabled && cmd.cloud
      return {
        kind: "rsi-run",
        prompt: buildRsiMinePrompt(cmd.source, cmd.sourcePath, useCloudMine),
        notice: `Mining 3-split Dev/Confirm/Vault RSI benchmark from ${cmd.source}${useCloudMine ? " (Cloud)" : " (local)"}…`
      }
    }
    if (!cloudCapabilities.cloudEnabled && cmd.cloud) {
      return {
        kind: "output",
        text: "Cloud RSI (`--cloud`) is not included in Psionic Code v0.2 (local Psionic build). Re-run without `--cloud` for local RSI."
      }
    }
    ctx.enablePersistentMode()
    const created = rsiStore.createLoop({
      objective: cmd.objective,
      mode: cloudCapabilities.cloudEnabled && cmd.cloud ? "cloud" : "local",
      benchmarkCmd: cmd.benchmarkCmd,
      direction: cmd.direction,
      capUsdMicros: cmd.capUsdMicros,
      tokenBudget: cmd.tokenBudget,
      activeLever: cmd.lever
    })
    return {
      kind: "rsi-run",
      prompt: buildRsiStartPrompt(created),
      loop: created,
      notice: `Started RSI loop (${created.loopId} · ${created.mode} · lever ${created.activeLever}): ${created.objective}`
    }
  },

  goal: (args, _raw, ctx) => {
    const goalStore = ctx.getGoalStore()
    const rawArgs = args.trim()
    if (rawArgs.length === 0 || rawArgs.toLowerCase() === "status") {
      const existing = goalStore.getGoal()
      return {
        kind: "output",
        text: existing ? formatGoalSummary(existing) : `No active goal.\n${GOAL_USAGE}`
      }
    }
    const lower = rawArgs.toLowerCase()
    if (lower === "clear") {
      const cleared = goalStore.clearGoal()
      return {
        kind: "output",
        text: cleared ? "Cleared thread goal." : "No thread goal to clear."
      }
    }
    if (lower === "pause") {
      const existing = goalStore.getGoal()
      if (!existing) {
        return { kind: "output", text: "No active goal to pause." }
      }
      if (existing.status === "budget_limited") {
        return {
          kind: "output",
          text: "Goal is already budget_limited (takes precedence over paused)."
        }
      }
      goalStore.setStatus("paused")
      return { kind: "output", text: `Paused goal: ${existing.objective}` }
    }
    if (lower === "resume") {
      const existing = goalStore.getGoal()
      if (!existing) {
        return { kind: "output", text: "No goal to resume. Start one with /goal <objective>." }
      }
      ctx.enablePersistentMode()
      const resumed = goalStore.setStatus("active") ?? existing
      return {
        kind: "goal-run",
        prompt: buildGoalContinuationPrompt(resumed),
        goal: resumed,
        notice: `Resumed goal (${resumed.goalId}): ${resumed.objective}`
      }
    }
    if (lower === "edit" || lower.startsWith("edit ")) {
      const nextObjective = rawArgs.slice(4).trim()
      if (nextObjective.length === 0) {
        return { kind: "output", text: "Usage: /goal edit <new objective>" }
      }
      const updated = goalStore.editObjective(nextObjective)
      if (!updated) {
        return {
          kind: "output",
          text: "No goal exists to edit. Start one with /goal <objective>."
        }
      }
      if (updated.status === "active") {
        ctx.enablePersistentMode()
        return {
          kind: "goal-run",
          prompt: buildGoalObjectiveUpdatedPrompt(updated),
          goal: updated,
          notice: `Updated goal objective: ${updated.objective}`
        }
      }
      return { kind: "output", text: `Updated goal objective: ${updated.objective}` }
    }

    let tokenBudget: number | undefined
    let objectiveText = rawArgs
    const budgetMatch = /^--budget\s+(\S+)\s+([\s\S]+)$/.exec(rawArgs)
    if (budgetMatch) {
      const parsedBudget = parseGoalBudget(budgetMatch[1])
      if (parsedBudget === undefined) {
        return {
          kind: "output",
          text: `Invalid goal token budget '${budgetMatch[1]}'. Example: /goal --budget 200k Fix failing tests`
        }
      }
      tokenBudget = parsedBudget
      objectiveText = (budgetMatch[2] ?? "").trim()
    }

    ctx.enablePersistentMode()
    const created = goalStore.createGoal(objectiveText, tokenBudget)
    const budgetSuffix =
      created.tokenBudget !== undefined
        ? ` · budget: ${created.tokenBudget.toLocaleString("en-US")} tok`
        : ""
    return {
      kind: "goal-run",
      prompt: `Pursue and verify the following thread goal until every requirement is proven complete, then call \`update_goal({ status: "complete" })\`:\n\n<goal_objective>\n${created.objective}\n</goal_objective>`,
      goal: created,
      notice: `Goal started (${created.goalId}${budgetSuffix}): ${created.objective}`
    }
  },

  mcp: (args) => {
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub) {
      return { kind: "mcp", action: "status", interactive: true }
    }
    if (sub === "status" || sub === "list") {
      return { kind: "mcp", action: "status", interactive: false }
    }
    if (sub === "connect" || sub === "reconnect") {
      return { kind: "mcp", action: "connect", target: parts[1] ?? "all" }
    }
    if (sub === "disconnect" || sub === "stop") {
      return { kind: "mcp", action: "disconnect", target: parts[1] ?? "all" }
    }
    if (sub === "refresh" || sub === "reload") {
      return { kind: "mcp", action: "refresh" }
    }
    return {
      kind: "output",
      text: "Usage: /mcp [status | connect <name|all> | disconnect <name|all> | refresh]"
    }
  },

  todos: (args, _raw, ctx) => {
    const store = ctx.getTodoStore()
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return {
        kind: "output",
        text: store.formatList(),
        ...(args.trim().length === 0 ? { openModal: "todos" as const } : {})
      }
    }
    if (sub === "clear" || sub === "reset") {
      const count = store.list().length
      store.clear()
      return {
        kind: "todos-overlay",
        action: "clear",
        text: count > 0 ? `Cleared ${count} session ${count === 1 ? "todo" : "todos"}.` : "No active todos to clear."
      }
    }
    if (sub === "show" || sub === "auto" || sub === "expand" || sub === "on") {
      return {
        kind: "todos-overlay",
        action: "show",
        text: "Todo overlay mode set to auto."
      }
    }
    if (sub === "compact" || sub === "collapse" || sub === "mini") {
      return {
        kind: "todos-overlay",
        action: "compact",
        text: "Todo overlay mode set to compact."
      }
    }
    if (sub === "hide" || sub === "off") {
      return {
        kind: "todos-overlay",
        action: "hide",
        text: "Todo overlay hidden (run /todos show to re-enable)."
      }
    }
    return {
      kind: "output",
      text: "Usage: /todos [clear | show | hide | compact]"
    }
  },

  tasks: (args, _raw, ctx) => {
    const runtime = ctx.getTaskRuntime()
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return {
        kind: "output",
        text: runtime.formatTaskList(),
        ...(args.trim().length === 0 ? { openModal: "tasks" as const } : {})
      }
    }
    if (sub === "tail" || sub === "log" || sub === "output") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /tasks tail <taskId>" }
      }
      const delta = runtime.readTaskOutputDelta(targetId)
      if (!delta) {
        return { kind: "output", text: `Unknown background task '${targetId}'.` }
      }
      const body =
        delta.content.trim().length > 0
          ? delta.content.trimEnd()
          : `(no new output since offset ${delta.offset}; status=${delta.status}, size=${delta.totalSize}B)`
      return {
        kind: "output",
        text: [`Task ${delta.taskId} [${delta.status}] (${delta.outputFile}):`, body].join("\n")
      }
    }
    if (sub === "stop" || sub === "kill" || sub === "cancel") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /tasks stop <taskId>" }
      }
      const existing = runtime.getTask(targetId)
      if (!existing) {
        return { kind: "output", text: `Unknown background task '${targetId}'.` }
      }
      getStopTaskRunnerBox().current?.(runtime, targetId)
      return {
        kind: "output",
        text: `Stopping background task ${existing.id} (${existing.kind}: ${existing.label}).`
      }
    }
    return {
      kind: "output",
      text: "Usage: /tasks [list | tail <taskId> | stop <taskId>]"
    }
  },

  cron: (args, _raw, ctx) => {
    const scheduler = ctx.getCronScheduler?.()
    if (!scheduler) {
      return { kind: "output", text: "Cron scheduler is not available in this session." }
    }
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return { kind: "output", text: scheduler.formatList() }
    }
    if (sub === "delete" || sub === "del" || sub === "rm" || sub === "remove") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /cron delete <id>" }
      }
      const res = scheduler.deleteTask(targetId)
      if (!res.ok || !res.deleted) {
        return { kind: "output", text: res.error ?? `Scheduled task '${targetId}' not found.` }
      }
      return {
        kind: "output",
        text: `Deleted scheduled ${res.deleted.scope} task ${res.deleted.id} (${res.deleted.expression}).`
      }
    }
    return {
      kind: "output",
      text: "Usage: /cron [list | delete <id>]"
    }
  },

  workflows: (args, _raw, ctx) => {
    const workflowsDir = ctx.getWorkflowsDir()
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return {
        kind: "output",
        text: formatWorkflowRunsList(listWorkflowRuns({ workflowsDir }))
      }
    }
    if (sub === "inspect" || sub === "show" || sub === "view") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /workflows inspect <runId>" }
      }
      const inspection = inspectWorkflowRun(targetId, { workflowsDir })
      if (!inspection) {
        return { kind: "output", text: `Workflow run '${targetId}' not found.` }
      }
      return { kind: "output", text: formatWorkflowRunInspection(inspection) }
    }
    if (sub.startsWith("wf_")) {
      const inspection = inspectWorkflowRun(parts[0]!.trim(), { workflowsDir })
      if (!inspection) {
        return { kind: "output", text: `Workflow run '${parts[0]}' not found.` }
      }
      return { kind: "output", text: formatWorkflowRunInspection(inspection) }
    }
    return {
      kind: "output",
      text: "Usage: /workflows [list | inspect <runId>]"
    }
  },

  ...(cloudCapabilities.cloudEnabled
    ? {
        decision: (args, _raw, ctx) => {
          const raw = args.trim()
          const parts = raw.length > 0 ? raw.split(/\s+/) : []
          const sub = (parts[0] ?? "status").toLowerCase()
          const decisionStore = ctx.getDecisionStore()
          if (sub === "status") {
            return {
              kind: "output",
              text: formatDecisionStatus(
                ctx.getDecisionSettings(),
                ctx.getLastDecisionEndpoint(),
                decisionStore.getReceipts()
              )
            }
          }
          if (sub === "on" || sub === "enable") {
            ctx.setDecisionSettings({ enabled: true })
            return { kind: "output", text: "Nemotron-3.5-Decision gate enabled." }
          }
          if (sub === "off" || sub === "disable") {
            ctx.setDecisionSettings({ enabled: false })
            return { kind: "output", text: "Nemotron-3.5-Decision gate disabled." }
          }
          if (sub === "layout") {
            const arg = (parts[1] ?? "").toLowerCase()
            if (arg === "accuracy" || arg === "state_sees_own_question") {
              ctx.setDecisionSettings({ layout: "state_sees_own_question" })
              return { kind: "output", text: "Decision layout set to accuracy (state_sees_own_question)." }
            }
            if (arg === "throughput" || arg === "packed" || arg === "state_sees_no_questions") {
              ctx.setDecisionSettings({ layout: "state_sees_no_questions" })
              return {
                kind: "output",
                text: "Decision layout set to throughput (state_sees_no_questions)."
              }
            }
            if (arg === "all" || arg === "state_sees_all_questions") {
              ctx.setDecisionSettings({ layout: "state_sees_all_questions" })
              return { kind: "output", text: "Decision layout set to all (state_sees_all_questions)." }
            }
            return { kind: "output", text: DECISION_USAGE }
          }
          if (sub === "url") {
            const targetUrl = parts[1]?.trim()
            if (!targetUrl) return { kind: "output", text: DECISION_USAGE }
            if (targetUrl.toLowerCase() === "clear" || targetUrl.toLowerCase() === "auto") {
              ctx.setDecisionSettings({ explicitBaseUrl: undefined })
              return { kind: "output", text: "Cleared explicit decision URL (will auto-discover)." }
            }
            try {
              assertLocalPsionicEndpointUrl(targetUrl, { context: "/decision url" })
            } catch (err) {
              return {
                kind: "output",
                text: err instanceof Error ? err.message : String(err)
              }
            }
            ctx.setDecisionSettings({ explicitBaseUrl: targetUrl })
            return { kind: "output", text: `Decision endpoint URL set to ${targetUrl}.` }
          }
          if (sub === "receipts") {
            const receipts = decisionStore.getReceipts()
            if (receipts.length === 0) {
              return { kind: "output", text: "No decision receipts recorded in this session yet." }
            }
            const lines = receipts
              .slice(-12)
              .map(
                (r) =>
                  `${r.id} · ${r.kind} -> ${r.verdict} (${r.fallback ? "fallback" : `${r.model} · ${r.layout} · ${Math.round(r.latencyMs)}ms`})`
              )
            return { kind: "output", text: lines.join("\n") }
          }
          if (sub === "trace") {
            return {
              kind: "output",
              text: formatPolicyTraceTable(decisionStore.getManifest(), decisionStore.getSpans())
            }
          }
          if (sub === "manifest") {
            return {
              kind: "output",
              text: formatPolicyManifestSummary(decisionStore.getManifest())
            }
          }
          return { kind: "output", text: DECISION_USAGE }
        }
      }
    : {}),

  permissions: (args, _raw, ctx) => {
    const target = args.trim()
    if (target.length === 0) {
      return {
        kind: "output",
        text: [
          `Permission mode: ${formatPermissionModeLabel(ctx.getPermissionMode())}`,
          formatPermissionRulesSummary(ctx.getPermissionRules()),
          "Usage: /permissions auto | ask | manual | acceptEdits | dontAsk | bypassPermissions   (alias: /perm, or /bypass to toggle)"
        ].join("\n"),
        openModal: "permissions"
      }
    }
    const parsedMode = parseAgentPermissionMode(target)
    if (parsedMode !== undefined) {
      ctx.setPermissionMode(parsedMode)
      const effective = ctx.getPermissionMode()
      return {
        kind: "permission-changed",
        mode: effective,
        text: `Permission mode set to ${formatPermissionModeLabel(effective)}.`
      }
    }
    return {
      kind: "output",
      text: `Invalid permission mode '${target}'. Use: /permissions auto | ask | manual | acceptEdits | dontAsk | bypassPermissions`
    }
  },

  bypass: (args, _raw, ctx) => {
    const sub = args.trim().toLowerCase()
    const current = ctx.getPermissionMode()
    if (sub === "status") {
      return {
        kind: "output",
        text: `Bypass permissions is ${current === "bypassPermissions" ? "ON" : "OFF"} (current permission mode: ${formatPermissionModeLabel(current)}). Toggle with /bypass.`
      }
    }
    let desired: AgentPermissionMode
    if (sub.length === 0 || sub === "toggle") {
      desired = current === "bypassPermissions" ? "ask" : "bypassPermissions"
    } else if (sub === "on" || sub === "enable" || sub === "true" || sub === "1") {
      desired = "bypassPermissions"
    } else if (sub === "off" || sub === "disable" || sub === "false" || sub === "0") {
      desired = "ask"
    } else {
      return {
        kind: "output",
        text: `Invalid /bypass argument '${args.trim()}'. Usage: /bypass [on | off | status]`
      }
    }
    ctx.setPermissionMode(desired)
    const effective = ctx.getPermissionMode()
    return {
      kind: "permission-changed",
      mode: effective,
      text:
        effective === "bypassPermissions"
          ? `Bypass permissions ON (${formatPermissionModeLabel(effective)}). Run /bypass again to return to asking permissions.`
          : `Bypass permissions OFF (${formatPermissionModeLabel(effective)}). Run /bypass to re-enable.`
    }
  },

  hooks: (args, _raw, ctx) => {
    const sub = args.trim().toLowerCase()
    if (sub.length === 0 || sub === "status" || sub === "list") {
      return {
        kind: "output",
        text: ctx.formatHooksStatus(),
        ...(sub.length === 0 ? { openModal: "hooks" as const } : {})
      }
    }
    if (sub === "reload") {
      const reloaded = ctx.reloadHooks()
      const fileNote =
        reloaded.loadedFiles.length > 0
          ? ` from ${reloaded.loadedFiles.join(", ")}`
          : ""
      return {
        kind: "output",
        text: `Reloaded hooks snapshot v${reloaded.version}: ${reloaded.previousCount} -> ${reloaded.nextCount} active hook${reloaded.nextCount === 1 ? "" : "s"}${fileNote}.`
      }
    }
    return {
      kind: "output",
      text: "Usage: /hooks [status|reload]"
    }
  },

  "plugin-studio": (args, rawInput, ctx) => {
    const syncOutcome = ctx.executeSyncStudioCommand?.(args)
    if (syncOutcome) {
      return {
        kind: "output",
        text: syncOutcome.text
      }
    }
    return {
      kind: "plugin-studio-draft",
      rawInput: rawInput.trim() || `/plugin-studio ${args}`.trim()
    }
  },

  checkpoint: (args) => {
    const label = args.trim()
    return { kind: "checkpoint-save", label: label.length > 0 ? label : undefined }
  },

  checkpoints: () => ({ kind: "checkpoint-list" }),

  rewind: (args, _raw, ctx) => {
    const cmd = parseRewindArgs(args)
    if (cmd.kind === "help") {
      return { kind: "output", text: REWIND_USAGE }
    }
    if (cmd.kind === "error") {
      return { kind: "output", text: cmd.message }
    }
    if (cmd.kind === "list") {
      return { kind: "output", text: ctx.getTurnSnapshots().formatTurnList(ctx.cwd) }
    }
    if (cmd.kind === "checkpoint") {
      return {
        kind: "checkpoint-undo",
        checkpointId: cmd.checkpointId,
        mode: cmd.mode
      }
    }
    if (
      ctx.getTurnSnapshots().count() === 0 &&
      !cmd.explicitTarget &&
      cmd.mode !== "conversation-only"
    ) {
      return { kind: "checkpoint-undo", checkpointId: undefined, mode: cmd.mode }
    }
    const res = ctx.rewind({ selector: cmd.selector, mode: cmd.mode })
    return {
      kind: "rewind",
      mode: res.mode,
      ok: res.ok,
      text: res.message,
      targetTurn: res.targetTurn,
      rewoundTurns: res.rewoundTurns,
      restoredFiles: res.restoredFiles,
      removedFiles: res.removedFiles
    }
  },

  skills: (_args, _raw, ctx) => ({
    kind: "output",
    text: formatSkillsAndCommandsList(ctx.getSkills(), ctx.getCustomCommands()),
    openModal: "skills"
  }),

  "output-style": (args, _raw, ctx) => {
    const styles = ctx.getOutputStyles?.() ?? []
    const active = ctx.getActiveOutputStyle?.() ?? "default"
    const target = args.trim()
    const lower = target.toLowerCase()
    if (lower.length === 0 || lower === "list" || lower === "status") {
      return {
        kind: "output",
        text: formatOutputStylesList(styles, active),
        ...(lower.length === 0
          ? {
              openModal: "output-style" as const,
              modalPayload: { styles, activeStyle: active }
            }
          : {})
      }
    }
    if (!ctx.setOutputStyle) {
      return { kind: "output", text: "Output style switching is not available in this session." }
    }
    const normalized = lower === "reset" || lower === "off" ? "default" : target
    const res = ctx.setOutputStyle(normalized)
    return { kind: "output", text: res.message }
  },

  memory: (args, _raw, ctx) => {
    const text = handleMemorySlashCommand(ctx.getMemoryStore(), args, ctx.getWorkspaceSessionId())
    const verb = args.trim().split(/\s+/)[0]?.toLowerCase() ?? ""
    if (verb === "remember" || verb === "revise" || verb === "forget") {
      ctx.refreshMemoryPromptSection?.()
    }
    return {
      kind: "output",
      text,
      ...(args.trim().length === 0 ? { openModal: "memory" as const } : {})
    }
  },

  codemode: (args, _raw, ctx) => {
    const arg = args.trim().toLowerCase()
    if (arg === "status") {
      return {
        kind: "output",
        text: `Code Mode (\`${EXECUTE_BATCH_TOOL_NAME}\`) is ${ctx.isCodeModeEnabled() ? "ON" : "OFF"}. Toggle with /codemode [on|off].`
      }
    }
    const next =
      arg === "on" || arg === "enable"
        ? true
        : arg === "off" || arg === "disable"
          ? false
          : !ctx.isCodeModeEnabled()
    ctx.setCodeModeEnabled(next)
    return {
      kind: "output",
      text: next
        ? `Code Mode enabled — programmatic \`${EXECUTE_BATCH_TOOL_NAME}\` is now registered (every inner tool call remains gated by session permissions).`
        : `Code Mode disabled — \`${EXECUTE_BATCH_TOOL_NAME}\` removed from active tools.`
    }
  },

  ...(isWorkspaceTrustFeatureEnabled() ? { trust: TRUST_COMMAND_HANDLER } : {}),

  context: (_args, _raw, ctx) => {
    const endpoint = ctx.getEndpoint()
    const report: ContextBreakdownReport = ctx.getContextBreakdown
      ? ctx.getContextBreakdown()
      : calculateContextBreakdown({
          contextWindowTokens: resolveModelContextWindowTokens(endpoint),
          model: endpoint.model,
          provider: endpoint.provider,
          toolDefinitions: ctx.getVisibleTools().map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
            origin: t.origin
          })),
          skills: ctx
            .getSkills()
            .filter((s) => s.enabled !== false)
            .map((s) => ({
              name: s.name,
              description: s.description
            })),
          messages: ctx.getEstimatedContextTokens()
        })
    return {
      kind: "output",
      text: formatContextBreakdownText(report),
      openModal: "context",
      modalPayload: report
    }
  },

  doctor: (args, _raw, ctx) => {
    const trimmed = args.trim()
    const tokens = trimmed.split(/\s+/).filter((t) => t.length > 0)
    const json = tokens.includes("--json")
    const verbose = tokens.includes("--verbose") || tokens.includes("-v")
    const cached = ctx.getLastDoctorReport?.()
    const run = () => executeDoctorSlashCommand(ctx, trimmed)
    if (cached) {
      return {
        kind: "output",
        text: formatDoctorReport(cached, { json, verbose }),
        openModal: "doctor",
        ...(trimmed.length > 0 ? { modalArgs: trimmed } : {}),
        modalPayload: { report: cached, json, verbose, run }
      }
    }
    return {
      kind: "output",
      text: `Local Psionic diagnostics ready for ${ctx.cwd}. Run async check via modal or 'psionic-code doctor${verbose ? " --verbose" : ""}${json ? " --json" : ""}'.`,
      openModal: "doctor",
      ...(trimmed.length > 0 ? { modalArgs: trimmed } : {}),
      modalPayload: { json, verbose, run }
    }
  },

  init: (args, _raw, ctx) => {
    const existingCandidates = ["AGENTS.md", "PSIONIC.md", "CLAUDE.md"]
    const found = existingCandidates.filter((name) => fs.existsSync(path.join(ctx.cwd, name)))
    const targetFile = found[0] ?? "AGENTS.md"
    const extraGuidance = args.trim()
    const actionClause =
      found.length > 0
        ? `Update the existing '${targetFile}' (found: ${found.join(", ")}) while preserving accurate team rules`
        : `Create a crisp, practical 'AGENTS.md' at the workspace root (${ctx.cwd})`
    const lines = [
      `Analyze this repository (${ctx.cwd}) and ${actionClause}.`,
      "Inspect package manifests, build scripts, test runners, linters, directory layout, and architectural conventions.",
      "Include concise sections for: Project Overview, Build/Test/Check Commands, Key Directory Layout, and Coding Conventions/Invariants.",
      ...(extraGuidance.length > 0 ? [`Additional focus: ${extraGuidance}`] : [])
    ]
    return {
      kind: "prompt",
      prompt: lines.join("\n")
    }
  },

  btw: (args) => {
    const question = args.trim()
    if (question.length === 0) {
      return {
        kind: "output",
        text: "Usage: /btw <question> — ask an ephemeral side question against current context without modifying conversation history.",
        openModal: "btw"
      }
    }
    return {
      kind: "output",
      text: `Ephemeral side question (/btw): ${question}`,
      openModal: "btw",
      modalArgs: question,
      modalPayload: { question }
    }
  },

  cost: (_args, _raw, ctx) => {
    const stats = ctx.getStats()
    const endpoint = ctx.getEndpoint()
    const totalTokens = stats.totalInputTokens + stats.totalOutputTokens
    const cachedTokens = ctx.getCachedInputTokens?.() ?? 0
    const cacheTracker = ctx.getPromptCacheTracker?.()
    const cacheSummary = cacheTracker?.getSummary()
    const cachePct =
      stats.totalInputTokens > 0
        ? `${((cachedTokens / stats.totalInputTokens) * 100).toFixed(1)}%`
        : "0.0%"
    const durationMs = ctx.getSessionDurationMs?.() ?? 0
    const loc = collectLocalGitLocDelta(ctx.cwd)
    const lines: Array<string> = [
      `Local session usage (${endpoint.model} · ${endpoint.provider}):`,
      `  Turns:         ${stats.turns}`,
      `  Input tokens:  ${stats.totalInputTokens.toLocaleString("en-US")}`,
      `  Output tokens: ${stats.totalOutputTokens.toLocaleString("en-US")}`,
      `  Total tokens:  ${totalTokens.toLocaleString("en-US")}`,
      `  Cache hits:    ${cachedTokens.toLocaleString("en-US")} cached input tok (${cachePct})${
        cacheSummary && cacheSummary.totalTurns > 0
          ? ` · ${cacheSummary.cacheHits}/${cacheSummary.totalTurns} prefix hits`
          : ""
      }`,
      `  Duration:      ${formatDurationCompact(durationMs)}`
    ]
    if (loc) {
      lines.push(
        `  Workspace LOC: +${loc.added} / -${loc.removed} across ${loc.files} modified file${loc.files === 1 ? "" : "s"}`
      )
    } else {
      lines.push("  Workspace LOC: unavailable (not a git checkout)")
    }
    return {
      kind: "output",
      text: lines.join("\n")
    }
  },

  files: (_args, _raw, ctx) => {
    const cache = ctx.getFileStateCache?.()
    if (!cache) {
      return {
        kind: "output",
        text: "No files tracked in this session yet."
      }
    }
    const entries = [...cache.values()].sort((a, b) => b.readAtMs - a.readAtMs)
    if (entries.length === 0) {
      return {
        kind: "output",
        text: "No files currently tracked in the session context cache."
      }
    }
    const lines: Array<string> = [
      `Tracked session files (${entries.length}):`
    ]
    for (const entry of entries) {
      const rel = path.isAbsolute(entry.path) ? path.relative(ctx.cwd, entry.path) : entry.path
      const displayPath = rel.length > 0 && !rel.startsWith("..") ? rel : entry.path
      const op = entry.lastOp ?? "read"
      const sizeStr =
        entry.lineCount !== undefined
          ? `${entry.lineCount} lines`
          : `${entry.byteLength.toLocaleString("en-US")} B`
      const stale = cache.isStaleOnDisk(entry.path) ? " [modified on disk]" : ""
      lines.push(`  • ${displayPath}  (${op} · ${sizeStr})${stale}`)
    }
    return {
      kind: "output",
      text: lines.join("\n")
    }
  },

  rename: (args, _raw, ctx) => {
    const trimmed = args.trim()
    if (trimmed.length === 0) {
      if (ctx.autoGenerateSessionName) {
        const autoTitle = ctx.autoGenerateSessionName()?.trim()
        if (autoTitle) {
          return {
            kind: "output",
            text: `Renamed session to "${autoTitle}".`
          }
        }
      }
      const current = ctx.getSessionName?.()
      return {
        kind: "output",
        text: current
          ? `Session name: ${current}\nUsage: /rename <new-name>  (or '/rename --clear' to unset)`
          : "Session has no custom name.\nUsage: /rename <new-name>  (or '/rename --clear' to unset)"
      }
    }
    if (!ctx.setSessionName) {
      return { kind: "output", text: "Session renaming is not available in this session." }
    }
    const lower = trimmed.toLowerCase()
    if (lower === "clear" || lower === "--clear" || lower === "reset" || lower === "--reset") {
      ctx.setSessionName(undefined)
      const transcriptWriter = ctx.getTranscript() as
        | (SessionTranscriptWriter & {
            readonly recordSessionRename?: ((name: string | undefined) => void) | undefined
          })
        | undefined
      transcriptWriter?.recordSessionRename?.(undefined)
      return { kind: "output", text: "Cleared custom session name." }
    }
    const updated = ctx.setSessionName(trimmed)
    const transcriptWriter = ctx.getTranscript() as
      | (SessionTranscriptWriter & {
          readonly recordSessionRename?: ((name: string | undefined) => void) | undefined
        })
      | undefined
    transcriptWriter?.recordSessionRename?.(updated ?? trimmed)
    return {
      kind: "output",
      text: `Renamed session to "${updated ?? trimmed}".`
    }
  },

  "add-dir": (args, _raw, ctx) => {
    const target = args.trim()
    if (target.length === 0) {
      const dirs = ctx.getAdditionalDirs?.() ?? []
      if (dirs.length === 0) {
        return {
          kind: "output",
          text: `Primary workspace: ${ctx.cwd}\nAdditional directories: (none)\nUsage: /add-dir <directory-path>`
        }
      }
      return {
        kind: "output",
        text: [
          `Primary workspace: ${ctx.cwd}`,
          `Additional directories (${dirs.length}):`,
          ...dirs.map((d) => `  • ${d}`),
          "Usage: /add-dir <directory-path>"
        ].join("\n")
      }
    }
    if (!ctx.addDirectory) {
      return { kind: "output", text: "Adding secondary workspace directories is not available in this session." }
    }
    const res = ctx.addDirectory(target)
    if (!res.ok) {
      return { kind: "output", text: res.error ?? `Failed to add directory '${target}'.` }
    }
    if (res.alreadyAdded) {
      return { kind: "output", text: `Directory already authorized: ${res.path}` }
    }
    return { kind: "output", text: `Authorized additional workspace directory: ${res.path}` }
  },

  copy: (args, _raw, ctx) => {
    const response = ctx.getLastAssistantResponse?.()
    if (!response || response.trim().length === 0) {
      return {
        kind: "output",
        text: "No assistant response available to copy yet.",
        openModal: "copy"
      }
    }
    const blocks = extractFencedCodeBlocks(response)
    const trimmed = args.trim()
    const lower = trimmed.toLowerCase()
    if (lower === "code" && blocks.length > 0) {
      const first = blocks[0]!
      return {
        kind: "output",
        text: `Ready to copy code block #1 (${first.language}, ${first.lineCount} lines, ${first.content.length} chars).`,
        openModal: "copy",
        modalArgs: trimmed,
        modalPayload: { response, codeBlocks: blocks, selectedBlockIndex: 0 }
      }
    }
    const numericIdx = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : Number.NaN
    if (Number.isInteger(numericIdx) && numericIdx >= 1 && numericIdx <= blocks.length) {
      const picked = blocks[numericIdx - 1]!
      return {
        kind: "output",
        text: `Ready to copy code block #${picked.index} (${picked.language}, ${picked.lineCount} lines, ${picked.content.length} chars).`,
        openModal: "copy",
        modalArgs: trimmed,
        modalPayload: { response, codeBlocks: blocks, selectedBlockIndex: numericIdx - 1 }
      }
    }
    return {
      kind: "output",
      text: `Ready to copy last assistant response (${response.length} chars${
        blocks.length > 0 ? `, ${blocks.length} fenced code block${blocks.length === 1 ? "" : "s"}` : ""
      }).`,
      openModal: "copy",
      ...(trimmed.length > 0 ? { modalArgs: trimmed } : {}),
      modalPayload: { response, codeBlocks: blocks }
    }
  },

  keybindings: (args, _raw, ctx) => {
    const homeDir = ctx.getHomeDir?.() ?? os.homedir()
    const filePath = resolveKeybindingsFilePath(homeDir)
    const sub = args.trim().toLowerCase()
    if (sub === "path") {
      return {
        kind: "output",
        text: filePath
      }
    }
    if (sub === "init" || sub === "scaffold") {
      if (fs.existsSync(filePath)) {
        return {
          kind: "output",
          text: `Keybindings file already exists at ${filePath}.`,
          openModal: "keybindings",
          modalPayload: { filePath, existed: true }
        }
      }
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
      fs.writeFileSync(filePath, getDefaultKeybindingsTemplate(), { encoding: "utf8", mode: 0o600 })
      return {
        kind: "output",
        text: `Created keybindings template at ${filePath}.`,
        openModal: "keybindings",
        modalPayload: { filePath, created: true }
      }
    }
    const loaded = loadUserKeybindings(homeDir)
    const exists = loaded.exists
    const lines: Array<string> = [
      `Keybindings file: ${filePath} (${exists ? "present" : "not created yet — run '/keybindings init' to scaffold"})`,
      `Custom bindings:  ${loaded.overrides.length}`,
      ...(loaded.warnings.length > 0
        ? [
            `Warnings (${loaded.warnings.length}):`,
            ...loaded.warnings.slice(0, 6).map((w) => `  ! ${w.message}`)
          ]
        : ["Status:           OK (no keybinding conflicts)"])
    ]
    return {
      kind: "output",
      text: lines.join("\n"),
      openModal: "keybindings",
      modalPayload: {
        filePath,
        exists,
        bindingCount: loaded.overrides.length,
        warnings: loaded.warnings
      }
    }
  },

  team: (args, _raw, ctx) => {
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase() ?? ""
    const homeDir = ctx.getHomeDir?.()
    const teamsRootDir = ctx.getTeamManager?.()?.mailbox.teamsDir
    const teamPathOptions = {
      homeDir,
      ...(teamsRootDir ? { teamsRootDir } : {})
    }
    if (sub === "create" && parts[1]) {
      try {
        const created = createLocalTeamConfig(
          {
            name: parts[1],
            description: parts.slice(2).join(" ") || undefined
          },
          teamPathOptions
        )
        return {
          kind: "output",
          text: `Created team '${created.config.name}' (${created.configPath}).`
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        return {
          kind: "output",
          text: `Failed to create team: ${detail}`
        }
      }
    }
    const teams = listLocalTeams(teamPathOptions)
    const dagTasks = ctx.getTaskDagStore?.().list() ?? []
    const lines: Array<string> = [
      `Teams (${teams.length} local team${teams.length === 1 ? "" : "s"}, ${dagTasks.length} DAG task${dagTasks.length === 1 ? "" : "s"}):`
    ]
    if (teams.length === 0) {
      lines.push("  (no local teams — create one with /team create <name> or the team_create tool)")
    } else {
      for (const team of teams) {
        lines.push(
          `  • ${team.name} (${team.members.length} member${team.members.length === 1 ? "" : "s"})${team.description ? ` — ${team.description}` : ""}`
        )
      }
    }
    return {
      kind: "output",
      text: lines.join("\n"),
      ...(sub.length === 0 ? { openModal: "team" as const } : {})
    }
  },

  stats: (_args, _raw, ctx) => {
    const report = aggregateLocalStats({
      homeDir: ctx.getHomeDir?.()
    })
    return {
      kind: "output",
      text: buildStatsModalSummaryText(report),
      openModal: "stats",
      modalPayload: report
    }
  },

  "terminal-setup": () => {
    const envInfo = detectTerminalEnvironment()
    const lines = [
      `Terminal detected: ${envInfo.displayName} (${envInfo.id})`,
      `Kitty keyboard:    ${envInfo.supportsKittyKeyboard ? "supported" : "fallback"}`,
      `Truecolor / OSC 8: ${envInfo.supportsTruecolor ? "truecolor" : "256/16"} · OSC 8 ${envInfo.supportsOsc8 ? "supported" : "limited"}`,
      `Platform:          ${process.platform}`,
      "Open in TUI to run the interactive /terminal-setup configuration wizard."
    ]
    return {
      kind: "output",
      text: lines.join("\n"),
      openModal: "terminal-setup",
      modalPayload: envInfo
    }
  },

  version: (_args, _raw, ctx) => {
    const ep = ctx.getEndpoint()
    const bunGlobal = (globalThis as unknown as { readonly Bun?: { readonly version?: string } }).Bun
    const runtime =
      typeof bunGlobal?.version === "string"
        ? `Bun ${bunGlobal.version}`
        : `Node ${process.versions.node}`
    const profile =
      typeof __PSIONIC_BUILD_PROFILE__ !== "undefined" && __PSIONIC_BUILD_PROFILE__
        ? __PSIONIC_BUILD_PROFILE__
        : "local-psionic"
    return {
      kind: "output",
      text: [
        `${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION}`,
        `Profile:  ${profile}`,
        `Runtime:  ${runtime} (${process.platform}/${process.arch})`,
        `Model:    ${ep.model} (${ep.provider})`
      ].join("\n")
    }
  },

  "release-notes": () => {
    const lines = [
      `Psionic Code v${PSIONIC_CODE_VERSION} — What's New`,
      "────────────────────────────────────────",
      "Highlights:",
      "  • v0.2 RC Closure Pack (RC-01..RC-12) — hardened shell AST security, deferred built-in tool discovery with 0 MCP servers, settingsCascade + 7 lifecycle hooks + speculative/mid-turn compaction, headless --json-schema, 8-preset --theme, live /config /permissions /agents /hooks /tasks /tui classic, /undo ghost-turn rewind, Ctrl+Z suspend, and Ctrl+X Ctrl+F global search.",
      "  • PQ4A + DFlash2 Only (Required) — 100% Local Psionic PQ4A inference on 127.0.0.1:8093 with DFlash2 speculative decoding; Inkling, Decision-8B, and all other non-PQ4A models removed from v0.2.",
      "  • Full Coding-Agent Tool Surface & Session Continuity — restored agent (subagents), webfetch, websearch, and todowrite/todoread on the KV-cache-stable 12-tool PQ4A wire surface, persisted headless -p transcripts for export latest / --continue / --fork-session / --session-id, and removed the 3s non-TTY stdin wait on -p prompts.",
      "  • Reliable TUI & CLI Runtime — fixed TUI exit hangs on /exit & Ctrl+C x2, added Ctrl+D empty-composer exit, fixed live footer ctx % meter (system prompt + tools + observed tokens + effective window), and fixed ACP stdio EOF request draining.",
      "  • Cross-Platform Terminal Polish — replaced 24 Linux missing-font tofu glyphs, fixed WelcomeCard live model updates, and added automatic post-tool malformed XML tool-call recovery.",
      "  • Interactive Modals — 3-tab /config, /model effort slider, 5-tab /permissions, /tasks, /diff, /copy, /resume, /context 10x10 grid, /doctor, ? shortcut overlay, /btw, /mcp, /hooks, /agents, /skills, /memory, /team, /export, /stats, /terminal-setup.",
      "  • Local Productivity — Task DAG board, Jupyter notebook tools, bundled skills, and shell completions."
    ]
    return {
      kind: "output",
      text: lines.join("\n")
    }
  },

  feedback: (args, _raw, ctx) => {
    const summary = args.trim()
    const ep = ctx.getEndpoint()
    const stats = ctx.getStats()
    const title = encodeURIComponent(
      summary.length > 0 ? `[psionic-code] ${summary}` : "[psionic-code] Feedback / Bug Report"
    )
    const body = encodeURIComponent(
      [
        "### Summary",
        summary.length > 0 ? summary : "(describe the issue or feedback here)",
        "",
        "### Local Environment (Redacted — Zero Telemetry Sent)",
        `- Version: ${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION}`,
        `- Platform: ${process.platform} (${process.arch})`,
        `- Model: ${ep.model} (${ep.provider})`,
        `- Turns in session: ${stats.turns}`,
        `- Permission mode: ${ctx.getPermissionMode()}`
      ].join("\n")
    )
    const issueUrl = `https://github.com/OpenAgentsInc/openagents/issues/new?title=${title}&body=${body}`
    return {
      kind: "output",
      text: [
        "Local Feedback & Bug Report (zero automatic telemetry sent):",
        `  Version:    ${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION}`,
        `  Platform:   ${process.platform}/${process.arch}`,
        `  Model:      ${ep.model} (${ep.provider})`,
        ...(summary.length > 0 ? [`  Summary:    ${summary}`] : []),
        "",
        `Open GitHub issue: ${issueUrl}`
      ].join("\n")
    }
  },

  color: (args, _raw, ctx) => {
    const target = args.trim().toLowerCase()
    const current = ctx.getSessionColor?.() ?? "default"
    if (target.length === 0 || target === "list" || target === "status") {
      return {
        kind: "output",
        text: [
          `Session accent color: ${current}`,
          `Available: ${ALLOWED_SESSION_COLORS.join(", ")}`,
          "Usage: /color <default|cyan|violet|emerald|amber|rose|blue>"
        ].join("\n"),
        ...(target.length === 0 ? { openModal: "color" as const } : {}),
        modalPayload: { current, options: ALLOWED_SESSION_COLORS }
      }
    }
    if ((ALLOWED_SESSION_COLORS as ReadonlyArray<string>).includes(target)) {
      const next = (ctx.setSessionColor?.(target as SessionAccentColor) ?? target) as SessionAccentColor
      return {
        kind: "output",
        text: `Session accent color set to '${next}'.`,
        modalPayload: { current: next, options: ALLOWED_SESSION_COLORS }
      }
    }
    return {
      kind: "output",
      text: `Invalid color '${target}'. Allowed: ${ALLOWED_SESSION_COLORS.join(", ")}.`
    }
  },

  ...(typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" &&
  __PSIONIC_FEATURE_WALLET__ &&
  walletCapabilities.walletEnabled
    ? {
        wallet: (args: string) =>
          walletCapabilities.handleSlashCommand(args) ?? {
            kind: "output" as const,
            text: ""
          }
      }
    : {}),

  continue: (args) => {
    const trimmed = args.trim()
    return {
      kind: "prompt",
      prompt:
        trimmed.length > 0
          ? `Continue from the previous checkpoint with a fresh watchdog budget: ${trimmed}`
          : "Continue from the previous checkpoint with a fresh watchdog budget: pivot past the repeating failure and take the next concrete edit or targeted check."
    }
  },

  ...(cloudCapabilities.remoteEnabled
    ? {
        "remote-control": (args: string, _raw: string, ctx: CommandSessionAdapter): SlashActionResult =>
          executeRemoteControlSlashCommand(args, ctx)
      }
    : {})
}
