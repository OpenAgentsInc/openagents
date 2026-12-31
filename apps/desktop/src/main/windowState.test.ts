import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  type DisplayRect,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  type PersistableWindow,
  parseSavedWindowState,
  resolveWindowBounds,
  WindowStateStore,
} from "./windowState.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "oa-window-state-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const PRIMARY_DISPLAY: DisplayRect = { x: 0, y: 25, width: 1440, height: 875 };
const RIGHT_SECONDARY: DisplayRect = { x: 1440, y: 0, width: 2560, height: 1440 };
const LEFT_SECONDARY: DisplayRect = { x: -1920, y: 0, width: 1920, height: 1080 };

class FakeWindow extends EventEmitter implements PersistableWindow {
  destroyed = false;
  maximized = false;
  normalBounds: DisplayRect;

  constructor(bounds: DisplayRect, maximized = false) {
    super();
    this.normalBounds = bounds;
    this.maximized = maximized;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isMaximized(): boolean {
    return this.maximized;
  }

  getNormalBounds(): DisplayRect {
    return this.normalBounds;
  }
}

describe("resolveWindowBounds (multi-monitor validation)", () => {
  it("preserves valid bounds on primary display", () => {
    const resolved = resolveWindowBounds(
      { x: 120, y: 60, width: 1100, height: 740, isMaximized: false },
      { displays: [PRIMARY_DISPLAY], primaryDisplay: PRIMARY_DISPLAY },
    );

    expect(resolved).toEqual({
      x: 120,
      y: 60,
      width: 1100,
      height: 740,
      isMaximized: false,
    });
  });

  it("preserves valid bounds on right and left secondary monitors", () => {
    const rightResolved = resolveWindowBounds(
      { x: 1650, y: 120, width: 1400, height: 900, isMaximized: true },
      {
        displays: [PRIMARY_DISPLAY, RIGHT_SECONDARY],
        primaryDisplay: PRIMARY_DISPLAY,
      },
    );
    expect(rightResolved).toEqual({
      x: 1650,
      y: 120,
      width: 1400,
      height: 900,
      isMaximized: true,
    });

    const leftResolved = resolveWindowBounds(
      { x: -1600, y: 80, width: 1200, height: 800, isMaximized: false },
      {
        displays: [PRIMARY_DISPLAY, LEFT_SECONDARY],
        primaryDisplay: PRIMARY_DISPLAY,
      },
    );
    expect(leftResolved).toEqual({
      x: -1600,
      y: 80,
      width: 1200,
      height: 800,
      isMaximized: false,
    });
  });

  it("re-centers onto primary display when external monitor is disconnected", () => {
    const resolved = resolveWindowBounds(
      { x: 1800, y: 150, width: 1200, height: 800, isMaximized: false },
      { displays: [PRIMARY_DISPLAY], primaryDisplay: PRIMARY_DISPLAY },
    );

    expect(resolved).toEqual({
      x: Math.round(PRIMARY_DISPLAY.x + (PRIMARY_DISPLAY.width - 1200) / 2),
      y: Math.round(PRIMARY_DISPLAY.y + (PRIMARY_DISPLAY.height - 800) / 2),
      width: 1200,
      height: 800,
      isMaximized: false,
    });
  });

  it("re-centers when saved bounds have insufficient visible intersection (< 100x60)", () => {
    // Only 50px of width visible on right edge of primary
    const barelyHorizontal = resolveWindowBounds(
      { x: 1390, y: 100, width: 1000, height: 700 },
      { displays: [PRIMARY_DISPLAY], primaryDisplay: PRIMARY_DISPLAY },
    );
    expect(barelyHorizontal.x).toBe(Math.round((1440 - 1000) / 2));

    // Only 30px of height visible at bottom of primary (y = 25 + 875 - 30 = 870)
    const barelyVertical = resolveWindowBounds(
      { x: 100, y: 870, width: 1000, height: 700 },
      { displays: [PRIMARY_DISPLAY], primaryDisplay: PRIMARY_DISPLAY },
    );
    expect(barelyVertical.y).toBe(Math.round(25 + (875 - 700) / 2));

    // Titlebar stuck far above top edge of primary (e.g. unplugged top monitor)
    const titlebarOffTop = resolveWindowBounds(
      { x: 100, y: -300, width: 1000, height: 700 },
      { displays: [PRIMARY_DISPLAY], primaryDisplay: PRIMARY_DISPLAY },
    );
    expect(titlebarOffTop.y).toBe(Math.round(25 + (875 - 700) / 2));
  });

  it("clamps oversized, tiny, negative, NaN, and Infinity bounds safely", () => {
    // Oversized window clamped to target display workArea
    const oversized = resolveWindowBounds(
      { x: 40, y: 40, width: 5000, height: 4000 },
      { displays: [PRIMARY_DISPLAY], primaryDisplay: PRIMARY_DISPLAY },
    );
    expect(oversized).toEqual({
      x: 40,
      y: 40,
      width: PRIMARY_DISPLAY.width,
      height: PRIMARY_DISPLAY.height,
      isMaximized: false,
    });

    // Tiny window raised to minimum width/height
    const tiny = resolveWindowBounds(
      { x: 100, y: 100, width: 200, height: 150 },
      { displays: [PRIMARY_DISPLAY], primaryDisplay: PRIMARY_DISPLAY },
    );
    expect(tiny).toEqual({
      x: 100,
      y: 100,
      width: MIN_WINDOW_WIDTH,
      height: MIN_WINDOW_HEIGHT,
      isMaximized: false,
    });

    // NaN / Infinity / negative values fall back to defaults centered on primary
    const corrupted = resolveWindowBounds(
      {
        x: Number.NaN,
        y: Number.POSITIVE_INFINITY,
        width: -500,
        height: Number.NaN,
        isMaximized: false,
      },
      { displays: [PRIMARY_DISPLAY], primaryDisplay: PRIMARY_DISPLAY },
    );
    expect(corrupted).toEqual({
      x: Math.round((PRIMARY_DISPLAY.width - DEFAULT_WINDOW_WIDTH) / 2),
      y: Math.round(PRIMARY_DISPLAY.y + (PRIMARY_DISPLAY.height - DEFAULT_WINDOW_HEIGHT) / 2),
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      isMaximized: false,
    });
  });

  it("clamps dimensions to workArea even on small displays smaller than minWidth/minHeight", () => {
    const smallDisplay: DisplayRect = { x: 0, y: 0, width: 640, height: 480 };
    const resolved = resolveWindowBounds(
      { x: 0, y: 0, width: 1200, height: 900 },
      { displays: [smallDisplay], primaryDisplay: smallDisplay },
    );
    expect(resolved.width).toBe(640);
    expect(resolved.height).toBe(480);
  });

  it("handles empty display list gracefully without throwing", () => {
    const resolved = resolveWindowBounds(
      { x: 100, y: 100, width: 500, height: 400, isMaximized: true },
      { displays: [] },
    );
    expect(resolved).toEqual({
      width: MIN_WINDOW_WIDTH,
      height: MIN_WINDOW_HEIGHT,
      isMaximized: true,
    });
  });
});

describe("parseSavedWindowState & WindowStateStore", () => {
  it("gracefully handles missing, empty, or corrupt JSON files", () => {
    const root = makeTempDir();
    const statePath = path.join(root, "window-state.json");
    const store = new WindowStateStore({ filePath: statePath });

    // Missing file -> null -> defaults centered on primary
    expect(store.load()).toBeNull();
    const fromMissing = store.resolve({
      displays: [PRIMARY_DISPLAY],
      primaryDisplay: PRIMARY_DISPLAY,
    });
    expect(fromMissing.width).toBe(DEFAULT_WINDOW_WIDTH);
    expect(fromMissing.height).toBe(DEFAULT_WINDOW_HEIGHT);
    expect(fromMissing.isMaximized).toBe(false);

    // Corrupt JSON
    fs.writeFileSync(statePath, '{"x": 100, "width": ', "utf8");
    expect(store.load()).toBeNull();

    // Wrong JSON shape (array / primitive)
    fs.writeFileSync(statePath, "[1, 2, 3]", "utf8");
    expect(store.load()).toBeNull();
    expect(parseSavedWindowState("null")).toBeNull();
    expect(parseSavedWindowState("   ")).toBeNull();
  });

  it("performs atomic save + reload round-trip with 0600 permissions and no leftover temp files", () => {
    const root = makeTempDir();
    const statePath = path.join(root, "nested", "window-state.json");
    const store = new WindowStateStore({ filePath: statePath });

    expect(
      store.save({ x: 150.4, y: 80.6, width: 1280, height: 840, isMaximized: true }),
    ).toBe(true);

    const loaded = store.load();
    expect(loaded).toEqual({
      x: 150,
      y: 81,
      width: 1280,
      height: 840,
      isMaximized: true,
    });

    const entries = fs.readdirSync(path.dirname(statePath));
    expect(entries).toEqual(["window-state.json"]);

    if (process.platform !== "win32") {
      const mode = fs.statSync(statePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  it("debounces resize/move events, preserves normalBounds when maximized, flushes on close, and cleans up on closed", () => {
    vi.useFakeTimers();
    const root = makeTempDir();
    const statePath = path.join(root, "window-state.json");
    const store = new WindowStateStore({ filePath: statePath, debounceMs: 250 });

    const win = new FakeWindow({ x: 200, y: 100, width: 1100, height: 750 }, false);
    store.attachWindow(win);

    // Rapid resize/move events should debounce into a single write after 250ms
    win.normalBounds = { x: 220, y: 110, width: 1150, height: 780 };
    win.emit("move");
    vi.advanceTimersByTime(100);
    expect(store.load()).toBeNull();

    win.normalBounds = { x: 240, y: 120, width: 1200, height: 800 };
    win.emit("resize");
    vi.advanceTimersByTime(249);
    expect(store.load()).toBeNull();

    vi.advanceTimersByTime(1);
    expect(store.load()).toEqual({
      x: 240,
      y: 120,
      width: 1200,
      height: 800,
      isMaximized: false,
    });

    // Maximize preserves getNormalBounds() while marking isMaximized: true
    win.maximized = true;
    win.emit("maximize");
    // Close flushes immediately without waiting for debounce timer
    win.emit("close");
    expect(store.load()).toEqual({
      x: 240,
      y: 120,
      width: 1200,
      height: 800,
      isMaximized: true,
    });

    // Pending timer is cleared on closed and destroyed window is never persisted
    win.normalBounds = { x: 999, y: 999, width: 999, height: 999 };
    win.emit("move");
    win.destroyed = true;
    win.emit("closed");
    vi.advanceTimersByTime(500);

    expect(store.load()).toEqual({
      x: 240,
      y: 120,
      width: 1200,
      height: 800,
      isMaximized: true,
    });
  });
});
