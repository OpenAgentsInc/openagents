import * as stylex from "@stylexjs/stylex";
import { noirColors, noirRadii, noirSpace, noirType } from "@openagentsinc/design-tokens/tokens.stylex";
import { useEffect, useRef } from "react";

const styles = stylex.create({
  bar: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.sm,
    paddingBlock: "6px",
    paddingInline: noirSpace.lg,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
    backgroundColor: noirColors.shell,
  },
  input: {
    width: "240px",
    backgroundColor: noirColors.input,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      ":focus": noirColors.borderStrong,
    },
    borderRadius: noirRadii.sm,
    paddingBlock: "4px",
    paddingInline: "9px",
    fontSize: noirType.sm,
    color: noirColors.ink,
    outline: "none",
  },
  count: {
    fontSize: noirType.xs,
    color: noirColors.inkMuted,
    minWidth: "44px",
  },
});

export interface FindBarProps {
  readonly open: boolean;
  readonly query: string;
  readonly matchCount: number;
  readonly activeIndex: number;
  readonly onChangeQuery: (next: string) => void;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
}

/**
 * Compact in-thread `⌘F` FindBar.
 */
export function FindBar({
  open,
  query,
  matchCount,
  activeIndex,
  onChangeQuery,
  onPrev,
  onNext,
  onClose,
}: FindBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 15);
    }
  }, [open]);

  if (!open) return null;

  return (
    <div {...stylex.props(styles.bar)} role="search" aria-label="Find in thread">
      <input
        ref={inputRef}
        type="text"
        {...stylex.props(styles.input)}
        placeholder="Find in thread…"
        value={query}
        onChange={(e) => onChangeQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) onPrev();
            else onNext();
          }
        }}
      />
      <span className={`mono ${stylex.props(styles.count).className ?? ""}`}>
        {query.trim()
          ? matchCount > 0
            ? `${activeIndex + 1} / ${matchCount}`
            : "0 / 0"
          : ""}
      </span>
      <button type="button" className="oa-drawer-icon-btn" onClick={onPrev} disabled={matchCount === 0} title="Previous match (⇧↵)">
        ↑
      </button>
      <button type="button" className="oa-drawer-icon-btn" onClick={onNext} disabled={matchCount === 0} title="Next match (↵)">
        ↓
      </button>
      <button type="button" className="oa-drawer-icon-btn" onClick={onClose} title="Close Find (Esc)">
        ✕
      </button>
    </div>
  );
}
