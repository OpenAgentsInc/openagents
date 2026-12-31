import fs from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PRELOAD_BUNDLE_PATH } from "../../scripts/verify-preload-bundle.mjs";
import {
  DEFAULT_DESKTOP_BOOT_STATE,
  DESKTOP_CHROME_IPC_CHANNELS,
  serializeDesktopBootState,
  type DesktopBootState,
  type DesktopNativeThemeSnapshot,
  type DesktopWindowChromeApi,
} from "../main/windowChromeMath.ts";

function runPreloadBundleWithArgv(argv: readonly string[] | undefined) {
  const source = fs.readFileSync(DEFAULT_PRELOAD_BUNDLE_PATH, "utf8");
  const exposed = new Map<string, unknown>();
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const invoke = vi.fn(async () => ({ y: 18, safeZoneX: 62.4 }));

  const electronMock = {
    contextBridge: {
      exposeInMainWorld(key: string, value: unknown) {
        exposed.set(key, value);
      },
    },
    ipcRenderer: {
      on(channel: string, listener: (...args: unknown[]) => void) {
        let set = listeners.get(channel);
        if (!set) {
          set = new Set();
          listeners.set(channel, set);
        }
        set.add(listener);
        return electronMock.ipcRenderer;
      },
      removeListener(channel: string, listener: (...args: unknown[]) => void) {
        listeners.get(channel)?.delete(listener);
        return electronMock.ipcRenderer;
      },
      send: vi.fn(),
      sendSync: vi.fn(),
      invoke,
    },
  };

  const moduleObj = { exports: {} };
  const minimalProcess: Record<string, unknown> = {
    platform: process.platform,
    arch: process.arch,
    sandboxed: true,
    type: "renderer",
    versions: Object.freeze({ node: process.versions.node, chrome: "sandbox", electron: "sandbox" }),
    env: Object.freeze({}),
    ...(argv !== undefined ? { argv: Object.freeze([...argv]) } : {}),
  };

  const globals: Record<string, unknown> = {
    require: (id: string) => {
      if (id === "electron") return electronMock;
      throw new Error(`Unexpected require(${id})`);
    },
    module: moduleObj,
    exports: moduleObj.exports,
    process: Object.freeze(minimalProcess),
    console,
    Buffer,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
  };
  globals.global = globals;
  globals.globalThis = globals;
  globals.window = globals;
  globals.self = globals;

  const ctx = vm.createContext(globals, {
    codeGeneration: { strings: false, wasm: false },
  });
  new vm.Script(source, { filename: "dist/preload/index.cjs" }).runInContext(ctx, {
    timeout: 5000,
  });

  return {
    api: exposed.get("openAgentsDesktop") as DesktopWindowChromeApi,
    invoke,
    emit(channel: string, payload: unknown) {
      for (const fn of listeners.get(channel) ?? []) {
        fn({}, payload);
      }
    },
    listenerCount(channel: string) {
      return listeners.get(channel)?.size ?? 0;
    },
  };
}

describe("preload synchronous bootState bootstrap", () => {
  it("hydrates read-only bootState synchronously from process.argv --oa-desktop-state=", () => {
    const customState: DesktopBootState = {
      shouldUseHighContrastColors: true,
      shouldDifferentiateWithoutColor: true,
      shouldUseDarkColors: true,
      backgroundColor: "#050505",
      themePreset: "obsidian",
      trafficLightSafeZoneX: 97.5,
    };
    const arg = serializeDesktopBootState(customState);
    const { api } = runPreloadBundleWithArgv(["/Applications/OpenAgents", arg]);

    expect(api.bootState).toEqual(customState);
    expect(Object.isFrozen(api.bootState)).toBe(true);
  });

  it("falls back safely to frozen DEFAULT_DESKTOP_BOOT_STATE when argv is absent or corrupt", () => {
    const noArgv = runPreloadBundleWithArgv(undefined);
    expect(noArgv.api.bootState).toEqual(DEFAULT_DESKTOP_BOOT_STATE);
    expect(Object.isFrozen(noArgv.api.bootState)).toBe(true);

    const corrupt = runPreloadBundleWithArgv(["electron", "--oa-desktop-state=!!!invalid!!!"]);
    expect(corrupt.api.bootState).toEqual(DEFAULT_DESKTOP_BOOT_STATE);
    expect(Object.isFrozen(corrupt.api.bootState)).toBe(true);
  });

  it("wires updateTrafficLightPosition, titlebarDoubleClick, and onNativeThemeChanged IPC", async () => {
    const { api, invoke, emit, listenerCount } = runPreloadBundleWithArgv([]);

    await api.updateTrafficLightPosition({
      x: 14,
      headerHeight: 40,
      marginTop: 0,
      zoomFactor: 1.25,
    });
    expect(invoke).toHaveBeenCalledWith(DESKTOP_CHROME_IPC_CHANNELS.updateTrafficLightPosition, {
      x: 14,
      headerHeight: 40,
      marginTop: 0,
      zoomFactor: 1.25,
    });

    await api.titlebarDoubleClick();
    expect(invoke).toHaveBeenCalledWith(DESKTOP_CHROME_IPC_CHANNELS.titlebarDoubleClick);

    const received: DesktopNativeThemeSnapshot[] = [];
    const unsubscribe = api.onNativeThemeChanged((snap) => received.push(snap));
    expect(listenerCount(DESKTOP_CHROME_IPC_CHANNELS.nativeThemeChanged)).toBe(1);

    const nextSnapshot: DesktopNativeThemeSnapshot = {
      shouldUseHighContrastColors: true,
      shouldDifferentiateWithoutColor: false,
      shouldUseDarkColors: true,
    };
    emit(DESKTOP_CHROME_IPC_CHANNELS.nativeThemeChanged, nextSnapshot);
    expect(received).toEqual([nextSnapshot]);

    unsubscribe();
    expect(listenerCount(DESKTOP_CHROME_IPC_CHANNELS.nativeThemeChanged)).toBe(0);
  });
});
