import { OAExtensions } from "./specs/OAExtensions.nitro.ts";

// Register on globalThis so src/host/osExtensions.ts can resolve the native bridge
// cleanly once app-oaextensions is imported by the app entrypoint.
(globalThis as Record<string, unknown>).__OAExtensions = OAExtensions;

export { OAExtensions };
