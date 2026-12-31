import { healStreamingMarkdown } from "@openagentsinc/shared/app";

const MAX_UNBROKEN_TOKEN_CHARS = 16;

/**
 * Checks whether a UTF-16 code unit at `index` is a high surrogate so we never
 * split an emoji or astral-plane character in half mid-stream.
 */
function avoidSplittingSurrogate(text: string, index: number): number {
  if (index <= 0 || index >= text.length) return index;
  const prevCode = text.charCodeAt(index - 1);
  if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
    return Math.min(text.length, index + 1);
  }
  return index;
}

/**
 * Computes the next continuous cursor position given elapsed frame time and
 * remaining backlog. Uses an exponential catch-up curve so multi-word chunks spread
 * into a steady word-by-word flow without falling behind high-speed streams.
 */
export function advanceStreamCursor(
  targetLength: number,
  currentCursor: number,
  dtMs: number,
  streaming: boolean,
): number {
  if (targetLength <= currentCursor) return targetLength;
  const dtSec = Math.min(Math.max(dtMs, 0), 48) / 1000;
  if (dtSec <= 0) return currentCursor;

  const backlog = targetLength - currentCursor;
  const charsPerSec = streaming
    ? Math.max(72, backlog * 4.2)
    : Math.max(240, backlog * 10);

  return Math.min(targetLength, currentCursor + charsPerSec * dtSec);
}

/**
 * Converts a continuous float cursor into a clean character slice length that
 * prefers revealing whole words while still revealing long unbroken tokens smoothly.
 */
export function resolveRevealLength(
  targetText: string,
  cursor: number,
  previousLength: number,
): number {
  const len = targetText.length;
  if (len === 0) return 0;
  if (cursor >= len) return len;

  const floorCursor = Math.max(previousLength, Math.floor(cursor));
  if (floorCursor >= len) return len;
  if (floorCursor <= previousLength) return previousLength;

  const minSearch = Math.max(previousLength, floorCursor - MAX_UNBROKEN_TOKEN_CHARS);
  for (let i = floorCursor; i > minSearch; i--) {
    const ch = targetText.charAt(i - 1);
    if (
      ch === " " ||
      ch === "\n" ||
      ch === "\t" ||
      ch === "." ||
      ch === "," ||
      ch === ";" ||
      ch === ":" ||
      ch === "!" ||
      ch === "?" ||
      ch === ")" ||
      ch === "]" ||
      ch === "/"
    ) {
      return avoidSplittingSurrogate(targetText, i);
    }
  }

  if (floorCursor - previousLength >= MAX_UNBROKEN_TOKEN_CHARS) {
    return avoidSplittingSurrogate(targetText, floorCursor);
  }

  return previousLength;
}

/**
 * Self-healing streaming Markdown preprocessor (buffers incomplete GFM tables,
 * closes dangling inline syntax, and holds back partial block openers).
 */
export function stabilizeStreamingMarkdown(text: string): string {
  return healStreamingMarkdown(text);
}
