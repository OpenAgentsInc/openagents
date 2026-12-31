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
import { DesktopApp } from "./App.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import "./styles.css";

declare global {
  interface Window {
    openAgentsDesktop?: DesktopBridgeApi;
  }
}

// Register the Electron preload PlatformBridge BEFORE hydrating `@openagentsinc/client-runtime`
// Effect atoms or mounting React.
const desktopApi = window.openAgentsDesktop;
registerPlatformBridge(desktopApi?.bridge ?? createMemoryPlatformBridge("OpenAgents Web Preview"));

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
