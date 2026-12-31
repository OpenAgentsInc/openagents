import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ELECTRON_DISABLE_DRAG_CLASS,
  installWindowChromeWiring,
  measureHeaderHeightPx,
  resetWindowDragDisabled,
  setWindowDragDisabled,
  shouldTriggerTitlebarDoubleClick,
  syncTrafficLightPosition,
  TITLEBAR_INTERACTIVE_SELECTOR,
} from "./windowChromeWiring.ts";

function createFakeRootElement() {
  const classes = new Set<string>();
  const styleVars = new Map<string, string>();
  return {
    classes,
    styleVars,
    classList: {
      toggle(name: string, force?: boolean) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return force;
      },
      remove(name: string) {
        classes.delete(name);
      },
      contains(name: string) {
        return classes.has(name);
      },
    },
    style: {
      setProperty(name: string, value: string) {
        styleVars.set(name, value);
      },
      getPropertyValue(name: string) {
        return styleVars.get(name) ?? "";
      },
    },
  };
}

describe("windowChromeWiring", () => {
  afterEach(() => {
    resetWindowDragDisabled();
  });

  it("manages ref-counted html.electron-disable-drag toggles without clobbering concurrent drags", () => {
    const root = createFakeRootElement();
    const el = root as unknown as HTMLElement;

    expect(setWindowDragDisabled(el, true, "sash-resize")).toBe(true);
    expect(root.classes.has(ELECTRON_DISABLE_DRAG_CLASS)).toBe(true);

    expect(setWindowDragDisabled(el, true, "window-dnd")).toBe(true);
    expect(setWindowDragDisabled(el, false, "sash-resize")).toBe(true);
    expect(root.classes.has(ELECTRON_DISABLE_DRAG_CLASS)).toBe(true);

    expect(setWindowDragDisabled(el, false, "window-dnd")).toBe(false);
    expect(root.classes.has(ELECTRON_DISABLE_DRAG_CLASS)).toBe(false);
  });

  it("filters titlebar double-clicks by clientY <= 60 and interactive descendant exclusions", () => {
    const nonInteractiveTarget = {
      closest: () => null,
    } as unknown as EventTarget;

    const interactiveTarget = {
      closest: (selector: string) => (selector === TITLEBAR_INTERACTIVE_SELECTOR ? {} : null),
    } as unknown as EventTarget;

    expect(
      shouldTriggerTitlebarDoubleClick({
        clientY: 20,
        button: 0,
        target: nonInteractiveTarget,
      }),
    ).toBe(true);

    expect(
      shouldTriggerTitlebarDoubleClick({
        clientY: 60,
        button: 0,
        target: nonInteractiveTarget,
      }),
    ).toBe(true);

    expect(
      shouldTriggerTitlebarDoubleClick({
        clientY: 61,
        button: 0,
        target: nonInteractiveTarget,
      }),
    ).toBe(false);

    expect(
      shouldTriggerTitlebarDoubleClick({
        clientY: 20,
        button: 0,
        target: interactiveTarget,
      }),
    ).toBe(false);

    expect(
      shouldTriggerTitlebarDoubleClick({
        clientY: 20,
        button: 2,
        target: nonInteractiveTarget,
      }),
    ).toBe(false);

    expect(
      shouldTriggerTitlebarDoubleClick({
        clientY: 20,
        button: 0,
        defaultPrevented: true,
        target: nonInteractiveTarget,
      }),
    ).toBe(false);
  });

  it("measures header height, invokes updateTrafficLightPosition, and updates --oa-traffic-light-w", async () => {
    const root = createFakeRootElement();
    const fakeDoc = {
      documentElement: root,
      querySelector: () => ({
        getBoundingClientRect: () => ({ height: 44 }),
      }),
    } as unknown as Document;

    expect(measureHeaderHeightPx(fakeDoc)).toBe(44);

    const updateTrafficLightPosition = vi.fn(async () => ({ y: 15, safeZoneX: 62.4 }));
    const safeZone = await syncTrafficLightPosition({ updateTrafficLightPosition }, fakeDoc);

    expect(updateTrafficLightPosition).toHaveBeenCalledWith({
      x: 14,
      headerHeight: 44,
      marginTop: 0,
    });
    expect(safeZone).toBe(62.4);
    expect(root.styleVars.get("--oa-traffic-light-w")).toBe("62.4px");
  });

  it("installs resize, DPR zoom, titlebar dblclick, and DnD drag-disable listeners cleanly", async () => {
    const root = createFakeRootElement();
    const fakeDoc = {
      documentElement: root,
      querySelector: () => ({
        getBoundingClientRect: () => ({ height: 40 }),
      }),
    } as unknown as Document;

    const winListeners = new Map<string, Set<EventListener>>();
    const dprListeners = new Set<() => void>();
    let currentDpr = 2;

    const fakeWin = {
      get devicePixelRatio() {
        return currentDpr;
      },
      matchMedia: vi.fn(() => ({
        addEventListener: (_type: string, cb: () => void) => dprListeners.add(cb),
        removeEventListener: (_type: string, cb: () => void) => dprListeners.delete(cb),
      })),
      addEventListener: (type: string, cb: EventListener) => {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type)!.add(cb);
      },
      removeEventListener: (type: string, cb: EventListener) => {
        winListeners.get(type)?.delete(cb);
      },
    } as unknown as Window;

    const updateTrafficLightPosition = vi.fn(async () => ({ y: 13, safeZoneX: 97.5 }));
    const titlebarDoubleClick = vi.fn(async () => ({ action: "maximize" as const }));

    const cleanup = installWindowChromeWiring({
      chromeApi: { updateTrafficLightPosition, titlebarDoubleClick },
      win: fakeWin,
      doc: fakeDoc,
    });

    // Mount triggers initial traffic light sync
    await Promise.resolve();
    expect(updateTrafficLightPosition).toHaveBeenCalledTimes(1);
    expect(root.styleVars.get("--oa-traffic-light-w")).toBe("97.5px");

    // Window resize re-syncs traffic lights
    for (const cb of winListeners.get("resize") ?? []) cb({} as Event);
    await Promise.resolve();
    expect(updateTrafficLightPosition).toHaveBeenCalledTimes(2);

    // DPR zoom change re-syncs traffic lights and re-subscribes matchMedia
    currentDpr = 2.5;
    for (const cb of [...dprListeners]) cb();
    await Promise.resolve();
    expect(updateTrafficLightPosition).toHaveBeenCalledTimes(3);
    expect(fakeWin.matchMedia).toHaveBeenLastCalledWith("(resolution: 2.5dppx)");

    // Titlebar double-click fires IPC for non-interactive targets <= 60px, ignores buttons
    for (const cb of winListeners.get("dblclick") ?? []) {
      cb({
        clientY: 22,
        button: 0,
        target: { closest: () => null },
      } as unknown as Event);
      cb({
        clientY: 22,
        button: 0,
        target: { closest: () => ({}) },
      } as unknown as Event);
    }
    expect(titlebarDoubleClick).toHaveBeenCalledTimes(1);

    // DnD toggles electron-disable-drag and clears on drop
    for (const cb of winListeners.get("dragstart") ?? []) cb({} as Event);
    expect(root.classes.has(ELECTRON_DISABLE_DRAG_CLASS)).toBe(true);
    for (const cb of winListeners.get("drop") ?? []) cb({} as Event);
    expect(root.classes.has(ELECTRON_DISABLE_DRAG_CLASS)).toBe(false);

    cleanup();
    expect(winListeners.get("resize")?.size).toBe(0);
    expect(winListeners.get("dblclick")?.size).toBe(0);
  });
});
