/**
 * Port of OpenAgents Desktop's `TitleGenerator.swift` (automatic thread titling).
 *
 * Generates concise, recognizable conversation titles asynchronously after the first message,
 * trying Gemini API key, OpenRouter, and finally a clean deterministic fallback so
 * conversations never show raw UUIDs.
 */

import { serverFetchCompat } from "./http/effectHttp.ts"

export interface TitleGenerationResult {
  readonly title: string
  readonly needsRefinement: boolean
  readonly backend: string
}

const MAX_MESSAGE_CHARS = 8_000
const MAX_TITLE_CHARS = 120

const RESPONSE_JSON_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    needsRefinement: { type: "boolean" }
  },
  required: ["title", "needsRefinement"],
  additionalProperties: false
} as const

function limitSection(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return `${value.slice(0, maxChars)}\n\n[truncated]`
}

function avoidRule(projectTitle: string | undefined, others: string): string {
  const name = projectTitle?.trim() ?? ""
  if (name.length > 0) {
    return `- Never include the project name (${JSON.stringify(name)}); the UI already shows it next to the title. Avoid ${others}.`
  }
  return `- Avoid project names already visible in the UI, ${others}.`
}

export function buildInitialTitlePrompt(message: string, projectTitle?: string): string {
  const header = [
    "Generate a title that will help the user recognize this OpenAgents chat weeks later.",
    "Return JSON with keys title and needsRefinement.",
    'Set needsRefinement to true only if the subject is still unknown, such as an unresolved link, "fix this", or an unexplained attachment. Otherwise set it to false.',
    "",
    "Before answering, silently reduce the request to:",
    "- Subject: What system, feature, or problem is this really about?",
    "- Outcome: What does the user ultimately want to understand or change?",
    "- Incidental instructions: What only describes how the agent should do the work?",
    "",
    "Title the subject and outcome. Discard incidental instructions.",
    "",
    "Editorial rules:",
    "- 3-8 words, fewer than 40 characters.",
    "- Use a compact noun phrase or clear action phrase.",
    "- Capture the umbrella goal when the request lists several symptoms or steps.",
    "- Name the product change, not the mock, plan, report, branch, or PR used to produce it.",
    "- Models, subagents, tools, output formats, and monitoring instructions do not belong in the title unless they are themselves the topic.",
    '- For reviews, name what is being reviewed and the relevant concern. Avoid generic titles such as "Review PR 123" when context reveals the subject.',
    "- For research, name the question domain rather than the requested research process.",
    "- Do not claim the work is complete.",
    "- Do not copy and truncate the user's message.",
    avoidRule(projectTitle, "quotes, labels, filler, and trailing punctuation")
  ].join("\n")

  const body = limitSection(message, MAX_MESSAGE_CHARS)
  return `${header}\n\nUser message:\n${body}`
}

function stripMatchingQuotes(value: string): string {
  let s = value
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["`", "`"],
    ["\u201c", "\u201d"],
    ["\u2018", "\u2019"]
  ]
  let changed = true
  while (changed && s.length >= 2) {
    changed = false
    for (const [open, close] of pairs) {
      if (s.startsWith(open) && s.endsWith(close)) {
        s = s.slice(open.length, s.length - close.length).trim()
        changed = true
        break
      }
    }
  }
  return s
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  let text = raw.trim()
  if (text.startsWith("```")) {
    const lines = text.split(/\r?\n/)
    const inner: string[] = []
    for (let i = 1; i < lines.length; i++) {
      if (lines[i]!.trim().startsWith("```")) break
      inner.push(lines[i]!)
    }
    text = inner.join("\n").trim()
  }
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // fall through to balanced brace extraction
  }
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1))
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return null
    }
  }
  return null
}

export function sanitizeTitle(raw: string): string {
  let candidate = raw.trim()
  const unwrapped = extractJsonObject(candidate)?.["title"]
  if (typeof unwrapped === "string") {
    candidate = unwrapped
  }
  if (candidate.startsWith("```")) {
    candidate = candidate
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("```"))
      .join("\n")
  }

  const firstLine =
    candidate
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? ""

  let s = firstLine
  const lower = s.toLowerCase()
  for (const prefix of ["title:", "chat title:", "thread title:"]) {
    if (lower.startsWith(prefix)) {
      s = s.slice(prefix.length).trim()
      break
    }
  }

  s = stripMatchingQuotes(s)
  s = s.replace(/\s+/g, " ").trim()
  while (s.length > 0 && (s.endsWith(".") || s.endsWith(":") || s.endsWith(";"))) {
    s = s.slice(0, -1)
  }
  s = stripMatchingQuotes(s.trim())

  if (s.length === 0) return ""
  if (s.length <= MAX_TITLE_CHARS) return s
  const prefix = s.slice(0, MAX_TITLE_CHARS - 3).trim()
  return prefix.length === 0 ? "" : `${prefix}...`
}

export function parseTitleResponse(raw: string, backend: string): TitleGenerationResult | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null

  const jsonObj = extractJsonObject(trimmed)
  if (jsonObj && typeof jsonObj["title"] === "string") {
    const clean = sanitizeTitle(jsonObj["title"])
    if (clean.length === 0) return null
    const needsRefinement = Boolean(jsonObj["needsRefinement"])
    return { title: clean, needsRefinement, backend }
  }

  const clean = sanitizeTitle(trimmed)
  if (clean.length === 0) return null
  return { title: clean, needsRefinement: false, backend }
}

/**
 * Deterministic fallback when no LLM API key is configured on the server.
 */
export function fallbackTitleFromMessage(message: string): string {
  const firstLine =
    message
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? ""
  let s = firstLine.replace(/\s+/g, " ").trim()
  s = s.replace(/^(?:hey|hi|hello|ok|okay|please|can you|could you|would you)\b[\s,:-]*/i, "").trim()
  if (s.length === 0) s = firstLine.replace(/\s+/g, " ").trim()
  if (s.length === 0) return "New chat"
  if (s.length > 48) {
    const cut = s.slice(0, 48)
    const lastSpace = cut.lastIndexOf(" ")
    s = (lastSpace > 16 ? cut.slice(0, lastSpace) : cut).trim()
  }
  s = s.replace(/[.:;,]+$/, "").trim()
  if (s.length === 0) return "New chat"
  return s[0]!.toUpperCase() + s.slice(1)
}

async function generateViaGemini(
  apiKey: string,
  prompt: string
): Promise<TitleGenerationResult | null> {
  const model = (process.env["OA_TITLE_GEMINI_MODEL"] ?? "gemini-2.5-flash-lite").trim()
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
  const res = await serverFetchCompat(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 128,
        responseMimeType: "application/json",
        responseJsonSchema: RESPONSE_JSON_SCHEMA
      }
    }),
    timeoutMs: 8_000
  })
  if (!res.ok) return null
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  }
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? ""
  return parseTitleResponse(text, "gemini")
}

async function generateViaChatCompletions(
  url: string,
  apiKey: string,
  model: string,
  prompt: string,
  backend: string
): Promise<TitleGenerationResult | null> {
  const res = await serverFetchCompat(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 128,
      messages: [{ role: "user", content: prompt }]
    }),
    timeoutMs: 8_000
  })
  if (!res.ok) return null
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>
  }
  const text = data.choices?.[0]?.message?.content ?? ""
  return parseTitleResponse(text, backend)
}

export async function generateConversationTitle(
  message: string,
  projectTitle?: string
): Promise<TitleGenerationResult> {
  const trimmed = message.trim()
  if (trimmed.length === 0) {
    return { title: "New chat", needsRefinement: true, backend: "fallback" }
  }

  const prompt = buildInitialTitlePrompt(trimmed, projectTitle)

  const geminiKey = (process.env["GEMINI_API_KEY"] ?? process.env["GOOGLE_API_KEY"] ?? "").trim()
  if (geminiKey.length > 0) {
    try {
      const result = await generateViaGemini(geminiKey, prompt)
      if (result) return result
    } catch {
      // fall through
    }
  }

  const openRouterKey = (process.env["OPENROUTER_API_KEY"] ?? "").trim()
  if (openRouterKey.length > 0) {
    try {
      const result = await generateViaChatCompletions(
        "https://openrouter.ai/api/v1/chat/completions",
        openRouterKey,
        "google/gemini-2.5-flash-lite",
        prompt,
        "openrouter"
      )
      if (result) return result
    } catch {
      // fall through
    }
  }

  return {
    title: fallbackTitleFromMessage(trimmed),
    needsRefinement: false,
    backend: "fallback"
  }
}
