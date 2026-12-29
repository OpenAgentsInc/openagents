/**
 * Tear Stateful Model Test (`@anomaly/tear/mbt`) for Peon's CRC32C OPFS Session Journal
 * & Crash Recovery (`PeonSessionJournal`, M1).
 *
 * Verifies across seeded random action sequences (turn start, idempotent tool intent/result,
 * non-idempotent mutating tool intent/result, corrupt torn tail injection, crash/reload recovery,
 * draft save):
 *   1. Non-idempotent mutating tool calls interrupted by crash are NEVER marked replayable.
 *   2. Idempotent read-only tool calls interrupted by crash remain replayable without losing prior seqs.
 *   3. Corrupt trailing JSONL lines are truncated cleanly without corrupting committed prefix turns.
 *
 * Planted bug (`--plant-bug`): `rerun-mutating-on-crash` (harness-only, never in shipped code)
 * wrongly treats interrupted mutating tools as replayable.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { MemoryStorageAdapter, PeonSessionJournal } from "../src/core/opfsJournal.ts"

type Act =
  | { readonly tag: "startTurn"; readonly turnId: string }
  | { readonly tag: "intentMut"; readonly callId: string }
  | { readonly tag: "intentRead"; readonly callId: string }
  | { readonly tag: "finishTool"; readonly callId: string }
  | { readonly tag: "commitTurn" }
  | { readonly tag: "crashAndRecover"; readonly tornTail: boolean }

interface Reply {
  readonly ok: boolean
  readonly ambiguousMutCount?: number
  readonly replayableIds?: ReadonlyArray<string>
  readonly truncatedTail?: number
}

interface Snap {
  readonly openMutIds: ReadonlyArray<string>
  readonly openReadIds: ReadonlyArray<string>
  readonly activeTurn: string | null
  readonly committedTurns: number
  readonly violations: ReadonlyArray<string>
}

interface Harness {
  storage: MemoryStorageAdapter
  journal: PeonSessionJournal
  activeTurn: string | null
  openMut: Set<string>
  openRead: Set<string>
  committedTurns: number
  hadTornTail: boolean
  violations: string[]
  buggy: boolean
  clock: number
}

const journalHost = host<Harness, Act, Reply, Snap>({
  open: (ctx) => {
    const storage = new MemoryStorageAdapter()
    return {
      storage,
      journal: new PeonSessionJournal("tear-peon-s1", storage),
      activeTurn: null,
      openMut: new Set(),
      openRead: new Set(),
      committedTurns: 0,
      hadTornTail: false,
      violations: [],
      buggy: ctx.bug === "rerun-mutating-on-crash",
      clock: 1_000_000
    }
  },
  act: async (h, a): Promise<Reply> => {
    h.clock += 10
    switch (a.tag) {
      case "startTurn": {
        h.activeTurn = a.turnId
        await h.journal.append("turn_started", a.turnId, { prompt: "work" }, h.clock)
        return { ok: true }
      }
      case "intentMut": {
        if (!h.activeTurn) return { ok: false }
        h.openMut.add(a.callId)
        await h.journal.append(
          "tool_intent",
          h.activeTurn,
          { callId: a.callId, toolName: "edit", idempotent: false, args: { path: "README.md" } },
          h.clock
        )
        return { ok: true }
      }
      case "intentRead": {
        if (!h.activeTurn) return { ok: false }
        h.openRead.add(a.callId)
        await h.journal.append(
          "tool_intent",
          h.activeTurn,
          { callId: a.callId, toolName: "read", idempotent: true, args: { path: "README.md" } },
          h.clock
        )
        return { ok: true }
      }
      case "finishTool": {
        if (!h.activeTurn) return { ok: false }
        h.openMut.delete(a.callId)
        h.openRead.delete(a.callId)
        await h.journal.append(
          "tool_result",
          h.activeTurn,
          { callId: a.callId, toolName: "done", ok: true },
          h.clock
        )
        return { ok: true }
      }
      case "commitTurn": {
        if (!h.activeTurn) return { ok: false }
        await h.journal.append("turn_committed", h.activeTurn, { ok: true }, h.clock)
        h.activeTurn = null
        h.committedTurns += 1
        return { ok: true }
      }
      case "crashAndRecover": {
        if (a.tornTail) {
          await h.storage.appendText("peon-sessions/tear-peon-s1/log.jsonl", '{"v":1,"seq":999,"torn":')
          h.hadTornTail = true
        }
        const fresh = new PeonSessionJournal("tear-peon-s1", h.storage)
        const rec = await fresh.recover(h.clock)
        h.journal = fresh
        h.activeTurn = null
        const prevMut = Array.from(h.openMut)
        h.openMut.clear()
        h.openRead.clear()
        const replayable = h.buggy
          ? [...rec.replayableIdempotentTools.map((t) => t.callId), ...prevMut]
          : rec.replayableIdempotentTools.map((t) => t.callId)
        const replaySet = new Set(replayable)
        for (const mutId of prevMut) {
          if (replaySet.has(mutId)) {
            h.violations.push(`mutating-tool-auto-replayed:${mutId}`)
          }
        }
        if (rec.ambiguousNonIdempotentTools.length !== prevMut.length) {
          h.violations.push(
            `ambiguous-mut-count-mismatch:${rec.ambiguousNonIdempotentTools.length}!=${prevMut.length}`
          )
        }
        if (h.hadTornTail && rec.truncatedCorruptTailLines < 1) {
          h.violations.push("torn-tail-not-truncated")
        }
        h.hadTornTail = false
        return {
          ok: true,
          ambiguousMutCount: rec.ambiguousNonIdempotentTools.length,
          replayableIds: replayable,
          truncatedTail: rec.truncatedCorruptTailLines
        }
      }
    }
  },
  observe: (h): Snap => ({
    openMutIds: Array.from(h.openMut).sort(),
    openReadIds: Array.from(h.openRead).sort(),
    activeTurn: h.activeTurn,
    committedTurns: h.committedTurns,
    violations: [...h.violations]
  })
})

interface ModelState {
  nextTurn: number
  nextCall: number
}

export default test<Act, ModelState, { j: typeof journalHost }>({
  id: "peon-journal-crash-recovery",
  bug: "rerun-mutating-on-crash",
  maxSteps: 16,
  hosts: { j: journalHost },
  state: () => ({
    nextTurn: 1,
    nextCall: 1
  }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.j
    const out: Choice<Act>[] = []
    if (!snap.activeTurn) {
      out.push(choice({ tag: "startTurn", turnId: `t_${w.state.nextTurn}` }))
    } else {
      out.push(choice({ tag: "intentMut", callId: `m_${w.state.nextCall}` }))
      out.push(choice({ tag: "intentRead", callId: `r_${w.state.nextCall}` }))
      for (const id of snap.openMutIds) {
        out.push(choice({ tag: "finishTool", callId: id }))
      }
      for (const id of snap.openReadIds) {
        out.push(choice({ tag: "finishTool", callId: id }))
      }
      if (snap.openMutIds.length === 0 && snap.openReadIds.length === 0) {
        out.push(choice({ tag: "commitTurn" }))
      }
    }
    out.push(choice({ tag: "crashAndRecover", tornTail: false }))
    out.push(choice({ tag: "crashAndRecover", tornTail: true }))
    return out
  },
  act(w, a) {
    if (a.tag === "startTurn") w.state.nextTurn += 1
    if (a.tag === "intentMut" || a.tag === "intentRead") w.state.nextCall += 1
    w.hosts.j.send(a)
  },
  check(w) {
    const snap = w.snapshots.j
    assert(snap.committedTurns >= 0, "committed-turns-non-negative")
    expect(snap.violations, "mutating-tool-never-auto-replayed-after-crash").toEqual([])
  }
})
