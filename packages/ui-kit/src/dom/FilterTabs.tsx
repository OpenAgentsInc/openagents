import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import type { FilterTabOption, FilterTabsProps } from "../contracts/index.ts";

export type { FilterTabOption, FilterTabsProps };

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
      ":hover": noirColors.hover,
    },
    color: {
      default: noirColors.inkSecondary,
      ":hover": noirColors.ink,
    },
    fontSize: noirType.sm,
    fontWeight: 500,
    cursor: "pointer",
    transitionProperty: "background-color, color",
    transitionDuration: noirMotion.fast,
  },
  tabActive: {
    backgroundColor: noirColors.rowSelected,
    color: noirColors.ink,
  },
});

export function FilterTabs<T extends string = string>({
  tabs,
  activeId,
  onSelect,
  ariaLabel,
}: FilterTabsProps<T>) {
  return (
    <div {...stylex.props(sx.tabs)} role="tablist" aria-label={ariaLabel}>
      {tabs.map((tab) => {
        const active = activeId === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            {...stylex.props(sx.tab, active && sx.tabActive)}
            onClick={() => onSelect?.(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
