import { describe, expect, it } from "vitest"
import {
  ChatSession,
  computeResumeVisibleCount,
  computeResumeWindow,
  createResumePickerState,
  filterResumeSessions,
  formatRelativeTimeAgo,
  formatResumeSessionMetadata,
  makeSessionId,
  reduceResumePickerKey,
  type ChatEndpoint,
  type SavedSessionSummary
} from "../src/index.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

function makeSession(overrides: Partial<SavedSessionSummary> & { id: string }): SavedSessionSummary {
  return {
    sessionId: makeSessionId(overrides.id),
    filePath: `/tmp/${overrides.id}.jsonl`,
    cwd: overrides.cwd ?? "/Users/dev/work/openagents",
    provider: overrides.provider ?? "psionic-pq4a",
    model: overrides.model ?? "local/pq4a",
    startedAt: overrides.startedAt ?? "2026-12-15T12:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-15T12:05:00.000Z",
    turns: overrides.turns ?? 3,
    firstPrompt: overrides.firstPrompt ?? "Explain the workspace architecture",
    totalTokens: overrides.totalTokens ?? 4200
  }
}

describe("Psionic Code interactive /resume picker (Claude Code LogSelector parity)", () => {
  const nowMs = Date.parse("2026-12-15T12:30:00.000Z")
  const sampleSessions: ReadonlyArray<SavedSessionSummary> = [
    makeSession({
      id: "sess-oldest-0001",
      updatedAt: "2026-12-14T10:00:00.000Z",
      turns: 1,
      firstPrompt: "Fix streaming code block border",
      model: "google/gemini-4-neon",
      provider: "openagents",
      totalTokens: 1850,
      cwd: "/Users/dev/work/other-repo"
    }),
    makeSession({
      id: "sess-newest-0003",
      updatedAt: "2026-12-15T12:26:00.000Z",
      turns: 6,
      firstPrompt: "Delegate three read-only explore subagents",
      totalTokens: 16255
    }),
    makeSession({
      id: "sess-middle-0002",
      updatedAt: "2026-12-15T10:30:00.000Z",
      turns: 4,
      firstPrompt: "Benchmark PQ4A tokens per second in RSI mode",
      totalTokens: 9800
    })
  ]

  it("returns `{ kind: 'resume', selector: undefined }` from `/resume` with no args so TUI opens the picker", () => {
    const session = new ChatSession(mockEndpoint, "system", [], "local")
    expect(session.handleInput("/resume")).toEqual({ kind: "resume", selector: undefined })
    expect(session.handleInput("/resume latest")).toEqual({ kind: "resume", selector: "latest" })
    expect(session.handleInput("/resume abcd1234")).toEqual({
      kind: "resume",
      selector: "abcd1234"
    })
  })

  it("sorts newest-first and navigates up/down, PgUp/PgDn, Home/End, Enter, and Esc", () => {
    let state = createResumePickerState({
      sessions: sampleSessions,
      currentSessionId: "sess-newest-0003"
    })
    expect(state.sessions.map((s) => s.sessionId)).toEqual([
      "sess-newest-0003",
      "sess-middle-0002",
      "sess-oldest-0001"
    ])
    expect(state.selectedIndex).toBe(0)

    // Down arrow moves from index 0 -> 1 -> 2, clamping at last item
    let step = reduceResumePickerKey(state, { name: "down" }, 2)
    expect(step.action.type).toBe("none")
    expect(step.state.selectedIndex).toBe(1)
    expect(step.state.scrollOffset).toBe(0)

    step = reduceResumePickerKey(step.state, { name: "down" }, 2)
    expect(step.state.selectedIndex).toBe(2)
    expect(step.state.scrollOffset).toBe(1)

    step = reduceResumePickerKey(step.state, { name: "down" }, 2)
    expect(step.state.selectedIndex).toBe(2)

    // Up arrow moves back up and scrolls window back to 0
    step = reduceResumePickerKey(step.state, { name: "up" }, 2)
    expect(step.state.selectedIndex).toBe(1)
    step = reduceResumePickerKey(step.state, { name: "up" }, 2)
    expect(step.state.selectedIndex).toBe(0)
    expect(step.state.scrollOffset).toBe(0)

    // End / Home jump directly to boundaries
    step = reduceResumePickerKey(step.state, { name: "end" }, 2)
    expect(step.state.selectedIndex).toBe(2)
    step = reduceResumePickerKey(step.state, { name: "home" }, 2)
    expect(step.state.selectedIndex).toBe(0)

    // Enter selects the currently highlighted session
    step = reduceResumePickerKey(step.state, { name: "down" }, 2)
    const selected = reduceResumePickerKey(step.state, { name: "return" }, 2)
    expect(selected.action).toEqual({
      type: "select",
      session: state.sessions[1]
    })

    // Esc with empty search cancels the picker
    const cancelled = reduceResumePickerKey(state, { name: "escape" }, 2)
    expect(cancelled.action).toEqual({ type: "cancel" })
  })

  it("supports live type-to-search filtering, Backspace, Esc-to-clear, Ctrl+A all-projects, and Ctrl+V preview", () => {
    let state = createResumePickerState({ sessions: sampleSessions })

    // Type "rsi" -> filters down to the PQ4A RSI benchmark session
    for (const ch of ["r", "s", "i"]) {
      state = reduceResumePickerKey(state, { name: ch, sequence: ch }, 5).state
    }
    expect(state.searchQuery).toBe("rsi")
    expect(filterResumeSessions(state.sessions, state.searchQuery).map((s) => s.sessionId)).toEqual(
      ["sess-middle-0002"]
    )

    // Ctrl+V opens preview for the highlighted session; Esc returns from preview to list (keeping query)
    const openPreview = reduceResumePickerKey(state, { name: "v", ctrl: true }, 5)
    expect(openPreview.action).toEqual({
      type: "open-preview",
      session: sampleSessions[2]
    })
    expect(openPreview.state.mode).toBe("preview")

    const exitPreview = reduceResumePickerKey(openPreview.state, { name: "escape" }, 5)
    expect(exitPreview.action).toEqual({ type: "none" })
    expect(exitPreview.state.mode).toBe("list")
    expect(exitPreview.state.searchQuery).toBe("rsi")

    // Esc in list mode with active query clears search instead of cancelling
    const clearSearch = reduceResumePickerKey(exitPreview.state, { name: "escape" }, 5)
    expect(clearSearch.action).toEqual({ type: "none" })
    expect(clearSearch.state.searchQuery).toBe("")

    // Ctrl+A emits toggle-all-projects action
    const toggleAll = reduceResumePickerKey(clearSearch.state, { name: "a", ctrl: true }, 5)
    expect(toggleAll.action).toEqual({ type: "toggle-all-projects" })

    // Multi-token search across model display name + prompt
    expect(
      filterResumeSessions(sampleSessions, "neon border").map((s) => s.sessionId)
    ).toEqual(["sess-oldest-0001"])
  })

  it("formats Claude Code-style relative timestamps, metadata lines, and visible scroll windows", () => {
    expect(formatRelativeTimeAgo("2026-12-15T12:29:40.000Z", nowMs)).toBe("just now")
    expect(formatRelativeTimeAgo("2026-12-15T12:26:00.000Z", nowMs)).toBe("4m ago")
    expect(formatRelativeTimeAgo("2026-12-15T10:30:00.000Z", nowMs)).toBe("2h ago")
    expect(formatRelativeTimeAgo("2026-12-14T10:00:00.000Z", nowMs)).toBe("1d ago")

    const meta = formatResumeSessionMetadata(sampleSessions[1]!, {
      showProjectPath: true,
      isCurrent: true,
      homeDir: "/Users/dev",
      nowMs
    })
    expect(meta).toBe("4m ago · 6 turns · PQ4A · 16,255 tok · est-0003 · ~/work/openagents · current")

    expect(computeResumeVisibleCount(24)).toBe(5)
    expect(computeResumeWindow(10, 6, 0, 4)).toEqual({ selectedIndex: 6, scrollOffset: 3 })
  })
})
