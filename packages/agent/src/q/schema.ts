// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q2 profile manifests, step algebra & composition schemas)
/**
 * Agent Q Declarative Profile Manifests, Four-Kind Step Algebra & Composition Resolver
 * (`packages/agent/src/q/schema.ts`).
 *
 * Implements `docs/agent-q/MASTER_SPEC.md` §4.1–§4.5 and `symbolic-reasoning-lessons.md` Contract 2:
 * - Static `Effect.Schema` validation for profiles (`q-desktop`, `q-web`, `q-cli`,
 *   `q-headless-eval`, `q-sdk-minimal`, `q-acp-server`), declarative `--patch` overlays,
 *   and `--disable-plugin <id>` ablations (eliminating `dsh` PM-0002 YAML `!!js` traps).
 * - Enforces the Four-Kind Step Algebra (`Operation | Judgment | Session | Controller`):
 *   `Judgment` plugins are statically and runtime-prohibited from executing external effects
 *   or authorizing `#authority` policy transitions.
 * - Enforces the Tier-1 `<= 5,000` combined token ceiling, topological `dependsOn` ordering,
 *   and semantic zero-`UNKNOWN_TOOL` invariant across resolved compositions (`--dump-composition`).
 */
import { Schema } from "effect"

export const MAX_TIER1_COMBINED_TOKENS = 5_000

export const QProfileIdSchema = Schema.Literals([
  "q-desktop",
  "q-web",
  "q-cli",
  "q-headless-eval",
  "q-sdk-minimal",
  "q-acp-server"
])
export type QProfileId = typeof QProfileIdSchema.Type

export const QPluginTierSchema = Schema.Literals([
  "Core",
  "Tier1",
  "Tier2",
  "OptIn",
  "Surface"
])
export type QPluginTier = typeof QPluginTierSchema.Type

export const QStepRoleSchema = Schema.Literals([
  "Operation",
  "Judgment",
  "Session",
  "Controller"
])
export type QStepRole = typeof QStepRoleSchema.Type

export const QPluginDescriptorSchema = Schema.Struct({
  id: Schema.String,
  tier: QPluginTierSchema,
  stepRole: QStepRoleSchema,
  description: Schema.String,
  tokenBudget: Schema.Number,
  isReadOnly: Schema.Boolean,
  isConcurrencySafe: Schema.Boolean,
  canExecuteEffects: Schema.Boolean,
  canAuthorizePolicy: Schema.Boolean,
  dependsOn: Schema.Array(Schema.String),
  offeredTools: Schema.Array(Schema.String),
  referencedTools: Schema.Array(Schema.String),
  defaultEnabled: Schema.Boolean
})
export type QPluginDescriptor = typeof QPluginDescriptorSchema.Type

export const QPatchOverlaySchema = Schema.Struct({
  name: Schema.String,
  enablePlugins: Schema.optional(Schema.Array(Schema.String)),
  disablePlugins: Schema.optional(Schema.Array(Schema.String)),
  executionWorldId: Schema.optional(Schema.String),
  maxTier1TokensOverride: Schema.optional(Schema.Number)
})
export type QPatchOverlay = typeof QPatchOverlaySchema.Type

export const QProfileManifestSchema = Schema.Struct({
  profileId: QProfileIdSchema,
  description: Schema.String,
  executionWorldId: Schema.String,
  enabledPluginIds: Schema.Array(Schema.String)
})
export type QProfileManifest = typeof QProfileManifestSchema.Type

export interface QPluginDescriptorInput {
  readonly id: string
  readonly tier: QPluginTier
  readonly stepRole: QStepRole
  readonly description: string
  readonly tokenBudget?: number | undefined
  /** Fail-closed default: `false` unless explicitly proven read-only. */
  readonly isReadOnly?: boolean | undefined
  /** Fail-closed default: `false` unless explicitly proven concurrency-safe. */
  readonly isConcurrencySafe?: boolean | undefined
  readonly canExecuteEffects?: boolean | undefined
  readonly canAuthorizePolicy?: boolean | undefined
  readonly dependsOn?: ReadonlyArray<string> | undefined
  readonly offeredTools?: ReadonlyArray<string> | undefined
  readonly referencedTools?: ReadonlyArray<string> | undefined
  readonly defaultEnabled?: boolean | undefined
}

export const defineQPluginDescriptor = (input: QPluginDescriptorInput): QPluginDescriptor => {
  const isReadOnly = input.isReadOnly ?? false
  const isConcurrencySafe = input.isConcurrencySafe ?? false
  const canExecuteEffects =
    input.stepRole === "Judgment"
      ? false
      : (input.canExecuteEffects ?? (input.stepRole === "Operation" || input.stepRole === "Session"))
  const canAuthorizePolicy =
    input.stepRole === "Controller" ? (input.canAuthorizePolicy ?? true) : false

  if (input.stepRole === "Judgment" && (input.canExecuteEffects === true || input.canAuthorizePolicy === true)) {
    throw new Error(
      `[QStepRole Violation] Judgment plugin "${input.id}" cannot execute effects or authorize policy.`
    )
  }
  if (input.stepRole !== "Controller" && input.canAuthorizePolicy === true) {
    throw new Error(
      `[QStepRole Violation] Non-Controller plugin "${input.id}" (${input.stepRole}) cannot authorize policy.`
    )
  }

  return Schema.decodeUnknownSync(QPluginDescriptorSchema)({
    id: input.id,
    tier: input.tier,
    stepRole: input.stepRole,
    description: input.description,
    tokenBudget: Math.max(0, Math.floor(input.tokenBudget ?? 0)),
    isReadOnly,
    isConcurrencySafe,
    canExecuteEffects,
    canAuthorizePolicy,
    dependsOn: [...(input.dependsOn ?? [])],
    offeredTools: [...(input.offeredTools ?? [])],
    referencedTools: [...(input.referencedTools ?? [])],
    defaultEnabled: input.defaultEnabled ?? (input.tier !== "OptIn")
  })
}

/**
 * Canonical catalog of `q.*` peer plugins from `MASTER_SPEC.md` §4.5.
 */
export const CANONICAL_Q_PLUGINS: ReadonlyArray<QPluginDescriptor> = [
  defineQPluginDescriptor({
    id: "q.loop.driver",
    tier: "Core",
    stepRole: "Controller",
    description: "tool_use-keyed step/turn state machine, concurrent-read / serial-write batching, <5ms steer",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true,
    dependsOn: ["q.prompt.assembler", "q.inference.psionic-qwen4"]
  }),
  defineQPluginDescriptor({
    id: "q.prompt.assembler",
    tier: "Core",
    stepRole: "Operation",
    description: "Partition-sorted [Tier-1 tools] -> [frozen system[]] -> [messages[]] -> [tail <context_delta>]",
    tokenBudget: 420,
    isReadOnly: true,
    isConcurrencySafe: true,
    referencedTools: ["read", "edit", "write", "glob", "grep", "shell"]
  }),
  defineQPluginDescriptor({
    id: "q.inference.psionic-qwen4",
    tier: "Core",
    stepRole: "Session",
    description: "Local psionic-qwen4-serve lifecycle, Snapshot A/B, SlotBook affinity, $0.00 default",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true
  }),
  defineQPluginDescriptor({
    id: "q.drafter.workspace-ngram",
    tier: "Core",
    stepRole: "Operation",
    description: "Streams active read/edit buffers into Psionic O(1) 3/4-gram drafter",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true,
    dependsOn: ["q.inference.psionic-qwen4"]
  }),
  defineQPluginDescriptor({
    id: "q.fastpath.router",
    tier: "Core",
    stepRole: "Operation",
    description:
      "Tiered <5ms reflex & <150ms read-only lookup fast-path router with #authority admission and background Snapshot A prewarm",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true
  }),
  defineQPluginDescriptor({
    id: "q.probe.step-zero",
    tier: "Core",
    stepRole: "Operation",
    description: "Parallel <250ms deterministic repo/git/symbol/toolchain Step-0 briefing",
    tokenBudget: 320,
    isReadOnly: true,
    isConcurrencySafe: true
  }),
  defineQPluginDescriptor({
    id: "q.sidecar.olmicro",
    tier: "OptIn",
    stepRole: "Judgment",
    description: "Local 275M-1.4B Olmicro sidecars (chunk relevance, goal-drift score, compaction draft)",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true,
    defaultEnabled: false
  }),
  defineQPluginDescriptor({
    id: "q.exec.class-e-router",
    tier: "Core",
    stepRole: "Operation",
    description: "<exec_call>/<exec_return> router to Class-E weight modules with Ch 234 SHA-256 receipts",
    tokenBudget: 180,
    isReadOnly: true,
    isConcurrencySafe: true
  }),
  defineQPluginDescriptor({
    id: "q.tools.fs",
    tier: "Tier1",
    stepRole: "Operation",
    description: "read, edit, write, glob, grep with FIFO FileOperationLockManager",
    tokenBudget: 1_350,
    isReadOnly: false,
    isConcurrencySafe: false,
    offeredTools: ["read", "edit", "write", "glob", "grep"]
  }),
  defineQPluginDescriptor({
    id: "q.tools.shell",
    tier: "Tier1",
    stepRole: "Operation",
    description: "AST-guarded shell tool with mandatory timeouts and ShellOutputWatchdog",
    tokenBudget: 640,
    isReadOnly: false,
    isConcurrencySafe: false,
    offeredTools: ["shell"]
  }),
  defineQPluginDescriptor({
    id: "q.tools.wakeup-ack",
    tier: "Tier1",
    stepRole: "Operation",
    description: "Zero-arg ack_notification for quiet termination of no-op async wakeups",
    tokenBudget: 95,
    isReadOnly: true,
    isConcurrencySafe: true,
    offeredTools: ["ack_notification"]
  }),
  defineQPluginDescriptor({
    id: "q.tools.dynamic-gateway",
    tier: "Tier1",
    stepRole: "Operation",
    description: "get_dynamic_tools + call_dynamic_tool zero-idle-token Tier-2 gateway",
    tokenBudget: 260,
    isReadOnly: true,
    isConcurrencySafe: true,
    offeredTools: ["get_dynamic_tools", "call_dynamic_tool"]
  }),
  defineQPluginDescriptor({
    id: "q.tools.lsp",
    tier: "Tier2",
    stepRole: "Operation",
    description: "Lazy diagnostics, definition, references, symbols (TS + Coax)",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true,
    dependsOn: ["q.tools.dynamic-gateway"],
    offeredTools: ["lsp.diagnostics", "lsp.definition", "lsp.references", "lsp.symbols"]
  }),
  defineQPluginDescriptor({
    id: "q.tools.workspace-map",
    tier: "Tier2",
    stepRole: "Operation",
    description: "On-demand <600ms Merkle + 256-bit SimHash architectural landmark map",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true,
    dependsOn: ["q.tools.dynamic-gateway"],
    offeredTools: ["workspace.map"]
  }),
  defineQPluginDescriptor({
    id: "q.tools.worktree",
    tier: "Tier2",
    stepRole: "Operation",
    description: "APFS CoW / git worktree lifecycle with neutralized git filters/hooks",
    tokenBudget: 0,
    isReadOnly: false,
    isConcurrencySafe: false,
    dependsOn: ["q.tools.dynamic-gateway"],
    offeredTools: ["worktree.create", "worktree.remove"]
  }),
  defineQPluginDescriptor({
    id: "q.spill.local",
    tier: "Core",
    stepRole: "Operation",
    description: "Short sequential out-0001-<tool>.txt spills + 50 MiB LRU quota",
    tokenBudget: 0,
    isReadOnly: false,
    isConcurrencySafe: true
  }),
  defineQPluginDescriptor({
    id: "q.compaction.three-stage",
    tier: "Core",
    stepRole: "Operation",
    description: "toolResultPruner -> ObsMask -> QSymbolicStateLedger speculative compaction with crash-safe lock",
    tokenBudget: 0,
    isReadOnly: false,
    isConcurrencySafe: false
  }),
  defineQPluginDescriptor({
    id: "q.guard.thinking-cap",
    tier: "Core",
    stepRole: "Controller",
    description: "Sampler-level hard max_thinking_tokens + retry budget step-down",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true
  }),
  defineQPluginDescriptor({
    id: "q.guard.hypothesis-check",
    tier: "Core",
    stepRole: "Controller",
    description: "Predict-Before-Verify calibration, counterexample dead-end block, distinguishing probes",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true
  }),
  defineQPluginDescriptor({
    id: "q.guard.landmarks",
    tier: "Core",
    stepRole: "Controller",
    description: "Monotonic subgoal landmarks & 4-tier reversibility lattice",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true
  }),
  defineQPluginDescriptor({
    id: "q.guard.taint-and-ssrf",
    tier: "Core",
    stepRole: "Controller",
    description: "Dynamic clean->tainted grant narrowing + IPv6/DNS-rebinding SSRF wall",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true
  }),
  defineQPluginDescriptor({
    id: "q.security.pq-verify",
    tier: "Core",
    stepRole: "Controller",
    description: "Hybrid executor-release.v2 (BIP-340 + SLH-DSA / ML-DSA) + sealed-file.v2 (X25519 + ML-KEM-768)",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true
  }),
  defineQPluginDescriptor({
    id: "q.subagent.specialists",
    tier: "Tier2",
    stepRole: "Session",
    description: "explore, past_chat, verify, worker specialist subagents",
    tokenBudget: 0,
    isReadOnly: false,
    isConcurrencySafe: true,
    dependsOn: ["q.tools.dynamic-gateway"],
    offeredTools: ["subagent.spawn", "subagent.fork"]
  }),
  defineQPluginDescriptor({
    id: "q.delegate.sovereign",
    tier: "OptIn",
    stepRole: "Session",
    description: "Sovereign external delegation (Antigravity, Codex, Claude) behind LoopbackProviderProxy",
    tokenBudget: 175,
    isReadOnly: false,
    isConcurrencySafe: false,
    defaultEnabled: false,
    offeredTools: ["delegate_agent"]
  }),
  defineQPluginDescriptor({
    id: "q.ui.slots",
    tier: "Surface",
    stepRole: "Operation",
    description: "Typed @effect/ui SlotMap contributions across Desktop, Web, and Mobile",
    tokenBudget: 0,
    isReadOnly: true,
    isConcurrencySafe: true
  })
]

const CORE_AND_CODING_IDS = CANONICAL_Q_PLUGINS.filter(
  (p) => p.defaultEnabled && p.tier !== "Surface"
).map((p) => p.id)

export const CANONICAL_Q_PROFILES: ReadonlyMap<QProfileId, QProfileManifest> = new Map([
  [
    "q-desktop",
    {
      profileId: "q-desktop",
      description: "Full local-first OpenAgents Desktop profile with UI slots and Psionic Qwen4",
      executionWorldId: "world.local-host",
      enabledPluginIds: [...CORE_AND_CODING_IDS, "q.sidecar.olmicro", "q.ui.slots"]
    }
  ],
  [
    "q-web",
    {
      profileId: "q-web",
      description: "OpenAgents Web / Cloud Boat profile with UI slots",
      executionWorldId: "world.cloud-boat",
      enabledPluginIds: [...CORE_AND_CODING_IDS, "q.ui.slots"]
    }
  ],
  [
    "q-cli",
    {
      profileId: "q-cli",
      description: "Headless terminal CLI profile without UI surface slots",
      executionWorldId: "world.local-host",
      enabledPluginIds: [...CORE_AND_CODING_IDS]
    }
  ],
  [
    "q-headless-eval",
    {
      profileId: "q-headless-eval",
      description: "Deterministic Paper-Lab / Terminal-Bench evaluation profile",
      executionWorldId: "world.local-host",
      enabledPluginIds: CORE_AND_CODING_IDS.filter((id) => id !== "q.fastpath.router")
    }
  ],
  [
    "q-sdk-minimal",
    {
      profileId: "q-sdk-minimal",
      description: "Minimal embeddable SDK profile (Core + Tier-1 fs/shell only)",
      executionWorldId: "world.local-host",
      enabledPluginIds: [
        "q.prompt.assembler",
        "q.inference.psionic-qwen4",
        "q.loop.driver",
        "q.tools.fs",
        "q.tools.shell",
        "q.spill.local",
        "q.compaction.three-stage",
        "q.guard.thinking-cap",
        "q.guard.taint-and-ssrf",
        "q.security.pq-verify"
      ]
    }
  ],
  [
    "q-acp-server",
    {
      profileId: "q-acp-server",
      description: "ACP v1/v2 server profile exposing Agent Q to peer IDEs and orchestrators",
      executionWorldId: "world.local-host",
      enabledPluginIds: [...CORE_AND_CODING_IDS]
    }
  ]
])

export interface QResolvedComposition {
  readonly profileId: QProfileId
  readonly executionWorldId: string
  readonly orderedPlugins: ReadonlyArray<QPluginDescriptor>
  readonly disabledPluginIds: ReadonlyArray<string>
  readonly tier1TokenBudgetUsed: number
  readonly tier1TokenBudgetLimit: number
  readonly offeredTools: ReadonlyArray<string>
  readonly unknownReferencedTools: ReadonlyArray<string>
}

export interface ResolveQCompositionOptions {
  readonly patches?: ReadonlyArray<QPatchOverlay> | undefined
  readonly disablePluginIds?: ReadonlyArray<string> | undefined
  readonly catalog?: ReadonlyArray<QPluginDescriptor> | undefined
}

export const resolveQProfileComposition = (
  profileId: QProfileId,
  options?: ResolveQCompositionOptions | undefined
): QResolvedComposition => {
  const validProfileId = Schema.decodeUnknownSync(QProfileIdSchema)(profileId)
  const baseManifest = CANONICAL_Q_PROFILES.get(validProfileId)
  if (!baseManifest) {
    throw new Error(`Unknown Agent Q profile "${validProfileId}"`)
  }

  const catalog = options?.catalog ?? CANONICAL_Q_PLUGINS
  const byId = new Map<string, QPluginDescriptor>()
  for (const p of catalog) {
    byId.set(p.id, p)
  }

  const activeSet = new Set<string>(baseManifest.enabledPluginIds)
  const explicitlyDisabled = new Set<string>()
  let worldId = baseManifest.executionWorldId
  let maxTier1 = MAX_TIER1_COMBINED_TOKENS

  for (const rawPatch of options?.patches ?? []) {
    const patch = Schema.decodeUnknownSync(QPatchOverlaySchema)(rawPatch)
    for (const addId of patch.enablePlugins ?? []) {
      if (!byId.has(addId)) {
        throw new Error(`Patch "${patch.name}" enables unknown plugin "${addId}"`)
      }
      activeSet.add(addId)
      explicitlyDisabled.delete(addId)
    }
    for (const remId of patch.disablePlugins ?? []) {
      activeSet.delete(remId)
      explicitlyDisabled.add(remId)
    }
    if (patch.executionWorldId) worldId = patch.executionWorldId
    if (typeof patch.maxTier1TokensOverride === "number" && patch.maxTier1TokensOverride > 0) {
      maxTier1 = Math.floor(patch.maxTier1TokensOverride)
    }
  }

  for (const cliDisabled of options?.disablePluginIds ?? []) {
    const clean = cliDisabled.trim()
    if (!clean) continue
    activeSet.delete(clean)
    explicitlyDisabled.add(clean)
  }

  // Topological sort over `dependsOn` (automatically pruning dependents of explicitly ablated plugins,
  // while failing fast if a non-ablated dependency is missing from the profile).
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: Array<QPluginDescriptor> = []

  const visit = (id: string): boolean => {
    if (visited.has(id)) return activeSet.has(id)
    if (visiting.has(id)) {
      throw new Error(`Cyclic plugin dependency involving "${id}"`)
    }
    if (!activeSet.has(id)) return false
    const desc = byId.get(id)
    if (!desc) {
      throw new Error(`Profile "${validProfileId}" references unknown plugin "${id}"`)
    }
    visiting.add(id)
    for (const dep of desc.dependsOn) {
      if (explicitlyDisabled.has(dep)) {
        activeSet.delete(id)
        explicitlyDisabled.add(id)
        visiting.delete(id)
        return false
      }
      if (!activeSet.has(dep)) {
        throw new Error(
          `Plugin "${id}" requires missing dependency "${dep}" in profile "${validProfileId}"`
        )
      }
      if (!visit(dep)) {
        activeSet.delete(id)
        visiting.delete(id)
        return false
      }
    }
    visiting.delete(id)
    visited.add(id)
    ordered.push(desc)
    return true
  }

  for (const id of [...activeSet]) {
    visit(id)
  }

  const tier1TokenBudgetUsed = ordered
    .filter((p) => p.tier === "Core" || p.tier === "Tier1")
    .reduce((sum, p) => sum + p.tokenBudget, 0)

  if (tier1TokenBudgetUsed > maxTier1) {
    throw new Error(
      `Tier-1 + Core token budget (${tier1TokenBudgetUsed}) exceeds ceiling (${maxTier1}) in "${validProfileId}"`
    )
  }

  const offeredSet = new Set<string>()
  for (const p of ordered) {
    for (const t of p.offeredTools) offeredSet.add(t)
  }

  const unknownReferenced: Array<string> = []
  for (const p of ordered) {
    for (const refTool of p.referencedTools) {
      // Only flag UNKNOWN_TOOL if no enabled plugin offers it AND its provider wasn't intentionally ablated.
      if (!offeredSet.has(refTool)) {
        const providerInCatalog = catalog.find((cand) => cand.offeredTools.includes(refTool))
        if (!providerInCatalog || !explicitlyDisabled.has(providerInCatalog.id)) {
          unknownReferenced.push(`${p.id}->${refTool}`)
        }
      }
    }
  }

  return {
    profileId: validProfileId,
    executionWorldId: worldId,
    orderedPlugins: ordered,
    disabledPluginIds: [...explicitlyDisabled].sort(),
    tier1TokenBudgetUsed,
    tier1TokenBudgetLimit: maxTier1,
    offeredTools: [...offeredSet].sort(),
    unknownReferencedTools: unknownReferenced
  }
}

export const formatQCompositionDump = (comp: QResolvedComposition): string => {
  const lines = [
    `Agent Q Composition Dump`,
    `  profile: ${comp.profileId}`,
    `  world:   ${comp.executionWorldId}`,
    `  tokens:  ${comp.tier1TokenBudgetUsed} / ${comp.tier1TokenBudgetLimit} (Core + Tier-1)`,
    `  tools:   ${comp.offeredTools.length} offered (${comp.unknownReferencedTools.length} UNKNOWN_TOOL)`,
    `  disabled: ${comp.disabledPluginIds.length > 0 ? comp.disabledPluginIds.join(", ") : "(none)"}`,
    `  plugins (${comp.orderedPlugins.length}):`
  ]
  for (const [idx, p] of comp.orderedPlugins.entries()) {
    lines.push(
      `    ${String(idx + 1).padStart(2, "0")}. ${p.id} [${p.tier} · ${p.stepRole}] (${p.tokenBudget} tok, ro=${p.isReadOnly}, conc=${p.isConcurrencySafe})`
    )
  }
  return lines.join("\n")
}
