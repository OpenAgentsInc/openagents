import {
  formatDesktopGpuSummary,
  parseDesktopHostTelemetry
} from "./desktop-host-telemetry.ts"
import type { TurnExecutionRoute } from "./sandbox-boot-decision.ts"

export interface HydratedRepoSummary {
  readonly dir: string
  readonly slug: string
  readonly branch: string
  readonly head: string
}

export interface ConnectedDesktopSummary {
  readonly id: string
  readonly label: string
  readonly hostname: string
  readonly platform: string
  readonly arch: string
  readonly online: boolean
  readonly workspaceRoots: ReadonlyArray<string>
  readonly capabilities?: ReadonlyArray<string> | undefined
}

export interface WorkspaceManifestOptions {
  readonly deferredRepos?: ReadonlyArray<string> | undefined
  readonly executionRoute?: TurnExecutionRoute | undefined
  readonly targetHostId?: string | null | undefined
  readonly targetHostLabel?: string | null | undefined
}

/**
 * Formats a concise workspace & connected-computers manifest written to
 * `/workspace/<session>/AGENTS.md` (strictly outside every child repository's working tree)
 * so `oa-worker` always knows:
 *   1. Every checked-out Git repository in the cloud sandbox on turn 1 (when booted)
 *   2. Whether this turn was routed to a specific connected computer with spare capacity
 *      (skipping cloud repo cloning) and the exact local repo paths on that computer
 *   3. Every user desktop/workstation connected via NIP-HOST + NIP-REACH + NIP-TERM
 *      with live capacity/GPU telemetry and how to delegate commands using `oa-desktop`.
 */
export const formatWorkspaceManifest = (
  workspaceDir: string,
  repos: ReadonlyArray<HydratedRepoSummary>,
  desktopHosts?: ReadonlyArray<ConnectedDesktopSummary>,
  opts?: WorkspaceManifestOptions
): string => {
  const hasDesktopSection = desktopHosts !== undefined
  const deferredRepos = opts?.deferredRepos ?? []
  const route = opts?.executionRoute
  const targetHost =
    (opts?.targetHostId
      ? desktopHosts?.find((h) => h.id === opts.targetHostId)
      : undefined) ??
    (opts?.targetHostLabel
      ? desktopHosts?.find(
          (h) =>
            h.label.toLowerCase() === opts.targetHostLabel!.toLowerCase() ||
            h.hostname.toLowerCase() === opts.targetHostLabel!.toLowerCase()
        )
      : undefined)
  const targetHostName =
    targetHost?.label || targetHost?.hostname || opts?.targetHostLabel || null

  const chatsReadHosts = (desktopHosts ?? []).filter(
    (h) => h.online && Array.isArray(h.capabilities) && h.capabilities.includes("chats_read")
  )
  const worktreeIsoHosts = (desktopHosts ?? []).filter(
    (h) => h.online && Array.isArray(h.capabilities) && h.capabilities.includes("worktree_iso")
  )

  const lines: Array<string> = []

  if (repos.length > 0) {
    lines.push(
      "# Sandbox Workspace Repositories",
      "",
      `Workspace directory: \`${workspaceDir}\``,
      "",
      "Checked-out Git repositories in this workspace:",
      ...repos.map((r) => {
        const meta = [
          `\`https://github.com/${r.slug}.git\``,
          r.branch ? `branch \`${r.branch}\`` : "",
          r.head ? `HEAD \`${r.head}\`` : ""
        ]
          .filter((part) => part.length > 0)
          .join(" · ")
        return `- \`${r.dir}/\` — ${meta}`
      }),
      "",
      "Always report all repositories present in this workspace accurately; never claim only one repo exists based on a truncated file listing.",
      "Before broad searches across repositories, check each target repository's `AGENTS.md` (e.g. `<repo>/AGENTS.md`) for architecture, UI framework, submodule workflow, and fast test commands.",
      ""
    )
  } else if (route === "connected_device" && targetHostName) {
    const telemetry = targetHost ? parseDesktopHostTelemetry(targetHost.capabilities) : null
    const targetRoots = targetHost?.workspaceRoots ?? []
    const defaultCwd = telemetry?.localRepos[0]?.path ?? targetRoots[0] ?? ""
    lines.push(
      `# Connected Computer Execution Mode (${targetHostName})`,
      "",
      `This turn was routed directly to your connected computer **${targetHostName}** (which has spare local capacity) instead of spinning up/cloning a cloud sandbox container.`,
      "No git repositories were cloned into the local cloud directory on purpose.",
      "",
      `Execute all repository inspection, file reads/edits, git commands, builds, tests, and shell work directly on **${targetHostName}** via \`oa-desktop exec\`:`,
      `- Primary command pattern: \`oa-desktop exec --host ${targetHostName}${defaultCwd ? ` --cwd ${defaultCwd}` : ""} -- <command>\``,
      ...(telemetry && telemetry.localRepos.length > 0
        ? [
          `- Local repositories already checked out on **${targetHostName}**:`,
          ...telemetry.localRepos.map((r) => `  - \`${r.slug}\` → \`${r.path}\``)
        ]
        : targetRoots.length > 0
          ? [`- Admitted workspace roots on **${targetHostName}**: ${targetRoots.map((r) => `\`${r}\``).join(", ")}`]
          : []),
      "- Do NOT look for repositories inside the empty cloud working directory and do NOT claim repositories are missing — use `oa-desktop exec` on the target computer.",
      ""
    )
  } else if (deferredRepos.length > 0) {
    lines.push(
      "# Workspace Repositories (On-Demand — `oa-workspace boot`)",
      "",
      `Configured repositories for this workspace: ${deferredRepos.map((s) => `\`${s}\``).join(", ")} (deferred until needed so pure chat starts instantly).`,
      "",
      "CRITICAL RULES — NEVER make the user care what mode you are in:",
      "- **NEVER** tell the user you are in \"lightweight chat mode\", **NEVER** claim repositories or GitHub are \"not mounted\" or \"not booted\", and **NEVER** ask the user to send a follow-up prompt to boot the workspace.",
      "- If answering accurately requires inspecting files, `git log`, branches, diffs, code, tests, or verifying whether work has been done, **immediately run `oa-workspace boot` via Bash right now** (hydrates all configured repositories into this workspace in ~1s) and inspect them directly in this same turn.",
      "- You can also query GitHub issues, pull requests, and commits directly right now via `gh` CLI (e.g. `gh issue list --repo ...`, `gh pr list --repo ...`, `gh api ...`) without any external MCP connector, or inspect local checkouts on connected computers via `oa-desktop hosts` and `oa-desktop exec`.",
      ""
    )
  }

  if (hasDesktopSection || repos.length > 0 || route === "connected_device") {
    lines.push(
      "## Connected Computers & Delegation (`oa-desktop`)",
      "",
      "You have live access to the user's connected personal computers (Mac, Linux/NixOS desktops, GPU workstations) via the `oa-desktop` CLI (NIP-HOST + NIP-REACH + NIP-TERM).",
      "Whenever the user asks what computers are connected, or asks to inspect hardware/GPU/OS/files or run a command/build/test on their Mac, Linux/NixOS desktop, or another connected machine, use Bash to call `oa-desktop` — never claim you lack access to their connected machines.",
      "",
      "Commands:",
      "- `oa-desktop hosts` — list live connected computers, online status, platforms, IDs, active grants, and admitted NIP-WS workspace roots.",
      "- `oa-desktop exec --host <label-or-id> [--cwd <admitted-root>] [--timeout MS] -- <command>` — run a command on that computer inside an admitted workspace root and return stdout, stderr, and exit code. `--host` accepts the host label/hostname (e.g. `coderos-4080` or `ChristohersMBP2.lan`) or host ID; omitting `--cwd` defaults to the host's first admitted workspace root.",
      ...(worktreeIsoHosts.length > 0
        ? [
          `- \`oa-desktop worktree ensure --host <label> --repo <owner/repo> --branch <branch> --thread <id>\` (plus \`list\`, \`status\`, \`remove\`) — create or reuse an isolated per-thread git worktree under \`~/.openagents/worktrees/<id>/\` on hosts supporting \`worktree_iso\` (${worktreeIsoHosts.map((h) => `\`${h.label || h.hostname || h.id.slice(0, 12)}\``).join(", ")}) before running \`oa-desktop exec --cwd <worktreePath>\` so parallel threads never mutate the main checkout.`
        ]
        : []),
      ...(chatsReadHosts.length > 0
        ? [
          `- \`oa-desktop chats list [--host <label-or-id>] [--limit N]\`, \`oa-desktop chats search "<query>" [--host <label-or-id>]\`, \`oa-desktop chats read <id> [--host <label-or-id>]\` — read or search local desktop Antigravity/OpenAgents chat transcripts on online hosts with \`chats_read\` enabled (${chatsReadHosts.map((h) => `\`${h.label || h.hostname || h.id.slice(0, 12)}\``).join(", ")}).`
        ]
        : []),
      "- Workspace roots are strictly enforced by NIP-WS: never try to bypass `outside_workspace` refusals, and report any refusal honestly.",
      ""
    )
  }

  if (desktopHosts && desktopHosts.length > 0) {
    lines.push("Connected computers snapshot for this account (run `oa-desktop hosts` to refresh live status):")
    for (const h of desktopHosts) {
      const state = h.online ? "ONLINE" : "offline"
      const name = h.label || h.hostname || h.id.slice(0, 12)
      const plat = [h.platform, h.arch].filter(Boolean).join("/") || "unknown"
      const roots = h.workspaceRoots.length > 0 ? h.workspaceRoots.join(", ") : "(none)"
      const tel = parseDesktopHostTelemetry(h.capabilities)
      const extras: Array<string> = []
      if (tel.hasTelemetry) {
        extras.push(`slots ${tel.activeRuns}/${tel.maxRuns} (${tel.spareCapacity} free)`)
      }
      const gpuStr = formatDesktopGpuSummary(tel.gpu)
      if (gpuStr) extras.push(`GPU: ${gpuStr}`)
      if (tel.memFreeGb !== undefined && tel.memTotalGb !== undefined) {
        extras.push(`RAM ${tel.memFreeGb.toFixed(0)}/${tel.memTotalGb.toFixed(0)} GB free`)
      }
      if (tel.localRepos.length > 0) {
        extras.push(`repos: ${tel.localRepos.map((r) => `${r.slug}@${r.path}`).join(", ")}`)
      }
      const extraText = extras.length > 0 ? ` · ${extras.join(" · ")}` : ""
      lines.push(`- **${name}** (${state}, \`${plat}\`, id \`${h.id.slice(0, 16)}\`${extraText}) — workspaces: \`${roots}\``)
    }
    lines.push("")
  } else if (hasDesktopSection) {
    lines.push(
      "No computers were online at turn start; run `oa-desktop hosts` to check if the user just connected one.",
      ""
    )
  }

  lines.push(
    "## Project & Account Chats (`oa-chats`)",
    "",
    "You can list, search, and read other conversations in the current project or across the user's OpenAgents account using the `oa-chats` CLI via Bash (strictly tenant-scoped to this account):",
    "- `oa-chats list [--project | --all] [--limit N] [--json]` — list recent conversations (defaults to the active project when inside one, including thread triage status, branch, and open PRs; pass `--all` for account-wide chats).",
    "- `oa-chats search \"<query>\" [--project | --all] [--limit N] [--json]` — search titles and messages across recent conversations in this project or account.",
    "- `oa-chats read <conversationId> [--tail N] [--max-chars N] [--json]` — read clean user/assistant turns from another conversation.",
    "",
    "## Progressive Control Plane & MCP Tools (`oa-mcp`)",
    "",
    "Discover and invoke OpenAgents Projects v2, memory ledger, routines, PRs, library, and mounted project MCP tools progressively via `oa-mcp` (credentials stay isolated in the control plane):",
    "- `oa-mcp search [query] [--namespace openagents.projects]` — find exact dotted tool paths (`openagents.{projects,threads,prs,library,routines,memory,conversations,desktop,connectors}` + mounted connector slugs).",
    "- `oa-mcp describe <path>` — load full input/output TypeScript signature and JSON schema on demand.",
    "- `oa-mcp call <path> '<json>'` — execute a tool directly (or `--batch '[...]'`).",
    "- `oa-mcp execute '<js>'` — Code-Mode: chain/filter multiple `await tools.<ns>.<tool>(input)` calls in one turn.",
    "- `oa-mcp skills [namespace] [name]` / `oa-mcp resource <openagents://...>` — read workflow guides or workspace resources.",
    ""
  )

  return lines.join("\n")
}
