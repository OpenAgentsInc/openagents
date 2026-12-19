/**
 * Shared Skills types across Psionic Code, OpenAgents Desktop, and OpenAgents Web.
 *
 * Unifies Claude Code / Psionic Code `SKILL.md` frontmatter, OpenAI Codex
 * `agents/openai.yaml` (and `agents/openagents.yaml`) sidecar metadata,
 * multi-tier discovery sources, and layered enable/disable rules.
 */

export type SkillContextMode = "inline" | "fork"

export type SkillSource = "workspace" | "admin" | "global" | "plugin" | "bundled"

export type SkillScope = "workspace" | "global"

export interface SkillDiagnostic {
  readonly code: string
  readonly message: string
  readonly skillPath?: string | undefined
  readonly sidecarPath?: string | undefined
}

export interface SkillInterfaceMetadata {
  readonly displayName?: string | undefined
  readonly shortDescription?: string | undefined
  readonly iconSmall?: string | undefined
  readonly iconLarge?: string | undefined
  readonly brandColor?: string | undefined
  readonly defaultPrompt?: string | undefined
}

export interface SkillPolicyMetadata {
  readonly allowImplicitInvocation?: boolean | undefined
  readonly products?: ReadonlyArray<string> | undefined
}

export interface SkillToolDependency {
  readonly type: string
  readonly value: string
  readonly description?: string | undefined
  readonly transport?: string | undefined
  readonly command?: string | undefined
  readonly url?: string | undefined
  readonly oauth?: { readonly callbackPort?: number | undefined } | undefined
}

export interface SkillSidecarMetadata {
  readonly interface?: SkillInterfaceMetadata | undefined
  readonly policy?: SkillPolicyMetadata | undefined
  readonly dependencies?: {
    readonly tools?: ReadonlyArray<SkillToolDependency> | undefined
  } | undefined
}

export interface SkillEnableRule {
  readonly name?: string | undefined
  readonly path?: string | undefined
  readonly enabled: boolean
}

export interface SkillsSettings {
  readonly bundled?: { readonly enabled?: boolean | undefined } | undefined
  readonly maxContextTokens?: number | undefined
  readonly extraDirs?: ReadonlyArray<string> | undefined
  readonly rules?: ReadonlyArray<SkillEnableRule> | undefined
  readonly required?: ReadonlyArray<string> | undefined
}

export interface ParsedYamlFrontmatter {
  readonly frontmatter: Record<string, unknown>
  readonly body: string
  readonly hasFrontmatter: boolean
}

export interface SkillMetadata<THook = unknown> {
  readonly name: string
  readonly description: string
  readonly skillPath: string
  readonly realPath?: string | undefined
  readonly scope: SkillScope
  readonly source?: SkillSource | undefined
  readonly sourceDir: string
  readonly pluginId?: string | undefined
  readonly whenToUse?: string | undefined
  readonly paths?: ReadonlyArray<string> | undefined
  readonly context?: SkillContextMode | undefined
  readonly agent?: string | undefined
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly allowedTools?: ReadonlyArray<string> | undefined
  readonly hooks?: ReadonlyArray<THook> | undefined
  readonly rawHooks?: unknown
  readonly argumentHint?: string | undefined
  readonly disableModelInvocation?: boolean | undefined
  readonly userInvocable?: boolean | undefined
  readonly sidecar?: SkillSidecarMetadata | undefined
  readonly enabled?: boolean | undefined
}

export interface DiscoveredSkillEntry<THook = unknown> extends SkillMetadata<THook> {}

export interface SkillDiscoveryResult<THook = unknown> {
  readonly skills: ReadonlyArray<DiscoveredSkillEntry<THook>>
  readonly warnings: ReadonlyArray<SkillDiagnostic>
  readonly roots: ReadonlyArray<string>
}
