// Firm reason: 1 (Unit & HtmlPlay verification for #14492: Personal Memory UI, Org Knowledge Search, Disclosure Policy UI, and Claude Code JSONL consult history).
// @vitest-environment happy-dom
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { handleDesktopChatsRequest } from "@openagentsinc/shared/node/desktop-chat-history.ts"
import { PersonalMemoryAndConsultHost } from "../client/components/PersonalMemoryAndConsultHost.ts"
import { ProjectKnowledgeSearchHost } from "../client/components/ProjectKnowledgeSearchHost.ts"

const tmpDirs: Array<string> = []
afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Personal Memory, Org Semantic Search, Disclosure Policy UI & Claude Code Consult (#14492)", () => {
  it("scans, searches, reads, and scrubs secrets from Claude Code ~/.claude/projects/**/*.jsonl transcripts", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-claude-consult-"))
    tmpDirs.push(tmp)
    const claudeDir = path.join(tmp, ".claude", "projects")
    const projDir = path.join(claudeDir, "-Users-evan-work-arena-os")
    fs.mkdirSync(projDir, { recursive: true })
    const sessionFile = path.join(projDir, "sess-gibson-launch-1.jsonl")
    const lines = [
      JSON.stringify({
        type: "user",
        cwd: "/Users/evan/work/arena-os",
        timestamp: "2026-12-07T14:00:00.000Z",
        message: { role: "user", content: "What did we decide about Toast POS vs valet for Gibson?" }
      }),
      JSON.stringify({
        type: "assistant",
        cwd: "/Users/evan/work/arena-os",
        timestamp: "2026-12-07T14:00:10.000Z",
        message: {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "Decision: ship Toast POS before SXSW and defer valet to summer. Secret token sk-proj-1234567890abcdefghijklmnop must stay scrubbed."
            }
          ]
        }
      })
    ]
    fs.writeFileSync(sessionFile, lines.join("\n"), "utf8")

    const opts = {
      antigravityDir: path.join(tmp, "empty-ag"),
      openagentsDir: path.join(tmp, "empty-oa"),
      claudeDir
    }

    const listed = handleDesktopChatsRequest({ action: "list", source: "claude", limit: 10 }, opts)
    expect(listed.ok).toBe(true)
    if (listed.ok && listed.action === "list") {
      expect(listed.chats).toHaveLength(1)
      expect(listed.chats[0]!.source).toBe("claude")
      expect(listed.chats[0]!.chatId).toBe("sess-gibson-launch-1")
    }

    const searched = handleDesktopChatsRequest(
      { action: "search", source: "all", query: "Toast POS", limit: 10 },
      opts
    )
    expect(searched.ok).toBe(true)
    if (searched.ok && searched.action === "search") {
      expect(searched.hits).toHaveLength(1)
      expect(searched.hits[0]!.source).toBe("claude")
      expect(searched.hits[0]!.matchSnippet).toContain("Toast POS")
    }

    const read = handleDesktopChatsRequest(
      { action: "read", source: "claude", chatId: "sess-gibson-launch-1" },
      opts
    )
    expect(read.ok).toBe(true)
    if (read.ok && read.action === "read") {
      expect(read.chat.messages).toHaveLength(2)
      expect(read.chat.messages[1]!.text).not.toContain("sk-proj-1234567890abcdefghijklmnop")
    }
  })

  it.effect(
    "drives PersonalMemoryAndConsultHost (remember/forget personal memory + save DisclosurePolicy) and ProjectKnowledgeSearchHost via HtmlPlay",
    () =>
      Effect.gen(function*() {
        const calls: Array<{ url: string; method: string; body?: unknown }> = []
        const prevFetch = globalThis.fetch
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
          const parsedUrl = new URL(rawUrl, "http://localhost")
          const url = `${parsedUrl.pathname}${parsedUrl.search}`
          const method = (init?.method ?? "GET").toUpperCase()
          const rawBody =
            typeof init?.body === "string"
              ? init.body
              : init?.body instanceof Uint8Array
                ? new TextDecoder().decode(init.body)
                : undefined
          const body = rawBody !== undefined && rawBody.length > 0 ? JSON.parse(rawBody) : undefined
          calls.push({ url, method, ...(body !== undefined ? { body } : {}) })
          if (url === "/api/scopes/user/me/memory" && method === "GET") {
            return new Response(
              JSON.stringify({
                facts: [{ id: "f1", key: "pref.tests", value: "Always run pnpm verify" }]
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url === "/api/scopes/user/me/memory" && method === "POST") {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          if (url === "/api/scopes/account/me/disclosure-policy" && method === "GET") {
            return new Response(
              JSON.stringify({
                policy: {
                  requireSignoffForExternal: true,
                  redactedFields: ["ssn", "payroll"],
                  maxRows: 8
                }
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url === "/api/scopes/account/me/disclosure-policy" && method === "PUT") {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          if (url.endsWith("/context/select") && method === "POST") {
            return new Response(
              JSON.stringify({
                selected: [
                  {
                    chunkId: "chk_gibson_1",
                    scope: "team",
                    sourceTitle: "Gibson Opening Spec",
                    text: "Target opening is SXSW in March with Toast POS."
                  }
                ]
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("{}", { status: 404 })
        }) as typeof fetch

        try {
          // 1. Personal Memory + Disclosure Policy UI
          yield* Effect.gen(function*() {
            const play = yield* HtmlPlay.make(PersonalMemoryAndConsultHost, { signedIn: true })
            yield* TestClock.adjust("30 millis")
            yield* play.expect(Locator.testId("personal-memory-row-pref.tests")).toExist()

            yield* play.type(
              Locator.testId("personal-memory-input"),
              "Use Effect v4 Schema everywhere"
            )
            yield* play.click(Locator.testId("personal-memory-add-btn"))
            yield* TestClock.adjust("20 millis")

            yield* play.click(Locator.testId("disclosure-save-btn"))
            yield* TestClock.adjust("20 millis")

            expect(
              calls.some(
                (c) =>
                  c.url === "/api/scopes/user/me/memory" &&
                  c.method === "POST" &&
                  (c.body as Record<string, unknown>)["op"] === "upsert"
              )
            ).toBe(true)
            expect(
              calls.some(
                (c) =>
                  c.url === "/api/scopes/account/me/disclosure-policy" && c.method === "PUT"
              )
            ).toBe(true)
          }).pipe(Effect.provide(TestHost.layer()))

          // 2. Project & Org Knowledge Search UI
          yield* Effect.gen(function*() {
            const play = yield* HtmlPlay.make(ProjectKnowledgeSearchHost, {
              projectId: "prj_arena_1"
            })
            yield* play.type(Locator.testId("knowledge-search-input"), "Gibson Toast")
            yield* play.click(Locator.testId("knowledge-search-btn"))
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("knowledge-hit-chk_gibson_1")).toExist()
          }).pipe(Effect.provide(TestHost.layer()))
        } finally {
          globalThis.fetch = prevFetch
        }
      })
  )
})
