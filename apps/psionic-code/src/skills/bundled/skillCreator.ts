/**
 * Curated bundled meta-skill: `skill-creator` (#14877 CS-08).
 *
 * Guides the agent and user through designing, scaffolding, and validating
 * cross-harness `SKILL.md` skills, optional `agents/openai.yaml` sidecars,
 * and progressive-disclosure `references/`, `scripts/`, and `assets/` trees.
 */
import type { DiscoveredSkillEntry } from "../discovery.ts"

export const SKILL_CREATOR_SKILL_NAME = "skill-creator" as const
export const SKILL_CREATOR_SKILL_PATH = "<bundled>:skill-creator/SKILL.md" as const
export const SKILL_CREATOR_SKILL_DESCRIPTION =
  "Design, scaffold, and validate cross-harness SKILL.md skills, agents/openai.yaml sidecars, and progressive-disclosure resources."

export const SKILL_CREATOR_SKILL_ENTRY: DiscoveredSkillEntry = {
  name: SKILL_CREATOR_SKILL_NAME,
  description: SKILL_CREATOR_SKILL_DESCRIPTION,
  skillPath: SKILL_CREATOR_SKILL_PATH,
  realPath: SKILL_CREATOR_SKILL_PATH,
  scope: "global",
  source: "bundled",
  sourceDir: "<bundled>",
  whenToUse:
    "When creating a new skill, authoring or updating SKILL.md frontmatter or agents/openai.yaml metadata, organizing references/scripts/assets, or validating live skill discovery.",
  argumentHint: "<skill-name> [--global|--workspace]",
  context: "inline",
  userInvocable: true
}

export const SKILL_CREATOR_FRONTMATTER_CHECKLIST_MD = `# SKILL.md Frontmatter Reference & Checklist

Every skill requires a \`SKILL.md\` file beginning with UTF-8 \`---\` YAML frontmatter delimiters.

## Canonical Template

\`\`\`yaml
---
name: my-skill-name
description: Concise action + trigger summary explaining what this skill does and when to activate it.
when_to_use: When the user asks to <trigger A>, <trigger B>, or touches <domain>.
argument-hint: "<target-path> [--flag]"
paths:
  - "src/db/**/*.ts"
  - "migrations/**/*.sql"
allowed-tools:
  - read
  - grep
  - glob
  - bash
context: inline
user-invocable: true
disable-model-invocation: false
---
\`\`\`

## Field Rules

| Field | Required | Format & Semantics |
| --- | --- | --- |
| \`name\` | Yes | Lowercase slug matching \`^[a-z0-9][a-z0-9._-]{0,63}$\` (no \`..\` segments); keep identical to the \`<skill-dir>\` directory name. |
| \`description\` | Yes | Single concise paragraph covering capability + activation triggers. |
| \`when_to_use\` | Recommended | Trigger-focused summary prioritized in budgeted skill catalog listings. |
| \`paths\` | Optional | Array or comma-separated workspace globs enabling automatic once-per-session activation when matching files are read/edited. |
| \`allowed-tools\` | Optional | Array or comma-separated tool names permitted while running this skill. |
| \`argument-hint\` | Optional | Short parameter hint rendered in \`/skills\` and slash-command autocomplete. |
| \`context\` | Optional | \`inline\` (default, injects instructions into active turn) or \`fork\` (runs in an isolated subagent context window). |
| \`agent\` | Optional | Subagent profile name used when \`context: fork\` is active. |
| \`model\` | Optional | Optional model identifier override for forked execution. |
| \`effort\` | Optional | Reasoning effort hint (\`low\`, \`medium\`, \`high\`). |
| \`disable-model-invocation\` | Optional | \`true\` blocks implicit model auto-invocation so the skill only runs when explicitly invoked by the user. |
| \`user-invocable\` | Optional | \`false\` hides direct \`/<name>\` slash invocation while keeping model invocation available. |
| \`hooks\` | Optional | Session-scoped \`PreToolUse\` / \`PostToolUse\` hook rules scoped to the skill. |

## Pre-Ship Checklist
- [ ] Frontmatter starts on line 1 with \`---\` and closes cleanly with \`---\`.
- [ ] \`name\` matches \`^[a-z0-9][a-z0-9._-]*$\`, contains no \`..\`, and matches \`<skill-dir>\`.
- [ ] \`description\` and \`when_to_use\` state concrete trigger scenarios rather than vague prose.
- [ ] \`SKILL.md\` stays lean (< 300 lines / < 12,000 chars); deep material lives in \`references/\`.
`

export const SKILL_CREATOR_OPENAI_YAML_SCHEMA_MD = `# Optional \`agents/openai.yaml\` Sidecar Schema

Place \`<skill-dir>/agents/openai.yaml\` alongside \`SKILL.md\` when a skill benefits from rich UI picker metadata, implicit-invocation policy controls, or declarative MCP server dependencies. Parsers treat \`agents/openai.yaml\` fail-open so \`SKILL.md\` remains canonical.

## Canonical Example

\`\`\`yaml
interface:
  display_name: "Database Migration Auditor"
  short_description: "Verify forward/rollback safety and index lock risk on SQL migrations."
  icon_small: "./assets/icon-small.svg"
  icon_large: "./assets/icon-large.png"
  brand_color: "#0EA5E9"
  default_prompt: "Audit the pending SQL migrations in this repository for lock contention and rollback safety."

policy:
  allow_implicit_invocation: true
  products:
    - cli
    - desktop
    - web

dependencies:
  tools:
    - type: "mcp"
      value: "postgres-inspector"
      description: "Read-only schema introspection MCP server"
      transport: "stdio"
      command: "npx"
\`\`\`

## Validation Rules

1. **\`interface\`:**
   - \`display_name\`: Short human-readable title (2-5 words).
   - \`short_description\`: One-line UI card subtitle.
   - \`icon_small\` / \`icon_large\`: Relative paths resolving strictly inside \`<skill-dir>\` (e.g. \`./assets/icon.svg\`). Never use \`..\` traversal, absolute filesystem paths, or external URLs.
   - \`brand_color\`: 6-digit hex color matching \`^#[0-9A-Fa-f]{6}$\`.
   - \`default_prompt\`: Starter prompt inserted when launched from an interactive skill picker.
2. **\`policy\`:**
   - \`allow_implicit_invocation\`: Boolean. Setting \`false\` prevents automatic model triggering (equivalent to \`disable-model-invocation: true\` in \`SKILL.md\`) while preserving explicit \`$skill\` and \`/skill\` invocation.
   - \`products\`: Optional list of surface identifiers where this skill applies.
3. **\`dependencies.tools\`:**
   - Entries with \`type: "mcp"\` declare required MCP servers (\`value\`, \`description\`, \`transport: "stdio" | "http" | "sse"\`, plus \`command\` or \`url\`). Always document required environment variables in \`SKILL.md\` without hardcoding secrets.
`

export const SKILL_CREATOR_RESOURCES: Readonly<Record<string, string>> = Object.freeze({
  "references/frontmatter-checklist.md": SKILL_CREATOR_FRONTMATTER_CHECKLIST_MD,
  "references/openai-yaml-schema.md": SKILL_CREATOR_OPENAI_YAML_SCHEMA_MD
})

export const SKILL_CREATOR_SKILL_CONTENT = `---
name: skill-creator
description: ${SKILL_CREATOR_SKILL_DESCRIPTION}
when_to_use: When creating a new skill, authoring or updating SKILL.md frontmatter or agents/openai.yaml metadata, organizing references/scripts/assets, or validating live skill discovery.
argument-hint: "<skill-name> [--global|--workspace]"
user-invocable: true
---

# Create & Validate a Skill

Design focused, reusable skills with progressive context disclosure and deterministic validation.

## 1. Choose the Target Root
Pick the installation root before scaffolding files (discovery precedence is \`workspace > global > bundled\`):
- **Personal cross-harness skill (\`~/.agents/skills/<name>/\`):** Choose this for reusable personal workflows that should work across every repository and across \`.agents/skills\`-compatible coding harnesses on this machine.
- **Repository / team skill (\`<repo>/.agents/skills/<name>/\`):** Choose this when the workflow encodes project-specific conventions, build gates, or domain scripts meant to be committed to git and shared with teammates.

## 2. Structure for Progressive Disclosure
Keep \`SKILL.md\` concise (< 300 lines and well under 12,000 characters) so loading the skill never bloats the context window:
\`\`\`text
<skill-dir>/
├── SKILL.md                      # Required: YAML frontmatter + crisp procedural workflow
├── agents/
│   └── openai.yaml               # Optional: UI metadata, implicit policy, MCP tool dependencies
├── references/                   # Optional: deep schemas, domain docs, checklists loaded on demand
├── scripts/                      # Optional: deterministic CLI helpers invoked explicitly
└── assets/                       # Optional: static templates, fixtures, and local SVG/PNG icons
\`\`\`
- Put step-by-step decision rules and relative links in \`SKILL.md\`; move bulky reference tables, examples, and boilerplate into \`references/\`, \`scripts/\`, and \`assets/\`.
- Bundled templates available with this skill: \`references/frontmatter-checklist.md\` and \`references/openai-yaml-schema.md\`.

## 3. Author Valid \`SKILL.md\` YAML Frontmatter
Start \`SKILL.md\` on line 1 with \`---\` YAML frontmatter:
- **Required:**
  - \`name\`: Lowercase slug matching \`^[a-z0-9][a-z0-9._-]{0,63}$\` (never \`..\`), identical to the \`<skill-dir>\` folder name.
  - \`description\`: Clear, trigger-rich single-sentence summary of what the skill does and when it applies.
- **Recommended & Optional:**
  - \`when_to_use\`: Concrete user intents or file conditions that should trigger this skill.
  - \`paths\`: Workspace glob list (e.g. \`["packages/db/**/*.ts"]\`) for conditional auto-activation.
  - \`allowed-tools\`: Scoped tool allowlist (e.g. \`["read", "grep", "glob", "bash"]\`).
  - \`argument-hint\`: Short usage signature displayed in \`/skills\` and autocomplete (e.g. \`"<module-path>"\`).
  - \`context\`: \`inline\` (default) or \`fork\` (isolated subagent execution; pair with optional \`agent\`, \`model\`, \`effort\`).
  - \`disable-model-invocation\`: Set \`true\` for destructive/manual-only workflows so only explicit user invocation runs it.
  - \`user-invocable\`: Set \`false\` for background domain knowledge skills that should not appear as \`/<name>\` slash commands.
  - \`hooks\`: Optional session-scoped \`PreToolUse\` / \`PostToolUse\` hook definitions.

## 4. Author Optional \`agents/openai.yaml\` Sidecar
Add \`<skill-dir>/agents/openai.yaml\` when Desktop/Web/TUI surfaces need display metadata, implicit-invocation policy, or MCP dependencies:
- **\`interface\`:** \`display_name\`, \`short_description\`, validated relative \`icon_small\` / \`icon_large\` inside \`<skill-dir>\`, \`#RRGGBB\` \`brand_color\`, and \`default_prompt\`.
- **\`policy\`:** \`allow_implicit_invocation\` (\`true\`/\`false\`) and optional \`products\` list.
- **\`dependencies.tools\`:** Declarative \`type: "mcp"\` server entries (\`value\`, \`description\`, \`transport\`, \`command\` or \`url\`).

## 5. Validate Before Reporting Done
1. **Frontmatter & slug check:** Confirm YAML frontmatter parses with zero errors, non-empty \`name\` + \`description\`, and \`name\` matches \`<skill-dir>\`.
2. **Path containment check:** Confirm every relative path in \`SKILL.md\` and \`agents/openai.yaml\` (\`icon_small\`, \`icon_large\`, \`references/*\`, \`scripts/*\`, \`assets/*\`) resolves strictly inside \`<skill-dir>\` with zero \`..\` segments or external symlinks, and confirm \`brand_color\` matches \`^#[0-9A-Fa-f]{6}$\`.
3. **Live discovery check:** Confirm the created skill is immediately discoverable in the active session (via hot-reload / \`discoverSkills\` / \`/skills\`) with the expected scope, description, and prompt body.
`
