import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import {
  computeIsCrampedRow,
  DEFAULT_CRAMPED_GAP,
  DEFAULT_CRAMPED_MIN_TITLE_WIDTH,
} from "../models/crampedLogic.ts";

export interface UseCrampedRowOptions {
  readonly minTitleWidth?: number | undefined;
  readonly gap?: number | undefined;
  readonly disabled?: boolean | undefined;
}

export interface UseCrampedRowResult<
  TContainer extends HTMLElement = HTMLDivElement,
  TTitle extends HTMLElement = HTMLSpanElement,
  TTrailing extends HTMLElement = HTMLDivElement,
> {
  readonly containerRef: RefObject<TContainer | null>;
  readonly titleRef: RefObject<TTitle | null>;
  readonly trailingRef: RefObject<TTrailing | null>;
  readonly isCramped: boolean;
}

function measureNaturalWidth(el: HTMLElement | null): number {
  if (!el) return 0;
  const rectWidth = el.getBoundingClientRect().width;
  return Math.max(el.scrollWidth, rectWidth);
}

/**
 * Reusable `ResizeObserver` hook that measures a row container against its title
 * and trailing metadata/action widths, returning `isCramped` for progressive
 * `data-cramped="true"` fade masking with zero layout thrash.
 */
export function useCrampedRow<
  TContainer extends HTMLElement = HTMLDivElement,
  TTitle extends HTMLElement = HTMLSpanElement,
  TTrailing extends HTMLElement = HTMLDivElement,
>(options: UseCrampedRowOptions = {}): UseCrampedRowResult<TContainer, TTitle, TTrailing> {
  const {
    minTitleWidth = DEFAULT_CRAMPED_MIN_TITLE_WIDTH,
    gap = DEFAULT_CRAMPED_GAP,
    disabled = false,
  } = options;

  const containerRef = useRef<TContainer | null>(null);
  const titleRef = useRef<TTitle | null>(null);
  const trailingRef = useRef<TTrailing | null>(null);
  const [isCramped, setIsCramped] = useState(false);

  const evaluate = useCallback(() => {
    const container = containerRef.current;
    if (!container) {
      setIsCramped(false);
      return;
    }

    const containerWidth = container.clientWidth || container.getBoundingClientRect().width;
    const titleWidth = measureNaturalWidth(titleRef.current);
    const trailingWidth = measureNaturalWidth(trailingRef.current);

    const next = computeIsCrampedRow({
      containerWidth,
      titleWidth,
      trailingWidth,
      minTitleWidth,
      gap,
    });
    setIsCramped((prev) => (prev === next ? prev : next));
  }, [gap, minTitleWidth]);

  useEffect(() => {
    if (disabled) {
      setIsCramped(false);
      return;
    }

    evaluate();

    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(() => {
      evaluate();
    });

    const container = containerRef.current;
    const title = titleRef.current;
    const trailing = trailingRef.current;
    if (container) observer.observe(container);
    if (title) observer.observe(title);
    if (trailing) observer.observe(trailing);

    return () => {
      observer.disconnect();
    };
  }, [disabled, evaluate]);

  return {
    containerRef,
    titleRef,
    trailingRef,
    isCramped,
  };
}
