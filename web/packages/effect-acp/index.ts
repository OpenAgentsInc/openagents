/**
 * `@openagentsinc/effect-acp` — Standalone Pure Effect v4 ACP v1 & v2 SDK.
 *
 * Zero Zod dependency. Exports:
 *   - Official ACP v1 & v2 method constants and versioned Effect Schemas
 *   - Typed ACP error hierarchy and JSON-RPC 2.0 helpers
 *   - Unified v1 <-> v2 compatibility and normalization helpers
 *   - Scope-managed bidirectional JSON-RPC 2.0 connection (`makeAcpRpcConnection`)
 *   - Stdio, Streamable HTTP, WebSocket, and In-Memory transports
 *   - Typed Scope-managed `AcpClient` (`makeAcpClient`)
 */
export * from "../../src/acp/_generated/meta.gen.ts"
export * as AcpSchemaV1 from "../../src/acp/_generated/schema-v1.gen.ts"
export * as AcpSchemaV2 from "../../src/acp/_generated/schema-v2.gen.ts"
export * from "../../src/acp/errors.ts"
export * from "../../src/acp/compat.ts"
export * from "../../src/acp/rpc.ts"
export * from "../../src/acp/transports/index.ts"
export * from "../../src/acp/client.ts"
