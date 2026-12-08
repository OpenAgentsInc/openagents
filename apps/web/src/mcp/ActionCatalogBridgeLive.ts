import { Context, Effect, Layer } from "effect"
import { Tool } from "effect/ai"
import {
  type ActionCatalogEntry,
  inferActionEffect,
  inferActionIdempotency,
  toMcpActionToolName
} from "@openagentsinc/shared/action-catalog.ts"
import {
  ActionCatalogBridge,
  type ActionCatalogBridgeApi,
  ActionInvokeError,
  ActionInvokeService,
  computeContractDigest
} from "../server/ActionInvokeService.ts"
import { OPENAGENTS_TOOL_PATHS } from "./ProgressiveGatewayPaths.ts"
import {
  ALL_BUILTIN_GATEWAY_TOOLS,
  normalizeJsonSchema,
  ProgressiveGateway,
  type ProgressiveGatewayApi
} from "./ProgressiveGateway.ts"

export const makeProgressiveGatewayActionBridge = (
  gateway: ProgressiveGatewayApi,
  tools: ReadonlyArray<Tool.Any> = ALL_BUILTIN_GATEWAY_TOOLS
): ActionCatalogBridgeApi => {
  const entries: ReadonlyArray<ActionCatalogEntry> = tools.map((tool) => {
    const flatName = tool.name
    const name = OPENAGENTS_TOOL_PATHS[flatName] ?? `openagents.${flatName}`
    const lastDot = name.lastIndexOf(".")
    const namespace = lastDot > 0 ? name.slice(0, lastDot) : "openagents"
    const inputSchema = normalizeJsonSchema(Tool.getJsonSchema(tool))
    const outputSchema =
      tool.successSchema !== undefined
        ? normalizeJsonSchema(Tool.getJsonSchemaFromSchema(tool.successSchema))
        : undefined
    const readOnlyHint = Context.get(tool.annotations, Tool.Readonly)
    const destructiveHint = Context.get(tool.annotations, Tool.Destructive)
    const idempotentHint = Context.get(tool.annotations, Tool.Idempotent)
    const effect = inferActionEffect(name, { readOnlyHint, destructiveHint })
    const idempotency = inferActionIdempotency({ readOnlyHint, idempotentHint })
    const digest = computeContractDigest({
      name,
      version: 1,
      effect,
      idempotency,
      inputSchema,
      outputSchema
    })
    return {
      name,
      mcpName: toMcpActionToolName(name),
      namespace,
      version: 1,
      publisher: "openagents",
      description: tool.description ?? flatName,
      effect,
      idempotency,
      inputSchema,
      ...(outputSchema !== undefined ? { outputSchema } : {}),
      digest
    }
  })

  return {
    listBridgedCatalogEntries: () => entries,
    invokeBridgedAction: ({ caller, actionName, input, scope, scopeId }) =>
      gateway
        .call(
          {
            accountId: caller.accountId,
            kind: caller.kind === "dev" ? "dev" : "person",
            label: caller.label,
            ...(caller.email ? { email: caller.email } : {}),
            sessionId: caller.sessionId,
            scopes: caller.scopes,
            origin: caller.origin
          },
          {
            calls: [{ path: actionName, input: { ...input } }],
            ...(scope === "project" ? { project_id: scopeId } : {})
          }
        )
        .pipe(
          Effect.mapError(
            (err) =>
              new ActionInvokeError({
                status: 500,
                code: "gateway_error",
                message: err.message,
                outcome: "unknown"
              })
          ),
          Effect.flatMap((res) => {
            const first = res.results[0]
            if (!first) {
              return Effect.fail(
                new ActionInvokeError({
                  status: 500,
                  code: "gateway_error",
                  message: `Gateway returned empty result for '${actionName}'.`,
                  outcome: "unknown"
                })
              )
            }
            if (!first.ok) {
              const errCode = first.error?.code ?? "execution_failed"
              const status =
                errCode === "unknown_tool"
                  ? 404
                  : errCode === "insufficient_scope"
                    ? 403
                    : errCode === "invalid_input"
                      ? 400
                      : 422
              return Effect.fail(
                new ActionInvokeError({
                  status,
                  code: errCode,
                  message: first.error?.message ?? `Action '${actionName}' failed.`,
                  outcome:
                    errCode === "unknown_tool" ||
                    errCode === "insufficient_scope" ||
                    errCode === "invalid_input"
                      ? "not_started"
                      : "unknown"
                })
              )
            }
            return Effect.succeed(first.value)
          })
        )
  }
}

export const ActionCatalogBridgeLive = Layer.effect(
  ActionCatalogBridge,
  Effect.gen(function*() {
    const gateway = yield* ProgressiveGateway
    const bridge = makeProgressiveGatewayActionBridge(gateway)
    const svcOpt = yield* Effect.serviceOption(ActionInvokeService)
    if (svcOpt._tag === "Some") {
      svcOpt.value.setBridge(bridge)
    }
    return bridge
  })
).pipe(Layer.provide(ProgressiveGateway.layer))
