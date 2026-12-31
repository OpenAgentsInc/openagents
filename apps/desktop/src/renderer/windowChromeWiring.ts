import {
  DEFAULT_HEADER_HEIGHT,
  DEFAULT_TRAFFIC_LIGHT_X,
  type DesktopWindowChromeApi,
  TRAFFIC_LIGHT_BOUNDS,
} from "../main/windowChromeMath.ts";

export const ELECTRON_DISABLE_DRAG_CLASS = "electron-disable-drag" as const;
export const TITLEBAR_DOUBLE_CLICK_MAX_Y = 60;
export const TITLEBAR_INTERACTIVE_SELECTOR =
  'button, input, select, textarea, a, [contenteditable="true"], [role="button"]' as const;

export interface TitlebarDoubleClickEventLike {
  readonly clientY: number;
  readonly button?: number | undefined;
  readonly defaultPrevented?: boolean | undefined;
  readonly target: EventTarget | null;
}

export interface WindowChromeBridgeLike
  extends Partial<
    Pick<DesktopWindowChromeApi, "updateTrafficLightPosition" | "titlebarDoubleClick">
  > {}

const dragDisableReasons = new Set<string>();

/**
 * Adds or removes `html.electron-disable-drag` using a reason-keyed lock set so
 * concurrent sash resize and drag-and-drop operations never prematurely re-enable
 * native Electron window drag regions.
 */
export function setWindowDragDisabled(
  rootEl: HTMLElement | null | undefined,
  disabled: boolean,
  reason = "default",
): boolean {
  if (disabled) {
    dragDisableReasons.add(reason);
  } else {
    dragDisableReasons.delete(reason);
  }
  const active = dragDisableReasons.size > 0;
  if (rootEl) {
    rootEl.classList.toggle(ELECTRON_DISABLE_DRAG_CLASS, active);
  }
  return active;
}

export function resetWindowDragDisabled(rootEl?: HTMLElement | null): void {
  dragDisableReasons.clear();
  rootEl?.classList.remove(ELECTRON_DISABLE_DRAG_CLASS);
}

/**
 * Returns true when a double-click occurred inside the top 60px titlebar region
 * and NOT on an interactive descendant element.
 */
export function shouldTriggerTitlebarDoubleClick(
  event: TitlebarDoubleClickEventLike,
): boolean {
  if (event.defaultPrevented) {
    return false;
  }
  if (typeof event.button === "number" && event.button !== 0) {
    return false;
  }
  if (!Number.isFinite(event.clientY) || event.clientY < 0 || event.clientY > TITLEBAR_DOUBLE_CLICK_MAX_Y) {
    return false;
  }
  const target = event.target;
  if (target && typeof (target as { closest?: unknown }).closest === "function") {
    const match = (target as Element).closest(TITLEBAR_INTERACTIVE_SELECTOR);
    if (match) {
      return false;
    }
  }
  return true;
}

/**
 * Measures the active custom titlebar height in CSS pixels, falling back to
 * `--oa-titlebar-h` or `DEFAULT_HEADER_HEIGHT` (40px).
 */
export function measureHeaderHeightPx(doc: Document | null | undefined): number {
  if (!doc) return DEFAULT_HEADER_HEIGHT;

  const headerEl = doc.querySelector(".oa-top-header, .oa-sb-top-strip");
  if (headerEl && typeof headerEl.getBoundingClientRect === "function") {
    const rect = headerEl.getBoundingClientRect();
    if (
      Number.isFinite(rect.height) &&
      rect.height >= TRAFFIC_LIGHT_BOUNDS.minHeaderHeight &&
      rect.height <= TRAFFIC_LIGHT_BOUNDS.maxHeaderHeight
    ) {
      return Math.round(rect.height);
    }
  }

  const root = doc.documentElement;
  if (root && typeof getComputedStyle === "function") {
    const raw = getComputedStyle(root).getPropertyValue("--oa-titlebar-h").trim();
    const parsed = Number.parseFloat(raw);
    if (
      Number.isFinite(parsed) &&
      parsed >= TRAFFIC_LIGHT_BOUNDS.minHeaderHeight &&
      parsed <= TRAFFIC_LIGHT_BOUNDS.maxHeaderHeight
    ) {
      return Math.round(parsed);
    }
  }

  return DEFAULT_HEADER_HEIGHT;
}

/**
 * Invokes `updateTrafficLightPosition` on the Electron preload bridge (letting main
 * read the authoritative `webContents.getZoomFactor()`) and writes the returned
 * `safeZoneX` into `--oa-traffic-light-w`.
 */
export async function syncTrafficLightPosition(
  chromeApi: WindowChromeBridgeLike | null | undefined,
  doc: Document | null | undefined = typeof document !== "undefined" ? document : null,
  x = DEFAULT_TRAFFIC_LIGHT_X,
): Promise<number | null> {
  const updater = chromeApi?.updateTrafficLightPosition;
  if (typeof updater !== "function") {
    return null;
  }

  const headerHeight = measureHeaderHeightPx(doc);
  try {
    const result = await updater({
      x,
      headerHeight,
      marginTop: 0,
    });
    if (
      result &&
      typeof result.safeZoneX === "number" &&
      Number.isFinite(result.safeZoneX) &&
      result.safeZoneX > 0
    ) {
      doc?.documentElement?.style.setProperty(
        "--oa-traffic-light-w",
        `${result.safeZoneX}px`,
      );
      return result.safeZoneX;
    }
  } catch {
    // Non-fatal: web preview or transient IPC error keeps previous CSS variable value.
  }
  return null;
}

export interface InstallWindowChromeWiringOptions {
  readonly chromeApi: WindowChromeBridgeLike | null | undefined;
  readonly win?: Window | null | undefined;
  readonly doc?: Document | null | undefined;
}

/**
 * Installs renderer-side Electron window chrome listeners:
 * 1. Dynamic traffic-light sync on mount, `resize`, and `devicePixelRatio` zoom changes.
 * 2. Titlebar double-click (`e.clientY <= 60`, excluding interactive elements).
 * 3. Global drag-and-drop `html.electron-disable-drag` guard.
 */
export function installWindowChromeWiring({
  chromeApi,
  win = typeof window !== "undefined" ? window : null,
  doc = typeof document !== "undefined" ? document : null,
}: InstallWindowChromeWiringOptions): () => void {
  if (!win || !doc) {
    return () => {};
  }

  let disposed = false;
  let dprMediaQuery: MediaQueryList | null = null;
  let dragDepth = 0;

  const triggerTrafficLightSync = () => {
    if (disposed) return;
    void syncTrafficLightPosition(chromeApi, doc);
  };

  const watchDevicePixelRatio = () => {
    if (dprMediaQuery) {
      dprMediaQuery.removeEventListener("change", handleDprChange);
      dprMediaQuery = null;
    }
    if (disposed || typeof win.matchMedia !== "function") {
      return;
    }
    const dpr = Number.isFinite(win.devicePixelRatio) && win.devicePixelRatio > 0
      ? win.devicePixelRatio
      : 1;
    dprMediaQuery = win.matchMedia(`(resolution: ${dpr}dppx)`);
    dprMediaQuery.addEventListener("change", handleDprChange);
  };

  const handleDprChange = () => {
    if (disposed) return;
    triggerTrafficLightSync();
    watchDevicePixelRatio();
  };

  const handleDoubleClick = (event: MouseEvent) => {
    if (disposed || typeof chromeApi?.titlebarDoubleClick !== "function") {
      return;
    }
    if (!shouldTriggerTitlebarDoubleClick(event)) {
      return;
    }
    void chromeApi.titlebarDoubleClick();
  };

  const handleDragStart = () => {
    setWindowDragDisabled(doc.documentElement, true, "window-dnd");
  };

  const handleDragEnter = () => {
    dragDepth += 1;
    setWindowDragDisabled(doc.documentElement, true, "window-dnd");
  };

  const handleDragLeave = () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      setWindowDragDisabled(doc.documentElement, false, "window-dnd");
    }
  };

  const clearWindowDnd = () => {
    dragDepth = 0;
    setWindowDragDisabled(doc.documentElement, false, "window-dnd");
  };

  triggerTrafficLightSync();
  watchDevicePixelRatio();

  win.addEventListener("resize", triggerTrafficLightSync);
  win.addEventListener("dblclick", handleDoubleClick);
  win.addEventListener("dragstart", handleDragStart);
  win.addEventListener("dragenter", handleDragEnter);
  win.addEventListener("dragleave", handleDragLeave);
  win.addEventListener("dragend", clearWindowDnd);
  win.addEventListener("drop", clearWindowDnd);
  win.addEventListener("blur", clearWindowDnd);

  return () => {
    disposed = true;
    if (dprMediaQuery) {
      dprMediaQuery.removeEventListener("change", handleDprChange);
      dprMediaQuery = null;
    }
    win.removeEventListener("resize", triggerTrafficLightSync);
    win.removeEventListener("dblclick", handleDoubleClick);
    win.removeEventListener("dragstart", handleDragStart);
    win.removeEventListener("dragenter", handleDragEnter);
    win.removeEventListener("dragleave", handleDragLeave);
    win.removeEventListener("dragend", clearWindowDnd);
    win.removeEventListener("drop", clearWindowDnd);
    win.removeEventListener("blur", clearWindowDnd);
    clearWindowDnd();
  };
}
