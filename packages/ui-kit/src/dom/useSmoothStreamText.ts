import { healStreamingMarkdown } from "@openagentsinc/shared/app";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  advanceStreamCursor,
  resolveRevealLength,
  stabilizeStreamingMarkdown,
} from "../models/smoothStreamLogic.ts";

export { advanceStreamCursor, resolveRevealLength, stabilizeStreamingMarkdown };

const FADE_SETTLE_MS = 300;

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

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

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

  const caughtUp = displayedLen >= targetText.length;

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
