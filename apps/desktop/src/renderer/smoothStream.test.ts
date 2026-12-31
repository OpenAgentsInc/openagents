import { describe, expect, it } from "vitest";
import {
  advanceStreamCursor,
  resolveRevealLength,
  stabilizeStreamingMarkdown,
} from "./smoothStream.ts";

describe("smoothStream", () => {
  it("spreads an 8-word burst smoothly across multiple frames instead of popping at once", () => {
    const chunk = "Here is an example three step plan for your workspace ";
    let cursor = 0;
    let revealed = 0;
    const steps: number[] = [];

    for (let frame = 0; frame < 40 && revealed < chunk.length; frame++) {
      cursor = advanceStreamCursor(chunk.length, cursor, 16.6, true);
      const next = resolveRevealLength(chunk, cursor, revealed);
      if (next > revealed) {
        steps.push(next);
        revealed = next;
      }
    }

    // Should reveal word-by-word across multiple distinct steps, never 1 giant pop.
    expect(steps.length).toBeGreaterThanOrEqual(6);
    expect(revealed).toBe(chunk.length);
  });

  it("drains remaining buffer faster once streaming finishes", () => {
    const streamingNext = advanceStreamCursor(100, 50, 16, true);
    const drainingNext = advanceStreamCursor(100, 50, 16, false);
    expect(drainingNext).toBeGreaterThan(streamingNext);
  });

  it("never splits UTF-16 surrogate pairs (emoji) mid-reveal", () => {
    const text = "abcdefghijklmnopq🚀z";
    // Index 18 lands between high and low surrogate of 🚀 (at indices 17, 18).
    const len = resolveRevealLength(text, 18, 0);
    expect(len).not.toBe(18);
  });

  it("stabilizes unclosed inline bold, code, strikethrough, and links on the active line", () => {
    expect(stabilizeStreamingMarkdown("**Developing Example")).toBe("**Developing Example**");
    expect(stabilizeStreamingMarkdown("Use `update_steps")).toBe("Use `update_steps`");
    expect(stabilizeStreamingMarkdown("~~old text")).toBe("~~old text~~");
    expect(stabilizeStreamingMarkdown("See [notes.md](file:///Users/test")).toBe("See notes.md");
    // Does not corrupt unclosed fenced code blocks.
    expect(stabilizeStreamingMarkdown("```ts\nconst x = `foo")).toBe("```ts\nconst x = `foo");
  });
});
