import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  cleanAntigravityUserPrompt,
  importAntigravityConversation,
  listAntigravityConversations,
  parseAntigravityTranscriptJsonl,
  resolveAntigravityConversationDiskPath,
} from "./antigravityImporter.ts";

describe("antigravityImporter", () => {
  it("strips USER_REQUEST and ADDITIONAL_METADATA wrappers cleanly", () => {
    const raw = `<USER_REQUEST>\nFix the collapsed sidebar\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nTime: now\n</ADDITIONAL_METADATA>`;
    expect(cleanAntigravityUserPrompt(raw)).toBe("Fix the collapsed sidebar");
  });

  it("parses JSONL transcript turns with thoughts, tool calls, and model labels", () => {
    const jsonl = [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        content: "<USER_REQUEST>\nCheck package.json\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-high",
        thinking: "Reading package.json first.",
        tool_calls: [
          { name: "update_focus", args: { focus: '"Ignored internal tool"' } },
          {
            name: "update_steps",
            args: {
              steps: JSON.stringify([
                { title: "Inspect package.json", status: "done" },
                { title: "Report findings", status: "in_progress" },
              ]),
            },
          },
          { name: "read_file", args: { Path: '"/Users/dev/app/package.json"' } },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-high",
        content: "The package name is `@openagentsinc/app`.",
      }),
    ].join("\n");

    const parsed = parseAntigravityTranscriptJsonl(jsonl);
    expect(parsed.lastModel).toBe("gemini-4-neon");
    expect(parsed.lastEffort).toBe("high");
    expect(parsed.messages).toHaveLength(2);
    expect(parsed.messages[0]).toMatchObject({ role: "user", text: "Check package.json" });
    expect(parsed.messages[1]).toMatchObject({
      role: "assistant",
      text: "The package name is `@openagentsinc/app`.",
      thought: "Reading package.json first.",
      modelLabel: "Gemini Neon · High",
      planSteps: [
        { title: "Inspect package.json", status: "completed" },
        { title: "Report findings", status: "in_progress" },
      ],
    });
    expect(parsed.messages[1]!.toolCalls).toHaveLength(1);
    expect(parsed.messages[1]!.toolCalls![0]).toMatchObject({
      name: "read_file",
      kind: "read",
      target: "/Users/dev/app/package.json",
    });
  });

  it("lists top-level conversations from conversation_summaries.db and imports transcripts", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agy-import-"));
    try {
      const db = new DatabaseSync(path.join(tmpDir, "conversation_summaries.db"));
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          step_count INTEGER NOT NULL,
          last_modified_time TEXT NOT NULL,
          workspace_uris TEXT NOT NULL,
          parent_conversation_id TEXT NOT NULL,
          nesting_depth INTEGER NOT NULL
        );
      `);
      db.prepare(
        `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "conv-main-1234",
        "Build desktop app",
        12,
        "2026-12-30 23:00:00+00:00",
        '["file:///Users/dev/app"]',
        "",
        0,
      );
      db.prepare(
        `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "conv-sub-5678",
        "Internal subagent",
        4,
        "2026-12-30 23:01:00+00:00",
        '["file:///Users/dev/app"]',
        "conv-main-1234",
        1,
      );
      db.close();

      const logsDir = path.join(tmpDir, "brain", "conv-main-1234", ".system_generated", "logs");
      fs.mkdirSync(logsDir, { recursive: true });
      fs.writeFileSync(
        path.join(logsDir, "transcript.jsonl"),
        `${JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "Hello" })}\n${JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", model: "gemini-4-neon-medium", content: "Hi there!" })}\n`,
      );

      const listed = listAntigravityConversations({ antigravityDir: tmpDir });
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({
        conversationId: "conv-main-1234",
        title: "Build desktop app",
        cwd: "/Users/dev/app",
        hasTranscript: true,
      });

      const imported = importAntigravityConversation("conv-main-1234", { antigravityDir: tmpDir });
      expect(imported.ok).toBe(true);
      expect(imported.title).toBe("Build desktop app");
      expect(imported.cwd).toBe("/Users/dev/app");
      expect(imported.messages).toHaveLength(2);
      expect(imported.messages[1]?.text).toBe("Hi there!");

      const invalid = importAntigravityConversation("../etc/passwd", { antigravityDir: tmpDir });
      expect(invalid.ok).toBe(false);

      expect(resolveAntigravityConversationDiskPath("conv-main-1234", tmpDir)).toBe(
        path.join(logsDir, "transcript.jsonl"),
      );
      expect(resolveAntigravityConversationDiskPath("../etc/passwd", tmpDir)).toBeNull();
      expect(resolveAntigravityConversationDiskPath("nonexistent-conv", tmpDir)).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("falls back to secondary antigravity-cli brain directories when resolving and importing transcripts", () => {
    const guiDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agy-gui-"));
    const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agy-cli-"));
    try {
      const cliLogsDir = path.join(cliDir, "brain", "conv-cli-9876", ".system_generated", "logs");
      fs.mkdirSync(cliLogsDir, { recursive: true });
      const transcriptFile = path.join(cliLogsDir, "transcript.jsonl");
      fs.writeFileSync(
        transcriptFile,
        `${JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "<USER_REQUEST>\nFix file viewer\n</USER_REQUEST>" })}\n${JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", model: "gemini-4-neon-medium", content: "Fixed and pushed to main." })}\n`,
      );

      expect(resolveAntigravityConversationDiskPath("conv-cli-9876", [guiDir, cliDir])).toBe(
        transcriptFile,
      );

      const imported = importAntigravityConversation("conv-cli-9876", {
        antigravityDirs: [guiDir, cliDir],
      });
      expect(imported.ok).toBe(true);
      expect(imported.messages).toHaveLength(2);
      expect(imported.messages[1]?.text).toBe("Fixed and pushed to main.");
    } finally {
      fs.rmSync(guiDir, { recursive: true, force: true });
      fs.rmSync(cliDir, { recursive: true, force: true });
    }
  });
});
