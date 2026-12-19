/**
 * Curated bundled meta-skill: `skill-installer` (#14877 CS-08).
 *
 * Provides strict, security-gated instructions and pure deterministic validation
 * helpers for staging, auditing, and installing skills from GitHub repositories
 * or local directories into `~/.agents/skills/<slug>` or `<repo>/.agents/skills/<slug>`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { DiscoveredSkillEntry } from "../discovery.ts"

export const SKILL_INSTALLER_SKILL_NAME = "skill-installer" as const
export const SKILL_INSTALLER_SKILL_PATH = "<bundled>:skill-installer/SKILL.md" as const
export const SKILL_INSTALLER_SKILL_DESCRIPTION =
  "Safely stage, audit, and install skills from GitHub repositories or local folders into ~/.agents/skills or <repo>/.agents/skills."

export const SKILL_INSTALLER_SKILL_ENTRY: DiscoveredSkillEntry = {
  name: SKILL_INSTALLER_SKILL_NAME,
  description: SKILL_INSTALLER_SKILL_DESCRIPTION,
  skillPath: SKILL_INSTALLER_SKILL_PATH,
  realPath: SKILL_INSTALLER_SKILL_PATH,
  scope: "global",
  source: "bundled",
  sourceDir: "<bundled>",
  whenToUse:
    "When installing, importing, or auditing a third-party or shared skill from GitHub (owner/repo[/path]) or a local folder into ~/.agents/skills or <repo>/.agents/skills.",
  argumentHint: "<owner/repo[/path] | github-url | local-dir> [--global|--workspace]",
  context: "inline",
  userInvocable: true
}

export const SKILL_SLUG_REGEX = /^[a-z0-9][a-z0-9._-]{0,63}$/

const GITHUB_OWNER_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const GITHUB_REPO_REGEX = /^[A-Za-z0-9._-]{1,100}$/
const GITHUB_REF_REGEX = /^[A-Za-z0-9._-]{1,128}$/
const CONTROL_OR_SPACE_REGEX = /[\x00-\x20\x7f]/
const ENCODED_TRAVERSAL_REGEX = /%(?:2e|2f|5c|00)/i

export function isValidSkillSlug(slug: string): boolean {
  if (typeof slug !== "string" || slug.length === 0) return false
  if (slug.includes("..") || slug.endsWith(".")) return false
  return SKILL_SLUG_REGEX.test(slug)
}

export type GitHubSkillSpecErrorReason =
  | "empty_spec"
  | "unsupported_url"
  | "invalid_repo_coords"
  | "invalid_ref"
  | "path_traversal"
  | "invalid_slug"

export type GitHubSkillSpecParseResult =
  | {
      readonly ok: true
      readonly owner: string
      readonly repo: string
      readonly canonicalRepo: string
      readonly ref?: string | undefined
      readonly skillSubpath?: string | undefined
      readonly derivedSlug: string
      readonly cloneHttpsUrl: string
    }
  | {
      readonly ok: false
      readonly reason: GitHubSkillSpecErrorReason
      readonly message: string
    }

function validateRepoCoords(
  owner: string,
  rawRepo: string
):
  | { readonly ok: true; readonly owner: string; readonly repo: string }
  | { readonly ok: false; readonly reason: "invalid_repo_coords"; readonly message: string } {
  const repo = rawRepo.endsWith(".git") ? rawRepo.slice(0, -4) : rawRepo
  if (
    !GITHUB_OWNER_REGEX.test(owner) ||
    owner.startsWith("-") ||
    !GITHUB_REPO_REGEX.test(repo) ||
    repo.startsWith("-") ||
    repo === "." ||
    repo === ".."
  ) {
    return {
      ok: false,
      reason: "invalid_repo_coords",
      message: `Invalid GitHub repository coordinates '${owner}/${rawRepo}'.`
    }
  }
  return { ok: true, owner, repo }
}

function validateGitRef(
  rawRef: string
):
  | { readonly ok: true; readonly ref: string }
  | { readonly ok: false; readonly reason: "invalid_ref" | "path_traversal"; readonly message: string } {
  if (rawRef.includes("..") || rawRef === ".") {
    return {
      ok: false,
      reason: "path_traversal",
      message: `Unsafe traversal token in Git ref '${rawRef}'.`
    }
  }
  if (
    rawRef.length === 0 ||
    rawRef.startsWith("-") ||
    rawRef.endsWith(".lock") ||
    !GITHUB_REF_REGEX.test(rawRef)
  ) {
    return {
      ok: false,
      reason: "invalid_ref",
      message: `Invalid or unsafe Git ref '${rawRef}'.`
    }
  }
  return { ok: true, ref: rawRef }
}

function normalizeAndValidateSubpath(
  rawSegments: ReadonlyArray<string>
):
  | { readonly ok: true; readonly skillSubpath?: string | undefined }
  | { readonly ok: false; readonly reason: "path_traversal"; readonly message: string } {
  const segments = [...rawSegments]
  if (segments.length > 0 && segments[segments.length - 1]?.toLowerCase() === "skill.md") {
    segments.pop()
  }
  for (const seg of segments) {
    if (
      seg.length === 0 ||
      seg === "." ||
      seg === ".." ||
      seg.includes("..") ||
      seg.includes("\\") ||
      seg.startsWith("-")
    ) {
      return {
        ok: false,
        reason: "path_traversal",
        message: `Unsafe or disallowed path segment '${seg}' in skill subpath.`
      }
    }
  }
  const joined = segments.join("/")
  return {
    ok: true,
    ...(joined.length > 0 ? { skillSubpath: joined } : {})
  }
}

/**
 * Deterministically parse and validate a GitHub skill specification:
 * - `owner/repo`
 * - `owner/repo/path/to/skill` (or `owner/repo@ref/path/to/skill`)
 * - `https://github.com/owner/repo`
 * - `https://github.com/owner/repo/tree/<ref>[/<path>]`
 * - `https://github.com/owner/repo/blob/<ref>/<path>/SKILL.md`
 */
export function parseGitHubSkillSpec(rawSpec: string): GitHubSkillSpecParseResult {
  const trimmed = rawSpec.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: "empty_spec", message: "GitHub skill specification cannot be empty." }
  }
  if (CONTROL_OR_SPACE_REGEX.test(trimmed)) {
    return {
      ok: false,
      reason: "invalid_repo_coords",
      message: "GitHub skill specification must not contain whitespace or control characters."
    }
  }
  if (trimmed.includes("\\") || ENCODED_TRAVERSAL_REGEX.test(trimmed)) {
    return {
      ok: false,
      reason: "path_traversal",
      message: "Backslashes and percent-encoded path traversal sequences are forbidden."
    }
  }

  let owner: string
  let rawRepo: string
  let ref: string | undefined
  let pathSegments: ReadonlyArray<string>

  if (trimmed.includes("://") || trimmed.startsWith("git@") || trimmed.startsWith("ssh:")) {
    if (!trimmed.startsWith("https://")) {
      return {
        ok: false,
        reason: "unsupported_url",
        message: "Only HTTPS https://github.com/... URLs or owner/repo[/path] specs are supported."
      }
    }
    // Inspect raw path before `new URL()` collapses `/../` or `/./` segments!
    const afterScheme = trimmed.slice("https://".length)
    const slashIdx = afterScheme.indexOf("/")
    const rawHostPart = slashIdx === -1 ? afterScheme : afterScheme.slice(0, slashIdx)
    const rawPathPart = slashIdx === -1 ? "" : afterScheme.slice(slashIdx)
    if (
      rawHostPart.includes("@") ||
      rawHostPart.includes(":") ||
      rawHostPart.toLowerCase() !== "github.com"
    ) {
      return {
        ok: false,
        reason: "unsupported_url",
        message: `Unsupported GitHub host '${rawHostPart}'; expected github.com over HTTPS.`
      }
    }
    if (rawPathPart.includes("?") || rawPathPart.includes("#")) {
      return {
        ok: false,
        reason: "unsupported_url",
        message: "Query strings and URL fragments are not permitted in GitHub skill URLs."
      }
    }
    if (rawPathPart.includes("//")) {
      return {
        ok: false,
        reason: "path_traversal",
        message: "Empty path segments ('//') are not permitted in GitHub skill URLs."
      }
    }
    const stripped = rawPathPart.replace(/^\/+|\/+$/g, "")
    const rawParts = stripped.length === 0 ? [] : stripped.split("/")
    for (const part of rawParts) {
      if (part === "." || part === ".." || part.includes("..")) {
        return {
          ok: false,
          reason: "path_traversal",
          message: "Path traversal segments ('.' or '..') are forbidden in GitHub skill URLs."
        }
      }
    }
    let parsedUrl: URL
    try {
      parsedUrl = new URL(trimmed)
    } catch {
      return { ok: false, reason: "unsupported_url", message: `Malformed URL '${trimmed}'.` }
    }
    if (
      parsedUrl.protocol !== "https:" ||
      parsedUrl.hostname.toLowerCase() !== "github.com" ||
      parsedUrl.username !== "" ||
      parsedUrl.password !== "" ||
      parsedUrl.port !== ""
    ) {
      return {
        ok: false,
        reason: "unsupported_url",
        message: "Only unauthenticated https://github.com/... URLs are supported."
      }
    }
    if (rawParts.length < 2) {
      return {
        ok: false,
        reason: "invalid_repo_coords",
        message: "GitHub URL must include at least '<owner>/<repo>'."
      }
    }
    owner = rawParts[0]!
    rawRepo = rawParts[1]!
    const rest = rawParts.slice(2)
    if (rest.length === 0) {
      pathSegments = []
    } else if (rest[0] === "tree" || rest[0] === "blob") {
      const candidateRef = rest[1]
      if (candidateRef === undefined) {
        return {
          ok: false,
          reason: "invalid_ref",
          message: "GitHub tree/blob URL is missing a branch, tag, or commit ref."
        }
      }
      const checkedRef = validateGitRef(candidateRef)
      if (!checkedRef.ok) return checkedRef
      ref = checkedRef.ref
      pathSegments = rest.slice(2)
      if (
        rest[0] === "blob" &&
        (pathSegments.length === 0 ||
          pathSegments[pathSegments.length - 1]?.toLowerCase() !== "skill.md")
      ) {
        return {
          ok: false,
          reason: "unsupported_url",
          message: "GitHub blob URLs must point to SKILL.md (or use a /tree/<ref>/<skill-dir> URL)."
        }
      }
    } else {
      return {
        ok: false,
        reason: "unsupported_url",
        message: `Unsupported GitHub URL route '/${rest[0]}'; use /tree/<ref>/<path> or owner/repo[/path].`
      }
    }
  } else {
    if (trimmed.startsWith("/") || trimmed.startsWith(".") || trimmed.includes("//")) {
      return {
        ok: false,
        reason: trimmed.includes("..") ? "path_traversal" : "invalid_repo_coords",
        message: `Invalid GitHub shorthand '${trimmed}'.`
      }
    }
    const clean = trimmed.replace(/\/+$/, "")
    const parts = clean.split("/")
    if (parts.length < 2) {
      return {
        ok: false,
        reason: "invalid_repo_coords",
        message: `Expected 'owner/repo' or 'owner/repo/path/to/skill', got '${trimmed}'.`
      }
    }
    owner = parts[0]!
    const repoToken = parts[1]!
    const atIdx = repoToken.indexOf("@")
    if (atIdx !== -1) {
      rawRepo = repoToken.slice(0, atIdx)
      const rawRef = repoToken.slice(atIdx + 1)
      const checkedRef = validateGitRef(rawRef)
      if (!checkedRef.ok) return checkedRef
      ref = checkedRef.ref
    } else {
      rawRepo = repoToken
    }
    pathSegments = parts.slice(2)
  }

  const checkedRepo = validateRepoCoords(owner, rawRepo)
  if (!checkedRepo.ok) return checkedRepo

  const checkedPath = normalizeAndValidateSubpath(pathSegments)
  if (!checkedPath.ok) return checkedPath

  const leafSegment =
    checkedPath.skillSubpath !== undefined
      ? checkedPath.skillSubpath.split("/").pop()!
      : checkedRepo.repo
  const derivedSlug = leafSegment.toLowerCase()
  if (!isValidSkillSlug(derivedSlug)) {
    return {
      ok: false,
      reason: "invalid_slug",
      message: `Derived skill name '${derivedSlug}' does not match required slug format [a-z0-9][a-z0-9._-]*.`
    }
  }

  return {
    ok: true,
    owner: checkedRepo.owner,
    repo: checkedRepo.repo,
    canonicalRepo: `${checkedRepo.owner}/${checkedRepo.repo}`,
    ...(ref !== undefined ? { ref } : {}),
    ...(checkedPath.skillSubpath !== undefined ? { skillSubpath: checkedPath.skillSubpath } : {}),
    derivedSlug,
    cloneHttpsUrl: `https://github.com/${checkedRepo.owner}/${checkedRepo.repo}.git`
  }
}

export type SkillInstallScope = "global" | "workspace"

export interface ResolveSkillInstallTargetOptions {
  readonly skillSlug: string
  readonly scope: SkillInstallScope
  readonly homeDir?: string | undefined
  readonly workspaceDir?: string | undefined
  readonly overwrite?: boolean | undefined
}

export type SkillInstallTargetErrorReason =
  | "missing_base_dir"
  | "path_traversal"
  | "invalid_slug"
  | "symlink_escape"
  | "target_exists"

export type SkillInstallTargetResult =
  | {
      readonly ok: true
      readonly scope: SkillInstallScope
      readonly skillsRoot: string
      readonly targetDir: string
      readonly skillMdPath: string
      readonly willOverwrite: boolean
    }
  | {
      readonly ok: false
      readonly reason: SkillInstallTargetErrorReason
      readonly message: string
      readonly targetDir?: string | undefined
      readonly skillsRoot?: string | undefined
    }

function resolveRealPathThroughNearestExistingAncestor(absPath: string): string {
  const resolved = path.resolve(absPath)
  const tailSegments: Array<string> = []
  let current = resolved
  while (true) {
    try {
      const realExisting = fs.realpathSync(current)
      return tailSegments.length > 0
        ? path.join(realExisting, ...tailSegments.reverse())
        : realExisting
    } catch {
      const parent = path.dirname(current)
      if (parent === current) {
        return resolved
      }
      tailSegments.push(path.basename(current))
      current = parent
    }
  }
}

function lstatIfPresent(targetPath: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(targetPath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return undefined
    }
    throw err
  }
}

function isStrictlyInsideRealDir(candidateReal: string, parentReal: string): boolean {
  const rel = path.relative(parentReal, candidateReal)
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
}

/**
 * Validate and resolve an installation target inside `~/.agents/skills/<slug>`
 * or `<repo>/.agents/skills/<slug>`. Rejects `..` path traversal, invalid slugs,
 * symlink escapes on `.agents`, `.agents/skills`, or `<slug>`, and silent overwrites
 * when the target already exists unless `overwrite: true` is explicitly passed.
 */
export function resolveSafeSkillInstallTarget(
  options: ResolveSkillInstallTargetOptions
): SkillInstallTargetResult {
  const rawSlug = options.skillSlug
  if (
    rawSlug.includes("..") ||
    rawSlug.includes("/") ||
    rawSlug.includes("\\") ||
    rawSlug.includes("\0")
  ) {
    return {
      ok: false,
      reason: "path_traversal",
      message: `Skill slug '${rawSlug}' contains forbidden path separator or '..' traversal characters.`
    }
  }
  if (!isValidSkillSlug(rawSlug)) {
    return {
      ok: false,
      reason: "invalid_slug",
      message: `Skill slug '${rawSlug}' must match ^[a-z0-9][a-z0-9._-]{0,63}$ without '..'.`
    }
  }

  const rawBase =
    options.scope === "global"
      ? (options.homeDir?.trim() || os.homedir())
      : (options.workspaceDir?.trim() ?? "")
  if (rawBase.length === 0) {
    return {
      ok: false,
      reason: "missing_base_dir",
      message:
        options.scope === "workspace"
          ? "workspaceDir is required when resolving a workspace skill install target."
          : "homeDir is required when resolving a global skill install target."
    }
  }

  const baseDir = path.resolve(rawBase)
  const dotAgentsDir = path.resolve(baseDir, ".agents")
  const skillsRoot = path.resolve(dotAgentsDir, "skills")
  const targetDir = path.resolve(skillsRoot, rawSlug)

  const lexicalRel = path.relative(skillsRoot, targetDir)
  if (lexicalRel !== rawSlug || lexicalRel.startsWith("..") || path.isAbsolute(lexicalRel)) {
    return {
      ok: false,
      reason: "path_traversal",
      message: `Target directory '${targetDir}' escapes skills root '${skillsRoot}'.`,
      skillsRoot,
      targetDir
    }
  }

  const realBaseDir = resolveRealPathThroughNearestExistingAncestor(baseDir)

  const dotAgentsLstat = lstatIfPresent(dotAgentsDir)
  if (dotAgentsLstat !== undefined) {
    let realDotAgents: string
    try {
      realDotAgents = fs.realpathSync(dotAgentsDir)
    } catch {
      return {
        ok: false,
        reason: "symlink_escape",
        message: `'.agents' directory '${dotAgentsDir}' is a broken or unreadable symlink.`,
        skillsRoot,
        targetDir
      }
    }
    if (!isStrictlyInsideRealDir(realDotAgents, realBaseDir)) {
      return {
        ok: false,
        reason: "symlink_escape",
        message: `'.agents' directory '${dotAgentsDir}' resolves outside base directory '${realBaseDir}'.`,
        skillsRoot,
        targetDir
      }
    }
  }

  let realSkillsRoot = path.join(realBaseDir, ".agents", "skills")
  const skillsRootLstat = lstatIfPresent(skillsRoot)
  if (skillsRootLstat !== undefined) {
    try {
      realSkillsRoot = fs.realpathSync(skillsRoot)
    } catch {
      return {
        ok: false,
        reason: "symlink_escape",
        message: `Skills root '${skillsRoot}' is a broken or unreadable symlink.`,
        skillsRoot,
        targetDir
      }
    }
    if (!isStrictlyInsideRealDir(realSkillsRoot, realBaseDir)) {
      return {
        ok: false,
        reason: "symlink_escape",
        message: `Skills root '${skillsRoot}' resolves outside base directory '${realBaseDir}'.`,
        skillsRoot,
        targetDir
      }
    }
  }

  const targetLstat = lstatIfPresent(targetDir)
  if (targetLstat !== undefined) {
    if (targetLstat.isSymbolicLink()) {
      return {
        ok: false,
        reason: "symlink_escape",
        message: `Refusing to install over symbolic link at '${targetDir}'.`,
        skillsRoot,
        targetDir
      }
    }
    let realTarget: string
    try {
      realTarget = fs.realpathSync(targetDir)
    } catch {
      return {
        ok: false,
        reason: "symlink_escape",
        message: `Existing target '${targetDir}' cannot be safely resolved.`,
        skillsRoot,
        targetDir
      }
    }
    if (!isStrictlyInsideRealDir(realTarget, realSkillsRoot)) {
      return {
        ok: false,
        reason: "symlink_escape",
        message: `Existing target '${targetDir}' resolves outside '${realSkillsRoot}'.`,
        skillsRoot,
        targetDir
      }
    }
    if (options.overwrite !== true) {
      return {
        ok: false,
        reason: "target_exists",
        message: `Skill directory '${targetDir}' already exists; confirm overwrite explicitly before replacing.`,
        skillsRoot,
        targetDir
      }
    }
    return {
      ok: true,
      scope: options.scope,
      skillsRoot,
      targetDir,
      skillMdPath: path.join(targetDir, "SKILL.md"),
      willOverwrite: true
    }
  }

  return {
    ok: true,
    scope: options.scope,
    skillsRoot,
    targetDir,
    skillMdPath: path.join(targetDir, "SKILL.md"),
    willOverwrite: false
  }
}

export interface SkillDynamicDirective {
  readonly line: number
  readonly command: string
  readonly raw: string
}

/**
 * Scan Markdown text for dynamic shell preprocessing directives (`` !`command` ``).
 * Detects single-backtick `!` directives both inline and inside fenced blocks,
 * while ignoring escaped `\!` and multi-backtick code spans (e.g. `` `` !`cmd` `` ``).
 */
export function scanSkillMarkdownDirectives(
  markdown: string
): ReadonlyArray<SkillDynamicDirective> {
  const directives: Array<SkillDynamicDirective> = []
  const lines = markdown.replace(/\r\n/g, "\n").split("\n")

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx]!
    const trimmed = line.trimStart()
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      continue
    }

    let i = 0
    while (i < line.length) {
      if (line[i] !== "`") {
        i += 1
        continue
      }
      let runLen = 1
      while (i + runLen < line.length && line[i + runLen] === "`") {
        runLen += 1
      }

      if (runLen >= 2) {
        // Advance past matching multi-backtick inline code span
        let cursor = i + runLen
        let closed = false
        while (cursor < line.length) {
          if (line[cursor] !== "`") {
            cursor += 1
            continue
          }
          let closeLen = 1
          while (cursor + closeLen < line.length && line[cursor + closeLen] === "`") {
            closeLen += 1
          }
          if (closeLen === runLen) {
            i = cursor + closeLen
            closed = true
            break
          }
          cursor += closeLen
        }
        if (!closed) break
        continue
      }

      // Single backtick span (`runLen === 1`)
      let closeIdx = -1
      let scan = i + 1
      while (scan < line.length) {
        if (line[scan] !== "`") {
          scan += 1
          continue
        }
        let closeRun = 1
        while (scan + closeRun < line.length && line[scan + closeRun] === "`") {
          closeRun += 1
        }
        if (closeRun === 1) {
          closeIdx = scan
          break
        }
        scan += closeRun
      }

      if (closeIdx === -1) {
        break
      }

      const precededByBang = i > 0 && line[i - 1] === "!" && (i < 2 || line[i - 2] !== "\\")
      if (precededByBang) {
        const command = line.slice(i + 1, closeIdx).trim()
        if (command.length > 0) {
          directives.push({
            line: lineIdx + 1,
            command,
            raw: line.slice(i - 1, closeIdx + 1)
          })
        }
      }
      i = closeIdx + 1
    }
  }

  return directives
}

export interface StagedScriptEntry {
  readonly relativePath: string
  readonly executable: boolean
  readonly sizeBytes: number
  readonly shebang?: string | undefined
}

export interface StagedSkillSecurityAudit {
  readonly ok: boolean
  readonly stagedDir: string
  readonly skillName?: string | undefined
  readonly description?: string | undefined
  readonly hasSkillMd: boolean
  readonly hasOpenAiYaml: boolean
  readonly dynamicDirectives: ReadonlyArray<SkillDynamicDirective>
  readonly scripts: ReadonlyArray<StagedScriptEntry>
  readonly untrustedInstallHooks: ReadonlyArray<string>
  readonly symlinkEscapes: ReadonlyArray<string>
  readonly hasFrontmatterHooks: boolean
  readonly mcpDependencies: ReadonlyArray<string>
  readonly requiresExplicitReview: boolean
  readonly blockingIssues: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
}

const SCRIPT_EXTENSIONS = new Set([
  ".sh",
  ".bash",
  ".zsh",
  ".py",
  ".rb",
  ".pl",
  ".ps1",
  ".bat",
  ".cmd",
  ".mjs",
  ".cjs",
  ".js",
  ".ts"
])

const UNTRUSTED_INSTALLER_FILENAMES = new Set([
  "install.sh",
  "setup.py",
  "setup.cfg",
  "postinstall.sh",
  "postinstall.js",
  "postinstall.mjs",
  "preinstall.sh",
  "makefile"
])

function stripYamlQuotes(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function readFirstShebangLine(filePath: string): string | undefined {
  try {
    const fd = fs.openSync(filePath, "r")
    try {
      const buf = Buffer.alloc(160)
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0)
      if (bytesRead < 2) return undefined
      const head = buf.subarray(0, bytesRead).toString("utf8")
      if (!head.startsWith("#!")) return undefined
      const nl = head.indexOf("\n")
      return (nl === -1 ? head : head.slice(0, nl)).trim()
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return undefined
  }
}

function inspectStagedFrontmatter(rawSkillMd: string): {
  readonly hasFrontmatter: boolean
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly hasHooks: boolean
} {
  const normalized = rawSkillMd.charCodeAt(0) === 0xfeff ? rawSkillMd.slice(1) : rawSkillMd
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized)
  if (!match) {
    return { hasFrontmatter: false, hasHooks: false }
  }
  const yaml = match[1]!
  let name: string | undefined
  let description: string | undefined
  let hasHooks = false
  for (const rawLine of yaml.replace(/\r\n/g, "\n").split("\n")) {
    if (!rawLine || rawLine.startsWith(" ") || rawLine.startsWith("\t") || rawLine.startsWith("#")) {
      continue
    }
    const colon = rawLine.indexOf(":")
    if (colon <= 0) continue
    const key = rawLine.slice(0, colon).trim()
    const val = stripYamlQuotes(rawLine.slice(colon + 1))
    if (key === "name" && val.length > 0) name = val
    else if (key === "description" && val.length > 0) description = val
    else if (key === "hooks") hasHooks = true
  }
  return {
    hasFrontmatter: true,
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    hasHooks
  }
}

function inspectStagedOpenAiYaml(
  yamlText: string
): {
  readonly invalidIconPaths: ReadonlyArray<string>
  readonly invalidBrandColor?: string | undefined
  readonly mcpDependencies: ReadonlyArray<string>
} {
  const invalidIconPaths: Array<string> = []
  const mcpDependencies: Array<string> = []
  let invalidBrandColor: string | undefined
  let sawMcpType = false

  for (const rawLine of yamlText.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue
    const normalizedLine = trimmed.startsWith("- ") ? trimmed.slice(2).trim() : trimmed
    const colon = normalizedLine.indexOf(":")
    if (colon <= 0) continue
    const key = normalizedLine.slice(0, colon).trim()
    const val = stripYamlQuotes(normalizedLine.slice(colon + 1))
    if ((key === "icon_small" || key === "icon_large") && val.length > 0) {
      if (
        val.includes("..") ||
        val.includes("\\") ||
        val.startsWith("/") ||
        /^[A-Za-z][A-Za-z0-9+.-]*:/.test(val)
      ) {
        invalidIconPaths.push(`${key}: ${val}`)
      }
    } else if (key === "brand_color" && val.length > 0) {
      if (!/^#[0-9A-Fa-f]{6}$/.test(val)) {
        invalidBrandColor = val
      }
    } else if (key === "type" && val.toLowerCase() === "mcp") {
      sawMcpType = true
    } else if (key === "value" && val.length > 0 && sawMcpType) {
      mcpDependencies.push(val)
      sawMcpType = false
    }
  }

  return {
    invalidIconPaths,
    ...(invalidBrandColor !== undefined ? { invalidBrandColor } : {}),
    mcpDependencies
  }
}

/**
 * Audit a staged skill directory BEFORE copying/moving it into `~/.agents/skills`
 * or `<repo>/.agents/skills`. Never executes any file inside `stagedDir`.
 */
export function auditStagedSkillDirectory(stagedDir: string): StagedSkillSecurityAudit {
  const resolvedDir = path.resolve(stagedDir)
  const blockingIssues: Array<string> = []
  const warnings: Array<string> = []
  const scripts: Array<StagedScriptEntry> = []
  const untrustedInstallHooks: Array<string> = []
  const symlinkEscapes: Array<string> = []

  const rootStat = lstatIfPresent(resolvedDir)
  if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    return {
      ok: false,
      stagedDir: resolvedDir,
      hasSkillMd: false,
      hasOpenAiYaml: false,
      dynamicDirectives: [],
      scripts: [],
      untrustedInstallHooks: [],
      symlinkEscapes: rootStat?.isSymbolicLink() ? ["."] : [],
      hasFrontmatterHooks: false,
      mcpDependencies: [],
      requiresExplicitReview: false,
      blockingIssues: [
        rootStat?.isSymbolicLink()
          ? `Staged skill root '${resolvedDir}' must not be a symbolic link.`
          : `Staged skill directory '${resolvedDir}' does not exist or is not a directory.`
      ],
      warnings: []
    }
  }

  const realStagedDir = fs.realpathSync(resolvedDir)
  const MAX_SCANNED_ENTRIES = 500
  let scannedCount = 0

  const walk = (currentDir: string): void => {
    if (scannedCount >= MAX_SCANNED_ENTRIES) return
    const entries = fs.readdirSync(currentDir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.name === ".git") continue
      scannedCount += 1
      if (scannedCount > MAX_SCANNED_ENTRIES) {
        warnings.push(`Staged directory exceeds ${MAX_SCANNED_ENTRIES} files; audit truncated.`)
        return
      }
      const fullPath = path.join(currentDir, entry.name)
      const relPosix = path.relative(resolvedDir, fullPath).replace(/\\/g, "/")
      const entryStat = lstatIfPresent(fullPath)
      if (!entryStat) continue

      if (entryStat.isSymbolicLink()) {
        let targetReal: string | undefined
        try {
          targetReal = fs.realpathSync(fullPath)
        } catch {
          targetReal = undefined
        }
        if (!targetReal || !isStrictlyInsideRealDir(targetReal, realStagedDir)) {
          symlinkEscapes.push(relPosix)
          blockingIssues.push(
            `Symbolic link '${relPosix}' points outside the staged skill directory or is broken.`
          )
        }
        continue
      }

      if (entryStat.isDirectory()) {
        walk(fullPath)
        continue
      }

      if (!entryStat.isFile()) continue

      const lowerBase = entry.name.toLowerCase()
      if (UNTRUSTED_INSTALLER_FILENAMES.has(lowerBase)) {
        untrustedInstallHooks.push(relPosix)
        warnings.push(
          `Untrusted installer entrypoint '${relPosix}' present — never execute repository install scripts.`
        )
      } else if (lowerBase === "package.json") {
        try {
          const parsedPkg = JSON.parse(fs.readFileSync(fullPath, "utf8")) as {
            readonly scripts?: Readonly<Record<string, unknown>>
          }
          const lifecycleKeys = ["preinstall", "install", "postinstall"].filter(
            (k) => typeof parsedPkg.scripts?.[k] === "string"
          )
          if (lifecycleKeys.length > 0) {
            untrustedInstallHooks.push(`${relPosix} (${lifecycleKeys.join(", ")})`)
            warnings.push(
              `'${relPosix}' defines npm lifecycle hooks (${lifecycleKeys.join(", ")}) — never run package install without --ignore-scripts.`
            )
          }
        } catch {
          // Ignore malformed package.json during static scan
        }
      }

      const inScriptsDir = relPosix.startsWith("scripts/")
      const ext = path.extname(lowerBase)
      const isExecutableBit = process.platform !== "win32" && (entryStat.mode & 0o111) !== 0
      const shebang = readFirstShebangLine(fullPath)
      if (inScriptsDir || SCRIPT_EXTENSIONS.has(ext) || isExecutableBit || shebang !== undefined) {
        scripts.push({
          relativePath: relPosix,
          executable: isExecutableBit,
          sizeBytes: entryStat.size,
          ...(shebang !== undefined ? { shebang } : {})
        })
      }
    }
  }

  walk(resolvedDir)

  if (scripts.length > 0) {
    warnings.push(
      `Staged skill bundles ${scripts.length} script/executable file(s): ${scripts.map((s) => s.relativePath).join(", ")}.`
    )
  }

  const skillMdPath = path.join(resolvedDir, "SKILL.md")
  const skillMdStat = lstatIfPresent(skillMdPath)
  const hasSkillMd = Boolean(skillMdStat && skillMdStat.isFile() && !skillMdStat.isSymbolicLink())

  let skillName: string | undefined
  let description: string | undefined
  let hasFrontmatterHooks = false
  let dynamicDirectives: ReadonlyArray<SkillDynamicDirective> = []

  if (!hasSkillMd) {
    blockingIssues.push("Missing required regular file 'SKILL.md' at the root of the staged skill.")
  } else {
    const rawSkillMd = fs.readFileSync(skillMdPath, "utf8")
    const fm = inspectStagedFrontmatter(rawSkillMd)
    hasFrontmatterHooks = fm.hasHooks
    skillName = fm.name
    description = fm.description
    if (!fm.hasFrontmatter) {
      blockingIssues.push("'SKILL.md' is missing leading YAML frontmatter ('---' ... '---').")
    } else {
      if (!skillName) {
        blockingIssues.push("'SKILL.md' frontmatter is missing a non-empty 'name' field.")
      } else if (!isValidSkillSlug(skillName)) {
        blockingIssues.push(
          `'SKILL.md' frontmatter name '${skillName}' must match ^[a-z0-9][a-z0-9._-]{0,63}$ without '..'.`
        )
      }
      if (!description) {
        warnings.push("'SKILL.md' frontmatter has an empty 'description' field.")
      }
    }
    if (hasFrontmatterHooks) {
      warnings.push("'SKILL.md' frontmatter declares session hooks — review hook commands carefully.")
    }
    dynamicDirectives = scanSkillMarkdownDirectives(rawSkillMd)
    for (const dir of dynamicDirectives) {
      warnings.push(
        `Dynamic shell directive on SKILL.md line ${dir.line}: ${dir.raw}`
      )
    }
  }

  const openAiYamlPath = path.join(resolvedDir, "agents", "openai.yaml")
  const openAiStat = lstatIfPresent(openAiYamlPath)
  const hasOpenAiYaml = Boolean(openAiStat && openAiStat.isFile() && !openAiStat.isSymbolicLink())
  let mcpDependencies: ReadonlyArray<string> = []

  if (hasOpenAiYaml) {
    const rawYaml = fs.readFileSync(openAiYamlPath, "utf8")
    const yamlAudit = inspectStagedOpenAiYaml(rawYaml)
    mcpDependencies = yamlAudit.mcpDependencies
    for (const badIcon of yamlAudit.invalidIconPaths) {
      blockingIssues.push(
        `Invalid icon path in agents/openai.yaml (${badIcon}); icons must resolve relatively inside the skill directory without '..'.`
      )
    }
    if (yamlAudit.invalidBrandColor !== undefined) {
      warnings.push(
        `agents/openai.yaml brand_color '${yamlAudit.invalidBrandColor}' is not a #RRGGBB hex string.`
      )
    }
    if (mcpDependencies.length > 0) {
      warnings.push(
        `agents/openai.yaml declares MCP server dependencies: ${mcpDependencies.join(", ")}.`
      )
    }
  }

  const requiresExplicitReview =
    dynamicDirectives.length > 0 ||
    scripts.length > 0 ||
    untrustedInstallHooks.length > 0 ||
    hasFrontmatterHooks ||
    mcpDependencies.length > 0

  return {
    ok: blockingIssues.length === 0,
    stagedDir: resolvedDir,
    ...(skillName !== undefined ? { skillName } : {}),
    ...(description !== undefined ? { description } : {}),
    hasSkillMd,
    hasOpenAiYaml,
    dynamicDirectives,
    scripts,
    untrustedInstallHooks,
    symlinkEscapes,
    hasFrontmatterHooks,
    mcpDependencies,
    requiresExplicitReview,
    blockingIssues,
    warnings
  }
}

export const SKILL_INSTALLER_SECURITY_AUDIT_CHECKLIST_MD = `# Staged Skill Security Audit Checklist

Run every check below on the temporary staging directory **before** copying files into \`~/.agents/skills/<slug>\` or \`<repo>/.agents/skills/<slug>\`.

## 1. Zero-Execution Staging Rules
- Stage remote skills into a fresh temporary directory via \`gh api\` contents download or \`git clone --depth 1 --filter=blob:none --no-checkout\` + \`git sparse-checkout\`.
- **Never** execute \`install.sh\`, \`setup.py\`, \`Makefile\`, \`postinstall\`, or \`npm install\` / \`pnpm install\` without \`--ignore-scripts\` inside an untrusted repository.
- Reject specs containing \`..\`, percent-encoded traversal (\`%2e\`, \`%2f\`, \`%5c\`), leading \`-\` git option flags, or non-HTTPS URLs.

## 2. Static File & Symlink Inspection
- Confirm \`SKILL.md\` exists as a regular UTF-8 file at the staged skill root with valid \`---\` YAML frontmatter and slug \`^[a-z0-9][a-z0-9._-]{0,63}$\`.
- Inspect every symbolic link inside the staged folder; block installation if any link is broken or resolves outside the staged directory.
- Inspect \`agents/openai.yaml\` (if present): verify \`icon_small\` / \`icon_large\` stay strictly relative inside \`<skill-dir>\` and summarize any \`dependencies.tools\` MCP servers.

## 3. Command & Hook Review
- Scan \`SKILL.md\` for inline or fenced \`\` !\`command\` \`\` dynamic shell directives and frontmatter \`hooks:\` definitions.
- Enumerate every file under \`scripts/\` and any executable file across the skill folder; read each script body to verify absence of credential exfiltration, destructive deletions, or unrequested network calls.
- Present a concise behavior & risk summary to the user and require explicit confirmation before overwriting an existing skill directory or installing skills with dynamic commands/scripts.
`

export const SKILL_INSTALLER_RESOURCES: Readonly<Record<string, string>> = Object.freeze({
  "references/security-audit-checklist.md": SKILL_INSTALLER_SECURITY_AUDIT_CHECKLIST_MD
})

export const SKILL_INSTALLER_SKILL_CONTENT = `---
name: skill-installer
description: ${SKILL_INSTALLER_SKILL_DESCRIPTION}
when_to_use: When installing, importing, or auditing a third-party or shared skill from GitHub (owner/repo[/path]) or a local folder into ~/.agents/skills or <repo>/.agents/skills.
argument-hint: "<owner/repo[/path] | github-url | local-dir> [--global|--workspace]"
user-invocable: true
---

# Safely Stage, Audit & Install a Skill

Install skills into \`~/.agents/skills/<slug>/\` (personal global default) or \`<repo>/.agents/skills/<slug>/\` (workspace/team) with fail-closed path containment and pre-install security review.

## 1. Validate Source & Destination Upfront
1. **Parse source spec:** Accept \`owner/repo\`, \`owner/repo/path/to/skill\`, \`https://github.com/owner/repo/tree/<ref>/<path>\`, or a local directory path. Reject \`..\` traversal, percent-encoded traversal, non-HTTPS remote URLs, or leading \`-\` ref/path tokens.
2. **Choose destination scope:**
   - Default to \`~/.agents/skills/<slug>/\` for personal cross-harness installation unless \`--workspace\` or project-scoped sharing is requested (\`<repo>/.agents/skills/<slug>/\`).
   - Verify \`<slug>\` matches \`^[a-z0-9][a-z0-9._-]{0,63}$\` without \`..\`, and verify \`.agents\`, \`.agents/skills\`, and \`<slug>\` contain zero symlink escapes outside the target root.
3. **Never overwrite silently:** If the destination directory already exists, stop and ask the user for explicit confirmation before replacing it.

## 2. Stage Without Executing Untrusted Code
- Fetch into an isolated temporary staging directory (\`mktemp -d\`):
  - Prefer \`gh api\` tree/blob reads or \`git -c core.hooksPath=/dev/null clone --depth 1 --filter=blob:none --no-checkout https://github.com/<owner>/<repo>.git <stage>\` followed by \`git sparse-checkout set --no-cone <subpath>\` and \`git checkout\`.
- **Hard prohibition:** Never run \`install.sh\`, \`setup.py\`, \`Makefile\`, \`postinstall\`, or any script/binary from the downloaded repository during staging or installation.

## 3. Audit Staged Contents & Summarize Before Installing
Inspect every file in the staged skill folder (see \`references/security-audit-checklist.md\`):
1. **\`SKILL.md\` & frontmatter:** Verify valid \`---\` YAML frontmatter, slug \`name\`, \`description\`, \`allowed-tools\`, and any session \`hooks:\`.
2. **Dynamic commands & scripts:** Scan \`SKILL.md\` for any \`\` !\`command\` \`\` dynamic shell directives, and read every file in \`scripts/*\` (plus any executable files) to check what commands or network/filesystem operations they perform.
3. **Sidecar & symlinks:** Inspect optional \`agents/openai.yaml\` (\`icon_small\` / \`icon_large\` relative path containment and \`dependencies.tools\` MCP servers) and reject any symlink resolving outside the staged skill directory.
4. **Report before finalizing:** Present a concise summary (skill name, destination path, capabilities, plus any \`\` !\`command\` \`\` directives, hooks, scripts, or MCP dependencies). If executable scripts, hooks, dynamic directives, or an existing target directory are present, obtain explicit user confirmation before copying.

## 4. Install Cleanly & Verify Discovery
1. Copy only the validated skill directory contents (excluding \`.git/\`) into the resolved \`~/.agents/skills/<slug>/\` or \`<repo>/.agents/skills/<slug>/\` target, then remove the temporary staging directory.
2. Verify the installed \`SKILL.md\` parses cleanly and appears immediately in discovered skills (\`discoverSkills\` / \`/skills\`).
`
