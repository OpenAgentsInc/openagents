// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 unified external_agents dynamic namespace synchronizer #14344).
import type { DynamicNamespaceRegistration } from "../dynamicTools.ts"
import type { AntigravityDelegateManager } from "./antigravityDelegateManager.ts"
import { buildAntigravityDelegateToolDefinition } from "./antigravityDelegatePlugin.ts"
import type { ClaudeDelegateManager } from "./claudeDelegateManager.ts"
import {
  buildClaudeDelegateNamespaceRegistration,
  type DynamicNamespaceHost
} from "./claudeDelegatePlugin.ts"
import { CLAUDE_DELEGATE_DYNAMIC_NAMESPACE } from "./claudeDelegateTypes.ts"

export interface ExternalAgentDelegatesRegistryInput {
  readonly claude?: ClaudeDelegateManager | null | undefined
  readonly antigravity?: AntigravityDelegateManager | null | undefined
}

/**
 * Builds a unified Tier-2 `external_agents` dynamic namespace registration
 * containing `delegate_claude`, `delegate_antigravity`, or both — never clobbering
 * one delegate when the other is toggled, and returning `null` when both are disabled
 * so disabled state adds strictly `0` Tier-1 prompt tokens (#14273, #14344).
 */
export function buildExternalAgentDelegatesRegistration(
  input: ExternalAgentDelegatesRegistryInput
): DynamicNamespaceRegistration | null {
  const tools: Array<DynamicNamespaceRegistration["tools"][number]> = []
  const enabledNames: Array<string> = []

  if (input.claude?.getConfig().enabled) {
    const claudeReg = buildClaudeDelegateNamespaceRegistration(input.claude)
    tools.push(...claudeReg.tools)
    enabledNames.push("external_agents.delegate_claude (Claude Code)")
  }

  if (input.antigravity?.getConfig().enabled) {
    tools.push(buildAntigravityDelegateToolDefinition(input.antigravity))
    enabledNames.push("external_agents.delegate_antigravity (Google Antigravity)")
  }

  if (tools.length === 0) {
    return null
  }

  return {
    namespace: CLAUDE_DELEGATE_DYNAMIC_NAMESPACE,
    description:
      "Opt-in local external coding agent delegates (Claude Code and/or Google Antigravity).",
    instructions: `Available external coding delegates: ${enabledNames.join(", ")}. Pass a self-contained prompt and optional worktree: true for isolated git worktree mutations.`,
    requireApprovalByDefault: false,
    tools
  }
}

export async function syncExternalAgentDelegatesNamespace(
  engine: DynamicNamespaceHost,
  input: ExternalAgentDelegatesRegistryInput
): Promise<boolean> {
  const registration = buildExternalAgentDelegatesRegistration(input)
  if (registration) {
    await engine.connectDynamicNamespace(registration)
    return true
  }
  await engine.disconnectDynamicNamespace(CLAUDE_DELEGATE_DYNAMIC_NAMESPACE)
  return false
}
