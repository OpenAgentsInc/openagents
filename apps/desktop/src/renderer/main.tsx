import { RegistryContext } from "@effect/atom-react";
import { hydrateAcpAtoms } from "@openagentsinc/client-runtime";
import {
  createMemoryPlatformBridge,
  type DesktopBridgeApi,
  registerPlatformBridge,
} from "@openagentsinc/app-contracts";
import { themeToCssVariables } from "@openagentsinc/design-tokens";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type {
  DesktopNativeThemeSnapshot,
  DesktopWindowChromeApi,
} from "../main/windowChromeMath.ts";
import { DesktopApp } from "./App.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import "./styles.css";
import "@openagentsinc/design-tokens/craft.css";

declare global {
  interface Window {
    openAgentsDesktop?: DesktopBridgeApi & Partial<DesktopWindowChromeApi>;
  }
}

function applyNativeThemeAttributes(
  root: HTMLElement,
  snapshot: DesktopNativeThemeSnapshot,
): void {
  root.dataset.highContrast = snapshot.shouldUseHighContrastColors ? "true" : "false";
  root.dataset.differentiateWithoutColor = snapshot.shouldDifferentiateWithoutColor
    ? "true"
    : "false";
  root.dataset.colorScheme = snapshot.shouldUseDarkColors ? "dark" : "light";
}

// Register the Electron preload PlatformBridge BEFORE hydrating `@openagentsinc/client-runtime`
// Effect atoms or mounting React.
const desktopApi = window.openAgentsDesktop;
registerPlatformBridge(desktopApi?.bridge ?? createMemoryPlatformBridge("OpenAgents Web Preview"));

// Synchronously hydrate initial theme & traffic-light safe-zone state before first paint.
const initialBootState = desktopApi?.bootState;
if (initialBootState) {
  const rootElForBoot = document.documentElement;
  applyNativeThemeAttributes(rootElForBoot, initialBootState);
  rootElForBoot.dataset.themePreset = initialBootState.themePreset;
  rootElForBoot.style.backgroundColor = initialBootState.backgroundColor;
  rootElForBoot.style.setProperty(
    "--oa-traffic-light-w",
    `${initialBootState.trafficLightSafeZoneX}px`,
  );
}

desktopApi?.onNativeThemeChanged?.((snapshot) => {
  applyNativeThemeAttributes(document.documentElement, snapshot);
});

const atomRegistry = AtomRegistry.make();
hydrateAcpAtoms(atomRegistry);

// Project shared `@openagentsinc/design-tokens` into CSS custom properties.
const cssVars = themeToCssVariables();
for (const [key, value] of Object.entries(cssVars)) {
  document.documentElement.style.setProperty(key, value);
}

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root mount element");
}

createRoot(rootEl).render(
  <StrictMode>
    <RegistryContext.Provider value={atomRegistry}>
      <ErrorBoundary scope="Application" variant="full" showReload>
        <DesktopApp desktopApi={desktopApi} />
      </ErrorBoundary>
    </RegistryContext.Provider>
  </StrictMode>,
);
