/**
 * `@openagentsinc/coalesce/ai` — Layer-2 3-Tier `PsionicService` AI Composition over `@openagentsinc/server-core/ai`.
 *
 * Re-exports 100% of `@openagentsinc/server-core/ai` (`Agent`, `Tool`, `EffuseAiProvider`, `EffuseAiError`,
 * `runAgentLoop`, `streamAgentLoop`, `ToolApproval`, `Vector`, `AiTestLayer`) and layers
 * `makePsionicEffuseAiLayer`, `embedWithPsionic`, and `classifyOrCompleteWithZealot`.
 *
 * Pure isomorphic Effect v4 module — zero `node:*` imports.
 */
import {
  Agent as EffuseAgent,
  type AgentOptions,
  type AnyEffuseTool,
  createEffuseAiFake,
  type DefinedAgent,
  type EffuseAiErrorCode,
  EffuseAiError,
  type EffuseAiFake,
  type EffuseAiFakeOptions,
  EffuseAiProvider,
  type EffuseAiProviderApi,
  type EffuseTool,
  type EffuseToolOptions
} from "@openagentsinc/server-core/ai"
import type { Schema } from "effect"
import type { PsionicExecutionTier } from "../PsionicService.js"

export * from "@openagentsinc/server-core/ai"
export * from "./psionicProvider.js"

export interface CoalesceAgentOptions<
  Tools extends ReadonlyArray<AnyEffuseTool> = ReadonlyArray<AnyEffuseTool>,
  OutputSchema extends Schema.Top | undefined = undefined
> extends AgentOptions<Tools, OutputSchema> {
  readonly tier?: PsionicExecutionTier | undefined
}

export interface DefinedCoalesceAgent<
  Tools extends ReadonlyArray<AnyEffuseTool> = ReadonlyArray<AnyEffuseTool>,
  OutputSchema extends Schema.Top | undefined = undefined
> extends DefinedAgent<Tools, OutputSchema> {
  readonly tier?: PsionicExecutionTier | undefined
}

/**
 * Wraps `EffuseAgent.define` while accepting optional `tier: PsionicExecutionTier`
 * (`"LocalOnDevice" | "PairedHost" | "OpenAgentsCloud"`).
 */
export const Agent = {
  define: <
    const Tools extends ReadonlyArray<AnyEffuseTool> = readonly [],
    OutputSchema extends Schema.Top | undefined = undefined
  >(
    options: CoalesceAgentOptions<Tools, OutputSchema>
  ): DefinedCoalesceAgent<Tools, OutputSchema> => {
    const base = EffuseAgent.define<Tools, OutputSchema>({
      ...options,
      provider: options.provider ?? options.tier
    })
    return {
      ...base,
      ...(options.tier !== undefined ? { tier: options.tier } : {})
    }
  }
} as const

// Backwards-compatible Coalesce/Psionic AI aliases over `@openagentsinc/server-core/ai`
export const PsionicAiError = EffuseAiError
export type PsionicAiError = EffuseAiError
export type PsionicAiErrorCode = EffuseAiErrorCode

export const PsionicAiProvider = EffuseAiProvider
export type PsionicAiProvider = EffuseAiProvider
export type PsionicAiProviderApi = EffuseAiProviderApi

export const createPsionicAiFake = createEffuseAiFake
export type PsionicAiFake = EffuseAiFake
export type PsionicAiFakeOptions = EffuseAiFakeOptions

export type CoalesceTool<
  Name extends string = string,
  InputSchema extends Schema.Top = Schema.Top,
  OutputSchema extends Schema.Top | undefined = Schema.Top | undefined,
  Out = unknown,
  Err = unknown,
  AuthErr = unknown,
  R = never,
  AuthR = never,
  Actor = unknown
> = EffuseTool<Name, InputSchema, OutputSchema, Out, Err, AuthErr, R, AuthR, Actor>

export type CoalesceToolOptions<
  Name extends string,
  InputSchema extends Schema.Top,
  OutputSchema extends Schema.Top | undefined = undefined,
  Out = OutputSchema extends Schema.Top ? Schema.Schema.Type<OutputSchema> : unknown,
  Err = never,
  AuthErr = unknown,
  R = never,
  AuthR = never,
  Actor = unknown
> = EffuseToolOptions<Name, InputSchema, OutputSchema, Out, Err, AuthErr, R, AuthR, Actor>

export type AnyCoalesceTool = AnyEffuseTool
