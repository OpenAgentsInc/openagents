import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { foldConvexSnapshotToSessionSnapshot } from "../client/queries/SessionStream.ts"
import type { SessionSnapshotPayload as ConvexSessionSnapshotPayload } from "../client/services/SharedSyncNormalizer.ts"
import { createAcpSandboxDriver } from "../sandbox/acp-sandbox-driver.ts"
import { createEffuseWebSyncRuntime, dispatchEffuseSyncRpc } from "../server/createServerLayer.ts"
import { WorkerBackend, type AttachedWorkerSession } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { resolveMessageActivity } from "@openagentsinc/shared/activity-fold.ts"
import {
  CC_EV_APPROVAL,
  CC_EV_CANCELLED,
  CC_EV_COMPLETED,
  CC_EV_FAILED,
  CC_EV_STARTED,
  CC_EV_TEXT_DELTA,
  CC_EV_THINKING_DELTA,
  CC_EV_TOOL_PROGRESS,
  CC_EV_TOOL_RESULT,
  CC_EV_USAGE,
  foldCloudEventsToSnapshot,
  type CloudChatEvent
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  canonicalEventToWorkerCompatLines,
  createAcpNormalizer,
  createClaudeStreamNormalizer,
  createCodexAppServerNormalizer,
  createTurnLifecycleSettler,
  normalizeOaWorkerLine,
  parseUsageLimitFromCloudEvent,
  type CanonicalCloudEventInput
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import { parseWorkerLine, type WorkerEvent } from "@openagentsinc/shared/wire.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE_DIR = path.join(__dirname, "fixtures", "provider-replay")

const aliceIdentity = {
  subject: "acct_alice_replay_01",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_alice_replay_1",
  trust: "L2",
  orgId: "org_openagents"
}

const readFixtureLines = (fileName: string): ReadonlyArray<string> =>
  fs
    .readFileSync(path.join(FIXTURE_DIR, fileName), "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

const FIXED_BASE_NOW_MS = 1_794_400_000_000

const makeDeterministicClock = (startMs = FIXED_BASE_NOW_MS): (() => number) => {
  let tick = 0
  return () => {
    tick += 1
    return startMs + tick * 10
  }
}

type ReplayHarness =
  | "oa-worker"
  | "claude-code"
  | "codex-app-server"
  | "gemini-acp"
  | "antigravity-acp"

const replayFixtureNormalized = (
  harness: ReplayHarness,
  fileName: string,
  opts?: { readonly startMs?: number | undefined }
): {
  readonly rawEvents: ReadonlyArray<CanonicalCloudEventInput>
  readonly settledEvents: ReadonlyArray<CanonicalCloudEventInput>
  readonly settlerSettled: boolean
  readonly openToolsAtEnd: number
  readonly pendingApprovalsAtEnd: number
  readonly claudeCtrlReqId?: string | undefined
  readonly codexApprovalRef?: { readonly rpcId: string | number; readonly method: string; readonly ticket: number } | undefined
  readonly acpPermissionRef?: { readonly rpcId: string | number; readonly ticket: number } | undefined
} => {
  const lines = readFixtureLines(fileName)
  const now = makeDeterministicClock(opts?.startMs ?? FIXED_BASE_NOW_MS)
  const settler = createTurnLifecycleSettler()
  const rawEvents: Array<CanonicalCloudEventInput> = []
  const settledEvents: Array<CanonicalCloudEventInput> = []

  let claudeCtrlReqId: string | undefined
  let codexApprovalRef:
    | { readonly rpcId: string | number; readonly method: string; readonly ticket: number }
    | undefined
  let acpPermissionRef: { readonly rpcId: string | number; readonly ticket: number } | undefined

  if (harness === "oa-worker") {
    for (const line of lines) {
      const normalized = normalizeOaWorkerLine(line, { now })
      rawEvents.push(...normalized)
      settledEvents.push(...settler.observeMany(normalized))
    }
  } else if (harness === "claude-code") {
    const normalizer = createClaudeStreamNormalizer({ provider: "anthropic", now })
    for (const line of lines) {
      const normalized = normalizer.pushLine(line)
      rawEvents.push(...normalized)
      settledEvents.push(...settler.observeMany(normalized))
    }
    claudeCtrlReqId = normalizer.resolveControlRequestId(1)
  } else if (harness === "codex-app-server") {
    const normalizer = createCodexAppServerNormalizer({ provider: "openai", now })
    for (const line of lines) {
      const normalized = normalizer.pushLine(line)
      rawEvents.push(...normalized)
      settledEvents.push(...settler.observeMany(normalized))
    }
    codexApprovalRef = normalizer.resolveApprovalRequest(1)
  } else {
    const normalizer = createAcpNormalizer(harness, { provider: "google", now })
    for (const line of lines) {
      const normalized = normalizer.pushLine(line)
      rawEvents.push(...normalized)
      settledEvents.push(...settler.observeMany(normalized))
    }
    const perm = normalizer.resolvePermissionRequest(1)
    if (perm) {
      acpPermissionRef = { rpcId: perm.rpcId, ticket: perm.ticket }
    }
  }

  return {
    rawEvents,
    settledEvents,
    settlerSettled: settler.isSettled(),
    openToolsAtEnd: settler.getOpenTools().length,
    pendingApprovalsAtEnd: settler.getPendingApprovals().length,
    claudeCtrlReqId,
    codexApprovalRef,
    acpPermissionRef
  }
}

const toCloudEvents = (
  conversationId: string,
  turnId: string,
  model: string,
  inputs: ReadonlyArray<CanonicalCloudEventInput>
): Array<CloudChatEvent> =>
  inputs.map((ev, idx) => ({
    eventId: idx + 1,
    conversation: conversationId,
    turn: turnId,
    sequence: idx + 1,
    kind: ev.kind,
    text: ev.text ?? "",
    toolId: ev.toolId ?? "",
    toolName: ev.toolName ?? "",
    toolArgs: ev.toolArgs ?? "",
    diff: ev.diff ?? "",
    failed: ev.failed ?? false,
    approvalStatus: ev.approvalStatus ?? "",
    ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
    ...(ev.question !== undefined ? { question: ev.question } : {}),
    ...(ev.options !== undefined ? { options: [...ev.options] } : {}),
    compute: "sandbox",
    model,
    costMsat: 0,
    sourceDevice: "sandbox",
    workspace: "/workspace/openagents.com",
    usage: ev.usage ?? null,
    stopReason: ev.stopReason ?? "",
    createdAtMs: ev.createdAtMs ?? FIXED_BASE_NOW_MS + idx * 10
  }))

const ALL_FIXTURE_SPECS: ReadonlyArray<{
  readonly file: string
  readonly harness: ReplayHarness
  readonly model: string
}> = [
  {
    file: "oa-worker-streaming-tools-approval-steer.ndjson",
    harness: "oa-worker",
    model: "google/gemini-4-neon"
  },
  {
    file: "oa-worker-usage-limit.ndjson",
    harness: "oa-worker",
    model: "google/gemini-4-neon"
  },
  {
    file: "oa-worker-interrupted-error.ndjson",
    harness: "oa-worker",
    model: "google/gemini-4-neon"
  },
  {
    file: "claude-code-streaming-tools-approval.ndjson",
    harness: "claude-code",
    model: "anthropic/claude-sonnet-4-6"
  },
  {
    file: "claude-code-usage-limit.ndjson",
    harness: "claude-code",
    model: "anthropic/claude-sonnet-4-6"
  },
  {
    file: "claude-code-interrupted-error.ndjson",
    harness: "claude-code",
    model: "anthropic/claude-sonnet-4-6"
  },
  {
    file: "codex-app-server-streaming-tools-approval.ndjson",
    harness: "codex-app-server",
    model: "openai/gpt-5.4"
  },
  {
    file: "codex-app-server-usage-limit.ndjson",
    harness: "codex-app-server",
    model: "openai/gpt-5.4"
  },
  {
    file: "codex-app-server-interrupted.ndjson",
    harness: "codex-app-server",
    model: "openai/gpt-5.4"
  },
  {
    file: "gemini-acp-streaming-tools-approval.ndjson",
    harness: "gemini-acp",
    model: "google/gemini-2.5-pro"
  },
  {
    file: "antigravity-acp-question-usage-limit.ndjson",
    harness: "antigravity-acp",
    model: "google/gemini-4-neon"
  },
  {
    file: "gemini-acp-interrupted-error.ndjson",
    harness: "gemini-acp",
    model: "google/gemini-2.5-pro"
  }
]

describe("Multi-Provider Recorded NDJSON Replay Corpus (#39)", () => {
  it("validates every recorded NDJSON fixture is valid JSON, sanitized (zero secrets), and deterministically normalized", () => {
    const onDisk = fs
      .readdirSync(FIXTURE_DIR)
      .filter((f) => f.endsWith(".ndjson"))
      .sort()
    const declared = ALL_FIXTURE_SPECS.map((s) => s.file).sort()
    expect(onDisk).toEqual(declared)

    for (const spec of ALL_FIXTURE_SPECS) {
      const lines = readFixtureLines(spec.file)
      expect(lines.length).toBeGreaterThanOrEqual(3)
      for (const line of lines) {
        expect(() => JSON.parse(line)).not.toThrow()
        // Sanitized corpus invariant: fixtures must contain zero real secrets
        expect(redactProviderSecrets(line)).toBe(line)
      }

      // Replay twice with deterministic clock -> byte-for-byte identical output
      const first = replayFixtureNormalized(spec.harness, spec.file)
      const second = replayFixtureNormalized(spec.harness, spec.file)
      expect(first.settledEvents).toEqual(second.settledEvents)
      expect(first.settlerSettled).toBe(true)
      expect(first.openToolsAtEnd).toBe(0)
      expect(first.pendingApprovalsAtEnd).toBe(0)
    }
  })

  it("replays oa-worker fixtures through normalizer, activity-fold, and live SessionHub (ask vs permit, steer, usage limit, error settlement)", async () => {
    // 1. Normalized + folded replay of full lifecycle
    const full = replayFixtureNormalized("oa-worker", "oa-worker-streaming-tools-approval-steer.ndjson")
    expect(full.settledEvents.some((e) => e.kind === CC_EV_THINKING_DELTA)).toBe(true)
    expect(full.settledEvents.some((e) => e.kind === CC_EV_TOOL_PROGRESS)).toBe(true)
    expect(full.settledEvents.some((e) => e.kind === CC_EV_TOOL_RESULT && e.toolName === "Read" && e.failed === true)).toBe(true)
    const permitEv = full.settledEvents.find(
      (e) => e.kind === CC_EV_APPROVAL && e.approvalStatus === "requested"
    )
    expect(permitEv?.ticket).toBe(11)
    expect(permitEv?.options).toEqual(["allow_once", "allow_session"])

    // Verify usage limit extraction + open-tool settlement on oa-worker-usage-limit
    const ul = replayFixtureNormalized("oa-worker", "oa-worker-usage-limit.ndjson")
    const ulSettledTool = ul.settledEvents.find((e) => e.kind === CC_EV_TOOL_RESULT && e.failed === true)
    expect(ulSettledTool?.toolArgs).toBe("pnpm verify")
    const ulTerminal = ul.settledEvents[ul.settledEvents.length - 1]!
    expect(ulTerminal.kind).toBe(CC_EV_FAILED)
    expect(ulTerminal.stopReason).toBe("usage_limit")
    expect(parseUsageLimitFromCloudEvent(ulTerminal)?.resetAtMs).toBe(1_794_500_000_000)

    // Verify open tool + pending permit are BOTH settled before failed terminal event
    const errReplay = replayFixtureNormalized("oa-worker", "oa-worker-interrupted-error.ndjson")
    const tailKinds = errReplay.settledEvents.slice(-3).map((e) => e.kind)
    expect(tailKinds).toEqual([CC_EV_APPROVAL, CC_EV_TOOL_RESULT, CC_EV_FAILED])
    expect(errReplay.settledEvents[errReplay.settledEvents.length - 3]?.approvalStatus).toBe("denied")

    // 2. Live SessionHub replay driving startTurn -> ask (NOT waiting_approval) -> permit (waiting_approval) -> approve -> steer -> ended
    let emitToHub: ((ev: WorkerEvent) => void) | null = null
    const recordedCommands: Array<string> = []
    const mockBackend = WorkerBackend.of({
      mode: "local_worker",
      health: () =>
        Effect.succeed({
          mode: "local_worker",
          controlPlaneOk: true,
          worker: { binary: "replay-mock", source: "mock", ready: true, label: "Replay Mock" }
        }),
      attach: (opts) => {
        emitToHub = opts.onEvent
        const attached: AttachedWorkerSession = {
          mode: "local_worker",
          pid: 4242,
          sandboxId: null,
          sendTask: () => Effect.sync(() => { recordedCommands.push("task") }),
          sendAnswer: (req) => Effect.sync(() => { recordedCommands.push(`answer:${req.ticket}:${req.answer}`) }),
          sendSteer: (req) => Effect.sync(() => { recordedCommands.push(`steer:${req.steer}`) }),
          sendStop: () => Effect.sync(() => { recordedCommands.push("stop") })
        }
        return Effect.succeed(attached)
      }
    })

    const hubLayer = SessionHub.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(SessionEventStore.layerMemory, Layer.succeed(WorkerBackend, mockBackend))
      )
    )

    const lines = readFixtureLines("oa-worker-streaming-tools-approval-steer.ndjson")
    const parsedWorkerEvents = lines
      .map((line) => parseWorkerLine(line))
      .filter((ev): ev is WorkerEvent => ev !== null)

    // Unknown future_telemetry_v9 line MUST be ignored forward-compatibly
    expect(lines.some((l) => l.includes("future_telemetry_v9"))).toBe(true)
    expect(parsedWorkerEvents.length).toBe(lines.length - 1)

    const finalHubSnap = await Effect.runPromise(
      Effect.gen(function*() {
        const hub = yield* SessionHub
        const ctx = { accountId: "acct_replay_hub", accountKind: "person" as const }
        const sessionId = "11111111-1111-4111-8111-111111111139"

        yield* hub.startTurn(sessionId, { task: "Audit wire budgets and run checks" }, ctx)
        assert(emitToHub !== null)

        for (const ev of parsedWorkerEvents) {
          emitToHub(ev)
          if (ev.kind === "ask") {
            // Non-blocking MWW_ASK MUST NOT enter waiting_approval
            const snapAtAsk = yield* hub.getSnapshot(sessionId, ctx)
            expect(snapAtAsk.status).toBe("running")
            expect(snapAtAsk.pendingPermit).toBeNull()
          } else if (ev.kind === "permit") {
            // Blocking MWW_PERMIT MUST enter waiting_approval with exact options
            const snapAtPermit = yield* hub.getSnapshot(sessionId, ctx)
            expect(snapAtPermit.status).toBe("waiting_approval")
            expect(snapAtPermit.pendingPermit?.ticket).toBe(11)
            expect(snapAtPermit.pendingPermit?.options).toEqual(["allow_once", "allow_session"])
            // User approves via SessionHub.approve
            yield* hub.approve(sessionId, { ticket: 11, answer: true, option: "allow_once" }, ctx)
            const snapAfterApprove = yield* hub.getSnapshot(sessionId, ctx)
            expect(snapAfterApprove.status).toBe("running")
            expect(snapAfterApprove.pendingPermit).toBeNull()
          }
        }

        return yield* hub.getSnapshot(sessionId, ctx)
      }).pipe(Effect.provide(hubLayer))
    )

    expect(recordedCommands).toContain("task")
    expect(recordedCommands).toContain("answer:11:true")
    expect(finalHubSnap.status).toBe("ready")
    expect(finalHubSnap.title).toBe("Wire Budget Audit")
    expect(finalHubSnap.todos).toHaveLength(2)
    expect(finalHubSnap.stats?.outputTokens).toBe(84)
    expect(finalHubSnap.stats?.ttftMs).toBe(145)
    // Steer splits the turn cleanly: initial user + pre-steer assistant + steer user + final assistant
    expect(finalHubSnap.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant"
    ])
    const preSteerAssistant = finalHubSnap.messages[1]!
    const preSteerActivity = resolveMessageActivity(preSteerAssistant)
    expect(preSteerActivity.some((a) => a.kind === "said")).toBe(true)
    expect(preSteerActivity.some((a) => a.kind === "view" && a.found === true)).toBe(true)
    expect(preSteerActivity.some((a) => a.kind === "view" && a.found === false)).toBe(true)
    expect(preSteerActivity.some((a) => a.kind === "command" && a.exit === 0 && a.running === false)).toBe(true)
    const postSteerAssistant = finalHubSnap.messages[3]!
    expect(postSteerAssistant.text).toBe(
      "All wire-budget checks passed. Sidebar and overview row caps are verified."
    )
    expect(postSteerAssistant.streaming).toBe(false)
    expect(postSteerAssistant.ending).toBe("finished")
  })

  it("replays claude-code, codex-app-server, gemini-acp, and antigravity-acp fixtures with exact deduplication, ACP purity, usage limits, and SessionHub compat parity", async () => {
    // 1. Claude Code: stream_event vs assistant dedupe + nested subagent isolation + control_request
    const claudeFull = replayFixtureNormalized(
      "claude-code",
      "claude-code-streaming-tools-approval.ndjson"
    )
    expect(claudeFull.claudeCtrlReqId).toBe("ctrl_req_claude_01")
    const claudeFold = foldCloudEventsToSnapshot(
      "cnv_claude_full",
      null,
      toCloudEvents("cnv_claude_full", "trn_claude_1", "anthropic/claude-sonnet-4-6", [
        { kind: CC_EV_STARTED, text: "Check repo", createdAtMs: FIXED_BASE_NOW_MS },
        ...claudeFull.settledEvents
      ]),
      { defaultCwd: "/workspace/openagents.com", nowMs: FIXED_BASE_NOW_MS + 5_000 }
    )
    expect(claudeFold.status).toBe("ready")
    expect(claudeFold.pendingPermit).toBeNull()
    const claudeAssistant = claudeFold.messages.find((m) => m.role === "assistant")!
    // Must NOT duplicate thinking or text from the `assistant` snapshot frame, and MUST exclude nested subagent text!
    expect(claudeAssistant.thinking).toBe(
      "Inspecting transfer budget module before running typecheck."
    )
    expect(claudeAssistant.text).not.toContain("NESTED_SUBAGENT_MUST_NOT_LEAK")
    expect(claudeAssistant.text).toBe(
      "Repository status is clean and transfer budgets are verified."
    )
    const claudeActivity = resolveMessageActivity(claudeAssistant)
    expect(claudeActivity.some((a) => a.kind === "said" && a.text === "Checking repository status now.")).toBe(true)
    expect(claudeAssistant.tools.some((t) => t.kind === "command" && t.command === "git status --short")).toBe(true)
    expect(claudeAssistant.tools.some((t) => t.kind === "view" && t.path === "src/shared/transfer-budget.ts")).toBe(true)

    // Claude Code usage limit caches epoch seconds -> ms & deduplicates trailing error result
    const claudeUl = replayFixtureNormalized("claude-code", "claude-code-usage-limit.ndjson")
    const claudeUlTerminals = claudeUl.settledEvents.filter(
      (e) => e.kind === CC_EV_FAILED || e.kind === CC_EV_COMPLETED || e.kind === CC_EV_CANCELLED
    )
    expect(claudeUlTerminals).toHaveLength(1)
    expect(parseUsageLimitFromCloudEvent(claudeUlTerminals[0]!)?.resetAtMs).toBe(1_794_510_000_000)

    // Claude Code aborted_tools settles open tool + approval before cancelled
    const claudeAbort = replayFixtureNormalized(
      "claude-code",
      "claude-code-interrupted-error.ndjson"
    )
    expect(claudeAbort.settledEvents.slice(-3).map((e) => e.kind)).toEqual([
      CC_EV_APPROVAL,
      CC_EV_TOOL_RESULT,
      CC_EV_CANCELLED
    ])

    // 2. Codex App Server: JSON-RPC tools, unified diff, approval ref, usage limits, interrupt
    const codexFull = replayFixtureNormalized(
      "codex-app-server",
      "codex-app-server-streaming-tools-approval.ndjson"
    )
    expect(codexFull.codexApprovalRef).toEqual({
      rpcId: 101,
      method: "item/commandExecution/requestApproval",
      ticket: 1
    })
    const codexDiffTool = codexFull.settledEvents.find(
      (e) => e.kind === CC_EV_TOOL_RESULT && e.toolName === "Edit"
    )
    expect(codexDiffTool?.diff).toContain("+maxRows: 200")
    const codexUsage = codexFull.settledEvents.find((e) => e.kind === CC_EV_USAGE)
    expect(codexUsage?.usage?.output).toBe(72)
    expect(codexUsage?.usage?.reasoning).toBe(96)

    const codexUl = replayFixtureNormalized("codex-app-server", "codex-app-server-usage-limit.ndjson")
    const codexUlLast = codexUl.settledEvents[codexUl.settledEvents.length - 1]!
    expect(codexUlLast.kind).toBe(CC_EV_FAILED)
    expect(codexUlLast.stopReason).toBe("usage_limit")
    expect(parseUsageLimitFromCloudEvent(codexUlLast)?.resetAtMs).toBe(1_794_520_000_000)
    // Open commandExecution MUST be settled before usage_limit terminal event
    expect(codexUl.settledEvents[codexUl.settledEvents.length - 2]?.kind).toBe(CC_EV_TOOL_RESULT)

    const codexInt = replayFixtureNormalized("codex-app-server", "codex-app-server-interrupted.ndjson")
    expect(codexInt.settledEvents.slice(-3).map((e) => e.kind)).toEqual([
      CC_EV_APPROVAL,
      CC_EV_TOOL_RESULT,
      CC_EV_CANCELLED
    ])

    // 3. Gemini ACP vs Antigravity ACP: strict ACP purity + RetryInfo.retryDelay usage limit + interrupt
    const geminiFull = replayFixtureNormalized(
      "gemini-acp",
      "gemini-acp-streaming-tools-approval.ndjson"
    )
    expect(geminiFull.acpPermissionRef).toEqual({ rpcId: 201, ticket: 1 })
    const geminiPerm = geminiFull.settledEvents.find(
      (e) => e.kind === CC_EV_APPROVAL && e.approvalStatus === "requested"
    )
    // Strict ACP purity: gemini-acp MUST NOT treat `interaction_` toolCallId as question!
    expect(geminiPerm?.question).toBe(false)
    expect(geminiPerm?.options).toEqual(["allow_once", "reject_once"])

    const agUl = replayFixtureNormalized(
      "antigravity-acp",
      "antigravity-acp-question-usage-limit.ndjson"
    )
    const agPerm = agUl.settledEvents.find(
      (e) => e.kind === CC_EV_APPROVAL && e.approvalStatus === "requested"
    )
    // antigravity-acp DOES classify `interaction_` toolCallId as question!
    expect(agPerm?.question).toBe(true)
    const agTerminal = agUl.settledEvents[agUl.settledEvents.length - 1]!
    const agLimit = parseUsageLimitFromCloudEvent(agTerminal)
    expect(agLimit?.provider).toBe("google")
    expect(agLimit?.scope).toBe("quota_exhausted")
    expect(agLimit?.retryAfterMs).toBe(45_000)
    expect(agLimit?.resetAtMs).toBe((agTerminal.createdAtMs ?? 0) + 45_000)

    const geminiCancel = replayFixtureNormalized(
      "gemini-acp",
      "gemini-acp-interrupted-error.ndjson"
    )
    expect(geminiCancel.settledEvents.slice(-2).map((e) => e.kind)).toEqual([
      CC_EV_TOOL_RESULT,
      CC_EV_CANCELLED
    ])

    // 4. Verify canonicalEventToWorkerCompatLines drives real SessionHub for Claude, Codex, and Gemini ACP
    for (const [label, result] of [
      ["claude-code", claudeFull],
      ["codex-app-server", codexFull],
      ["gemini-acp", geminiFull]
    ] as const) {
      let emitToHub: ((ev: WorkerEvent) => void) | null = null
      const mockBackend = WorkerBackend.of({
        mode: "remote_sandbox",
        health: () =>
          Effect.succeed({
            mode: "remote_sandbox",
            controlPlaneOk: true,
            worker: { binary: label, source: "mock", ready: true, label }
          }),
        attach: (opts) => {
          emitToHub = opts.onEvent
          return Effect.succeed({
            mode: "remote_sandbox",
            pid: null,
            sandboxId: `sbx_${label}`,
            sendTask: () => Effect.void,
            sendAnswer: () => Effect.void,
            sendSteer: () => Effect.void,
            sendStop: () => Effect.void
          } satisfies AttachedWorkerSession)
        }
      })

      const hubLayer = SessionHub.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(SessionEventStore.layerMemory, Layer.succeed(WorkerBackend, mockBackend))
        )
      )

      const snap = await Effect.runPromise(
        Effect.gen(function*() {
          const hub = yield* SessionHub
          const ctx = { accountId: "acct_compat_hub", accountKind: "person" as const }
          const sid = `sess_${label.replaceAll("-", "_")}`
          yield* hub.startTurn(sid, { task: `Replay ${label}` }, ctx)
          assert(emitToHub !== null)
          for (const ev of result.settledEvents) {
            for (const line of canonicalEventToWorkerCompatLines(ev)) {
              const parsed = parseWorkerLine(line)
              if (parsed) emitToHub(parsed)
            }
          }
          return yield* hub.getSnapshot(sid, ctx)
        }).pipe(Effect.provide(hubLayer))
      )

      expect(snap.status).toBe("ready")
      expect(snap.pendingPermit).toBeNull()
      const assistant = snap.messages.find((m) => m.role === "assistant")
      assert(assistant !== undefined)
      expect(assistant.streaming).toBe(false)
      expect(assistant.text.length).toBeGreaterThan(0)
      expect(assistant.tools.length).toBeGreaterThanOrEqual(1)
    }
  })

  describe("projects all 4 provider replay transcripts cleanly into Effuse turn_events/stream_deltas and folds via SessionStream", () => {
    it.effect(
      "persists oa-worker, claude-code, codex-app-server, and gemini-acp replays into Effuse SQL and verifies snapshot parity",
      () =>
        Effect.gen(function* () {
          const syncRuntime = createEffuseWebSyncRuntime({ env: { APP_ENV: "development" } })
          try {
            const booted = yield* syncRuntime.ensureBooted
            const aliceActor = {
              id: aliceIdentity.subject,
              accountId: aliceIdentity.subject,
              email: aliceIdentity.email,
              sessionId: aliceIdentity.sid,
              isInternalAdmin: false,
              authMethod: "session_cookie" as const
            }

            const matrix: ReadonlyArray<{
              readonly harness: ReplayHarness
              readonly file: string
              readonly model: string
              readonly expectedTextFragment: string
            }> = [
              {
                harness: "oa-worker",
                file: "oa-worker-streaming-tools-approval-steer.ndjson",
                model: "google/gemini-4-neon",
                expectedTextFragment: "Sidebar and overview row caps are verified."
              },
              {
                harness: "claude-code",
                file: "claude-code-streaming-tools-approval.ndjson",
                model: "anthropic/claude-sonnet-4-6",
                expectedTextFragment: "Repository status is clean and transfer budgets are verified."
              },
              {
                harness: "codex-app-server",
                file: "codex-app-server-streaming-tools-approval.ndjson",
                model: "openai/gpt-5.4",
                expectedTextFragment: "Typecheck passed and budget caps are updated."
              },
              {
                harness: "gemini-acp",
                file: "gemini-acp-streaming-tools-approval.ndjson",
                model: "google/gemini-2.5-pro",
                expectedTextFragment: "Gemini ACP replay completed with all assertions green."
              }
            ]

            for (const entry of matrix) {
              const convId = `conv_replay_${entry.harness.replaceAll("-", "_")}`
              const turnId = `trn_replay_${entry.harness.replaceAll("-", "_")}`

              yield* dispatchEffuseSyncRpc({
                kind: "mutate",
                path: "conversations:ensure",
                args: {
                  externalId: convId,
                  title: `Replay ${entry.harness}`,
                  workspace: "/workspace/openagents.com"
                },
                actor: aliceActor,
                booted,
                requestOrigin: "http://localhost"
              })
              yield* dispatchEffuseSyncRpc({
                kind: "mutate",
                path: "turns:recordStart",
                args: {
                  conversationId: convId,
                  turnId,
                  model: entry.model,
                  compute: "sandbox",
                  request: {
                    task: `Run ${entry.harness} replay`,
                    cwd: "/workspace/openagents.com",
                    harness: entry.harness,
                    model: entry.model
                  }
                },
                actor: aliceActor,
                booted,
                requestOrigin: "http://localhost"
              })
              yield* dispatchEffuseSyncRpc({
                kind: "mutate",
                path: "events:appendEvent",
                args: {
                  conversationId: convId,
                  turnId,
                  kind: "user_message",
                  text: `Run ${entry.harness} replay`,
                  model: entry.model,
                  compute: "sandbox"
                },
                actor: aliceActor,
                booted,
                requestOrigin: "http://localhost"
              })

              const replayed = replayFixtureNormalized(entry.harness, entry.file)

              for (const ev of replayed.settledEvents) {
                if (ev.kind === CC_EV_TEXT_DELTA || ev.kind === CC_EV_THINKING_DELTA) {
                  yield* dispatchEffuseSyncRpc({
                    kind: "mutate",
                    path: "events:appendEvent",
                    args: {
                      conversationId: convId,
                      turnId,
                      kind: ev.kind,
                      text: ev.text ?? "",
                      model: entry.model,
                      compute: "sandbox",
                      createdMs: ev.createdAtMs
                    },
                    actor: aliceActor,
                    booted,
                    requestOrigin: "http://localhost"
                  })
                } else {
                  yield* dispatchEffuseSyncRpc({
                    kind: "mutate",
                    path: "events:appendEvent",
                    args: {
                      conversationId: convId,
                      turnId,
                      kind: ev.kind,
                      ...(ev.text !== undefined ? { text: ev.text } : {}),
                      ...(ev.toolId !== undefined ? { toolId: ev.toolId } : {}),
                      ...(ev.toolName !== undefined ? { toolName: ev.toolName } : {}),
                      ...(ev.toolArgs !== undefined ? { toolArgs: ev.toolArgs } : {}),
                      ...(ev.diff !== undefined ? { diff: ev.diff } : {}),
                      ...(ev.failed !== undefined ? { failed: ev.failed } : {}),
                      ...(ev.approvalStatus !== undefined ? { approvalStatus: ev.approvalStatus } : {}),
                      ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
                      ...(ev.question !== undefined ? { question: ev.question } : {}),
                      ...(ev.options !== undefined ? { options: [...ev.options] } : {}),
                      ...(ev.usage !== undefined ? { usage: ev.usage } : {}),
                      ...(ev.stopReason !== undefined ? { stopReason: ev.stopReason } : {}),
                      model: entry.model,
                      compute: "sandbox",
                      createdMs: ev.createdAtMs
                    },
                    actor: aliceActor,
                    booted,
                    requestOrigin: "http://localhost"
                  })
                }
              }

              const payload = (yield* dispatchEffuseSyncRpc({
                kind: "query",
                path: "snapshots:getSessionSnapshot",
                args: { conversationId: convId },
                actor: aliceActor,
                booted,
                requestOrigin: "http://localhost"
              })) as ConvexSessionSnapshotPayload
              assert(payload.conversation !== null)
              expect(payload.conversation.activeTurnId).toBeUndefined()
              expect(payload.streamDeltas).toHaveLength(0)

              const foldedEffuse = foldConvexSnapshotToSessionSnapshot(convId, payload, {
                defaultModel: entry.model,
                nowMs: FIXED_BASE_NOW_MS + 10_000
              })
              expect(foldedEffuse.status).toBe("ready")
              expect(foldedEffuse.pendingPermit).toBeNull()
              const assistant = foldedEffuse.messages.find((m) => m.role === "assistant")
              assert(assistant !== undefined)
              expect(assistant.streaming).toBe(false)
              expect(assistant.text).toContain(entry.expectedTextFragment)
              expect(assistant.thinking.length).toBeGreaterThan(0)
              expect(assistant.tools.length).toBeGreaterThanOrEqual(1)
              const timeline = resolveMessageActivity(assistant)
              expect(timeline.every((item) => item.running !== true)).toBe(true)
            }
          } finally {
            yield* Effect.promise(() => syncRuntime.close())
          }
        })
    )
  })

  it("drives Cloud Sandbox createAcpSandboxDriver('antigravity-acp') through lazy -32000 auth, httpMcp override, fs diff synthesis, invoke_subagent normalization, elicitation & soft quota (#14344)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-cloud-agy-driver-"))
    fs.writeFileSync(path.join(tmp, "app.ts"), "export const v = 1\n", "utf8")
    const mockBin = path.join(tmp, "mock-cloud-agy")
    const rpcLogPath = path.join(tmp, "rpc.jsonl")
    const script = `#!/usr/bin/env node
const fs = require("node:fs");
const readline = require("node:readline");
process.stdout.write("[agy] cloud sandbox boot\\n");
let authed = false;
let srvId = 900;
const pending = new Map();
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const call = (method, params) => new Promise((r) => { const id = srvId++; pending.set(id, r); send({ jsonrpc: "2.0", id, method, params }); });
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) { const r = pending.get(msg.id); if (r) { pending.delete(msg.id); r(msg); } return; }
  fs.appendFileSync(${JSON.stringify(rpcLogPath)}, JSON.stringify({ method: msg.method, params: msg.params }) + "\\n");
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true, embeddedContext: true }, mcpCapabilities: { stdio: true } }, authMethods: [{ id: "gemini-api-key", name: "Key", type: "env_var", vars: [{ name: "GEMINI_API_KEY" }] }] } });
    return;
  }
  if (msg.method === "authenticate" || msg.method === "auth/login") {
    authed = true;
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/new") {
    if (!authed) { send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required" } }); return; }
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "cloud_agy_1", configOptions: [{ id: "model", name: "Model", type: "select", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Neon" }, { value: "gemini-4-carbon", name: "Carbon" }] }], modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }, { id: "auto" }] } } });
    return;
  }
  if (msg.method === "session/set_config_option" || msg.method === "session/set_mode") {
    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } });
    return;
  }
  if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId;
    const text = (msg.params.prompt.find((b) => b.type === "text") || {}).text || "";
    if (text.includes("TRIGGER_SOFT_QUOTA")) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠️ Individual quota reached on gemini-4-carbon. Quota resets in 45m." } } } });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }
    const r = await call("fs/read_text_file", { path: "app.ts" });
    await call("fs/write_text_file", { path: "app.ts", content: r.result.content.replace("1", "2") });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit app.ts", kind: "edit", input: { Path: "app.ts" } } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", rawOutput: "Created At: 2026-12-04T00:00:00Z\\nCompleted At: 2026-12-04T00:00:01Z\\nPatched" } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "t2", name: "invoke_subagent", input: { Prompt: "Check types", Role: "Verifier", TypeName: "research" } } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed", rawOutput: "OK" } } });
    const qAns = await call("elicitation/create", { message: "Deploy target?", requestedSchema: { type: "object", properties: { env: { type: "string", enum: ["preview", "prod"] } } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done: " + qAns.result.content.env } } } });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`
    fs.writeFileSync(mockBin, script, { mode: 0o755 })

    const events: Array<CanonicalCloudEventInput> = []
    let driverRef: ReturnType<typeof createAcpSandboxDriver> | null = null
    const driver = createAcpSandboxDriver("antigravity-acp", {
      binary: mockBin,
      args: ["acp", "--stdio", "--process-per-session", "--disable-telemetry"],
      onEvent: (ev) => {
        events.push(ev)
        if (ev.kind === CC_EV_APPROVAL && ev.approvalStatus === "requested" && ev.ticket !== undefined) {
          void driverRef?.approve({ ticket: ev.ticket, answer: true, option: "preview" })
        }
      }
    })
    driverRef = driver

    try {
      await driver.sendTurn({
        sessionId: "s_cloud_1",
        turnId: "t_cloud_1",
        task: "Bump v in app.ts",
        cwd: tmp,
        model: "google/gemini-4-carbon",
        permissionMode: "plan",
        gated: true,
        provider: "google",
        loopbackBaseUrl: "http://127.0.0.1:8080",
        providerProxySecret: "proxy-secret-token",
        providerTokenSecret: "broker-secret",
        mcpGatewayUrl: "http://127.0.0.1:8080/mcp/gateway",
        mcpGatewaySecret: "gw-secret",
        attachments: [{ mimeType: "image/png", base64Data: "iVBORw0KGgo=" }]
      })

      const toolResult = events.find((e) => e.kind === CC_EV_TOOL_RESULT && e.toolId === "t1")
      expect(toolResult?.text).toBe("Patched")
      expect(toolResult?.diff).toContain("-export const v = 1")
      expect(toolResult?.diff).toContain("+export const v = 2")
      expect(events.some((e) => e.kind === "tool_call" && e.toolName === "Task")).toBe(true)
      expect(events.some((e) => e.kind === CC_EV_TEXT_DELTA && e.text?.includes("Done: preview"))).toBe(true)

      // Turn 2: single-line `end_turn` soft quota notice converts into `usage_limit` failed event
      events.length = 0
      await driver.sendTurn({
        sessionId: "s_cloud_1",
        turnId: "t_cloud_2",
        task: "TRIGGER_SOFT_QUOTA",
        cwd: tmp,
        model: "google/gemini-4-carbon",
        permissionMode: "auto",
        gated: false,
        provider: "google",
        loopbackBaseUrl: "http://127.0.0.1:8080",
        providerProxySecret: "proxy-secret-token",
        providerTokenSecret: "broker-secret",
        mcpGatewayUrl: "http://127.0.0.1:8080/mcp/gateway",
        mcpGatewaySecret: "gw-secret"
      })
      const failedEv = events.find((e) => e.kind === CC_EV_FAILED)
      expect(failedEv?.stopReason).toBe("usage_limit")
      expect(parseUsageLimitFromCloudEvent(failedEv!)?.retryAfterMs).toBe(45 * 60_000)

      const rpcLines = fs
        .readFileSync(rpcLogPath, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> })
      const newCalls = rpcLines.filter((r) => r.method === "session/new")
      expect(newCalls).toHaveLength(2)
      expect((newCalls[1]?.params["mcpServers"] as Array<{ name: string }>)[0]?.name).toBe("openagents-gateway")
    } finally {
      await driver.dispose()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
