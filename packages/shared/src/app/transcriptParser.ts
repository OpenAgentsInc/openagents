import type { DiffFileModel, DiffLine, ToolStep } from "@openagentsinc/app-contracts";

export interface RawSseSessionEvent {
  readonly type: string;
  readonly seq?: number;
  readonly sessionID?: string;
  readonly turnNumber?: number;
  readonly timestamp?: string;
  readonly prompt?: string;
  readonly error?: string;
  readonly approvalID?: string;
  readonly decision?: string;
  readonly approval?: {
    readonly approvalID?: string;
    readonly id?: string;
    readonly toolName?: string;
    readonly summary?: string;
    readonly command?: string;
    readonly args?: unknown;
  };
  readonly event?: {
    readonly _tag?: string;
    readonly id?: string;
    readonly turnId?: string;
    readonly text?: string;
    readonly reasoning?: string;
    readonly component?: string;
    readonly summary?: string;
    readonly latencyMs?: number;
    readonly name?: string;
    readonly rawArgs?: string;
    readonly detail?: string;
    readonly chunk?: string;
    readonly preview?: string;
    readonly fullOutput?: string;
    readonly content?: string;
    readonly ok?: boolean;
    readonly durationMs?: number;
    readonly mutated?: boolean;
    readonly metrics?: {
      readonly tokensPerSecond?: number;
      readonly outputTokens?: number;
      readonly elapsedMs?: number;
    };
  };
}

export type MarkdownBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "bullets"; readonly items: ReadonlyArray<string> }
  | { readonly kind: "code"; readonly language: string; readonly code: string };

export interface TranscriptApprovalEntry {
  readonly kind: "approval";
  readonly id: string;
  readonly approvalId: string;
  readonly toolName: string;
  readonly command: string;
  readonly turnNumber: number;
  readonly timestamp?: string | undefined;
  readonly resolvedDecision?: string | undefined;
}

export type TranscriptEntry =
  | {
      readonly kind: "user";
      readonly id: string;
      readonly turnNumber: number;
      readonly text: string;
      readonly timestamp?: string | undefined;
    }
  | {
      readonly kind: "work_group";
      readonly id: string;
      readonly turnNumber: number;
      readonly summary: string;
      readonly totalDuration: string;
      readonly steps: ReadonlyArray<ToolStep>;
      readonly additions: number;
      readonly deletions: number;
    }
  | {
      readonly kind: "thought";
      readonly id: string;
      readonly turnNumber: number;
      readonly headline: string;
      readonly text: string;
    }
  | {
      readonly kind: "assistant";
      readonly id: string;
      readonly turnNumber: number;
      readonly text: string;
      readonly blocks: ReadonlyArray<MarkdownBlock>;
      readonly timestamp?: string | undefined;
      readonly metricsLabel?: string | undefined;
      readonly streaming?: boolean | undefined;
    }
  | {
      readonly kind: "error";
      readonly id: string;
      readonly turnNumber: number;
      readonly message: string;
      readonly aborted?: boolean | undefined;
      readonly timestamp?: string | undefined;
    }
  | TranscriptApprovalEntry
  | {
      readonly kind: "lifecycle";
      readonly id: string;
      readonly label: string;
      readonly detail: string;
    };

export type InlineSpan =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "bold"; readonly text: string }
  | { readonly kind: "italic"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly label: string; readonly url: string };

/**
 * Parses inline Markdown spans (`**bold**`, `*italic*`, `` `code` ``, `[label](https://...)`,
 * and bare `https://...` URLs) for clean native rendering without stripping formatting.
 */
export function parseInlineMarkdown(input: string): ReadonlyArray<InlineSpan> {
  const spans: InlineSpan[] = [];
  const tokenRe =
    /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)<>]+|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(input)) !== null) {
    if (match.index > lastIndex) {
      spans.push({ kind: "text", text: input.slice(lastIndex, match.index) });
    }
    const tok = match[0]!;
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      spans.push({ kind: "bold", text: tok.slice(2, -2) });
    } else if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      spans.push({ kind: "code", text: tok.slice(1, -1) });
    } else if (tok.startsWith("[")) {
      const m = /^\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(tok);
      if (m) {
        spans.push({ kind: "link", label: m[1]!, url: m[2]! });
      } else {
        spans.push({ kind: "text", text: tok });
      }
    } else if (tok.startsWith("http://") || tok.startsWith("https://")) {
      const trimmedUrl = tok.replace(/[.,;:!?]+$/, "");
      const trailing = tok.slice(trimmedUrl.length);
      spans.push({ kind: "link", label: trimmedUrl, url: trimmedUrl });
      if (trailing) spans.push({ kind: "text", text: trailing });
    } else if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      spans.push({ kind: "italic", text: tok.slice(1, -1) });
    } else {
      spans.push({ kind: "text", text: tok });
    }
    lastIndex = match.index + tok.length;
  }

  if (lastIndex < input.length) {
    spans.push({ kind: "text", text: input.slice(lastIndex) });
  }
  return spans;
}

export interface ParsedTranscript {
  readonly entries: ReadonlyArray<TranscriptEntry>;
  readonly diffs: ReadonlyArray<DiffFileModel>;
  readonly latestSeq: number;
  readonly isTurnRunning: boolean;
  readonly activeStatus: string | null;
  readonly activeStartedAtMs: number | null;
  readonly totalAdditions: number;
  readonly totalDeletions: number;
}

/**
 * Tail-preserving middle truncation so exit codes & final errors stay visible.
 */
export function truncateToolOutputMiddle(text: string, maxChars = 1400): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  const headChars = Math.floor(maxChars * 0.42);
  const tailChars = maxChars - headChars - 36;
  const omitted = clean.length - headChars - tailChars;
  return `${clean.slice(0, headChars).trimEnd()}\n… (${omitted} chars omitted) …\n${clean.slice(clean.length - tailChars).trimStart()}`;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs < 10 ? secs.toFixed(1) : Math.round(secs)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function formatClockTime(iso?: string): string | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  const d = new Date(ms);
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const ampm = hours >= 12 ? "PM" : "AM";
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  const mm = minutes < 10 ? `0${minutes}` : `${minutes}`;
  return `${h12}:${mm} ${ampm}`;
}

export function formatRelativeTime(iso?: string, nowMs = Date.now()): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
}

function classifyToolKind(name: string): ToolStep["kind"] {
  const n = name.toLowerCase();
  if (
    n.includes("edit") ||
    n.includes("write") ||
    n.includes("patch") ||
    n.includes("replace") ||
    n.includes("create") ||
    n.includes("delete")
  ) {
    return "edit";
  }
  if (
    n.includes("grep") ||
    n.includes("search") ||
    n.includes("find") ||
    n.includes("glob") ||
    n.includes("list")
  ) {
    return "search";
  }
  if (
    n.includes("bash") ||
    n.includes("shell") ||
    n.includes("exec") ||
    n.includes("run") ||
    n.includes("cmd") ||
    n.includes("terminal")
  ) {
    return "run";
  }
  return "read";
}

function cleanToolTitle(name: string, kind: ToolStep["kind"]): string {
  const n = name.toLowerCase();
  if (n === "bash" || n === "run_command" || n === "shell") return "Run command";
  if (n === "read" || n === "read_file" || n === "view_file") return "Read file";
  if (n === "edit" || n === "edit_file" || n === "apply_patch") return "Edit file";
  if (n === "write" || n === "write_file") return "Write file";
  if (n === "list" || n === "list_dir") return "List directory";
  if (n === "grep" || n === "grep_search" || n === "search") return "Search codebase";
  if (n === "glob" || n === "find_by_name") return "Find files";
  switch (kind) {
    case "edit":
      return `Edit (${name})`;
    case "search":
      return `Search (${name})`;
    case "run":
      return `Run (${name})`;
    case "read":
      return name || "Tool";
  }
}

function extractTargetFromRawArgs(rawArgs?: string, fallback?: string): string {
  if (fallback && fallback.trim().length > 0 && fallback.trim() !== "{}") {
    return fallback.trim();
  }
  if (!rawArgs) return "";
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    const candidate =
      parsed.command ??
      parsed.cmd ??
      parsed.path ??
      parsed.file_path ??
      parsed.filePath ??
      parsed.query ??
      parsed.pattern ??
      parsed.url;
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  } catch {
    // ignore malformed partial JSON
  }
  return rawArgs.slice(0, 80);
}

function summarizeWorkGroup(steps: ReadonlyArray<ToolStep>, totalDurationMs: number): string {
  let reads = 0;
  let searches = 0;
  let edits = 0;
  let runs = 0;
  for (const s of steps) {
    if (s.kind === "read") reads += 1;
    else if (s.kind === "search") searches += 1;
    else if (s.kind === "edit") edits += 1;
    else runs += 1;
  }
  const parts: string[] = [];
  if (reads > 0) parts.push(`${reads} ${reads === 1 ? "read" : "reads"}`);
  if (searches > 0) parts.push(`${searches} ${searches === 1 ? "search" : "searches"}`);
  if (edits > 0) parts.push(`${edits} ${edits === 1 ? "edit" : "edits"}`);
  if (runs > 0) parts.push(`${runs} ${runs === 1 ? "run" : "runs"}`);
  const verb = totalDurationMs >= 1000 ? `Worked ${formatDurationMs(totalDurationMs)}` : "Worked";
  return parts.length > 0 ? `${verb} · ${parts.join(", ")}` : verb;
}

function extractThoughtHeadline(reasoning: string): string {
  const firstLine =
    reasoning
      .split("\n")
      .map((l) => l.replace(/^#+\s*/, "").replace(/\*\*/g, "").trim())
      .find((l) => l.length > 0) ?? "Thought";
  if (firstLine.length <= 68) return firstLine;
  return `${firstLine.slice(0, 65).trimEnd()}…`;
}

/**
 * Lightweight, zero-dependency Markdown block splitter for crisp native Nitro UI rendering
 * in Psionic Sans (prose/headings/bullets) and Psionic Mono (fenced code blocks).
 */
export function parseMarkdownBlocks(raw: string): ReadonlyArray<MarkdownBlock> {
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) return [];

  const blocks: MarkdownBlock[] = [];
  const lines = text.split("\n");
  let i = 0;

  let paragraphBuf: string[] = [];
  let bulletBuf: string[] = [];

  const flushParagraph = () => {
    if (paragraphBuf.length > 0) {
      blocks.push({ kind: "paragraph", text: paragraphBuf.join("\n").trim() });
      paragraphBuf = [];
    }
  };

  const flushBullets = () => {
    if (bulletBuf.length > 0) {
      blocks.push({ kind: "bullets", items: [...bulletBuf] });
      bulletBuf = [];
    }
  };

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    // Fenced code block
    if (trimmed.startsWith("```")) {
      flushParagraph();
      flushBullets();
      const language = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      const code = codeLines.join("\n").trimEnd();
      if (code.length > 0) {
        blocks.push({ kind: "code", language: language || "code", code });
      }
      continue;
    }

    // Blank line separates blocks
    if (trimmed.length === 0) {
      flushParagraph();
      flushBullets();
      i += 1;
      continue;
    }

    // Heading (#, ##, ###) or standalone **Bold Heading**
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushParagraph();
      flushBullets();
      const level = Math.min(3, headingMatch[1]!.length) as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, text: headingMatch[2]!.replace(/\*\*/g, "").trim() });
      i += 1;
      continue;
    }

    const boldHeadingMatch = /^\*\*([^*\n]{2,90})\*\*:?$/.exec(trimmed);
    if (boldHeadingMatch) {
      flushParagraph();
      flushBullets();
      blocks.push({ kind: "heading", level: 3, text: boldHeadingMatch[1]!.trim() });
      i += 1;
      continue;
    }

    // Unordered or numbered list item (preserve inline markdown markers for RichText renderer!)
    const bulletMatch = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      flushParagraph();
      bulletBuf.push(bulletMatch[1]!.trim());
      i += 1;
      continue;
    }

    flushBullets();
    paragraphBuf.push(line);
    i += 1;
  }

  flushParagraph();
  flushBullets();
  return blocks;
}

/**
 * Parses raw `text/event-stream` text from `GET /api/session/:id/log` into raw event objects.
 */
export function parseRawSseEvents(rawSse: string): ReadonlyArray<RawSseSessionEvent> {
  const out: RawSseSessionEvent[] = [];
  for (const line of rawSse.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as RawSseSessionEvent;
      if (parsed && typeof parsed.type === "string") {
        out.push(parsed);
      }
    } catch {
      // Ignore partial or malformed SSE lines.
    }
  }
  return out;
}

function parseUnifiedDiffFromToolOutput(
  filePath: string,
  output?: string,
): DiffFileModel | null {
  if (!output) return null;
  const rawLines = output.split("\n");
  const lines: DiffLine[] = [];
  let additions = 0;
  let deletions = 0;
  let oldLine = 1;
  let newLine = 1;
  let sawDiffMarker = false;

  for (const line of rawLines) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    const hunk = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
    if (hunk) {
      sawDiffMarker = true;
      oldLine = Number.parseInt(hunk[1]!, 10) || 1;
      newLine = Number.parseInt(hunk[2]!, 10) || 1;
      lines.push({ kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("+")) {
      sawDiffMarker = true;
      additions += 1;
      lines.push({ kind: "add", newLine, text: line.slice(1) });
      newLine += 1;
    } else if (line.startsWith("-")) {
      sawDiffMarker = true;
      deletions += 1;
      lines.push({ kind: "del", oldLine, text: line.slice(1) });
      oldLine += 1;
    } else if (sawDiffMarker && lines.length < 160) {
      lines.push({ kind: "context", oldLine, newLine, text: line.startsWith(" ") ? line.slice(1) : line });
      oldLine += 1;
      newLine += 1;
    }
  }

  if (!sawDiffMarker || (additions === 0 && deletions === 0)) return null;
  const status: "M" | "A" | "D" =
    deletions === 0 && additions > 0 ? "A" : additions === 0 && deletions > 0 ? "D" : "M";
  return {
    path: filePath || "modified-file",
    status,
    additions,
    deletions,
    lines: lines.slice(0, 180),
  };
}

function estimateDiffCounts(output?: string): { additions: number; deletions: number } | null {
  if (!output || (!output.includes("\n+") && !output.includes("\n-"))) return null;
  let additions = 0;
  let deletions = 0;
  for (const line of output.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
  }
  if (additions === 0 && deletions === 0) return null;
  return { additions, deletions };
}

interface MutableToolRecord {
  readonly id: string;
  readonly name: string;
  readonly kind: ToolStep["kind"];
  target: string;
  durationMs: number;
  ok?: boolean | undefined;
  additions?: number | undefined;
  deletions?: number | undefined;
  readonly outputChunks: string[];
  finalOutput?: string | undefined;
}

type MutableTurnSegment =
  | {
      readonly kind: "thought";
      readonly chunks: string[];
    }
  | {
      readonly kind: "work_group";
      readonly toolsOrder: string[];
      readonly tools: Map<string, MutableToolRecord>;
    }
  | {
      readonly kind: "assistant";
      readonly chunks: string[];
      timestamp?: string | undefined;
      metricsLabel?: string | undefined;
    };

interface MutableTurnBucket {
  readonly turnNumber: number;
  prompt?: string | undefined;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  readonly segments: MutableTurnSegment[];
  readonly toolLookup: Map<string, MutableToolRecord>;
  readonly approvals: Array<{
    readonly approvalId: string;
    readonly toolName: string;
    readonly command: string;
    readonly timestamp?: string | undefined;
  }>;
  finalText?: string | undefined;
  finalReasoning?: string | undefined;
  metricsLabel?: string | undefined;
  error?: {
    readonly message: string;
    readonly aborted: boolean;
    readonly timestamp?: string | undefined;
  } | undefined;
  finished: boolean;
}

/**
 * Projects an ordered list of raw daemon SSE events into a strictly chronological
 * OpenAgents chat timeline: each round's thoughts, prose, and tool bursts appear
 * in the exact order they occurred (never smashing multi-round prose together or hoisting
 * later tool calls above earlier assistant text).
 */
export function buildTranscriptFromEvents(
  events: ReadonlyArray<RawSseSessionEvent>,
): ParsedTranscript {
  let latestSeq = 0;
  const turnsOrder: number[] = [];
  const turns = new Map<number, MutableTurnBucket>();
  const resolvedApprovals = new Map<string, string>();
  let sessionStoppedAt: string | undefined;
  let activeStatus: string | null = null;
  let activeStartedAtMs: number | null = null;

  const ensureTurn = (turnNumber: number): MutableTurnBucket => {
    let bucket = turns.get(turnNumber);
    if (!bucket) {
      bucket = {
        turnNumber,
        segments: [],
        toolLookup: new Map(),
        approvals: [],
        finished: false,
      };
      turns.set(turnNumber, bucket);
      turnsOrder.push(turnNumber);
    }
    return bucket;
  };

  const getOrCreateTrailingSegment = <K extends MutableTurnSegment["kind"]>(
    bucket: MutableTurnBucket,
    kind: K,
  ): Extract<MutableTurnSegment, { readonly kind: K }> => {
    const last = bucket.segments[bucket.segments.length - 1];
    if (last && last.kind === kind) {
      return last as Extract<MutableTurnSegment, { readonly kind: K }>;
    }
    if (kind === "thought") {
      const seg: MutableTurnSegment = { kind: "thought", chunks: [] };
      bucket.segments.push(seg);
      return seg as Extract<MutableTurnSegment, { readonly kind: K }>;
    }
    if (kind === "work_group") {
      const seg: MutableTurnSegment = {
        kind: "work_group",
        toolsOrder: [],
        tools: new Map(),
      };
      bucket.segments.push(seg);
      return seg as Extract<MutableTurnSegment, { readonly kind: K }>;
    }
    const seg: MutableTurnSegment = { kind: "assistant", chunks: [] };
    bucket.segments.push(seg);
    return seg as Extract<MutableTurnSegment, { readonly kind: K }>;
  };

  let currentTurnNum = 0;

  for (const ev of events) {
    if (typeof ev.seq === "number" && ev.seq > latestSeq) {
      latestSeq = ev.seq;
    }

    if (ev.type === "turn_start") {
      const num = ev.turnNumber ?? currentTurnNum + 1;
      currentTurnNum = num;
      const bucket = ensureTurn(num);
      bucket.prompt = ev.prompt ?? "";
      bucket.startedAt = ev.timestamp;
      bucket.finished = false;
      sessionStoppedAt = undefined;
      activeStatus = "Thinking...";
      activeStartedAtMs = ev.timestamp ? Date.parse(ev.timestamp) || Date.now() : Date.now();
      continue;
    }

    if (ev.type === "turn_event" && ev.event) {
      const num = ev.turnNumber ?? (currentTurnNum || 1);
      currentTurnNum = num;
      const bucket = ensureTurn(num);
      const inner = ev.event;
      const tag = inner._tag;

      if (tag === "Delta" || tag === "TextDelta") {
        if (typeof inner.text === "string" && inner.text.length > 0) {
          const seg = getOrCreateTrailingSegment(bucket, "assistant");
          seg.chunks.push(inner.text);
          if (ev.timestamp) seg.timestamp = ev.timestamp;
          activeStatus = "Writing response...";
        }
      } else if (tag === "ReasoningDelta" || tag === "ThoughtDelta") {
        if (typeof inner.text === "string" && inner.text.length > 0) {
          const seg = getOrCreateTrailingSegment(bucket, "thought");
          seg.chunks.push(inner.text);
          activeStatus = "Thinking...";
        }
      } else if (tag === "ToolCallStart") {
        const id = inner.id ?? `tool_${bucket.toolLookup.size + 1}`;
        const name = inner.name ?? "tool";
        const kind = classifyToolKind(name);
        const target = extractTargetFromRawArgs(inner.rawArgs, inner.summary);
        if (!bucket.toolLookup.has(id)) {
          const group = getOrCreateTrailingSegment(bucket, "work_group");
          const rec: MutableToolRecord = {
            id,
            name,
            kind,
            target,
            durationMs: 0,
            outputChunks: [],
          };
          group.toolsOrder.push(id);
          group.tools.set(id, rec);
          bucket.toolLookup.set(id, rec);
        }
        activeStatus = `${cleanToolTitle(name, kind)}...`;
      } else if (tag === "ToolCallProgress") {
        const id = inner.id;
        if (id && bucket.toolLookup.has(id)) {
          const rec = bucket.toolLookup.get(id)!;
          const chunk = inner.chunk ?? inner.detail;
          if (chunk) rec.outputChunks.push(chunk);
        }
      } else if (tag === "ToolCallResult") {
        const id = inner.id ?? `tool_${bucket.toolLookup.size + 1}`;
        const name = inner.name ?? "tool";
        const kind = classifyToolKind(name);
        let rec = bucket.toolLookup.get(id);
        if (!rec) {
          const group = getOrCreateTrailingSegment(bucket, "work_group");
          rec = {
            id,
            name,
            kind,
            target: inner.summary ?? "",
            durationMs: 0,
            outputChunks: [],
          };
          group.toolsOrder.push(id);
          group.tools.set(id, rec);
          bucket.toolLookup.set(id, rec);
        }
        if (typeof inner.durationMs === "number") rec.durationMs = inner.durationMs;
        rec.ok = inner.ok;
        const output = inner.fullOutput ?? inner.content ?? inner.preview ?? "";
        if (output) rec.finalOutput = output;
        if (kind === "edit") {
          const counts = estimateDiffCounts(output);
          if (counts) {
            rec.additions = counts.additions;
            rec.deletions = counts.deletions;
          }
        }
      } else if (tag === "Done") {
        if (typeof inner.text === "string" && inner.text.length > 0) {
          bucket.finalText = inner.text;
        }
        if (typeof inner.reasoning === "string" && inner.reasoning.trim().length > 0) {
          bucket.finalReasoning = inner.reasoning.trim();
        }
        if (inner.metrics) {
          const parts: string[] = [];
          if (typeof inner.metrics.tokensPerSecond === "number" && inner.metrics.tokensPerSecond > 0) {
            parts.push(`${inner.metrics.tokensPerSecond.toFixed(1)} tok/s`);
          }
          if (typeof inner.metrics.elapsedMs === "number" && inner.metrics.elapsedMs > 0) {
            parts.push(formatDurationMs(inner.metrics.elapsedMs));
          }
          if (parts.length > 0) {
            bucket.metricsLabel = parts.join(" · ");
          }
        }
      }
      continue;
    }

    if (ev.type === "approval_required") {
      const num = ev.turnNumber ?? (currentTurnNum || 1);
      const bucket = ensureTurn(num);
      const approvalId = ev.approvalID ?? ev.approval?.approvalID ?? ev.approval?.id ?? "";
      if (approvalId) {
        bucket.approvals.push({
          approvalId,
          toolName: ev.approval?.toolName ?? "tool",
          command: ev.approval?.summary ?? ev.approval?.command ?? "Run requested action",
          timestamp: ev.timestamp,
        });
        activeStatus = "Waiting for approval...";
      }
      continue;
    }

    if (ev.type === "approval_resolved") {
      const approvalId = ev.approvalID;
      if (approvalId) {
        resolvedApprovals.set(approvalId, ev.decision ?? "allow");
      }
      continue;
    }

    if (ev.type === "turn_complete") {
      const num = ev.turnNumber ?? currentTurnNum;
      const bucket = ensureTurn(num);
      bucket.completedAt = ev.timestamp;
      bucket.finished = true;
      activeStatus = null;
      activeStartedAtMs = null;
      continue;
    }

    if (ev.type === "turn_error" || ev.type === "turn_aborted") {
      const num = ev.turnNumber ?? currentTurnNum;
      const bucket = ensureTurn(num);
      const isAbort = ev.type === "turn_aborted";
      const rawMsg = ev.error?.trim();
      bucket.error = {
        message:
          rawMsg && rawMsg.length > 0
            ? rawMsg
            : isAbort
              ? "Interrupted."
              : "Turn failed.",
        aborted: isAbort,
        timestamp: ev.timestamp,
      };
      bucket.finished = true;
      activeStatus = null;
      activeStartedAtMs = null;
      continue;
    }

    if (ev.type === "session_stopped") {
      sessionStoppedAt = ev.timestamp;
      activeStatus = null;
      activeStartedAtMs = null;
    }
  }

  const entries: TranscriptEntry[] = [];
  const diffsByPath = new Map<string, DiffFileModel>();
  let totalAdditions = 0;
  let totalDeletions = 0;
  let isTurnRunning = false;

  for (const num of turnsOrder) {
    const bucket = turns.get(num)!;
    if (!bucket.finished) {
      isTurnRunning = true;
    }

    if (bucket.prompt && bucket.prompt.trim().length > 0) {
      entries.push({
        kind: "user",
        id: `t${num}_user`,
        turnNumber: num,
        text: bucket.prompt.trim(),
        timestamp: formatClockTime(bucket.startedAt),
      });
    }

    // Check if any assistant or thought segments were streamed in chronological order.
    const hasStreamedThoughts = bucket.segments.some(
      (s) => s.kind === "thought" && s.chunks.join("").trim().length > 0,
    );
    if (!hasStreamedThoughts && bucket.finalReasoning) {
      entries.push({
        kind: "thought",
        id: `t${num}_thought_final`,
        turnNumber: num,
        headline: extractThoughtHeadline(bucket.finalReasoning),
        text: bucket.finalReasoning,
      });
    }

    // Identify the index of the last non-empty assistant segment so we attach turn metrics/timestamp to it.
    let lastAssistantSegIdx = -1;
    for (let si = 0; si < bucket.segments.length; si++) {
      const seg = bucket.segments[si]!;
      if (seg.kind === "assistant" && seg.chunks.join("").trim().length > 0) {
        lastAssistantSegIdx = si;
      }
    }

    bucket.segments.forEach((seg, segIdx) => {
      if (seg.kind === "thought") {
        const text = seg.chunks.join("").trim();
        if (text.length > 0) {
          entries.push({
            kind: "thought",
            id: `t${num}_thought_${segIdx}`,
            turnNumber: num,
            headline: extractThoughtHeadline(text),
            text,
          });
        }
        return;
      }

      if (seg.kind === "work_group" && seg.toolsOrder.length > 0) {
        const steps: ToolStep[] = [];
        let groupDurationMs = 0;
        let groupAdditions = 0;
        let groupDeletions = 0;

        for (const toolId of seg.toolsOrder) {
          const rec = seg.tools.get(toolId)!;
          groupDurationMs += rec.durationMs;
          if (rec.additions !== undefined) groupAdditions += rec.additions;
          if (rec.deletions !== undefined) groupDeletions += rec.deletions;
          const rawOut = rec.finalOutput ?? rec.outputChunks.join("");
          if (rec.kind === "edit" && rawOut) {
            const diffModel = parseUnifiedDiffFromToolOutput(rec.target || rec.name, rawOut);
            if (diffModel) {
              diffsByPath.set(diffModel.path, diffModel);
            }
          }
          steps.push({
            id: `${num}_${segIdx}_${rec.id}`,
            kind: rec.kind,
            title: cleanToolTitle(rec.name, rec.kind),
            target: rec.target || rec.name,
            duration: rec.durationMs > 0 ? formatDurationMs(rec.durationMs) : "—",
            ...(rec.additions !== undefined && rec.deletions !== undefined
              ? { additions: rec.additions, deletions: rec.deletions }
              : {}),
            ...(rawOut.trim().length > 0
              ? { outputPreview: truncateToolOutputMiddle(rawOut) }
              : {}),
          });
        }

        totalAdditions += groupAdditions;
        totalDeletions += groupDeletions;

        entries.push({
          kind: "work_group",
          id: `t${num}_work_${segIdx}`,
          turnNumber: num,
          summary: summarizeWorkGroup(steps, groupDurationMs),
          totalDuration: groupDurationMs > 0 ? formatDurationMs(groupDurationMs) : `${steps.length}x`,
          steps,
          additions: groupAdditions,
          deletions: groupDeletions,
        });
        return;
      }

      if (seg.kind === "assistant") {
        const isLast = segIdx === lastAssistantSegIdx;
        const streamed = seg.chunks.join("").trim();
        const text =
          isLast && bucket.finished && bucket.finalText && bucket.finalText.trim().length > streamed.length && lastAssistantSegIdx === 0
            ? bucket.finalText.trim()
            : streamed;
        if (text.length > 0) {
          entries.push({
            kind: "assistant",
            id: `t${num}_assistant_${segIdx}`,
            turnNumber: num,
            text,
            blocks: parseMarkdownBlocks(text),
            timestamp: formatClockTime(
              isLast ? (bucket.completedAt ?? seg.timestamp ?? bucket.startedAt) : seg.timestamp,
            ),
            metricsLabel: isLast ? bucket.metricsLabel : undefined,
            streaming: isLast && !bucket.finished,
          });
        }
      }
    });

    // If the turn completed with a final `Done.text` that wasn't already streamed via `Delta`
    // (e.g. cached/non-streamed response or final round after trailing tools), emit it cleanly at the end.
    const lastSegment = bucket.segments[bucket.segments.length - 1];
    const finalText = bucket.finalText?.trim() ?? "";
    if (
      finalText.length > 0 &&
      (lastAssistantSegIdx === -1 || (lastSegment && lastSegment.kind !== "assistant"))
    ) {
      const alreadyEmitted = entries.some(
        (e) => e.kind === "assistant" && e.turnNumber === num && e.text.trim() === finalText,
      );
      if (!alreadyEmitted) {
        entries.push({
          kind: "assistant",
          id: `t${num}_assistant_final`,
          turnNumber: num,
          text: finalText,
          blocks: parseMarkdownBlocks(finalText),
          timestamp: formatClockTime(bucket.completedAt ?? bucket.startedAt),
          metricsLabel: bucket.metricsLabel,
          streaming: !bucket.finished,
        });
      }
    }

    // Only surface active/pending approvals as interactive cards.
    for (const apr of bucket.approvals) {
      const resolvedDecision = resolvedApprovals.get(apr.approvalId);
      if (resolvedDecision !== undefined) continue;
      entries.push({
        kind: "approval",
        id: `t${num}_apr_${apr.approvalId}`,
        approvalId: apr.approvalId,
        toolName: apr.toolName,
        command: apr.command,
        turnNumber: num,
        timestamp: formatClockTime(apr.timestamp),
      });
    }

    if (bucket.error) {
      entries.push({
        kind: "error",
        id: `t${num}_error`,
        turnNumber: num,
        message: bucket.error.message,
        aborted: bucket.error.aborted,
        timestamp: formatClockTime(bucket.error.timestamp),
      });
    }
  }

  if (sessionStoppedAt) {
    entries.push({
      kind: "lifecycle",
      id: "session_stopped",
      label: "Session ended",
      detail: formatClockTime(sessionStoppedAt) ?? "Stopped",
    });
  }

  return {
    entries,
    diffs: Array.from(diffsByPath.values()),
    latestSeq,
    isTurnRunning,
    activeStatus: isTurnRunning ? activeStatus ?? "Working..." : null,
    activeStartedAtMs: isTurnRunning ? activeStartedAtMs : null,
    totalAdditions,
    totalDeletions,
  };
}
