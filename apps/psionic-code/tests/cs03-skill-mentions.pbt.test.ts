import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { FORBIDDEN_BUNDLE_STRINGS } from "../scripts/verify-local-bundle.ts"
import { getCuratedBundledSkills, type DiscoveredSkillEntry } from "../src/skills/discovery.ts"
import {
  extractSkillMentionTokens,
  formatSkillMentionInsertion,
  isValidPlainSkillSlug,
  normalizeSkillMentionPath,
  resolveSkillMentions,
  toSkillMentionUri,
  type MentionableSkill,
  type UserSkillMention
} from "../src/skills/mentions.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeSkill(
  name: string,
  skillPath: string,
  overrides: Partial<MentionableSkill> = {}
): MentionableSkill {
  return {
    name,
    skillPath,
    enabled: true,
    userInvocable: true,
    scope: "workspace",
    source: "workspace",
    description: `Skill ${name}`,
    ...overrides
  }
}

// ---------------------------------------------------------------------------
// Unit & Regression Tests
// ---------------------------------------------------------------------------

describe("CS-03 inline $skill mention parser & deterministic resolver", () => {
  it("accepts DiscoveredSkillEntry structurally with zero module coupling and passes bundle purity scan", () => {
    const bundled: ReadonlyArray<DiscoveredSkillEntry> = getCuratedBundledSkills()
    const res = resolveSkillMentions("Run $verify and $simplify after edits.", bundled)
    expect(res.resolved.map((r) => r.skill.name)).toEqual(["verify", "simplify"])
    expect(res.resolved.every((r) => r.skill.source === "bundled")).toBe(true)

    const mentionsSource = fs
      .readFileSync(new URL("../src/skills/mentions.ts", import.meta.url), "utf8")
      .toLowerCase()
    expect(mentionsSource).not.toContain("discovery.ts")
    expect(mentionsSource).not.toContain("sessionsubsystems")
    for (const forbidden of FORBIDDEN_BUNDLE_STRINGS) {
      expect(mentionsSource).not.toContain(forbidden.toLowerCase())
    }
  })

  it("composes multiple distinct inline skills in mention order and deduplicates repeated mentions", () => {
    const skills = [
      makeSkill("verify", "/repo/.agents/skills/verify/SKILL.md"),
      makeSkill("simplify", "/repo/.agents/skills/simplify/SKILL.md"),
      makeSkill("debug", "<bundled>:debug/SKILL.md")
    ]

    const multi = resolveSkillMentions("Use $verify and $simplify on src/foo.ts", skills)
    expect(multi.resolved).toHaveLength(2)
    expect(multi.resolved.map((r) => ({ name: r.skill.name, kind: r.mentionKind }))).toEqual([
      { name: "verify", kind: "plain" },
      { name: "simplify", kind: "plain" }
    ])
    expect(multi.ambiguous).toEqual([])

    const dedup = resolveSkillMentions(
      "$verify then [$verify](skill:///repo/.agents/skills/verify/SKILL.md) then $verify.",
      skills
    )
    expect(dedup.parsedTokens).toHaveLength(3)
    expect(dedup.resolved).toHaveLength(1)
    expect(dedup.resolved[0]).toMatchObject({
      skill: skills[0],
      mentionKind: "plain",
      rawText: "$verify"
    })
  })

  it("resolves explicit path-linked mentions deterministically across duplicate skill names and URI schemes", () => {
    const deployA = makeSkill("deploy", "/repo/a/SKILL.md", { scope: "workspace" })
    const deployB = makeSkill("deploy", "/repo/b/SKILL.md", { scope: "global" })
    const bundledVerify = makeSkill("verify", "<bundled>:verify/SKILL.md", { source: "bundled" })
    const spacedSkill = makeSkill("release-notes", "/repo/my team (v2)/release-notes/SKILL.md")
    const skills = [deployA, deployB, bundledVerify, spacedSkill]

    const pickB = resolveSkillMentions("Ship with [$deploy](skill:///repo/b/SKILL.md)", skills)
    expect(pickB.ambiguous).toEqual([])
    expect(pickB.resolved).toHaveLength(1)
    expect(pickB.resolved[0]?.skill).toBe(deployB)
    expect(pickB.resolved[0]?.mentionKind).toBe("linked")

    const pickBoth = resolveSkillMentions(
      "Compare [$deploy](file:///repo/a/SKILL.md) against [$deploy](/repo/b) and [$verify](<bundled>:verify/SKILL.md) plus [$release-notes](skill:///repo/my%20team%20%28v2%29/release-notes/SKILL.md)",
      skills
    )
    expect(pickBoth.ambiguous).toEqual([])
    expect(pickBoth.resolved.map((r) => r.skill)).toEqual([
      deployA,
      deployB,
      bundledVerify,
      spacedSkill
    ])
  })

  it("refuses to guess when 2+ distinct enabled skills share a plain $name and emits disambiguation hints", () => {
    const deployWorkspace = makeSkill("deploy", "/repo/a/SKILL.md", { scope: "workspace" })
    const deployGlobal = makeSkill("deploy", "/Users/dev/.agents/skills/deploy/SKILL.md", {
      scope: "global"
    })
    const res = resolveSkillMentions("Please $deploy now and $deploy cleanly", [
      deployWorkspace,
      deployGlobal
    ])

    expect(res.resolved).toEqual([])
    expect(res.ambiguous).toHaveLength(1)
    expect(res.ambiguous[0]?.name).toBe("deploy")
    expect(res.ambiguous[0]?.rawText).toBe("$deploy")
    expect(res.ambiguous[0]?.candidates).toEqual([deployWorkspace, deployGlobal])
    expect(res.ambiguous[0]?.disambiguationHint).toContain("[$deploy](skill:///repo/a/SKILL.md)")
    expect(res.ambiguous[0]?.disambiguationHint).toContain(
      "[$deploy](skill:///Users/dev/.agents/skills/deploy/SKILL.md)"
    )
  })

  it("resolves structured UserSkillMention items by path or unambiguous name and tracks unresolved items", () => {
    const deployA = makeSkill("deploy", "/repo/a/SKILL.md")
    const deployB = makeSkill("deploy", "/repo/b/SKILL.md")
    const verify = makeSkill("verify", "/repo/verify/SKILL.md")
    const disabledSkill = makeSkill("legacy", "/repo/legacy/SKILL.md", { enabled: false })
    const hiddenSkill = makeSkill("internal-only", "/repo/internal/SKILL.md", {
      userInvocable: false
    })
    const skills = [deployA, deployB, verify, disabledSkill, hiddenSkill]

    const structured: ReadonlyArray<UserSkillMention> = [
      { name: "deploy", path: "skill:///repo/b/SKILL.md" },
      { name: "verify" },
      { name: "deploy" },
      { name: "legacy", path: "/repo/legacy/SKILL.md" },
      { name: "internal-only" },
      { name: "missing-skill" }
    ]

    // Notice prompt also contains plain `$deploy` and `$verify`, as Desktop/Web chip UIs send!
    const res = resolveSkillMentions("Run $deploy and $verify", skills, {
      structuredMentions: structured
    })

    expect(res.resolved.map((r) => ({ skill: r.skill, kind: r.mentionKind }))).toEqual([
      { skill: deployB, kind: "structured" },
      { skill: verify, kind: "structured" }
    ])
    expect(res.ambiguous).toEqual([])
    expect(res.unresolvedStructured).toEqual([
      { name: "deploy" },
      { name: "legacy", path: "/repo/legacy/SKILL.md" },
      { name: "internal-only" },
      { name: "missing-skill" }
    ])
  })

  it("excludes plain mentions colliding with mcpConnectorSlugs while still honoring explicit skill:// links", () => {
    const linearSkill = makeSkill("linear", "/repo/.agents/skills/linear/SKILL.md")
    const verifySkill = makeSkill("verify", "/repo/.agents/skills/verify/SKILL.md")
    const mcpConnectorSlugs = new Set(["linear", "jira"])

    const plainRes = resolveSkillMentions("Check $linear and run $verify", [linearSkill, verifySkill], {
      mcpConnectorSlugs
    })
    expect(plainRes.resolved.map((r) => r.skill.name)).toEqual(["verify"])
    expect(plainRes.ambiguous).toEqual([])

    const linkedRes = resolveSkillMentions(
      "Use [$linear](skill:///repo/.agents/skills/linear/SKILL.md) explicitly",
      [linearSkill, verifySkill],
      { mcpConnectorSlugs }
    )
    expect(linkedRes.resolved.map((r) => r.skill.name)).toEqual(["linear"])
  })

  it("resolves symlinked skills via realPath without false ambiguity and matches both link and target paths", () => {
    const root = makeTempDir("cs03-symlink-")
    const realDir = path.join(root, "real-skills", "audit")
    const linkDir = path.join(root, "workspace-skills", "audit")
    fs.mkdirSync(realDir, { recursive: true })
    fs.mkdirSync(path.dirname(linkDir), { recursive: true })
    const realSkillMd = path.join(realDir, "SKILL.md")
    fs.writeFileSync(realSkillMd, "---\nname: audit\n---\n# Audit\n", "utf8")
    fs.symlinkSync(realDir, linkDir, "dir")
    const linkSkillMd = path.join(linkDir, "SKILL.md")

    const viaSymlink = makeSkill("audit", linkSkillMd, { realPath: fs.realpathSync(realSkillMd) })
    const viaReal = makeSkill("audit", realSkillMd, { realPath: fs.realpathSync(realSkillMd) })

    // Duplicate discovery entries pointing to the same realpath must deduplicate, not trigger ambiguity
    const plainRes = resolveSkillMentions("Run $audit on auth", [viaSymlink, viaReal])
    expect(plainRes.ambiguous).toEqual([])
    expect(plainRes.resolved).toHaveLength(1)
    expect(plainRes.resolved[0]?.skill).toBe(viaSymlink)

    // Explicit link to either the symlink path or real target directory resolves cleanly
    const byLinkUri = resolveSkillMentions(
      `Run [$audit](${toSkillMentionUri(linkSkillMd)})`,
      [viaReal]
    )
    expect(byLinkUri.resolved).toHaveLength(1)
    expect(byLinkUri.resolved[0]?.skill).toBe(viaReal)

    const byDirUri = resolveSkillMentions(
      `Run [$audit](${toSkillMentionUri(realDir)})`,
      [viaSymlink]
    )
    expect(byDirUri.resolved).toHaveLength(1)
    expect(byDirUri.resolved[0]?.skill).toBe(viaSymlink)
  })

  it("formats TUI skill mention insertions as plain $name when unique and linked [$name](skill:///...) when duplicated", () => {
    const verify = makeSkill("verify", "/repo/.agents/skills/verify/SKILL.md")
    const deployA = makeSkill("deploy", "/repo/a/SKILL.md")
    const deployB = makeSkill("deploy", "/repo/b/SKILL.md")
    const disabledVerifyDup = makeSkill("verify", "/other/verify/SKILL.md", { enabled: false })
    const upperSkill = makeSkill("MY_SKILL", "/repo/my_skill/SKILL.md")
    const all = [verify, deployA, deployB, disabledVerifyDup, upperSkill]

    expect(formatSkillMentionInsertion(verify, all)).toBe("$verify ")
    expect(formatSkillMentionInsertion(deployA, all)).toBe("[$deploy](skill:///repo/a/SKILL.md) ")
    expect(formatSkillMentionInsertion(deployB, all)).toBe("[$deploy](skill:///repo/b/SKILL.md) ")
    expect(formatSkillMentionInsertion(upperSkill, all)).toBe(
      "[$MY_SKILL](skill:///repo/my_skill/SKILL.md) "
    )
  })

  describe("false-positive guards", () => {
    it("ignores shell environment variables, positional params, $ARGUMENTS, and ALL_CAPS identifiers (except linked [$ALL_CAPS](...))", () => {
      const prompt = [
        "Export $PATH, $HOME, $USER, $PWD, $SHELL, $TMPDIR, $TERM, $LANG, $EDITOR, $NODE_OPTIONS, $SSH_CONNECTION.",
        "Positional $0 $1 $2 $9 and $ARGUMENTS plus $OPENAI_API_KEY and $CI_BUILD_ID_2.",
        "Explicit link [$MY_SKILL](skill:///repo/my_skill/SKILL.md) IS allowed!"
      ].join("\n")

      const tokens = extractSkillMentionTokens(prompt)
      expect(tokens).toHaveLength(1)
      expect(tokens[0]).toMatchObject({
        kind: "linked",
        name: "MY_SKILL",
        path: "/repo/my_skill/SKILL.md"
      })
    })

    it("ignores currency and numeric literals while allowing lowercase alphanumeric skill slugs", () => {
      const prompt =
        "Budget is $10, $10.00, $1,250.99, $1,000.50, $0.99, $5k, $100M, $2g, $16GiB, $0xff, $1e5; run $2fa-setup and $k8s."
      const tokens = extractSkillMentionTokens(prompt)
      expect(tokens.map((t) => t.name)).toEqual(["2fa-setup", "k8s"])
    })

    it("ignores inline code spans (1, 2, and 3 backticks), fenced code blocks (``` and ~~~), and blockquotes (>)", () => {
      const prompt = [
        "Inline `$verify` and `` $simplify `$debug` `` and ``` $batch ``` must not trigger.",
        "> Use $verify in blockquote",
        "  > > Nested blockquote $simplify and [$deploy](skill:///repo/a/SKILL.md)",
        "```sh",
        "$verify",
        "[$deploy](skill:///repo/a/SKILL.md)",
        "```",
        "   ~~~yaml",
        "   run: $simplify",
        "   ~~~",
        "````md",
        "```",
        "$debug inside 4-backtick outer fence",
        "```",
        "````",
        "/verify at column 0 is a slash command, not an inline `$skill` mention.",
        "Escaped \\$verify, path /foo/$verify, $$verify, ${verify}, $(verify), $dir/sub, and [$verify](https://example.com) are ignored.",
        "Real mention ($loop) and [$deploy](skill:///repo/a/SKILL.md) after fences DO trigger!"
      ].join("\n")

      const tokens = extractSkillMentionTokens(prompt)
      expect(tokens.map((t) => ({ kind: t.kind, name: t.name }))).toEqual([
        { kind: "plain", name: "loop" },
        { kind: "linked", name: "deploy" }
      ])
    })

    it("handles unmatched literal backticks and malformed URI percent-escapes without throwing or dropping real mentions", () => {
      const tokens = extractSkillMentionTokens("Check foo`s output with $verify.")
      expect(tokens.map((t) => t.name)).toEqual(["verify"])

      expect(normalizeSkillMentionPath("skill:///repo/100%invalid%20dir/SKILL.md")).toBe(
        "/repo/100%invalid dir/SKILL.md"
      )
    })
  })
})

// ---------------------------------------------------------------------------
// Tear Property-Based Tests (@anomaly/tear/pbt)
// ---------------------------------------------------------------------------

const LOWER_ALPHA = "abcdefghijklmnopqrstuvwxyz"
const DIGITS = "0123456789"
const SLUG_TAIL_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789._-"
const UPPER_ENV_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_"

const validPlainSlugGen: Gen<string> = gen
  .tuple(
    gen.constantFrom(...`${LOWER_ALPHA}${DIGITS}`.split("")),
    gen
      .array(gen.constantFrom(...SLUG_TAIL_CHARS.split("")), { minLength: 1, maxLength: 10 })
      .map((chars) => chars.join("").replace(/\.+$/, ""))
  )
  .map(([first, rest]) => `${first}${rest}`)
  .filter((s) => isValidPlainSkillSlug(s))

const allCapsEnvVarGen: Gen<string> = gen
  .tuple(
    gen.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")),
    gen
      .array(gen.constantFrom(...UPPER_ENV_CHARS.split("")), { minLength: 0, maxLength: 12 })
      .map((chars) => chars.join(""))
  )
  .map(([first, rest]) => `$${first}${rest}`)

const currencyOrNumberGen: Gen<string> = gen.oneOf(
  gen.int({ min: 0, max: 999_999 }).map((n) => `$${n}`),
  gen
    .tuple(gen.int({ min: 0, max: 9_999 }), gen.int({ min: 0, max: 99 }))
    .map(([whole, cents]) => `$${whole}.${String(cents).padStart(2, "0")}`),
  gen
    .tuple(
      gen.int({ min: 1, max: 999 }),
      gen.int({ min: 0, max: 999 }),
      gen.int({ min: 0, max: 99 })
    )
    .map(
      ([thousands, hundreds, cents]) =>
        `$${thousands},${String(hundreds).padStart(3, "0")}.${String(cents).padStart(2, "0")}`
    ),
  gen
    .tuple(
      gen.int({ min: 1, max: 500 }),
      gen.constantFrom("k", "K", "m", "M", "b", "B", "g", "G", "kb", "mb", "gb", "tb", "gib", "mib")
    )
    .map(([n, unit]) => `$${n}${unit}`)
)

const skillDirSegmentGen: Gen<string> = gen.constantFrom(
  "repo",
  "workspace",
  "global",
  "team a",
  "pkg (v2)",
  "core_skills",
  "sub-1"
)

const skillPathGen: Gen<string> = gen.oneOf(
  gen
    .tuple(skillDirSegmentGen, skillDirSegmentGen, validPlainSlugGen)
    .map(([a, b, slug]) => `/${a}/${b}/${slug}/SKILL.md`),
  validPlainSlugGen.map((slug) => `<bundled>:${slug}/SKILL.md`)
)

describe("CS-03 Tear property-based invariants", () => {
  propTest(
    "arbitrary adversarial Markdown, shell, currency, and link payloads maintain offset/slice invariants without throwing",
    property(
      gen.array(
        gen.oneOf(
          validPlainSlugGen.map((s) => `$${s}`),
          gen.tuple(validPlainSlugGen, skillPathGen).map(([s, p]) => `[$${s}](${toSkillMentionUri(p)})`),
          allCapsEnvVarGen,
          currencyOrNumberGen,
          gen.constantFrom(
            "plain text",
            "`$inline_ignored`",
            "`` $double_tick ``",
            "\n> $quoted_ignored\n",
            "\n```sh\n$fenced_ignored\n```\n",
            "\n~~~\n$tilde_ignored\n~~~\n",
            "skill:///malformed%ZZpath/SKILL.md",
            "[$web](https://example.com/docs)",
            "\\$escaped",
            "${brace_var}",
            "$(subshell)",
            "/slash-cmd",
            "(",
            ")",
            ", ",
            ". ",
            "\r\n"
          )
        ),
        { minLength: 0, maxLength: 24 }
      ),
      (fragments, cx) => {
        const prompt = fragments.join(" ")
        const tokens = extractSkillMentionTokens(prompt)
        cx.collect(tokens.length === 0 ? "zero-tokens" : "has-tokens")

        let prevEnd = 0
        for (const token of tokens) {
          expect(token.startOffset).toBeGreaterThanOrEqual(prevEnd)
          expect(token.endOffset).toBeGreaterThan(token.startOffset)
          expect(token.endOffset).toBeLessThanOrEqual(prompt.length)
          expect(prompt.slice(token.startOffset, token.endOffset)).toBe(token.rawText)
          if (token.kind === "plain") {
            expect(token.rawText).toBe(`$${token.name}`)
            expect(isValidPlainSkillSlug(token.name)).toBe(true)
          } else {
            expect(token.rawText.startsWith(`[$${token.name}](`)).toBe(true)
            expect(token.path.length).toBeGreaterThan(0)
          }
          prevEnd = token.endOffset
        }
      }
    )
  )

  propTest(
    "fenced blocks, matching N-backtick inline code spans, and blockquotes suppress 100% of enclosed mentions",
    property(
      gen.array(
        gen.oneOf(
          validPlainSlugGen.map((s) => `$${s}`),
          gen.tuple(validPlainSlugGen, skillPathGen).map(([s, p]) => `[$${s}](${toSkillMentionUri(p)})`)
        ),
        { minLength: 1, maxLength: 6 }
      ),
      gen.int({ min: 0, max: 3 }),
      gen.int({ min: 3, max: 6 }),
      gen.constantFrom("`", "~"),
      gen.int({ min: 1, max: 4 }),
      (mentions, indent, fenceLen, fenceChar, inlineTicks) => {
        const payload = mentions.join(" and ")
        const spaces = " ".repeat(indent)
        const fence = fenceChar.repeat(fenceLen)

        const fencedDoc = `${spaces}${fence}sh\n${payload}\n${spaces}${fence}`
        expect(extractSkillMentionTokens(fencedDoc)).toEqual([])

        // Payload has no backticks (`validPlainSlugGen` and `toSkillMentionUri` never contain backticks)
        const tickDelim = "`".repeat(inlineTicks)
        const inlineDoc = `Before ${tickDelim} ${payload} ${tickDelim} after.`
        expect(extractSkillMentionTokens(inlineDoc)).toEqual([])

        const quotedDoc = mentions.map((m) => `${spaces}> ${m}`).join("\n")
        expect(extractSkillMentionTokens(quotedDoc)).toEqual([])
      }
    )
  )

  propTest(
    "arbitrary ALL_CAPS env vars, positional params, and currency/unit amounts never produce plain mentions",
    property(
      gen.array(
        gen.oneOf(
          allCapsEnvVarGen,
          currencyOrNumberGen,
          gen.int({ min: 0, max: 9 }).map((d) => `$${d}`),
          gen.constantFrom("$ARGUMENTS", "$HOME", "$PATH", "$SSH_CONNECTION", "$NODE_OPTIONS")
        ),
        { minLength: 1, maxLength: 20 }
      ),
      gen.constantFrom(" ", ", ", "; ", "\n", " — "),
      (nonSkillTokens, sep) => {
        const prompt = nonSkillTokens.join(sep)
        expect(extractSkillMentionTokens(prompt)).toEqual([])
      }
    )
  )

  propTest(
    "formatSkillMentionInsertion(skill, catalog) round-trips unambiguously to that exact skill for every catalog configuration",
    property(
      gen.array(
        gen.record({
          name: gen.oneOf(
            gen.constantFrom("verify", "deploy", "simplify", "MY_UPPER_SKILL", "2fa-check"),
            validPlainSlugGen
          ),
          skillPath: skillPathGen,
          enabled: gen.bool(),
          userInvocable: gen.bool()
        }),
        { minLength: 1, maxLength: 10 }
      ),
      gen.int({ min: 0, max: 50 }),
      (rawSpecs, rawPickIdx, cx) => {
        // Ensure unique paths per entry and at least one enabled + userInvocable skill
        const catalog: Array<MentionableSkill> = rawSpecs.map((spec, idx) =>
          makeSkill(
            spec.name,
            spec.skillPath.startsWith("<bundled>:")
              ? `<bundled>:${spec.name}-${idx}/SKILL.md`
              : `${spec.skillPath.slice(0, -"/SKILL.md".length)}-${idx}/SKILL.md`,
            {
              enabled: idx === 0 ? true : spec.enabled,
              userInvocable: idx === 0 ? true : spec.userInvocable
            }
          )
        )

        const eligible = catalog.filter((s) => s.enabled !== false && s.userInvocable !== false)
        const target = eligible[rawPickIdx % eligible.length]!
        const sameNameCount = eligible.filter(
          (s) => s.name.toLowerCase() === target.name.toLowerCase()
        ).length
        cx.collect(sameNameCount > 1 ? "duplicate-name-disambiguated" : "unique-name")

        const inserted = formatSkillMentionInsertion(target, catalog)
        expect(inserted.endsWith(" ")).toBe(true)
        if (sameNameCount === 1 && isValidPlainSkillSlug(target.name)) {
          expect(inserted).toBe(`$${target.name} `)
        } else {
          expect(inserted).toBe(`[$${target.name}](${toSkillMentionUri(target.skillPath)}) `)
        }

        const resolved = resolveSkillMentions(`Please execute ${inserted}on src/index.ts`, catalog)
        expect(resolved.ambiguous).toEqual([])
        expect(resolved.resolved).toHaveLength(1)
        expect(resolved.resolved[0]?.skill).toBe(target)
      }
    )
  )

  propTest(
    "multi-mention resolution preserves first-mention order, deduplicates canonically, and never guesses on ambiguous names",
    property(
      gen.array(
        gen.constantFrom("alpha", "beta", "gamma", "delta"),
        { minLength: 1, maxLength: 8 }
      ),
      gen.bool(),
      gen.bool(),
      (mentionSequence, betaIsDuplicate, gammaInMcp) => {
        const alpha = makeSkill("alpha", "/repo/alpha/SKILL.md")
        const beta1 = makeSkill("beta", "/repo/beta-1/SKILL.md")
        const beta2 = makeSkill("beta", "/repo/beta-2/SKILL.md")
        const gamma = makeSkill("gamma", "/repo/gamma/SKILL.md")
        const delta = makeSkill("delta", "<bundled>:delta/SKILL.md")

        const catalog = betaIsDuplicate
          ? [alpha, beta1, beta2, gamma, delta]
          : [alpha, beta1, gamma, delta]
        const mcpConnectorSlugs = gammaInMcp ? new Set(["gamma"]) : new Set<string>()

        const prompt = mentionSequence.map((name) => `$${name}`).join(" then ")
        const result = resolveSkillMentions(prompt, catalog, { mcpConnectorSlugs })

        // Expected unambiguous plain skills in first-mention order
        const expectedNames: Array<string> = []
        for (const name of mentionSequence) {
          if (name === "beta" && betaIsDuplicate) continue
          if (name === "gamma" && gammaInMcp) continue
          if (!expectedNames.includes(name)) {
            expectedNames.push(name)
          }
        }

        expect(result.resolved.map((r) => r.skill.name)).toEqual(expectedNames)

        if (betaIsDuplicate && mentionSequence.includes("beta")) {
          expect(result.ambiguous).toHaveLength(1)
          expect(result.ambiguous[0]?.name).toBe("beta")
          expect(result.ambiguous[0]?.candidates).toEqual([beta1, beta2])
        } else {
          expect(result.ambiguous).toEqual([])
        }
      }
    )
  )
})
