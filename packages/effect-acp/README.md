# `@openagentsinc/effect-acp`

Pure **Effect v4** implementation of the **Agent Client Protocol (ACP)** v1 & v2 — zero Zod dependency, deterministic Effect `Schema` codecs, typed error hierarchy, Scope-managed bidirectional JSON-RPC 2.0, and Stdio / Streamable HTTP / WebSocket / In-Memory transports.

Licensed under MITNC-1.0 (`LicenseRef-MITNC-1.0`) as part of [`OpenAgentsInc/openagents`](https://github.com/OpenAgentsInc/openagents).

## Quickstart

```ts
import * as Effect from "effect/Effect"
import { makeAcpClient, makeAcpStdioTransport } from "@openagentsinc/effect-acp"

const program = Effect.scoped(
  Effect.gen(function* () {
    const transport = yield* makeAcpStdioTransport({
      command: "gemini",
      args: ["--experimental-acp"]
    })
    const client = yield* makeAcpClient(transport)
    const init = yield* client.initialize({
      protocolVersion: 1,
      clientInfo: { name: "my-ade", version: "0.1.0" }
    })
    return init
  })
)
```

## Subpaths

- `@openagentsinc/effect-acp`: Full protocol core (`AcpSchemaV1`, `AcpSchemaV2`, method constants, `compat`, typed errors, `makeAcpRpcConnection`, `makeAcpClient`, and all transports).
- `@openagentsinc/effect-acp/transports`: Standalone Stdio, Streamable HTTP, WebSocket, and In-Memory transports.

## Build & Verify (Standalone TCK)

```sh
pnpm --dir web/packages/effect-acp check       # strict tsc --noEmit
pnpm --dir web/packages/effect-acp build       # ESM bundle (dist/*.js) + .d.ts declarations
pnpm --dir web/packages/effect-acp test        # builds dist/ and runs standalone ACP TCK suite
pnpm --dir web/packages/effect-acp pack:check  # verifies npm tarball layout (dry-run)
```
