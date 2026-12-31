import { describe, expect, it } from "vitest";
import {
  buildTranscriptFromEvents,
  parseInlineMarkdown,
  parseMarkdownBlocks,
  parseRawSseEvents,
  truncateToolOutputMiddle,
} from "./transcriptParser.ts";

describe("transcriptParser", () => {
  it("parses real daemon SSE turns with reasoning, tool work group, approvals, and markdown", () => {
    const sse = [
      'data: {"type":"session_created","seq":1,"timestamp":"2026-12-24T15:33:27.626Z"}',
      'data: {"type":"turn_start","turnNumber":1,"prompt":"Check git status","seq":2,"timestamp":"2026-12-24T15:33:29.572Z"}',
      'data: {"type":"turn_event","turnNumber":1,"seq":3,"event":{"_tag":"ReasoningDelta","text":"Inspect repo status first."}}',
      'data: {"type":"turn_event","turnNumber":1,"seq":4,"event":{"_tag":"ToolCallStart","id":"call_1","name":"bash","summary":"git status","rawArgs":"{\\"command\\":\\"git status\\"}"}}',
      'data: {"type":"turn_event","turnNumber":1,"seq":5,"event":{"_tag":"ToolCallResult","id":"call_1","name":"bash","summary":"git status","ok":true,"durationMs":142,"fullOutput":"On branch main\\nnothing to commit"}}',
      'data: {"type":"approval_required","turnNumber":1,"approvalID":"apr_1","seq":6,"approval":{"approvalID":"apr_1","toolName":"bash","summary":"git push"}}',
      'data: {"type":"approval_resolved","approvalID":"apr_1","decision":"allow","seq":7}',
      'data: {"type":"turn_event","turnNumber":1,"seq":8,"event":{"_tag":"Done","text":"## Repo Clean\\n\\n- Branch is `main`\\n- Zero dirty files\\n\\n```sh\\ngit status\\n```","reasoning":"Inspect repo status first.","metrics":{"tokensPerSecond":72.4,"elapsedMs":2100}}}',
      'data: {"type":"turn_complete","turnNumber":1,"seq":9,"timestamp":"2026-12-24T15:33:31.700Z"}',
    ].join("\n");

    const raw = parseRawSseEvents(sse);
    expect(raw.length).toBe(9);

    const parsed = buildTranscriptFromEvents(raw);
    expect(parsed.latestSeq).toBe(9);
    expect(parsed.isTurnRunning).toBe(false);
    // Resolved approvals stay folded (not cluttering the timeline); only pending approvals render as cards.
    expect(parsed.entries.map((e) => e.kind)).toEqual([
      "user",
      "thought",
      "work_group",
      "assistant",
    ]);

    const work = parsed.entries.find((e) => e.kind === "work_group");
    expect(work?.kind).toBe("work_group");
    if (work?.kind === "work_group") {
      expect(work.steps.length).toBe(1);
      expect(work.steps[0]?.kind).toBe("run");
      expect(work.steps[0]?.duration).toBe("142ms");
    }

    const assistant = parsed.entries.find((e) => e.kind === "assistant");
    expect(assistant?.kind).toBe("assistant");
    if (assistant?.kind === "assistant") {
      expect(assistant.metricsLabel).toBe("72.4 tok/s · 2.1s");
      expect(assistant.blocks.map((b) => b.kind)).toEqual(["heading", "bullets", "code"]);
    }
  });

  it("preserves head and tail on long tool outputs", () => {
    const longText = `${"A".repeat(800)}\n${"B".repeat(800)}\nEXIT_CODE=1`;
    const truncated = truncateToolOutputMiddle(longText, 300);
    expect(truncated.startsWith("AAA")).toBe(true);
    expect(truncated.endsWith("EXIT_CODE=1")).toBe(true);
    expect(truncated).toContain("chars omitted");
  });

  it("splits markdown headings, bullets, paragraphs, and fenced code", () => {
    const blocks = parseMarkdownBlocks(
      "Intro paragraph.\n\n- First\n- Second\n\n```ts\nconst x = 1;\n```",
    );
    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "bullets", "code"]);
  });

  it("clears earlier session_stopped divider when resumed with a new turn", () => {
    const sse = [
      'data: {"type":"turn_start","turnNumber":1,"prompt":"First","seq":1,"timestamp":"2026-12-24T15:33:29.000Z"}',
      'data: {"type":"turn_aborted","turnNumber":1,"seq":2,"timestamp":"2026-12-24T15:33:30.000Z"}',
      'data: {"type":"session_stopped","seq":3,"timestamp":"2026-12-24T15:33:31.000Z"}',
      'data: {"type":"turn_start","turnNumber":2,"prompt":"Second","seq":4,"timestamp":"2026-12-24T15:34:00.000Z"}',
      'data: {"type":"turn_event","turnNumber":2,"seq":5,"event":{"_tag":"Done","text":"Back online."}}',
      'data: {"type":"turn_complete","turnNumber":2,"seq":6,"timestamp":"2026-12-24T15:34:02.000Z"}',
    ].join("\n");
    const parsed = buildTranscriptFromEvents(parseRawSseEvents(sse));
    expect(parsed.entries.some((e) => e.kind === "lifecycle")).toBe(false);
    expect(parsed.isTurnRunning).toBe(false);
    expect(parsed.entries.filter((e) => e.kind === "user").length).toBe(2);
  });

  it("parses inline bold, italic, code, and clickable links", () => {
    const spans = parseInlineMarkdown(
      "Use **Psionic** with `pnpm test`, *fast* and [docs](https://openagents.com/docs).",
    );
    expect(spans.map((s) => s.kind)).toEqual([
      "text",
      "bold",
      "text",
      "code",
      "text",
      "italic",
      "text",
      "link",
      "text",
    ]);
  });

  it("extracts unified DiffFileModel entries from edit tool results", () => {
    const sse = [
      'data: {"type":"turn_start","turnNumber":1,"prompt":"Fix bug","seq":1}',
      'data: {"type":"turn_event","turnNumber":1,"seq":2,"event":{"_tag":"ToolCallStart","id":"e1","name":"edit_file","summary":"src/App.tsx"}}',
      'data: {"type":"turn_event","turnNumber":1,"seq":3,"event":{"_tag":"ToolCallResult","id":"e1","name":"edit_file","summary":"src/App.tsx","ok":true,"durationMs":12,"fullOutput":"@@ -1,2 +1,2 @@\\n-const a = 1\\n+const a = 2\\n return a"}}',
      'data: {"type":"turn_complete","turnNumber":1,"seq":4}',
    ].join("\n");
    const parsed = buildTranscriptFromEvents(parseRawSseEvents(sse));
    expect(parsed.diffs.length).toBe(1);
    expect(parsed.diffs[0]?.path).toBe("src/App.tsx");
    expect(parsed.diffs[0]?.additions).toBe(1);
    expect(parsed.diffs[0]?.deletions).toBe(1);
  });

  it("preserves exact chronological order across multi-round text and tool bursts", () => {
    const sse = [
      'data: {"type":"turn_start","turnNumber":1,"prompt":"Overview","seq":1}',
      'data: {"type":"turn_event","turnNumber":1,"seq":2,"event":{"_tag":"ReasoningDelta","text":"Plan step 1"}}',
      'data: {"type":"turn_event","turnNumber":1,"seq":3,"event":{"_tag":"Delta","text":"I will gather details first."}}',
      'data: {"type":"turn_event","turnNumber":1,"seq":4,"event":{"_tag":"ToolCallStart","id":"c1","name":"read","summary":"/etc/zshrc"}}',
      'data: {"type":"turn_event","turnNumber":1,"seq":5,"event":{"_tag":"ToolCallResult","id":"c1","name":"read","summary":"/etc/zshrc","ok":true,"durationMs":3}}',
      'data: {"type":"turn_event","turnNumber":1,"seq":6,"event":{"_tag":"Delta","text":"Now running date."}}',
      'data: {"type":"turn_event","turnNumber":1,"seq":7,"event":{"_tag":"ToolCallStart","id":"c2","name":"bash","summary":"date"}}',
      'data: {"type":"turn_event","turnNumber":1,"seq":8,"event":{"_tag":"ToolCallResult","id":"c2","name":"bash","summary":"date","ok":true,"durationMs":11,"fullOutput":"Tue Dec 29"}}',
      'data: {"type":"turn_event","turnNumber":1,"seq":9,"event":{"_tag":"Done","text":"All done."}}',
      'data: {"type":"turn_complete","turnNumber":1,"seq":10}',
    ].join("\n");
    const parsed = buildTranscriptFromEvents(parseRawSseEvents(sse));
    expect(parsed.entries.map((e) => e.kind)).toEqual([
      "user",
      "thought",
      "assistant",
      "work_group",
      "assistant",
      "work_group",
      "assistant",
    ]);
    const texts = parsed.entries
      .filter((e) => e.kind === "assistant")
      .map((e) => (e.kind === "assistant" ? e.text : ""));
    expect(texts).toEqual(["I will gather details first.", "Now running date.", "All done."]);
  });
});
