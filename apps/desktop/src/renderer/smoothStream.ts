import { healStreamingMarkdown } from "@openagentsinc/shared/app";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const MAX_UNBROKEN_TOKEN_CHARS = 16;
const FADE_SETTLE_MS = 300;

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
 * remaining backlog. Uses an exponential catch-up curve so 8-word chunks spread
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
  // While streaming: comfortable floor (~72 chars/sec ≈ 12 words/sec) plus
  // proportional catch-up (~4.2x backlog ≈ 240ms time constant) so 8-word
  // bursts glide smoothly across ~280-360ms and bridge gaps between chunks.
  // Once stream finishes: drain any remaining tail smoothly over ~120-180ms.
  const charsPerSec = streaming
    ? Math.max(72, backlog * 4.2)
    : Math.max(240, backlog * 10);

  return Math.min(targetLength, currentCursor + charsPerSec * dtSec);
}

/**
 * Converts a continuous float cursor into a clean character slice length that
 * prefers revealing whole words (snapping to the most recent word/punctuation
 * boundary at or before `cursor`) while still revealing long unbroken tokens
 * like URLs or hashes smoothly.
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

  // Walk backward from `floorCursor` (bounded to MAX_UNBROKEN_TOKEN_CHARS) to
  // find the latest clean boundary (after whitespace or sentence punctuation).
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

  // If the current unbroken token has grown past MAX_UNBROKEN_TOKEN_CHARS,
  // reveal incrementally instead of stalling on a long URL/identifier.
  if (floorCursor - previousLength >= MAX_UNBROKEN_TOKEN_CHARS) {
    return avoidSplittingSurrogate(targetText, floorCursor);
  }

  return previousLength;
}

/**
 * Re-exported self-healing streaming Markdown preprocessor (`remend`
 * + streaming GFM table synthesis + block-opener holdback).
 */
export function stabilizeStreamingMarkdown(text: string): string {
  return healStreamingMarkdown(text);
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface SmoothStreamResult {
  readonly text: string;
  readonly isRevealing: boolean;
}

/**
 * Smoothly paces incoming streaming text chunks at 60fps so chunky multi-word
 * bursts glide onto the screen word-by-word with per-token opacity fade-ins.
 * Historical / already-complete messages render immediately with zero overhead.
 */
export function useSmoothStreamText(
  targetText: string,
  streaming: boolean,
  onRevealTick?: () => void,
): SmoothStreamResult {
  const reducedMotion = prefersReducedMotion();

  // Track whether this message instance has ever been observed streaming so
  // historical messages mount immediately at full length with zero animation.
  const hasStreamedRef = useRef<boolean>(streaming && !reducedMotion);
  const initialLen = targetText.length;

  const [displayedLen, setDisplayedLen] = useState<number>(() => initialLen);
  const [settlingFade, setSettlingFade] = useState<boolean>(false);

  const cursorRef = useRef<number>(initialLen);
  const displayedLenRef = useRef<number>(initialLen);
  const targetTextRef = useRef<string>(targetText);
  const streamingRef = useRef<boolean>(streaming);
  const onRevealTickRef = useRef<(() => void) | undefined>(onRevealTick);
  const rafIdRef = useRef<number | null>(null);
  const lastTsRef = useRef<number | null>(null);

  targetTextRef.current = targetText;
  streamingRef.current = streaming;
  onRevealTickRef.current = onRevealTick;

  if (streaming && !reducedMotion) {
    hasStreamedRef.current = true;
  }

  // Handle instant sync for reduced motion, non-streamed messages, or text resets.
  useEffect(() => {
    if (reducedMotion || !hasStreamedRef.current) {
      cursorRef.current = targetText.length;
      displayedLenRef.current = targetText.length;
      setDisplayedLen(targetText.length);
      return;
    }

    if (targetText.length < displayedLenRef.current) {
      cursorRef.current = targetText.length;
      displayedLenRef.current = targetText.length;
      setDisplayedLen(targetText.length);
    }
  }, [targetText, reducedMotion]);

  // Cancel any active animation frame on unmount only so incoming chunks never
  // interrupt or reset an already-running 60fps reveal loop.
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  // Kick the 60fps reveal loop whenever there is unrevealed text to pace out.
  useEffect(() => {
    if (reducedMotion || !hasStreamedRef.current) return;
    if (displayedLenRef.current >= targetText.length) return;
    if (rafIdRef.current !== null) return;

    lastTsRef.current = null;

    const tick = (now: number) => {
      const prevTs = lastTsRef.current ?? now - 16;
      lastTsRef.current = now;
      const dtMs = now - prevTs;

      const latestTarget = targetTextRef.current;
      const isStreamingNow = streamingRef.current;

      if (displayedLenRef.current >= latestTarget.length) {
        rafIdRef.current = null;
        return;
      }

      const nextCursor = advanceStreamCursor(
        latestTarget.length,
        cursorRef.current,
        dtMs,
        isStreamingNow,
      );
      cursorRef.current = nextCursor;

      const nextLen = resolveRevealLength(
        latestTarget,
        nextCursor,
        displayedLenRef.current,
      );

      if (nextLen !== displayedLenRef.current) {
        displayedLenRef.current = nextLen;
        setDisplayedLen(nextLen);
      }

      if (displayedLenRef.current < latestTarget.length) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      } else {
        rafIdRef.current = null;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [targetText, streaming, reducedMotion]);

  // Keep `isRevealing` active for FADE_SETTLE_MS after the last word lands so
  // the final word's CSS opacity fade-in finishes cleanly before collapsing to static text.
  const caughtUp = displayedLen >= targetText.length;

  // Notify scroll container right after React commits newly revealed text to DOM.
  useLayoutEffect(() => {
    if (!hasStreamedRef.current || displayedLen === 0) return;
    onRevealTickRef.current?.();
  }, [displayedLen]);
  useEffect(() => {
    if (reducedMotion || !hasStreamedRef.current) {
      setSettlingFade(false);
      return;
    }
    if (streaming || !caughtUp) {
      setSettlingFade(true);
      return;
    }
    const timer = window.setTimeout(() => {
      setSettlingFade(false);
    }, FADE_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [streaming, caughtUp, reducedMotion]);

  if (reducedMotion || !hasStreamedRef.current) {
    return { text: targetText, isRevealing: false };
  }

  const isRevealing = streaming || !caughtUp || settlingFade;
  const rawSlice = caughtUp ? targetText : targetText.slice(0, displayedLen);
  const text = streaming || !caughtUp ? healStreamingMarkdown(rawSlice) : rawSlice;
  return { text, isRevealing };
}
