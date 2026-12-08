// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge shared Effect ManagedRuntime, #14581).
import { Layer, ManagedRuntime } from "effect"
import { FetchHttpClient } from "effect/http"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"

export const DesktopBridgeLayer = Layer.mergeAll(
  NodePersistenceLayer,
  FetchHttpClient.layer
)

export const desktopBridgeRuntime = ManagedRuntime.make(DesktopBridgeLayer)
