import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirCursor,
  noirElevation,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
  noirZIndex,
} from "@openagentsinc/design-tokens/tokens.stylex";
import {
  createContext,
  Fragment,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  MenuContractProps,
  MenuItemOption,
  PopoverContractProps,
  SelectContractProps,
  SelectOption,
} from "../contracts/index.ts";
import {
  computeMonotonicMenuWidth,
  isWithinMenuOpenDeadzone,
  MENU_DEFAULT_MIN_WIDTH_PX,
  MENU_MIN_WIDTH_WITH_DESCRIPTIONS_PX,
  type MenuOpenDeadzoneState,
  type MenuPointerPoint,
  type MenuRowWidthSample,
} from "../models/menuLogic.ts";
import { Button } from "./Button.tsx";

export type {
  MenuContractProps,
  MenuItemOption,
  PopoverContractProps,
  SelectContractProps,
  SelectOption,
};

/**
 * Dialog stacking context provided by `Dialog` (`true` inside a modal).
 * Floating primitives (`Menu`, `Popover`, `Select`, `Toast`) automatically
 * elevate their z-index layer when rendered inside a `Dialog`.
 */
export const DialogLayerContext = createContext<boolean>(false);

export function useDialogLayer(): boolean {
  return useContext(DialogLayerContext);
}

export interface MenuProps extends MenuContractProps {
  readonly trigger?: ReactNode | undefined;
}

export interface PopoverProps extends PopoverContractProps {
  readonly trigger?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
}

export type SelectProps<T extends string = string> = SelectContractProps<T>;

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  root: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
  },
  panel: {
    position: "absolute",
    top: "calc(100% + 6px)",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    padding: "5px",
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.popover,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderAlphaThin,
    boxShadow: noirElevation.shadowMedium,
    maxWidth: "400px",
    maxHeight: "320px",
    overflowY: "auto",
  },
  alignStart: {
    left: 0,
  },
  alignEnd: {
    right: 0,
  },
  zPopover: {
    zIndex: noirZIndex.popover,
  },
  zPopoverInDialog: {
    zIndex: noirZIndex.popoverInDialog,
  },
  panelMinWidthPx: (width: number) => ({
    minWidth: `${width}px`,
  }),
  popoverBody: {
    padding: noirSpace.md,
    color: noirColors.ink,
    fontFamily: noirType.sans,
    fontSize: noirType.sm,
  },
  separator: {
    height: noirBorder.thinPixel,
    marginTop: "3px",
    marginBottom: "3px",
    marginLeft: "4px",
    marginRight: "4px",
    backgroundColor: noirBorder.borderFaintAlphaThin,
  },
  row: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: noirSpace.md,
    width: "100%",
    paddingTop: "6px",
    paddingBottom: "6px",
    paddingLeft: "8px",
    paddingRight: "8px",
    borderWidth: 0,
    borderRadius: noirRadii.sm,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: noirColors.ink,
    fontFamily: noirType.sans,
    fontSize: noirType.md,
    lineHeight: 1.35,
    textAlign: "left",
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
  rowActive: {
    backgroundColor: noirColors.hover,
  },
  rowDanger: {
    color: noirColors.danger,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.dangerBg,
      },
    },
  },
  rowDisabled: {
    opacity: 0.5,
    pointerEvents: "none",
  },
  rowMain: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
    flex: 1,
  },
  rowLabel: {
    fontWeight: 500,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  rowDesc: {
    fontSize: noirType.xs,
    lineHeight: 1.35,
    color: noirColors.inkSecondary,
  },
  rowMeta: {
    display: "inline-flex",
    alignItems: "center",
    gap: noirSpace.xs,
    flexShrink: 0,
    color: noirColors.inkSecondary,
    fontSize: noirType.xs,
    fontFamily: noirType.mono,
    paddingTop: "1px",
  },
  checkMark: {
    color: noirColors.ink,
    fontWeight: 600,
  },
});

function useMonotonicPanelWidth(
  panelRef: React.RefObject<HTMLDivElement | null>,
  open: boolean,
  hasDescriptions: boolean,
): number {
  const initialFloor = hasDescriptions
    ? MENU_MIN_WIDTH_WITH_DESCRIPTIONS_PX
    : MENU_DEFAULT_MIN_WIDTH_PX;
  const [measuredWidth, setMeasuredWidth] = useState<number>(initialFloor);

  useEffect(() => {
    if (!open) {
      setMeasuredWidth(initialFloor);
      return;
    }

    const panel = panelRef.current;
    if (!panel) return;

    const measure = () => {
      const rows = panel.querySelectorAll<HTMLElement>('[data-list-row="true"]');
      const samples: MenuRowWidthSample[] = [];
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        samples.push({
          rectWidth: rect.width,
          scrollWidth: row.scrollWidth,
        });
      }
      setMeasuredWidth((prev) =>
        computeMonotonicMenuWidth(prev, samples, { hasDescriptions }),
      );
    };

    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measure();
    });
    observer.observe(panel);
    const rows = panel.querySelectorAll<HTMLElement>('[data-list-row="true"]');
    for (const row of rows) {
      observer.observe(row);
    }

    return () => {
      observer.disconnect();
    };
  }, [open, hasDescriptions, initialFloor, panelRef]);

  return measuredWidth;
}

/**
 * Dialog-aware floating `Menu` with `12px` radius, `shadowMedium` elevation,
 * `thinPixel` hairline, monotonic `ResizeObserver` width stabilization across
 * `[data-list-row="true"]` rows, `500ms`/`5px` open deadzone, and
 * `data-menu-open="true"` trigger lock.
 */
export function Menu({
  items,
  trigger,
  triggerLabel = "Menu",
  triggerKind = "secondary",
  triggerSize = "normal",
  ariaLabel,
  open: controlledOpen,
  defaultOpen = false,
  align = "start",
  onOpenChange,
  onSelect,
}: MenuProps) {
  const inDialog = useDialogLayer();
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const deadzoneRef = useRef<MenuOpenDeadzoneState | null>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const [activeIndex, setActiveIndex] = useState<number>(-1);

  const isOpen = controlledOpen ?? uncontrolledOpen;
  const hasDescriptions = useMemo(
    () => items.some((item) => Boolean(item.description)),
    [items],
  );
  const panelWidth = useMonotonicPanelWidth(panelRef, isOpen, hasDescriptions);

  const setOpen = useCallback(
    (next: boolean, origin: MenuPointerPoint | null = null) => {
      if (next) {
        deadzoneRef.current = { openedAtMs: Date.now(), origin };
      } else {
        deadzoneRef.current = null;
        setActiveIndex(-1);
      }
      if (controlledOpen === undefined) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const root = rootRef.current;
      if (!root || root.contains(event.target as Node)) return;
      if (
        isWithinMenuOpenDeadzone(
          deadzoneRef.current,
          { x: event.clientX, y: event.clientY },
          Date.now(),
        )
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, setOpen]);

  const enabledIndices = useMemo(
    () =>
      items
        .map((item, index) => (item.disabled ? -1 : index))
        .filter((index) => index >= 0),
    [items],
  );

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (enabledIndices.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const pos = enabledIndices.indexOf(activeIndex);
      const next = enabledIndices[(pos + 1) % enabledIndices.length] ?? enabledIndices[0]!;
      setActiveIndex(next);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const pos = enabledIndices.indexOf(activeIndex);
      const next =
        enabledIndices[(pos - 1 + enabledIndices.length) % enabledIndices.length] ??
        enabledIndices[enabledIndices.length - 1]!;
      setActiveIndex(next);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(enabledIndices[0]!);
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveIndex(enabledIndices[enabledIndices.length - 1]!);
    } else if (event.key === "Enter" || event.key === " ") {
      if (activeIndex >= 0 && items[activeIndex] && !items[activeIndex].disabled) {
        event.preventDefault();
        onSelect?.(items[activeIndex].id);
        setOpen(false);
      }
    }
  };

  const handleRowSelect = (
    item: MenuItemOption,
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => {
    if (item.disabled) return;
    if (
      isWithinMenuOpenDeadzone(
        deadzoneRef.current,
        { x: event.clientX, y: event.clientY },
        Date.now(),
      )
    ) {
      return;
    }
    onSelect?.(item.id);
    setOpen(false);
  };

  return (
    <div ref={rootRef} {...stylex.props(sx.root)}>
      {trigger ? (
        <span
          data-menu-open={isOpen ? "true" : undefined}
          onClick={(event) =>
            setOpen(!isOpen, { x: event.clientX, y: event.clientY })
          }
        >
          {trigger}
        </span>
      ) : (
        <Button
          kind={triggerKind}
          size={triggerSize}
          menuOpen={isOpen}
          ariaExpanded={isOpen}
          ariaHaspopup="menu"
          aria-controls={isOpen ? menuId : undefined}
          onClick={(event) =>
            setOpen(!isOpen, { x: event.clientX, y: event.clientY })
          }
          trailingIcon={
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path
                d="M3 4.5L6 7.5L9 4.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          }
        >
          {triggerLabel}
        </Button>
      )}

      {isOpen ? (
        <div
          ref={panelRef}
          id={menuId}
          role="menu"
          aria-label={ariaLabel ?? triggerLabel}
          data-in-dialog={inDialog ? "true" : undefined}
          onKeyDown={handlePanelKeyDown}
          {...stylex.props(
            sx.panel,
            align === "end" ? sx.alignEnd : sx.alignStart,
            inDialog ? sx.zPopoverInDialog : sx.zPopover,
            sx.panelMinWidthPx(panelWidth),
          )}
        >
          {items.map((item, index) => (
            <Fragment key={item.id}>
              {item.separatorBefore ? (
                <div role="separator" {...stylex.props(sx.separator)} />
              ) : null}
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                data-list-row="true"
                data-selected={item.selected ? "true" : undefined}
                data-focused={index === activeIndex ? "true" : undefined}
                data-active={index === activeIndex || item.selected ? "true" : undefined}
                data-disabled={item.disabled ? "true" : undefined}
                onMouseEnter={() => {
                  if (!item.disabled) setActiveIndex(index);
                }}
                onFocus={() => {
                  if (!item.disabled) setActiveIndex(index);
                }}
                onClick={(event) => handleRowSelect(item, event)}
                {...stylex.props(
                  sx.row,
                  index === activeIndex && sx.rowActive,
                  item.danger && sx.rowDanger,
                  item.disabled && sx.rowDisabled,
                )}
              >
                <span {...stylex.props(sx.rowMain)}>
                  <span {...stylex.props(sx.rowLabel)}>{item.label}</span>
                  {item.description ? (
                    <span {...stylex.props(sx.rowDesc)}>{item.description}</span>
                  ) : null}
                </span>
                {item.shortcut || item.selected ? (
                  <span {...stylex.props(sx.rowMeta)}>
                    {item.shortcut ? <span>{item.shortcut}</span> : null}
                    {item.selected ? (
                      <span {...stylex.props(sx.checkMark)} aria-hidden="true">
                        ✓
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </button>
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Dialog-aware floating `Popover` surface sharing `Menu`'s `12px` radius,
 * `shadowMedium` elevation, `thinPixel` hairline, and `data-menu-open="true"` lock.
 */
export function Popover({
  trigger,
  triggerLabel = "Open",
  triggerKind = "secondary",
  triggerSize = "normal",
  ariaLabel,
  open: controlledOpen,
  defaultOpen = false,
  align = "start",
  onOpenChange,
  children,
}: PopoverProps) {
  const inDialog = useDialogLayer();
  const popoverId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = controlledOpen ?? uncontrolledOpen;

  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, setOpen]);

  return (
    <div ref={rootRef} {...stylex.props(sx.root)}>
      {trigger ? (
        <span
          data-menu-open={isOpen ? "true" : undefined}
          data-popover-open={isOpen ? "true" : undefined}
          onClick={() => setOpen(!isOpen)}
        >
          {trigger}
        </span>
      ) : (
        <Button
          kind={triggerKind}
          size={triggerSize}
          menuOpen={isOpen}
          ariaExpanded={isOpen}
          ariaHaspopup="dialog"
          aria-controls={isOpen ? popoverId : undefined}
          onClick={() => setOpen(!isOpen)}
        >
          {triggerLabel}
        </Button>
      )}

      {isOpen ? (
        <div
          id={popoverId}
          role="dialog"
          aria-label={ariaLabel ?? triggerLabel}
          data-in-dialog={inDialog ? "true" : undefined}
          {...stylex.props(
            sx.panel,
            sx.popoverBody,
            align === "end" ? sx.alignEnd : sx.alignStart,
            inDialog ? sx.zPopoverInDialog : sx.zPopover,
            sx.panelMinWidthPx(MENU_DEFAULT_MIN_WIDTH_PX),
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Dialog-aware `Select` dropdown built on the same monotonic width surface and
 * `data-list-row="true"` row contract as `Menu`.
 */
export function Select<T extends string = string>({
  options,
  value,
  onChange,
  placeholder = "Select…",
  ariaLabel = "Select option",
  size = "normal",
  disabled = false,
  defaultOpen = false,
}: SelectProps<T>) {
  const inDialog = useDialogLayer();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(defaultOpen);
  const [focusedIndex, setFocusedIndex] = useState<number>(-1);

  const selected = options.find((opt) => opt.value === value);
  const hasDescriptions = useMemo(
    () => options.some((opt) => Boolean(opt.description)),
    [options],
  );
  const panelWidth = useMonotonicPanelWidth(panelRef, open, hasDescriptions);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} {...stylex.props(sx.root)}>
      <Button
        kind="secondary"
        size={size}
        disabled={disabled}
        menuOpen={open}
        ariaLabel={ariaLabel}
        ariaExpanded={open}
        ariaHaspopup="listbox"
        aria-controls={open ? listId : undefined}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        trailingIcon={
          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path
              d="M3 4.5L6 7.5L9 4.5"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        }
      >
        {selected ? selected.label : placeholder}
      </Button>

      {open ? (
        <div
          ref={panelRef}
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          data-in-dialog={inDialog ? "true" : undefined}
          {...stylex.props(
            sx.panel,
            sx.alignStart,
            inDialog ? sx.zPopoverInDialog : sx.zPopover,
            sx.panelMinWidthPx(panelWidth),
          )}
        >
          {options.map((opt, index) => {
            const isSelected = opt.value === value;
            const isFocused = index === focusedIndex;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                disabled={opt.disabled}
                data-list-row="true"
                data-selected={isSelected ? "true" : undefined}
                data-focused={isFocused ? "true" : undefined}
                data-active={isSelected ? "true" : undefined}
                data-disabled={opt.disabled ? "true" : undefined}
                onMouseEnter={() => {
                  if (!opt.disabled) setFocusedIndex(index);
                }}
                onFocus={() => {
                  if (!opt.disabled) setFocusedIndex(index);
                }}
                onClick={() => {
                  if (opt.disabled) return;
                  onChange?.(opt.value);
                  setOpen(false);
                }}
                {...stylex.props(
                  sx.row,
                  (isSelected || isFocused) && sx.rowActive,
                  opt.disabled && sx.rowDisabled,
                )}
              >
                <span {...stylex.props(sx.rowMain)}>
                  <span {...stylex.props(sx.rowLabel)}>{opt.label}</span>
                  {opt.description ? (
                    <span {...stylex.props(sx.rowDesc)}>{opt.description}</span>
                  ) : null}
                </span>
                {isSelected ? (
                  <span {...stylex.props(sx.checkMark)} aria-hidden="true">
                    ✓
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
