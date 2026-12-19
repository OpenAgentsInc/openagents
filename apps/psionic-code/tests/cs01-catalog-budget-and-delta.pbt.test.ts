import { describe, expect, it } from "vitest"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  CATALOG_CONTEXT_WINDOW_FRACTION,
  CHARS_PER_TOKEN,
  DEFAULT_FALLBACK_CATALOG_CHARS,
  MAX_CATALOG_CONTEXT_TOKENS,
  computeSkillCatalogBudget,
  filterEligibleCatalogSkills,
  isCatalogSkillEligible,
  renderSkillCatalog,
  resolveSkillPrecedenceTier,
  type CatalogSkillInput,
  type SkillPrecedenceTier
} from "../src/skills/catalogBudget.ts"
import {
  SkillCatalogSessionTracker,
  computeSkillCatalogDigest,
  createCatalogSnapshot,
  createSkillCatalogSessionTracker,
  diffAndRenderCatalogTurn
} from "../src/skills/catalogDelta.ts"
import {
  getCuratedBundledSkills,
  type DiscoveredSkillEntry
} from "../src/skills/discovery.ts"

const PRECEDENCE_ORDER: Readonly<Record<SkillPrecedenceTier, number>> = {
  workspace: 0,
  admin: 1,
  global: 2,
  plugin: 3,
  bundled: 4
}

function makeSkill(
  name: string,
  overrides: Partial<CatalogSkillInput> = {}
): CatalogSkillInput {
  return {
    name,
    description: `Detailed workflow instructions for ${name}.`,
    skillPath: `/workspace/.agents/skills/${name}/SKILL.md`,
    scope: "workspace",
    source: "workspace",
    sourceDir: "/workspace/.agents/skills",
    ...overrides
  }
}

describe("CS-01 context-scaled catalog budget (`catalogBudget.ts`)", () => {
  it("scales catalog budget to 2% of contextWindowTokens across 4k..1M windows with 10k-token ceiling", () => {
    const cases: ReadonlyArray<{
      readonly windowTokens: number
      readonly expectedTokens: number
      readonly expectedChars: number
    }> = [
      { windowTokens: 4_000, expectedTokens: 80, expectedChars: 320 },
      { windowTokens: 8_000, expectedTokens: 160, expectedChars: 640 },
      { windowTokens: 32_000, expectedTokens: 640, expectedChars: 2_560 },
      { windowTokens: 128_000, expectedTokens: 2_560, expectedChars: 10_240 },
      { windowTokens: 200_000, expectedTokens: 4_000, expectedChars: 16_000 },
      { windowTokens: 500_000, expectedTokens: 10_000, expectedChars: 40_000 },
      { windowTokens: 1_000_000, expectedTokens: 10_000, expectedChars: 40_000 }
    ]

    for (const c of cases) {
      const budget = computeSkillCatalogBudget({ contextWindowTokens: c.windowTokens })
      expect(budget.budgetTokens, `tokens@${c.windowTokens}`).toBe(c.expectedTokens)
      expect(budget.budgetChars, `chars@${c.windowTokens}`).toBe(c.expectedChars)
      expect(budget.reason).toBe("context_window_2pct")
    }
  })

  it("honors maxContextTokens overrides, caps at 10k tokens, and falls back to 8,000 chars", () => {
    const fallback = computeSkillCatalogBudget({})
    expect(fallback.budgetChars).toBe(DEFAULT_FALLBACK_CATALOG_CHARS)
    expect(fallback.budgetTokens).toBe(2_000)
    expect(fallback.reason).toBe("fallback_default")

    const zeroWindow = computeSkillCatalogBudget({ contextWindowTokens: 0 })
    expect(zeroWindow.budgetChars).toBe(8_000)
    expect(zeroWindow.reason).toBe("fallback_default")

    const explicitOverride = computeSkillCatalogBudget({
      contextWindowTokens: 200_000,
      maxContextTokens: 1_200
    })
    expect(explicitOverride.budgetTokens).toBe(1_200)
    expect(explicitOverride.budgetChars).toBe(4_800)
    expect(explicitOverride.reason).toBe("max_context_tokens")

    const cappedOverride = computeSkillCatalogBudget({
      contextWindowTokens: 1_000_000,
      maxContextTokens: 25_000
    })
    expect(cappedOverride.budgetTokens).toBe(MAX_CATALOG_CONTEXT_TOKENS)
    expect(cappedOverride.budgetChars).toBe(40_000)

    const windowBoundedOverride = computeSkillCatalogBudget({
      contextWindowTokens: 2_000,
      maxContextTokens: 5_000
    })
    expect(windowBoundedOverride.budgetTokens).toBe(2_000)
    expect(windowBoundedOverride.budgetChars).toBe(8_000)
  })

  it("assigns deterministic r0, r1, ... root aliases, formats homeDir as ~, and keeps <bundled> compact", () => {
    const bundledEntries: ReadonlyArray<DiscoveredSkillEntry> = getCuratedBundledSkills()
    const skills: ReadonlyArray<CatalogSkillInput> = [
      makeSkill("alpha", {
        skillPath: "/Users/dev/repo/.agents/skills/alpha/SKILL.md",
        sourceDir: "/Users/dev/repo/.agents/skills",
        source: "workspace",
        paths: ["apps/web/**/*.tsx", "packages/ui/**/*.tsx"],
        context: "fork"
      }),
      makeSkill("beta", {
        skillPath: "/Users/dev/repo/.agents/skills/beta/SKILL.md",
        sourceDir: "/Users/dev/repo/.agents/skills",
        source: "workspace"
      }),
      makeSkill("gamma", {
        skillPath: "/Users/dev/.agents/skills/gamma/SKILL.md",
        sourceDir: "/Users/dev/.agents/skills",
        source: "global",
        scope: "global"
      }),
      ...bundledEntries
    ]

    const report = renderSkillCatalog(skills, {
      contextWindowTokens: 200_000,
      homeDir: "/Users/dev"
    })

    expect(report.degradation).toBe("none")
    expect(report.omitDescriptions).toBe(false)
    expect(report.omittedCount).toBe(0)
    expect(report.rootAliases).toEqual([
      { alias: "r0", rootPath: "~/repo/.agents/skills" },
      { alias: "r1", rootPath: "~/.agents/skills" }
    ])
    expect(report.text).toContain("r0 = ~/repo/.agents/skills")
    expect(report.text).toContain("r1 = ~/.agents/skills")
    expect(report.text).toContain("- alpha (r0/alpha/SKILL.md) [fork] [paths:apps/web/**/*.tsx,packages/ui/**/*.tsx]:")
    expect(report.text).toContain("- beta (r0/beta/SKILL.md):")
    expect(report.text).toContain("- gamma (r1/gamma/SKILL.md):")
    expect(report.text).toContain("- verify (<bundled>):")
    expect(report.text).not.toContain("/Users/dev")
  })

  it("excludes enabled:false, disableModelInvocation:true, and allowImplicitInvocation:false skills while preserving name shadowing", () => {
    const skills: ReadonlyArray<CatalogSkillInput> = [
      makeSkill("visible-skill", {
        sidecar: {
          interface: {
            displayName: "Visible Helper",
            shortDescription: "Short sidecar summary preferred over raw description."
          },
          policy: { allowImplicitInvocation: true }
        }
      }),
      makeSkill("disabled-by-settings", { enabled: false }),
      makeSkill("manual-slash-only", { disableModelInvocation: true }),
      makeSkill("sidecar-blocked", {
        sidecar: { policy: { allowImplicitInvocation: false } }
      }),
      // Workspace override disables bundled `verify` — bundled `verify` must NOT leak back in
      makeSkill("verify", {
        source: "workspace",
        scope: "workspace",
        enabled: false
      }),
      makeSkill("verify", {
        skillPath: "<bundled>:verify/SKILL.md",
        source: "bundled",
        scope: "global",
        sourceDir: "<bundled>"
      })
    ]

    const eligible = filterEligibleCatalogSkills(skills)
    expect(eligible.map((s) => s.name)).toEqual(["visible-skill"])

    const report = renderSkillCatalog(skills, { contextWindowTokens: 128_000 })
    expect(report.totalEligible).toBe(1)
    expect(report.includedCount).toBe(1)
    expect(report.text).toContain("Short sidecar summary preferred over raw description.")
    expect(report.text).not.toContain("disabled-by-settings")
    expect(report.text).not.toContain("manual-slash-only")
    expect(report.text).not.toContain("sidecar-blocked")
    expect(report.text).not.toContain("verify")
  })

  it("degrades smoothly through Stage 1 (descriptions omitted before dropping any skill) and Stage 2 (lowest-precedence dropped first)", () => {
    const richSkills: ReadonlyArray<CatalogSkillInput> = Array.from({ length: 12 }, (_, idx) => {
      const tiers: ReadonlyArray<SkillPrecedenceTier> = [
        "workspace",
        "admin",
        "global",
        "plugin",
        "bundled"
      ]
      const tier = tiers[idx % tiers.length] ?? "global"
      return makeSkill(`skill-${String(idx).padStart(2, "0")}-${tier}`, {
        source: tier,
        scope: tier === "workspace" ? "workspace" : "global",
        skillPath:
          tier === "bundled"
            ? `<bundled>:skill-${idx}/SKILL.md`
            : `/opt/${tier}/.agents/skills/skill-${idx}/SKILL.md`,
        sourceDir: tier === "bundled" ? "<bundled>" : `/opt/${tier}/.agents/skills`,
        paths: idx === 0 ? ["src/critical/**/*.ts"] : undefined,
        description:
          "Very detailed multi-clause skill description explaining exact invariants, verification commands, edge cases, and architectural constraints that pushes Stage 0 well above medium budgets."
      })
    })

    const fullReport = renderSkillCatalog(richSkills, { budgetChars: 50_000 })
    expect(fullReport.degradation).toBe("none")
    expect(fullReport.includedCount).toBe(12)

    // Pick a budget strictly smaller than Stage 0 but large enough for Stage 1 (all 12 names + paths + tags)
    const probeStage1 = renderSkillCatalog(richSkills, { budgetChars: fullReport.text.length - 50 })
    expect(probeStage1.degradation).toBe("descriptions_omitted")
    expect(probeStage1.omitDescriptions).toBe(true)
    expect(probeStage1.omittedCount).toBe(0)
    expect(probeStage1.includedCount).toBe(12)
    expect(probeStage1.text.length).toBeLessThanOrEqual(probeStage1.budgetChars)
    // Conditional `paths` tag remains visible even in Stage 1!
    expect(probeStage1.text).toContain("[paths:src/critical/**/*.ts]")
    expect(probeStage1.text).not.toContain("Very detailed multi-clause skill description")

    // Pick a tighter budget below Stage 1 length to force Stage 2 truncation
    const stage2Budget = Math.max(260, Math.floor(probeStage1.text.length * 0.6))
    const probeStage2 = renderSkillCatalog(richSkills, { budgetChars: stage2Budget })
    expect(probeStage2.degradation).toBe("entries_truncated")
    expect(probeStage2.omitDescriptions).toBe(true)
    expect(probeStage2.omittedCount).toBeGreaterThan(0)
    expect(probeStage2.includedCount + probeStage2.omittedCount).toBe(12)
    expect(probeStage2.text.length).toBeLessThanOrEqual(stage2Budget)
    expect(probeStage2.text).toContain(`+${probeStage2.omittedCount}`)
    expect(probeStage2.text).toContain("skill_list")
    expect(probeStage2.text).toContain("skill({ name })")

    // Verify precedence ordering: highest-precedence workspace skills survive while bundled tail drops first
    const includedRanks = probeStage2.includedSkills.map((s) =>
      PRECEDENCE_ORDER[resolveSkillPrecedenceTier(s)]
    )
    for (let i = 1; i < includedRanks.length; i += 1) {
      const curr = includedRanks[i] ?? 0
      const prev = includedRanks[i - 1] ?? 0
      expect(curr).toBeGreaterThanOrEqual(prev)
    }
    const orderedAll = filterEligibleCatalogSkills(richSkills)
    const omittedSkills = orderedAll.slice(probeStage2.includedCount)
    const maxIncludedRank = includedRanks[includedRanks.length - 1] ?? -1
    for (const dropped of omittedSkills) {
      expect(PRECEDENCE_ORDER[resolveSkillPrecedenceTier(dropped)]).toBeGreaterThanOrEqual(
        maxIncludedRank
      )
    }
  })
})

describe("CS-01 per-turn catalog delta & compaction tracker (`catalogDelta.ts`)", () => {
  it("emits full catalog on Turn 1, 0 bytes on unchanged turns, compact deltas on mutations, and full catalog after compaction", () => {
    const tracker = createSkillCatalogSessionTracker({
      contextWindowTokens: 128_000,
      homeDir: "/Users/dev"
    })

    const alpha = makeSkill("alpha", {
      skillPath: "/Users/dev/work/.agents/skills/alpha/SKILL.md",
      description: "Alpha v1 description."
    })
    const beta = makeSkill("beta", {
      skillPath: "/Users/dev/work/.agents/skills/beta/SKILL.md",
      description: "Beta v1 description."
    })

    // Turn 1: initial full catalog
    const t1 = tracker.nextTurn([alpha, beta])
    expect(t1.kind).toBe("initial")
    expect(t1.isFullCatalog).toBe(true)
    expect(t1.changed).toBe(true)
    expect(t1.text).toContain("## Available skills")
    expect(t1.text).toContain("- alpha (r0/alpha/SKILL.md): Alpha v1 description.")
    expect(t1.text).toContain("- beta (r0/beta/SKILL.md): Beta v1 description.")

    // Turn 2: unchanged -> exact 0 bytes!
    const t2 = tracker.nextTurn([alpha, beta])
    expect(t2.kind).toBe("unchanged")
    expect(t2.isFullCatalog).toBe(false)
    expect(t2.changed).toBe(false)
    expect(t2.text).toBe("")
    expect(t2.text.length).toBe(0)

    // Turn 3: edit beta description + add gamma -> only beta & gamma emitted
    const betaV2 = makeSkill("beta", {
      skillPath: "/Users/dev/work/.agents/skills/beta/SKILL.md",
      description: "Beta v2 updated description."
    })
    const gamma = makeSkill("gamma", {
      skillPath: "/Users/dev/work/.agents/skills/gamma/SKILL.md",
      description: "Gamma newly discovered."
    })
    const t3 = tracker.nextTurn([alpha, betaV2, gamma])
    expect(t3.kind).toBe("delta")
    expect(t3.changed).toBe(true)
    expect(t3.added.map((s) => s.name)).toEqual(["gamma"])
    expect(t3.updated.map((s) => s.name)).toEqual(["beta"])
    expect(t3.removed).toEqual([])
    expect(t3.text).toContain("### Added or updated skills")
    expect(t3.text).toContain("Beta v2 updated description.")
    expect(t3.text).toContain("Gamma newly discovered.")
    expect(t3.text).not.toContain("- alpha ")

    // Turn 4: steady state after delta -> 0 bytes again!
    const t4 = tracker.nextTurn([alpha, betaV2, gamma])
    expect(t4.kind).toBe("unchanged")
    expect(t4.text).toBe("")

    // Turn 5: disable alpha (`enabled: false`) and remove gamma -> withdrawn notice
    const alphaDisabled = { ...alpha, enabled: false }
    const t5 = tracker.nextTurn([alphaDisabled, betaV2])
    expect(t5.kind).toBe("delta")
    expect(t5.changed).toBe(true)
    expect(t5.addedOrUpdated).toEqual([])
    expect(t5.removed).toEqual(["alpha", "gamma"])
    expect(t5.text).toContain("### Removed or disabled skills")
    expect(t5.text).toContain("`alpha`")
    expect(t5.text).toContain("`gamma`")
    expect(t5.text).toContain("grant withdrawn")

    // Turn 6: compaction reset -> Turn 7 emits fresh full catalog of surviving [betaV2]
    tracker.resetOnCompaction()
    expect(tracker.isPostCompactionPending()).toBe(true)
    const t7 = tracker.nextTurn([alphaDisabled, betaV2])
    expect(t7.kind).toBe("post_compaction")
    expect(t7.isFullCatalog).toBe(true)
    expect(t7.changed).toBe(true)
    expect(t7.text).toContain("## Available skills")
    expect(t7.text).toContain("Beta v2 updated description.")
    expect(t7.text).not.toContain("alpha")
    expect(t7.text).not.toContain("gamma")

    // Turn 8: post-compaction steady state -> 0 bytes
    const t8 = tracker.nextTurn([alphaDisabled, betaV2])
    expect(t8.kind).toBe("unchanged")
    expect(t8.text).toBe("")
  })
})

// ---------------------------------------------------------------------------
// Tear Property-Based Tests (`@anomaly/tear/pbt` + `@anomaly/tear/pbt/vitest`)
// ---------------------------------------------------------------------------

const SKILL_NAME_POOL = [
  "alpha",
  "beta",
  "gamma",
  "delta",
  "epsilon",
  "zeta",
  "eta",
  "theta",
  "iota",
  "kappa",
  "lambda",
  "sigma"
] as const

const ROOT_POOL = [
  "/Users/dev/repo/.agents/skills",
  "/Users/dev/.agents/skills",
  "/etc/openagents/skills",
  "/plugins/pack-a/skills",
  "<bundled>"
] as const

const TIER_POOL: ReadonlyArray<SkillPrecedenceTier> = [
  "workspace",
  "admin",
  "global",
  "plugin",
  "bundled"
]

const PATH_GLOB_POOL = [
  "src/**/*.ts",
  "apps/web/**/*.tsx",
  "packages/ui/**/*.ts",
  "**/*.tear.ts"
] as const

const skillInputGen: Gen<CatalogSkillInput> = gen
  .record({
    name: gen.constantFrom(...SKILL_NAME_POOL),
    tier: gen.constantFrom(...TIER_POOL),
    root: gen.constantFrom(...ROOT_POOL),
    descWords: gen.int({ min: 0, max: 35 }),
    hasWhenToUse: gen.bool(),
    hasShortDesc: gen.bool(),
    isFork: gen.bool(),
    pathsCount: gen.int({ min: 0, max: 4 }),
    enabled: gen.constantFrom(true, true, true, false, undefined),
    disableModel: gen.constantFrom(false, false, false, true, undefined),
    allowImplicit: gen.constantFrom(true, true, true, false, undefined)
  })
  .map((raw) => {
    const isBundled = raw.tier === "bundled" || raw.root === "<bundled>"
    const effectiveTier: SkillPrecedenceTier = isBundled ? "bundled" : raw.tier
    const skillPath = isBundled
      ? `<bundled>:${raw.name}/SKILL.md`
      : `${raw.root}/${raw.name}/SKILL.md`
    const repeatedDesc =
      raw.descWords === 0
        ? ""
        : Array.from({ length: raw.descWords }, (_, i) => `word${i}`).join(" ")
    const paths =
      raw.pathsCount === 0 ? undefined : PATH_GLOB_POOL.slice(0, raw.pathsCount)

    const sidecar =
      raw.hasShortDesc || raw.allowImplicit !== undefined
        ? {
            interface: raw.hasShortDesc
              ? { shortDescription: `Short ${raw.name} (${raw.descWords})` }
              : undefined,
            policy:
              raw.allowImplicit !== undefined
                ? { allowImplicitInvocation: raw.allowImplicit }
                : undefined
          }
        : undefined

    return {
      name: raw.name,
      description: repeatedDesc,
      skillPath,
      scope: effectiveTier === "workspace" ? "workspace" : "global",
      source: effectiveTier,
      sourceDir: isBundled ? "<bundled>" : raw.root,
      whenToUse: raw.hasWhenToUse ? `Use ${raw.name} when matching ${raw.descWords}` : undefined,
      paths,
      context: raw.isFork ? ("fork" as const) : ("inline" as const),
      enabled: raw.enabled,
      disableModelInvocation: raw.disableModel,
      sidecar
    }
  })

describe("CS-01 Tear property-based invariants", () => {
  propTest(
    "computeSkillCatalogBudget obeys 2% scaling, 10k-token ceiling, override precedence, and 8k fallback",
    property(
      gen.option(gen.int({ min: -500, max: 1_500_000 })),
      gen.option(gen.int({ min: -100, max: 25_000 })),
      (windowOpt, maxTokensOpt, cx) => {
        const budget = computeSkillCatalogBudget({
          contextWindowTokens: windowOpt ?? undefined,
          maxContextTokens: maxTokensOpt ?? undefined
        })

        cx.collect(budget.reason)
        expect(budget.budgetChars).toBeGreaterThan(0)
        expect(budget.budgetTokens).toBeGreaterThan(0)
        expect(budget.budgetTokens).toBeLessThanOrEqual(MAX_CATALOG_CONTEXT_TOKENS)
        expect(budget.budgetChars).toBeLessThanOrEqual(
          MAX_CATALOG_CONTEXT_TOKENS * CHARS_PER_TOKEN
        )

        if (maxTokensOpt !== null && maxTokensOpt > 0) {
          expect(budget.reason).toBe("max_context_tokens")
          const expectedCapped = Math.min(MAX_CATALOG_CONTEXT_TOKENS, maxTokensOpt)
          const expectedTokens =
            windowOpt !== null && windowOpt > 0
              ? Math.min(expectedCapped, windowOpt)
              : expectedCapped
          expect(budget.budgetTokens).toBe(expectedTokens)
          expect(budget.budgetChars).toBe(expectedTokens * CHARS_PER_TOKEN)
        } else if (windowOpt !== null && windowOpt > 0) {
          expect(budget.reason).toBe("context_window_2pct")
          const expectedTokens = Math.min(
            MAX_CATALOG_CONTEXT_TOKENS,
            Math.max(1, Math.floor(windowOpt * CATALOG_CONTEXT_WINDOW_FRACTION))
          )
          expect(budget.budgetTokens).toBe(expectedTokens)
          expect(budget.budgetChars).toBe(expectedTokens * CHARS_PER_TOKEN)
        } else {
          expect(budget.reason).toBe("fallback_default")
          expect(budget.budgetChars).toBe(DEFAULT_FALLBACK_CATALOG_CHARS)
        }
      }
    )
  )

  propTest(
    "renderSkillCatalog enforces <= budgetChars, precedence monotonicity, eligibility filtering, and valid root aliases",
    property(
      gen.array(skillInputGen, { minLength: 0, maxLength: 18 }),
      gen.int({ min: 0, max: 3_200 }),
      (skills, budgetChars, cx) => {
        const report = renderSkillCatalog(skills, {
          budgetChars,
          homeDir: "/Users/dev"
        })

        cx.collect(`degradation:${report.degradation}`)

        // 1. Strict character budget bound across all budgets >= 0
        expect(report.text.length, "strict-budget-bound").toBeLessThanOrEqual(budgetChars)

        // 2. Partition accounting invariants
        const expectedEligible = filterEligibleCatalogSkills(skills)
        expect(report.totalEligible).toBe(expectedEligible.length)
        expect(report.includedCount).toBe(report.includedSkills.length)
        expect(report.includedCount + report.omittedCount).toBe(report.totalEligible)

        if (report.totalEligible === 0) {
          expect(report.text).toBe("")
          expect(report.degradation).toBe("none")
          return
        }

        // 3. Zero ineligible skills ever leak into includedSkills
        for (const inc of report.includedSkills) {
          expect(isCatalogSkillEligible(inc), "eligible-only").toBe(true)
        }

        // 4. Two-stage ordering: entries are NEVER truncated unless descriptions were omitted
        if (report.omittedCount > 0) {
          expect(report.degradation).toBe("entries_truncated")
          expect(report.omitDescriptions).toBe(true)
          expect(report.warningMessage).toBeDefined()
        }
        if (report.degradation === "none") {
          expect(report.omitDescriptions).toBe(false)
          expect(report.omittedCount).toBe(0)
        }
        if (report.degradation === "descriptions_omitted") {
          expect(report.omitDescriptions).toBe(true)
          expect(report.omittedCount).toBe(0)
        }

        // 5. Precedence monotonicity: included skills are an exact prefix of precedence-sorted eligible skills
        expect(report.includedSkills).toEqual(expectedEligible.slice(0, report.includedCount))
        const omittedSkills = expectedEligible.slice(report.includedCount)
        const lastIncluded = report.includedSkills[report.includedSkills.length - 1]
        if (lastIncluded !== undefined && omittedSkills.length > 0) {
          const worstIncludedRank = PRECEDENCE_ORDER[resolveSkillPrecedenceTier(lastIncluded)]
          for (const dropped of omittedSkills) {
            expect(PRECEDENCE_ORDER[resolveSkillPrecedenceTier(dropped)]).toBeGreaterThanOrEqual(
              worstIncludedRank
            )
          }
        }

        // 6. Every rN/ alias referenced in rendered skill bullets exists in rootAliases
        const declaredAliases = new Set(report.rootAliases.map((a) => a.alias))
        const aliasMatches = report.text.matchAll(/\(r(\d+)\//g)
        for (const match of aliasMatches) {
          const digits = match[1] ?? ""
          expect(declaredAliases.has(`r${digits}`)).toBe(true)
        }
      }
    )
  )

  type TurnMutationOp =
    | { readonly tag: "unchanged" }
    | { readonly tag: "upsert"; readonly skill: CatalogSkillInput }
    | { readonly tag: "remove"; readonly name: string }
    | { readonly tag: "disable"; readonly name: string }
    | { readonly tag: "compact" }

  const turnMutationGen: Gen<TurnMutationOp> = gen.oneOf(
    gen.constantFrom<TurnMutationOp>({ tag: "unchanged" }, { tag: "compact" }),
    skillInputGen.map((skill): TurnMutationOp => ({ tag: "upsert", skill })),
    gen
      .constantFrom(...SKILL_NAME_POOL)
      .map((name): TurnMutationOp => ({ tag: "remove", name })),
    gen
      .constantFrom(...SKILL_NAME_POOL)
      .map((name): TurnMutationOp => ({ tag: "disable", name }))
  )

  propTest(
    "multi-turn SkillCatalogSessionTracker preserves 0-byte steady-state turns, bounded deltas, and post-compaction equivalence",
    property(
      gen.array(skillInputGen, { minLength: 0, maxLength: 8 }),
      gen.array(turnMutationGen, { minLength: 1, maxLength: 16 }),
      gen.int({ min: 180, max: 4_000 }),
      (initialSkills, ops, budgetChars, cx) => {
        const renderOpts = { budgetChars, homeDir: "/Users/dev" }
        const trackerA = new SkillCatalogSessionTracker(renderOpts)
        const trackerB = new SkillCatalogSessionTracker(renderOpts)

        let workingList: Array<CatalogSkillInput> = [...initialSkills]

        const firstA = trackerA.nextTurn(workingList)
        const firstB = trackerB.nextTurn(workingList)
        expect(firstA.kind).toBe("initial")
        expect(firstA.text).toBe(firstB.text)
        expect(firstA.text.length).toBeLessThanOrEqual(budgetChars)

        for (const op of ops) {
          cx.collect(`op:${op.tag}`)

          if (op.tag === "compact") {
            trackerA.resetOnCompaction()
            trackerB.resetOnCompaction()
            const postA = trackerA.nextTurn(workingList)
            const postB = trackerB.nextTurn(workingList)
            const freshReference = diffAndRenderCatalogTurn(undefined, workingList, renderOpts)

            expect(postA.kind).toBe("post_compaction")
            expect(postA.isFullCatalog).toBe(true)
            expect(postA.text).toBe(freshReference.text)
            expect(postA.nextSnapshot.aggregateDigest).toBe(
              freshReference.nextSnapshot.aggregateDigest
            )
            expect(postA.text).toBe(postB.text)
            expect(postA.text.length).toBeLessThanOrEqual(budgetChars)
            continue
          }

          if (op.tag === "unchanged") {
            const resA = trackerA.nextTurn(workingList)
            const resB = trackerB.nextTurn(workingList)
            expect(resA.kind).toBe("unchanged")
            expect(resA.changed).toBe(false)
            expect(resA.text).toBe("")
            expect(resB.text).toBe("")
            continue
          }

          if (op.tag === "upsert") {
            const targetKey = op.skill.name.toLowerCase()
            workingList = [
              ...workingList.filter((s) => s.name.toLowerCase() !== targetKey),
              op.skill
            ]
          } else if (op.tag === "remove") {
            const targetKey = op.name.toLowerCase()
            workingList = workingList.filter((s) => s.name.toLowerCase() !== targetKey)
          } else if (op.tag === "disable") {
            const targetKey = op.name.toLowerCase()
            workingList = workingList.map((s) =>
              s.name.toLowerCase() === targetKey ? { ...s, enabled: false } : s
            )
          }

          const resA = trackerA.nextTurn(workingList)
          const resB = trackerB.nextTurn(workingList)
          expect(resA.text).toBe(resB.text)
          expect(resA.kind).toBe(resB.kind)
          expect(resA.text.length).toBeLessThanOrEqual(budgetChars)
          expect(resA.nextSnapshot.aggregateDigest).toBe(
            createCatalogSnapshot(workingList, { homeDir: "/Users/dev" }).aggregateDigest
          )

          // Immediately following any mutation with an identical skill list MUST emit 0 bytes
          const followUpA = trackerA.nextTurn(workingList)
          const followUpB = trackerB.nextTurn(workingList)
          expect(followUpA.kind).toBe("unchanged")
          expect(followUpA.changed).toBe(false)
          expect(followUpA.text).toBe("")
          expect(followUpB.text).toBe("")
        }

        // Verify digest determinism across independent calls
        for (const s of filterEligibleCatalogSkills(workingList)) {
          expect(computeSkillCatalogDigest(s, { homeDir: "/Users/dev" }).digest).toBe(
            computeSkillCatalogDigest({ ...s }, { homeDir: "/Users/dev" }).digest
          )
        }
      }
    )
  )
})
