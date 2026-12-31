import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { useState } from "react";
import type { FilterTabOption, FilterTabsProps } from "../contracts/index.ts";

export type { FilterTabOption, FilterTabsProps };

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  tabs: {
    display: "inline-flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: noirSpace.xs,
  },
  tab: {
    height: "28px",
    paddingInline: noirSpace.sm,
    borderWidth: 0,
    borderRadius: noirRadii.xs,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: noirType.sm,
    fontWeight: 500,
    cursor: noirCursor.control,
    outlineWidth: {
      default: 0,
      ":focus-visible": "1px",
    },
    outlineStyle: {
      default: "none",
      ":focus-visible": "solid",
    },
    outlineColor: {
      default: "transparent",
      ":focus-visible": noirColors.focusRing,
    },
    outlineOffset: "-1px",
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  tabActive: {
    backgroundColor: noirColors.rowSelected,
    color: noirColors.ink,
  },
  tabFocused: {
    outlineWidth: "1px",
    outlineStyle: "solid",
    outlineColor: noirColors.focusRing,
    outlineOffset: "-1px",
  },
});

export function FilterTabs<T extends string = string>({
  tabs,
  activeId,
  focusedId,
  onSelect,
  ariaLabel,
}: FilterTabsProps<T>) {
  const [internalFocusedId, setInternalFocusedId] = useState<T | null>(null);
  const resolvedFocusedId = focusedId ?? internalFocusedId;

  return (
    <div {...stylex.props(sx.tabs)} role="tablist" aria-label={ariaLabel}>
      {tabs.map((tab) => {
        const selected = activeId === tab.id;
        const focused = resolvedFocusedId === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            data-selected={selected ? "true" : undefined}
            data-active={selected ? "true" : undefined}
            data-focused={focused ? "true" : undefined}
            {...stylex.props(
              sx.tab,
              selected && sx.tabActive,
              focused && sx.tabFocused,
            )}
            onFocus={() => setInternalFocusedId(tab.id)}
            onBlur={() =>
              setInternalFocusedId((prev) => (prev === tab.id ? null : prev))
            }
            onClick={() => onSelect?.(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
