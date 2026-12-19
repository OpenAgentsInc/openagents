/**
 * Tear stateful model test (`*.tear.ts`, `--schedule pct`) for OMP-02 (`#14885`):
 * deterministic progressive `shake` compaction, pinned `ContextNotes` survival across
 * mid-turn / manual / overflow / `--resume` boundaries, and mid-session model-switch
 * budget recalibration (`google/gemini-4-neon` <-> `local/pq4a`).
 *
 * Planted bug (`--plant-bug`): `skip-model-switch-shake-and-drop-notes` bypasses
 * model-switch `shake` recalibration in the test harness when switching to a smaller
 * `max_ctx` endpoint (`local/pq4a`), causing the simulated `local/pq4a` server to reject
 * the oversized prompt (`promptTokens > max_ctx`) and proving the model test catches
 * model-switch context-overflow regressions deterministically.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  estimateTurnPromptTokensConservative,
  repairToolPairInvariants
} from "../../src/chat/compaction.ts"
import { compactHistoryWithDecision } from "../../src/chat/compactionCoordinator.ts"
import { CONTEXT_NOTES_OPEN_TAG } from "../../src/chat/contextNotes.ts"
import { ChatTurnEvent, type ChatEndpoint, type ChatMessage } from "../../src/chat/provider.ts"
import { ChatSession } from "../../src/chat/session.ts"
import {
  createSessionTranscript,
  openExistingSessionTranscript,
  parseSessionFile
} from "../../src/chat/transcript.ts"
import type { WorkspaceTool } from "../../src/tools/workspaceTools.ts"

const NEON_ENDPOINT: ChatEndpoint = {
  provider: "openagents",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9991/v1",
  model: "google/gemini-4-neon",
  contextLimit: 64_000
}

const PQ4A_MAX_CTX = 12_000
const PQ4A_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a",
  contextLimit: PQ4A_MAX_CTX
}

export type ShakeModelAction =
  | { readonly op: "pinNote"; readonly tag: string }
  | { readonly op: "verboseTurn"; readonly seq: number; readonly rounds: 2 | 4 }
  | { readonly op: "switchModel"; readonly target: "neon" | "pq4a" }
  | { readonly op: "manualCompact"; readonly seq: number }
  | { readonly op: "overflowTurn"; readonly seq: number }
  | { readonly op: "resumeReload" }

export interface ShakeModelReply {
  readonly op: ShakeModelAction["op"]
  readonly activeModel: string
  readonly historyTokens: number
  readonly maxCtx: number
  readonly hasNotesInHistoryOrStore: boolean
  readonly issues: ReadonlyArray<string>
}

export interface ShakeModelSnapshot {
  readonly activeModel: string
  readonly turns: number
  readonly historyTokens: number
  readonly pinnedTags: ReadonlyArray<string>
}

interface HarnessApp {
  readonly tmpDir: string
  readonly plantBug: boolean
  session: ChatSession
  transcriptPath: string
  turnCounter: number
  pinnedTags: Array<string>
  everCompacted: boolean
  apply(action: ShakeModelAction): Promise<ShakeModelReply>
  snapshot(): ShakeModelSnapshot
  close(): void
}

function makeSseResponse(lines: ReadonlyArray<string>): Response {
  const payload = `${lines.join("\n\n")}\n\n`
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function verifyToolPairs(messages: ReadonlyArray<ChatMessage>): string | undefined {
  const repaired = repairToolPairInvariants(messages)
  if (repaired.length !== messages.length) {
    return `unrepaired tool-pair length mismatch (${messages.length} vs ${repaired.length})`
  }
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const expected = msg.toolCalls.map((c) => c.id)
      const actual: Array<string> = []
      let j = i + 1
      while (j < messages.length && messages[j]!.role === "tool") {
        actual.push(messages[j]!.toolCallId ?? "")
        j += 1
      }
      if (expected.join(",") !== actual.join(",")) {
        return `tool_use/tool_result mismatch (${expected.join(",")} vs ${actual.join(",")})`
      }
      i = j
      continue
    }
    if (msg.role === "tool") {
      return `orphaned tool message ${msg.toolCallId ?? "(none)"}`
    }
    i += 1
  }
  return undefined
}

function createHarnessApp(plantBug: boolean): HarnessApp {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tear-omp02-shake-"))
  const readTool: WorkspaceTool = {
    name: "read",
    description: "Read file",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: { filePath: { type: "string", description: "path" } },
      required: ["filePath"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => raw.slice(0, 40),
    executeRaw: (raw) => {
      const parsed = JSON.parse(raw) as { filePath: string }
      return Effect.succeed({
        ok: true,
        preview: "180 lines",
        content: `${parsed.filePath} (lines 1-180 of 400)\n${`export const line_${parsed.filePath} = 1;\n`.repeat(180)}`
      })
    }
  }

  const makeTranscript = (idSuffix: string) =>
    createSessionTranscript({
      cwd: tmpDir,
      endpoint: NEON_ENDPOINT,
      homeDir: tmpDir,
      sessionId: `tear-omp02-${idSuffix}`
    })!

  const buildSession = (ep: ChatEndpoint, transcript: ReturnType<typeof makeTranscript>) =>
    new ChatSession(ep, "TEAR_OMP02_STATIC_SYSTEM", [], "local", undefined, [readTool], tmpDir, transcript, {
      homeDir: tmpDir,
      enableSubagents: false,
      enableMemory: false,
      watchSkills: false,
      decisionSettings: { enabled: false },
      speculativeCompaction: { enabled: false },
      midTurnCompaction: {
        enabled: true,
        highWaterRatio: 0.65,
        keepRecentRounds: 3,
        cooldownRounds: 3
      }
    })

  let transcript = makeTranscript("init")
  let session = buildSession(NEON_ENDPOINT, transcript)
  const pinnedTags: Array<string> = []
  const renderedHistoryTags = new Set<string>()
  let everCompacted = false

  const app: HarnessApp = {
    tmpDir,
    plantBug,
    session,
    transcriptPath: transcript.filePath,
    turnCounter: 0,
    pinnedTags,
    everCompacted,
    async apply(action): Promise<ShakeModelReply> {
      const issues: Array<string> = []

      if (action.op === "pinNote") {
        if (!pinnedTags.includes(action.tag)) pinnedTags.push(action.tag)
        session.handleInput(`/notes add PINNED_TAG_${action.tag}`)
      } else if (action.op === "switchModel") {
        const nextEp = action.target === "pq4a" ? PQ4A_ENDPOINT : NEON_ENDPOINT
        if (plantBug && action.target === "pq4a") {
          // Harness-only planted bug: mutate endpoint directly without running model-switch shake recalibration!
          ;(session as unknown as { endpoint: ChatEndpoint }).endpoint = nextEp
        } else {
          session.setEndpoint(nextEp)
          if (session.getLastModelSwitchRecalibration()?.recalibrated) {
            everCompacted = true
            for (const t of pinnedTags) renderedHistoryTags.add(t)
          }
        }
      } else if (action.op === "manualCompact") {
        const compHost = (session as unknown as {
          getCompactionHostState: () => import("../../src/chat/compactionCoordinator.ts").CompactionHostState
        }).getCompactionHostState()
        if (session.getHistory().length > 0) {
          await Effect.runPromise(
            compactHistoryWithDecision(compHost, `compact_${action.seq}`, {
              fetchImpl: async () =>
                makeSseResponse([
                  `data: ${JSON.stringify({
                    choices: [{ delta: { content: `Summary pass ${action.seq}` }, finish_reason: "stop" }]
                  })}`,
                  "data: [DONE]"
                ])
            })
          )
          everCompacted = true
          for (const t of pinnedTags) renderedHistoryTags.add(t)
        }
      } else if (action.op === "resumeReload") {
        transcript.flushSync()
        const loaded = parseSessionFile(transcript.filePath)
        if (!loaded && session.getStats().turns > 0) {
          issues.push("parseSessionFile returned undefined on non-empty session")
        } else if (loaded) {
          transcript = openExistingSessionTranscript(
            loaded.summary.filePath,
            loaded.summary.sessionId
          )
          const prevEp = session.getEndpoint()
          session = buildSession(prevEp, transcript)
          session.restoreLoadedSession(loaded, transcript)
          app.session = session
          app.transcriptPath = transcript.filePath
        }
      } else if (action.op === "verboseTurn" || action.op === "overflowTurn") {
        app.turnCounter += 1
        const activePrompt = `TURN_OBJECTIVE_${action.seq}_DO_WORK`
        const ep = session.getEndpoint()
        const maxCtx = ep.contextLimit ?? 64_000
        let roundIdx = 0
        let injectedOverflow = false
        const targetRounds = action.op === "verboseTurn" ? action.rounds : 1

        try {
          const events = Array.from(
            await Effect.runPromise(
              Stream.runCollect(
                session.streamTurn(activePrompt, {
                  fetchImpl: async (input, init) => {
                    const reqUrl =
                      typeof input === "string"
                        ? input
                        : input instanceof URL
                          ? input.href
                          : input.url
                    if (!reqUrl.endsWith("/chat/completions")) {
                      return new Response("{}", { status: 200 })
                    }
                    const body = JSON.parse(String(init?.body ?? "{}")) as {
                      readonly messages: ReadonlyArray<{
                        readonly role: string
                        readonly content?: string | null
                      }>
                    }
                    const promptTokens = estimateTurnPromptTokensConservative(
                      body.messages.map((m) => ({
                        role: m.role as ChatMessage["role"],
                        content: typeof m.content === "string" ? m.content : ""
                      }))
                    )
                    // Strict server max_ctx enforcement on first request after model switch!
                    if (roundIdx === 0 && promptTokens > maxCtx) {
                      throw new Error(
                        `strict_max_ctx_exceeded_on_cold_request: ${promptTokens} > ${maxCtx} on ${ep.model}`
                      )
                    }
                    if (action.op === "overflowTurn" && !injectedOverflow && promptTokens > 1_000) {
                      injectedOverflow = true
                      return new Response(
                        JSON.stringify({ error: { message: "HTTP 400: prompt exceeds max_ctx = 1024" } }),
                        { status: 400, headers: { "content-type": "application/json" } }
                      )
                    }
                    // Verify active prompt is present in request messages
                    const joined = body.messages.map((m) => m.content ?? "").join("\n")
                    if (!joined.includes(activePrompt)) {
                      issues.push(`active prompt '${activePrompt}' missing from request messages`)
                    }
                    roundIdx += 1
                    if (roundIdx <= targetRounds) {
                      return makeSseResponse([
                        `data: ${JSON.stringify({
                          choices: [
                            {
                              delta: {
                                tool_calls: [
                                  {
                                    index: 0,
                                    id: `call_t${app.turnCounter}_r${roundIdx}`,
                                    type: "function",
                                    function: {
                                      name: "read",
                                      arguments: JSON.stringify({
                                        filePath: `mod_${app.turnCounter}_${roundIdx}.ts`
                                      })
                                    }
                                  }
                                ]
                              },
                              finish_reason: "tool_calls"
                            }
                          ],
                          usage: { prompt_tokens: promptTokens, completion_tokens: 20 }
                        })}`,
                        "data: [DONE]"
                      ])
                    }
                    return makeSseResponse([
                      `data: ${JSON.stringify({
                        choices: [{ delta: { content: `Completed ${activePrompt}` }, finish_reason: "stop" }],
                        usage: { prompt_tokens: promptTokens, completion_tokens: 16 }
                      })}`,
                      "data: [DONE]"
                    ])
                  }
                })
              )
            )
          )
          for (const t of pinnedTags) renderedHistoryTags.add(t)
          if (
            events.some(
              (ev) =>
                ChatTurnEvent.guards.SystemOneNotice(ev) &&
                (ev.component === "mid_turn_compact" ||
                  ev.component === "reactive_compact" ||
                  ev.component === "auto_compact" ||
                  ev.component === "model_switch_shake")
            )
          ) {
            everCompacted = true
          }
        } catch (err) {
          issues.push(err instanceof Error ? err.message : String(err))
        }
      }

      const hist = session.getHistory()
      const pairErr = verifyToolPairs(hist)
      if (pairErr) {
        issues.push(pairErr)
      }

      const storeNotes = session.getContextNotes()
      const histText = hist.map((m) => m.content).join("\n")
      for (const tag of pinnedTags) {
        if (!storeNotes.includes(`PINNED_TAG_${tag}`)) {
          issues.push(`ContextNotesStore lost pinned tag PINNED_TAG_${tag}`)
        }
        if (
          everCompacted &&
          renderedHistoryTags.has(tag) &&
          hist.length > 0 &&
          histText.includes(CONTEXT_NOTES_OPEN_TAG)
        ) {
          if (!histText.includes(`PINNED_TAG_${tag}`)) {
            issues.push(`Post-compaction history <context_notes> lost PINNED_TAG_${tag}`)
          }
        }
      }

      const ep = session.getEndpoint()
      const maxCtx = ep.contextLimit ?? 64_000
      return {
        op: action.op,
        activeModel: ep.model,
        historyTokens: estimateTurnPromptTokensConservative(hist),
        maxCtx,
        hasNotesInHistoryOrStore:
          pinnedTags.length === 0 || storeNotes.includes(`PINNED_TAG_${pinnedTags[0]!}`),
        issues
      }
    },
    snapshot(): ShakeModelSnapshot {
      return {
        activeModel: session.getEndpoint().model,
        turns: session.getStats().turns,
        historyTokens: estimateTurnPromptTokensConservative(session.getHistory()),
        pinnedTags: [...pinnedTags]
      }
    },
    close() {
      try {
        transcript.flushSync()
      } catch {
        // ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }
  return app
}

const shakeHost = host<HarnessApp, ShakeModelAction, ShakeModelReply, ShakeModelSnapshot>({
  open: (ctx) => createHarnessApp(ctx.bug === "skip-model-switch-shake-and-drop-notes"),
  act: (app, action) => app.apply(action),
  observe: (app) => app.snapshot(),
  close: (app) => app.close()
})

export default test<
  ShakeModelAction,
  { seq: number },
  { shake: typeof shakeHost }
>({
  id: "omp02-compaction-shake-and-notes",
  bug: "skip-model-switch-shake-and-drop-notes",
  maxSteps: 10,
  hosts: { shake: shakeHost },
  state: () => ({ seq: 0 }),
  choices(w): Choice<ShakeModelAction>[] {
    const snap = w.snapshots.shake
    const nextSeq = w.state.seq + 1
    const out: Array<Choice<ShakeModelAction>> = [
      choice<ShakeModelAction>({ op: "verboseTurn", seq: nextSeq, rounds: 4 }, 4),
      choice<ShakeModelAction>({ op: "verboseTurn", seq: nextSeq, rounds: 2 }, 2)
    ]
    if (snap.pinnedTags.length < 2) {
      out.push(
        choice<ShakeModelAction>(
          { op: "pinNote", tag: snap.pinnedTags.length === 0 ? "alpha" : "beta" },
          3
        )
      )
    }
    if (snap.turns >= 1) {
      out.push(
        choice<ShakeModelAction>(
          {
            op: "switchModel",
            target: snap.activeModel === "local/pq4a" ? "neon" : "pq4a"
          },
          4
        )
      )
      out.push(choice<ShakeModelAction>({ op: "manualCompact", seq: nextSeq }, 2))
      if (snap.historyTokens > 1_200) {
        out.push(choice<ShakeModelAction>({ op: "overflowTurn", seq: nextSeq }, 2))
      }
      out.push(choice<ShakeModelAction>({ op: "resumeReload" }, 2))
    }
    return out
  },
  act(w, action) {
    w.state.seq += 1
    w.hosts.shake.send(action)
  },
  reply(_w, sent, rawReply) {
    const reply = rawReply as ShakeModelReply
    for (const issue of reply.issues) {
      assert(false, "compaction-shake-invariant", `${sent.action.op}: ${issue}`)
    }
    expect(reply.hasNotesInHistoryOrStore, "pinned-notes-preserved").toEqual(true)
    if (sent.action.op === "switchModel" && sent.action.target === "pq4a") {
      expect(
        reply.historyTokens <= Math.floor(0.7 * reply.maxCtx),
        "model-switch-within-70pct-window"
      ).toEqual(true)
    }
  },
  check(w) {
    expect(
      w.snapshots.shake.activeModel === "google/gemini-4-neon" ||
        w.snapshots.shake.activeModel === "local/pq4a",
      "valid-active-model"
    ).toEqual(true)
  }
})
