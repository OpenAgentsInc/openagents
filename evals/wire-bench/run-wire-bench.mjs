#!/usr/bin/env node
/**
 * Alternating `A/B/B/A` Wire & Cold-Open Benchmark (`#14418`, Wave T3-N3).
 *
 * Adopts T3 Code's `16_performance-regressions.md` methodology:
 *   - Runs alternating `A -> B -> B -> A` rounds over a deterministic 120-turn tool-heavy +
 *     image/PDF-viewing + subagent replay fixture.
 *   - Measures raw UTF-8 bytes, `zlib.gzipSync` wire bytes, and `zlib.zstdCompressSync` wire bytes
 *     across three wire/cold-open axes:
 *       1. Cold thread snapshot open (`foldCloudEventsToSnapshot` vs `compactThreadSnapshotBodies`)
 *       2. Active streaming command turn (per-chunk `turn_item.updated` events vs `CommandOutputStream`)
 *       3. Reconnect shell sync (full shell snapshot + unfiltered subagent churn vs `ShellChangeLog`)
 *   - Asserts `>= 60%` byte reduction on all three axes (raw, gzip, and zstd) and `0` inline
 *     base64 media bytes in compacted snapshots.
 *
 * Usage:
 *   node evals/wire-bench/run-wire-bench.mjs [--json]
 */
import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import zlib from "node:zlib"
import {
  CC_EVENT_SCHEMA,
  foldCloudEventsToSnapshot
} from "../../packages/shared/src/cloud-wire.ts"
import {
  buildTrimmedShellSnapshot,
  makeShellChangeLog
} from "../../packages/shared/src/shell-change-log.ts"
import {
  compactThreadSnapshotBodies,
  countInlineBase64MediaBytes
} from "../../packages/shared/src/snapshot-compaction.ts"
import { CommandOutputStream } from "../../packages/agent/src/engine/commandOutputStream.ts"

// Deterministic Mulberry32 PRNG so payloads have realistic token/byte entropy (preventing
// synthetic `.repeat()` compression artifacts under gzip/zstd) while staying 100% reproducible.
function makePrng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const VOCAB = [
  "session", "cursor", "ordinal", "snapshot", "projection", "stream", "buffer", "subagent",
  "checkpoint", "worktree", "delta", "sequence", "coalesce", "sqlite", "fts5", "compaction",
  "envelope", "latency", "throughput", "backpressure", "authority", "mutant", "verified",
  "sandbox", "transport", "reconnect", "idempotent", "outbox", "frame", "terminal", "diff",
  "patch", "module", "handler", "router", "schema", "effect", "fiber", "queue", "pubsub"
]

function buildDeterministicProse(rng, wordCount) {
  const words = []
  for (let i = 0; i < wordCount; i += 1) {
    const w = VOCAB[Math.floor(rng() * VOCAB.length)]
    const num = (i % 11 === 0) ? `_${Math.floor(rng() * 9999)}` : ""
    words.push(`${w}${num}`)
  }
  return words.join(" ")
}

function buildSeededBase64(rng, rawByteLen, magicPrefixAscii) {
  const buf = Buffer.allocUnsafe(rawByteLen)
  const prefix = Buffer.from(magicPrefixAscii, "binary")
  prefix.copy(buf, 0)
  for (let i = prefix.length; i < rawByteLen; i += 1) {
    buf[i] = Math.floor(rng() * 256)
  }
  return buf.toString("base64")
}

function measureWireSizes(jsonPayload) {
  const utf8Buf = Buffer.from(
    typeof jsonPayload === "string" ? jsonPayload : JSON.stringify(jsonPayload),
    "utf8"
  )
  const gzipBuf = zlib.gzipSync(utf8Buf, { level: 6 })
  const zstdBuf = zlib.zstdCompressSync(utf8Buf)
  return {
    utf8Bytes: utf8Buf.byteLength,
    gzipBytes: gzipBuf.byteLength,
    zstdBytes: zstdBuf.byteLength
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid]
}

function reductionPct(baseline, candidate) {
  if (baseline <= 0) return 0
  return Number((((baseline - candidate) / baseline) * 100).toFixed(2))
}

/**
 * Builds the deterministic 120-turn tool-heavy + image/PDF viewing + subagent fixture.
 */
function build120TurnReplayFixture() {
  const rng = makePrng(0x14418)
  const conversationId = "cnv_0123456789abcdef0123456789abcdef"
  const events = []
  let eventId = 0
  const baseTs = 1_765_000_000_000

  const pushEv = (turnId, sequence, partial) => {
    eventId += 1
    events.push({
      schema: CC_EVENT_SCHEMA,
      eventId,
      conversation: conversationId,
      turn: turnId,
      sequence,
      kind: partial.kind,
      text: partial.text ?? "",
      toolId: partial.toolId ?? "",
      toolName: partial.toolName ?? "",
      toolArgs: partial.toolArgs ?? "",
      diff: partial.diff ?? "",
      failed: partial.failed ?? false,
      approvalStatus: partial.approvalStatus ?? "",
      compute: "local",
      model: "qwen4-35b-a3b",
      costMsat: 0,
      sourceDevice: "desktop",
      workspace: "/workspace/openagents",
      usage: partial.usage ?? null,
      stopReason: partial.stopReason ?? "",
      createdAtMs: partial.createdAtMs ?? baseTs + eventId * 250
    })
  }

  for (let t = 1; t <= 120; t += 1) {
    const turnId = `trn_${String(t).padStart(32, "0")}`
    let seq = 0
    const turnStartMs = baseTs + t * 20_000

    pushEv(turnId, ++seq, {
      kind: "user_message",
      text: `Turn ${t}: Audit and optimize src/module_${t % 24}.ts — ${buildDeterministicProse(rng, 22)}.`,
      createdAtMs: turnStartMs
    })
    pushEv(turnId, ++seq, {
      kind: "started",
      createdAtMs: turnStartMs + 50
    })
    pushEv(turnId, ++seq, {
      kind: "thinking_delta",
      text: `Step-by-step analysis for turn ${t}: ${buildDeterministicProse(rng, 220)}.`,
      createdAtMs: turnStartMs + 600
    })

    // Tool 1: Edit + unified diff + test stdout
    const targetFile = `packages/runtime/src/module_${t % 24}.ts`
    const diffLines = [
      `diff --git a/${targetFile} b/${targetFile}`,
      `--- a/${targetFile}`,
      `+++ b/${targetFile}`,
      `@@ -${10 + (t % 30)},8 +${10 + (t % 30)},14 @@`
    ]
    for (let ln = 0; ln < 18; ln += 1) {
      diffLines.push(`+  const check_${t}_${ln} = "${buildDeterministicProse(rng, 10)}";`)
    }
    pushEv(turnId, ++seq, {
      kind: "tool_result",
      toolId: `tool-${t}-edit`,
      toolName: "Edit",
      toolArgs: JSON.stringify({ path: targetFile }),
      text: diffLines.join("\n"),
      createdAtMs: turnStartMs + 2_400
    })

    // Tool 2: Shell test execution output
    const logLines = []
    for (let ln = 0; ln < 24; ln += 1) {
      logLines.push(
        `[${turnStartMs + ln * 17}ms] PASS suite_${t}_${ln} :: ${buildDeterministicProse(rng, 12)}`
      )
    }
    pushEv(turnId, ++seq, {
      kind: "tool_result",
      toolId: `tool-${t}-bash`,
      toolName: "Bash",
      toolArgs: `pnpm --filter @openagentsinc/runtime test module_${t % 24}`,
      text: logLines.join("\n"),
      createdAtMs: turnStartMs + 5_800
    })

    // Every 6th turn: image or PDF view with backing filePath / file_* ID (#49136)
    if (t % 6 === 0) {
      const isPdf = t % 12 === 0
      const b64 = isPdf
        ? buildSeededBase64(rng, 18_432, "%PDF-1.5\n")
        : buildSeededBase64(rng, 24_576, "\x89PNG\r\n\x1a\n")
      const mediaPath = isPdf
        ? `/workspace/openagents/docs/spec-${t}.pdf`
        : `/workspace/openagents/artifacts/shot-${t}.png`
      pushEv(turnId, ++seq, {
        kind: "tool_result",
        toolId: `tool-${t}-media`,
        toolName: "Read",
        toolArgs: mediaPath,
        text: isPdf
          ? JSON.stringify({
              type: "pdf",
              mimeType: "application/pdf",
              fileId: `file_pdf_${t}_abcdef`,
              filePath: mediaPath,
              data: b64
            })
          : `Viewed screenshot ${mediaPath}\ndata:image/png;base64,${b64}`,
        createdAtMs: turnStartMs + 7_500
      })
    }

    // Every 4th turn: subagent exploration log
    if (t % 4 === 0) {
      pushEv(turnId, ++seq, {
        kind: "tool_result",
        toolId: `tool-${t}-subagent`,
        toolName: "Task",
        toolArgs: JSON.stringify({ subagent: `sub-explorer-${t}`, prompt: "Verify call graph" }),
        text: `Subagent sub-explorer-${t} transcript:\n${buildDeterministicProse(rng, 260)}`,
        createdAtMs: turnStartMs + 10_200
      })
    }

    pushEv(turnId, ++seq, {
      kind: "usage",
      usage: {
        input: 6_400 + t * 35,
        output: 520,
        cacheRead: 5_200,
        cacheWrite: 300,
        reasoning: 340,
        ttftMs: 210,
        decodeMs: 11_400
      },
      createdAtMs: turnStartMs + 11_800
    })

    pushEv(turnId, ++seq, {
      kind: "completed",
      text: `Updated \`${targetFile}\` and verified ${t % 6 === 0 ? "visual/spec artifacts + " : ""}unit suites cleanly.`,
      stopReason: "finished",
      createdAtMs: turnStartMs + 12_000
    })
  }

  const conversationMeta = {
    id: conversationId,
    title: "120-turn Wire & Cold-Open Benchmark Session",
    workspace: "/workspace/openagents",
    lastEventId: eventId,
    updatedAtMs: baseTs + 121 * 20_000
  }

  // Enrich folded snapshot with subagent activity rows on every 4th turn so settled subagent compaction is exercised too.
  const baseSnapshot = foldCloudEventsToSnapshot(conversationId, conversationMeta, events)
  const enrichedMessages = baseSnapshot.messages.map((msg) => {
    if (msg.role !== "assistant" || msg.turn % 4 !== 0) return msg
    return {
      ...msg,
      activity: [
        ...(msg.activity ?? []),
        {
          id: `act-subagent-${msg.turn}`,
          kind: "subagent",
          subagentId: `sub-explorer-${msg.turn}`,
          description: `Explore module_${msg.turn % 24}`,
          toolCount: 9,
          durationMs: 4_200,
          output: buildDeterministicProse(rng, 300)
        }
      ]
    }
  })

  return {
    fullSnapshot: { ...baseSnapshot, messages: enrichedMessages },
    streamingChunks: Array.from({ length: 160 }, (_, idx) => ({
      commandIndex: idx % 3,
      stream: idx % 17 === 0 ? "stderr" : "stdout",
      text: `[chunk-${String(idx).padStart(3, "0")}] ${buildDeterministicProse(rng, 28)}\n`
    })),
    shellFixture: buildShellSyncFixture(rng)
  }
}

function buildShellSyncFixture(rng) {
  const allRows = []
  for (let i = 1; i <= 180; i += 1) {
    const isOpen = i <= 6
    allRows.push({
      threadId: `thr-${String(i).padStart(3, "0")}`,
      title: `Thread ${i}: ${buildDeterministicProse(rng, 8)}`,
      updatedAtMs: 1_765_000_000_000 + i * 5_000,
      treeState: i === 1 ? "needs_input" : isOpen ? "working" : "done",
      ...(isOpen ? { isOpen: true } : { settledAtMs: 1_765_000_000_000 + i * 5_000 }),
      projectId: `proj-${(i % 5) + 1}`,
      branchName: `feat/wave-${i}`
    })
  }

  const events = []
  let seq = 0
  // Initial baseline cursor at seq 10
  for (let i = 1; i <= 10; i += 1) {
    seq += 1
    events.push({
      threadId: `thr-${String(i).padStart(3, "0")}`,
      sequence: seq,
      treeState: i <= 6 ? "working" : "done"
    })
  }
  const clientCursor = seq // cursor = 10

  // 240 internal subagent transcript deltas with NO treeState transition
  for (let s = 0; s < 240; s += 1) {
    seq += 1
    events.push({
      threadId: `sub-worker-${(s % 4) + 1}`,
      sequence: seq,
      prevTreeState: "working",
      treeState: "working",
      isSubagentTranscriptDelta: true,
      rawSubagentText: buildDeterministicProse(rng, 16)
    })
  }

  // 3 genuine parent thread state updates while disconnected
  const genuineTransitions = [
    { threadId: "thr-001", prevTreeState: "working", treeState: "needs_input", acknowledgesCommand: true },
    { threadId: "thr-002", prevTreeState: "working", treeState: "done" },
    { threadId: "thr-003", prevTreeState: "idle", treeState: "working" }
  ]
  for (const tr of genuineTransitions) {
    seq += 1
    events.push({ ...tr, sequence: seq })
  }

  return { allRows, events, clientCursor }
}

/**
 * Runs alternating `A -> B -> B -> A` rounds for a given `{ runA, runB }` pair (`16_performance-regressions.md`).
 */
function runAbbaBenchmark(name, runA, runB, pairs = 2) {
  const samplesA = []
  const samplesB = []

  const executeOne = (fn, bucket) => {
    const t0 = performance.now()
    const payload = fn()
    const elapsedMs = performance.now() - t0
    const sizes = measureWireSizes(payload.wirePayload)
    bucket.push({
      ...sizes,
      elapsedMs,
      meta: payload.meta ?? {}
    })
  }

  for (let p = 0; p < pairs; p += 1) {
    // Alternating A -> B -> B -> A order cancels JIT warmup and GC drift!
    executeOne(runA, samplesA)
    executeOne(runB, samplesB)
    executeOne(runB, samplesB)
    executeOne(runA, samplesA)
  }

  const medA = {
    utf8Bytes: median(samplesA.map((s) => s.utf8Bytes)),
    gzipBytes: median(samplesA.map((s) => s.gzipBytes)),
    zstdBytes: median(samplesA.map((s) => s.zstdBytes)),
    elapsedMs: Number(median(samplesA.map((s) => s.elapsedMs)).toFixed(2))
  }
  const medB = {
    utf8Bytes: median(samplesB.map((s) => s.utf8Bytes)),
    gzipBytes: median(samplesB.map((s) => s.gzipBytes)),
    zstdBytes: median(samplesB.map((s) => s.zstdBytes)),
    elapsedMs: Number(median(samplesB.map((s) => s.elapsedMs)).toFixed(2)),
    meta: samplesB[samplesB.length - 1].meta
  }

  return {
    axis: name,
    roundsOrder: Array.from({ length: pairs }, () => ["A", "B", "B", "A"]).flat(),
    baselineA: medA,
    candidateB: medB,
    reductionPct: {
      utf8: reductionPct(medA.utf8Bytes, medB.utf8Bytes),
      gzip: reductionPct(medA.gzipBytes, medB.gzipBytes),
      zstd: reductionPct(medA.zstdBytes, medB.zstdBytes)
    }
  }
}

function main() {
  const jsonFlag = process.argv.includes("--json")
  const fixture = build120TurnReplayFixture()

  // Axis 1: Cold Thread Snapshot Open (120 turns)
  const coldOpenResult = runAbbaBenchmark(
    "cold_thread_snapshot_open",
    () => ({
      wirePayload: fixture.fullSnapshot,
      meta: { inlineBase64MediaBytes: countInlineBase64MediaBytes(fixture.fullSnapshot) }
    }),
    () => {
      const compacted = compactThreadSnapshotBodies(fixture.fullSnapshot, {
        keepRecentTurns: 3
      })
      const inlineMediaBytes = countInlineBase64MediaBytes(compacted)
      return {
        wirePayload: compacted,
        meta: {
          inlineBase64MediaBytes: inlineMediaBytes,
          compactedTurnCount: compacted.compaction.compactedTurnCount,
          workedForAnchors: compacted.workedForAnchors.length
        }
      }
    }
  )

  // Axis 2: Active Streaming Command Turn (per-chunk event store updates vs CommandOutputStream)
  const streamingTurnResult = runAbbaBenchmark(
    "active_streaming_command_turn",
    () => {
      // Baseline A: every stdout/stderr chunk persists & broadcasts a `turn_item.updated` cumulative item update
      const runningOutputByCmd = ["", "", ""]
      const wireFrames = []
      for (let i = 0; i < fixture.streamingChunks.length; i += 1) {
        const ch = fixture.streamingChunks[i]
        runningOutputByCmd[ch.commandIndex] += ch.text
        wireFrames.push({
          type: "turn_item.updated",
          sequence: i + 1,
          sessionId: "sess-bench",
          commandId: `cmd-${ch.commandIndex + 1}`,
          status: "running",
          output: runningOutputByCmd[ch.commandIndex]
        })
      }
      for (let c = 0; c < 3; c += 1) {
        wireFrames.push({
          type: "turn_item.settled",
          sessionId: "sess-bench",
          commandId: `cmd-${c + 1}`,
          exitCode: 0,
          output: runningOutputByCmd[c]
        })
      }
      return { wirePayload: wireFrames }
    },
    () => {
      // Candidate B: Ephemeral CommandOutputStream (2 collapsed commands emit 0 live frames;
      // 1 command expanded briefly for final 12 chunks; 3 compact settled records with out-0001.txt handles)
      const wireFrames = []
      const settledCommits = []
      const hub = new CommandOutputStream({
        spillToDisk: false,
        onCommandSettled: (rec) => {
          settledCommits.push(rec)
          wireFrames.push({ type: "command.settled", record: rec })
        }
      })

      let unsubscribeExpanded = null
      for (let i = 0; i < fixture.streamingChunks.length; i += 1) {
        if (i === 148) {
          // User expands cmd-3 near the end of the turn to inspect live tail
          unsubscribeExpanded = hub.subscribe(
            { sessionId: "sess-bench", commandId: "cmd-3" },
            (frame) => {
              wireFrames.push(frame)
            }
          )
        }
        const ch = fixture.streamingChunks[i]
        hub.append({
          sessionId: "sess-bench",
          commandId: `cmd-${ch.commandIndex + 1}`,
          toolName: "Bash",
          stream: ch.stream,
          chunk: ch.text
        })
      }
      if (unsubscribeExpanded) unsubscribeExpanded()
      for (let c = 0; c < 3; c += 1) {
        hub.finish({
          sessionId: "sess-bench",
          commandId: `cmd-${c + 1}`,
          exitCode: 0,
          toolName: "Bash"
        })
      }
      return {
        wirePayload: wireFrames,
        meta: {
          settledCommitsCount: settledCommits.length,
          firstSpillHandle: settledCommits[0]?.spillHandle ?? null
        }
      }
    }
  )

  // Axis 3: Reconnect Shell Sync (full shell snapshot + subagent churn vs ShellChangeLog)
  const shellSyncResult = runAbbaBenchmark(
    "reconnect_shell_sync",
    () => {
      // Baseline A: unfiltered subagent row bumps + full 180-thread shell snapshot on reconnect
      const unfilteredSubagentFrames = fixture.shellFixture.events
        .filter((e) => e.sequence > fixture.shellFixture.clientCursor)
        .map((e) => ({
          type: "shell.row.updated",
          sequence: e.sequence,
          threadId: e.threadId,
          treeState: e.treeState,
          preview: e.rawSubagentText ?? ""
        }))
      return {
        wirePayload: {
          mode: "full_snapshot_plus_churn",
          rows: fixture.shellFixture.allRows,
          churnFrames: unfilteredSubagentFrames
        }
      }
    },
    () => {
      // Candidate B: Bounded 50-aggregate ShellChangeLog + subagent treeState churn filter
      const log = makeShellChangeLog(50)
      log.record(fixture.shellFixture.events)
      const syncPayload = log.syncFromCursor(
        fixture.shellFixture.clientCursor,
        fixture.shellFixture.allRows
      )
      const trimmedFallback = buildTrimmedShellSnapshot(fixture.shellFixture.allRows)
      return {
        wirePayload: syncPayload,
        meta: {
          syncMode: syncPayload.mode,
          changedRowCount: syncPayload.mode === "incremental" ? syncPayload.rows.length : -1,
          suppressedSubagentDeltas: log.stats().suppressedSubagentDeltas,
          trimmedFallbackRowCount: trimmedFallback.rows.length
        }
      }
    }
  )

  const axes = [coldOpenResult, streamingTurnResult, shellSyncResult]
  const inlineMediaBytesAfterCompaction = coldOpenResult.candidateB.meta.inlineBase64MediaBytes

  // Hard assertions: >= 60% reduction across ALL THREE axes (UTF-8, gzip, and zstd) + 0 inline base64 media bytes!
  assert.equal(
    inlineMediaBytesAfterCompaction,
    0,
    `Expected 0 inline base64 media bytes in compacted snapshot, got ${inlineMediaBytesAfterCompaction}`
  )
  for (const res of axes) {
    assert.ok(
      res.reductionPct.utf8 >= 60,
      `Axis ${res.axis} raw UTF-8 reduction ${res.reductionPct.utf8}% < 60%`
    )
    assert.ok(
      res.reductionPct.gzip >= 60,
      `Axis ${res.axis} gzip wire reduction ${res.reductionPct.gzip}% < 60%`
    )
    assert.ok(
      res.reductionPct.zstd >= 60,
      `Axis ${res.axis} zstd wire reduction ${res.reductionPct.zstd}% < 60%`
    )
  }

  const report = {
    benchmark: "openagents.t3_wave_n3.wire_bench.v1",
    fixture: {
      turns: 120,
      streamingChunks: fixture.streamingChunks.length,
      shellThreads: fixture.shellFixture.allRows.length,
      roundsPattern: "A/B/B/A x 2"
    },
    invariants: {
      minRequiredReductionPct: 60,
      compactedInlineBase64MediaBytes: inlineMediaBytesAfterCompaction,
      allPassed: true
    },
    axes
  }

  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    return
  }

  const fmtKiB = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`
  console.log("==========================================================================================")
  console.log(" Wave T3-N3 Wire & Cold-Open A/B/B/A Scorecard (#14418, 120-turn deterministic fixture)")
  console.log("==========================================================================================")
  for (const ax of axes) {
    console.log(
      `• ${ax.axis.padEnd(32)} | ` +
        `UTF-8: ${fmtKiB(ax.baselineA.utf8Bytes).padStart(10)} -> ${fmtKiB(ax.candidateB.utf8Bytes).padStart(9)} (-${ax.reductionPct.utf8.toFixed(1)}%) | ` +
        `gzip: -${ax.reductionPct.gzip.toFixed(1)}% | ` +
        `zstd: -${ax.reductionPct.zstd.toFixed(1)}%`
    )
  }
  console.log("------------------------------------------------------------------------------------------")
  console.log(
    `• Inline base64 media bytes in compacted snapshot : ${inlineMediaBytesAfterCompaction} bytes (PASS)`
  )
  console.log(
    `• Settled WorkedForAnchors / Recent uncollapsed   : ${coldOpenResult.candidateB.meta.workedForAnchors} compacted / 3 recent turns`
  )
  console.log(
    `• CommandOutputStream settled commits & handle    : ${streamingTurnResult.candidateB.meta.settledCommitsCount} commits (${streamingTurnResult.candidateB.meta.firstSpillHandle})`
  )
  console.log(
    `• ShellChangeLog incremental sync & churn filter  : ${shellSyncResult.candidateB.meta.changedRowCount} changed rows (${shellSyncResult.candidateB.meta.suppressedSubagentDeltas} subagent deltas suppressed; trimmed fallback = ${shellSyncResult.candidateB.meta.trimmedFallbackRowCount} rows)`
  )
  console.log("==========================================================================================")
}

main()
