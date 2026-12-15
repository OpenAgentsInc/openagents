/**
 * Layer 3 — Built-in productivity tools matching OpenCode & Coder Book:
 * - `todowrite` / `todoread` + `TodoStore` for structured session task tracking
 * - `webfetch` with SSRF host checks, bounded timeout, and HTML-to-Markdown conversion
 */
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { WorkspaceTool } from "./workspaceTools.ts"

export const TodoItemStatus = Schema.Literals(["pending", "in_progress", "completed", "cancelled"])
export type TodoItemStatus = typeof TodoItemStatus.Type

export const TodoItemPriority = Schema.Literals(["high", "medium", "low"])
export type TodoItemPriority = typeof TodoItemPriority.Type

export const TodoItemSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  content: Schema.NonEmptyString,
  status: TodoItemStatus,
  priority: Schema.optionalKey(TodoItemPriority)
})
export type TodoItem = typeof TodoItemSchema.Type

const TodoListSchema = Schema.Array(TodoItemSchema)
const TodoListFromJsonString = Schema.fromJsonString(TodoListSchema)

const TodoWriteArgsJson = Schema.fromJsonString(
  Schema.Struct({
    todos: Schema.Union([TodoListSchema, TodoListFromJsonString])
  })
)

const WebFetchArgsJson = Schema.fromJsonString(
  Schema.Struct({
    url: Schema.NonEmptyString,
    max_chars: Schema.optionalKey(Schema.Number)
  })
)

export interface TodoSummaryCounts {
  readonly completed: number
  readonly total: number
}

export class TodoStore {
  private items: Array<TodoItem> = []
  private readonly listeners = new Set<() => void>()

  list(): ReadonlyArray<TodoItem> {
    return this.items
  }

  replaceAll(next: ReadonlyArray<TodoItem>): void {
    this.items = [...next]
    for (const listener of this.listeners) {
      listener()
    }
  }

  clear(): void {
    this.replaceAll([])
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSummaryCounts(): TodoSummaryCounts {
    let completed = 0
    for (const item of this.items) {
      if (item.status === "completed") completed += 1
    }
    return { completed, total: this.items.length }
  }

  formatList(): string {
    if (this.items.length === 0) {
      return "No active todos in this session."
    }
    const { completed, total } = this.getSummaryCounts()
    const lines: Array<string> = [`Session todos (${completed}/${total} completed):`]
    for (const item of this.items) {
      const icon = Match.value(item.status).pipe(
        Match.when("completed", () => "✓"),
        Match.when("in_progress", () => "◐"),
        Match.when("cancelled", () => "✕"),
        Match.when("pending", () => "○"),
        Match.exhaustive
      )
      const prio = item.priority ? ` [${item.priority}]` : ""
      lines.push(`  ${icon} ${item.content}${prio} (${item.id})`)
    }
    return lines.join("\n")
  }
}

export function createTodoTools(store: TodoStore): ReadonlyArray<WorkspaceTool> {
  const todowrite: WorkspaceTool = {
    name: "todowrite",
    description:
      "Create or update the structured session task checklist (`todos`: array of `{ id, content, status: 'pending'|'in_progress'|'completed'|'cancelled', priority?: 'high'|'medium'|'low' }`).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        todos: {
          type: "string",
          description:
            "JSON array of todo objects `{ id, content, status, priority? }` representing the complete updated checklist."
        }
      },
      required: ["todos"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => false,
    isReadOnly: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(TodoWriteArgsJson)(raw.trim() || "{}")
      return Option.isSome(decoded) ? `${decoded.value.todos.length} items` : ""
    },
    executeRaw: (rawArgs) =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(TodoWriteArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid todos",
            content:
              "Invalid `todowrite` arguments. Expected `{ todos: [{ id, content, status: 'pending'|'in_progress'|'completed'|'cancelled' }] }`."
          }
        }
        store.replaceAll(decoded.value.todos)
        const { completed, total } = store.getSummaryCounts()
        return {
          ok: true,
          preview: `${completed}/${total} done`,
          content: store.formatList()
        }
      })
  }

  const todoread: WorkspaceTool = {
    name: "todoread",
    description: "Read the current session todo checklist.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {},
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: () => "",
    executeRaw: () =>
      Effect.sync(() => {
        const { completed, total } = store.getSummaryCounts()
        return {
          ok: true,
          preview: total === 0 ? "empty" : `${completed}/${total} done`,
          content: store.formatList()
        }
      })
  }

  return [todoread, todowrite]
}

export function isBlockedWebFetchHost(hostname: string): boolean {
  const lower = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
  if (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower === "169.254.169.254" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true
  }
  if (/^10\./.test(lower) || /^192\.168\./.test(lower) || /^169\.254\./.test(lower)) {
    return true
  }
  const m172 = /^172\.(\d+)\./.exec(lower)
  if (m172) {
    const second = Number.parseInt(m172[1] ?? "0", 10)
    if (second >= 16 && second <= 31) return true
  }
  return false
}

export function htmlToReadableMarkdown(html: string): string {
  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, "\n```\n$1\n```\n")
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)")
    .replace(/<\/(p|div|section|article|tr|br)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")

  text = text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()

  return text
}

export function createWebFetchTool(fetchImpl: typeof fetch = fetch): WorkspaceTool {
  return {
    name: "webfetch",
    description:
      "Fetch a public http(s) web page or API document and return readable Markdown/text (15s timeout, bounded output).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Public http:// or https:// URL to fetch."
        },
        max_chars: {
          type: "number",
          description: "Optional max characters to return (default 8000, max 12000)."
        }
      },
      required: ["url"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(WebFetchArgsJson)(raw.trim() || "{}")
      return Option.isSome(decoded) ? decoded.value.url.slice(0, 64) : ""
    },
    executeRaw: (rawArgs) =>
      Effect.tryPromise({
        try: async () => {
          const decoded = Schema.decodeOption(WebFetchArgsJson)(rawArgs.trim() || "{}")
          if (Option.isNone(decoded)) {
            return {
              ok: false,
              preview: "invalid url",
              content: "Invalid `webfetch` arguments. Expected `{ url: string }`."
            }
          }
          let parsedUrl: URL
          try {
            parsedUrl = new URL(decoded.value.url.trim())
          } catch {
            return {
              ok: false,
              preview: "malformed url",
              content: `Invalid URL: '${decoded.value.url}'.`
            }
          }
          if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
            return {
              ok: false,
              preview: "unsupported protocol",
              content: `Blocked protocol '${parsedUrl.protocol}'. Only http:// and https:// are allowed.`
            }
          }
          if (isBlockedWebFetchHost(parsedUrl.hostname)) {
            return {
              ok: false,
              preview: "private host blocked",
              content: `Blocked private/loopback host '${parsedUrl.hostname}'.`
            }
          }
          const maxChars = Math.max(
            500,
            Math.min(12_000, Math.round(decoded.value.max_chars ?? 8_000))
          )
          const res = await fetchImpl(parsedUrl.toString(), {
            method: "GET",
            headers: {
              "user-agent": "PsionicCode/0.1 (+https://openagents.com)",
              accept: "text/markdown, text/html, text/plain, application/json;q=0.9"
            },
            signal: AbortSignal.timeout(15_000)
          })
          if (!res.ok) {
            return {
              ok: false,
              preview: `HTTP ${res.status}`,
              content: `GET ${parsedUrl.toString()} failed with HTTP ${res.status}.`
            }
          }
          const ct = (res.headers.get("content-type") ?? "").toLowerCase()
          const rawBody = await res.text()
          const readable = ct.includes("text/html")
            ? htmlToReadableMarkdown(rawBody)
            : rawBody.trim()
          const clipped =
            readable.length > maxChars
              ? `${readable.slice(0, maxChars)}\n…[truncated ${readable.length - maxChars} chars]`
              : readable
          return {
            ok: true,
            preview: `${clipped.length} chars`,
            content: clipped.length > 0 ? clipped : "(empty response body)"
          }
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.catch((msg) =>
          Effect.succeed({
            ok: false,
            preview: "fetch failed",
            content: `webfetch failed: ${msg}`
          })
        )
      )
  }
}
