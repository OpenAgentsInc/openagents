/**
 * Effect v4 ACP Core (`src/acp/`) — Barrel Export.
 *
 * Exports:
 *   - Official ACP v1 & v2 method constants & versioned Effect Schemas (`_generated/*`)
 *   - Typed ACP error hierarchy & JSON-RPC 2.0 error helpers (`errors.ts`)
 *   - Unified v1 <-> v2 compatibility & normalization helpers (`compat.ts`)
 *   - Scope-managed bidirectional JSON-RPC 2.0 connection (`rpc.ts`)
 *   - Stdio, Streamable HTTP, WebSocket, and in-memory transports (`transports/*`)
 *   - Typed Scope-managed `AcpClient` (`client.ts`)
 *   - Lossless `openagents.chat.event.v2` event normalizer (`normalizer.ts`)
 */
export * from "./_generated/meta.gen.ts"
export * as AcpSchemaV1 from "./_generated/schema-v1.gen.ts"
export * as AcpSchemaV2 from "./_generated/schema-v2.gen.ts"
export * from "./errors.ts"
export * from "./compat.ts"
export * from "./rpc.ts"
export * from "./transports/index.ts"
export * from "./client.ts"
export * from "./normalizer.ts"
export * from "./capabilities/index.ts"
