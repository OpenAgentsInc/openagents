/**
 * Layer 3 — Plugin CLI subcommand handler (`validate`, `list`, `install`, `uninstall`,
 * `enable`, `disable`, `update`, and `marketplace`).
 *
 * Ready for `cli.ts` (`psionic-code plugin ...`) and `/plugin` integrations.
 */
import os from "node:os"
import path from "node:path"
import {
  addMarketplace,
  disablePlugin,
  discoverMarketplacePlugins,
  enablePlugin,
  installPlugin,
  listInstalledPlugins,
  listMarketplaces,
  removeMarketplace,
  uninstallPlugin,
  updatePlugins,
  validatePluginDirectory,
  type PluginExecFileFn,
  type PluginInstallScope
} from "../plugins/marketplace.ts"

export interface RunPluginCliOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly execFileImpl?: PluginExecFileFn | undefined
}

export type ParsedPluginCliCommand =
  | {
      readonly action: "validate"
      readonly targetPath: string
      readonly json: boolean
    }
  | {
      readonly action: "list"
      readonly scope?: PluginInstallScope | undefined
      readonly enabledFilter?: boolean | undefined
      readonly json: boolean
    }
  | {
      readonly action: "install"
      readonly source: string
      readonly scope: PluginInstallScope
      readonly marketplace?: string | undefined
      readonly ref?: string | undefined
      readonly subdir?: string | undefined
      readonly force: boolean
      readonly json: boolean
    }
  | {
      readonly action: "uninstall"
      readonly name: string
      readonly scope?: PluginInstallScope | undefined
      readonly json: boolean
    }
  | {
      readonly action: "enable"
      readonly name: string
      readonly scope?: PluginInstallScope | undefined
      readonly json: boolean
    }
  | {
      readonly action: "disable"
      readonly name: string
      readonly scope?: PluginInstallScope | undefined
      readonly json: boolean
    }
  | {
      readonly action: "update"
      readonly name?: string | undefined
      readonly scope?: PluginInstallScope | undefined
      readonly json: boolean
    }
  | {
      readonly action: "marketplace-list"
      readonly json: boolean
    }
  | {
      readonly action: "marketplace-add"
      readonly name: string
      readonly source: string
      readonly description?: string | undefined
      readonly json: boolean
    }
  | {
      readonly action: "marketplace-remove"
      readonly name: string
      readonly json: boolean
    }
  | {
      readonly action: "marketplace-search"
      readonly query?: string | undefined
      readonly marketplace?: string | undefined
      readonly json: boolean
    }
  | {
      readonly action: "help"
    }
  | {
      readonly action: "error"
      readonly message: string
    }

function normalizeScope(raw: string): PluginInstallScope | undefined {
  const clean = raw.trim().toLowerCase()
  if (clean === "user" || clean === "project") return clean
  return undefined
}

export function formatPluginCliHelp(): string {
  return [
    "Usage: psionic-code plugin <subcommand> [options]",
    "",
    "Subcommands:",
    "  validate <path> [--json]                       Validate a plugin directory or plugin.json manifest",
    "  list [--scope user|project] [--enabled|--disabled] [--json]",
    "                                                 List installed plugins and their status",
    "  install <source|name[@marketplace]> [options]  Install a plugin from local path, git, HTTP, or marketplace",
    "    -s, --scope <user|project>                   Install scope (default: user)",
    "    -m, --marketplace <name>                     Resolve plugin name from a specific marketplace",
    "    --ref <branch|tag>                           Git branch or tag to clone",
    "    --subdir <path>                              Subdirectory within git repo or archive",
    "    -f, --force                                  Overwrite an already installed plugin",
    "  uninstall <name> [-s|--scope SCOPE] [--json]   Remove an installed plugin (aliases: remove, rm)",
    "  enable <name> [-s|--scope SCOPE] [--json]      Enable a disabled plugin",
    "  disable <name> [-s|--scope SCOPE] [--json]     Disable an installed plugin without uninstalling",
    "  update [<name>|--all] [-s|--scope SCOPE] [--json]",
    "                                                 Update one or all installed plugins from source",
    "  marketplace list [--json]                      List configured plugin marketplaces",
    "  marketplace add <name> <source> [--json]       Add a local, git, or HTTP marketplace registry",
    "  marketplace remove <name> [--json]             Remove a configured marketplace",
    "  marketplace search [query] [-m NAME] [--json]  Search plugins across configured marketplaces"
  ].join("\n")
}

export function parsePluginCliArgs(argv: ReadonlyArray<string>): ParsedPluginCliCommand {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    return { action: "help" }
  }

  const sub = argv[0]!.trim().toLowerCase()
  const rest = argv.slice(1)

  if (rest.includes("-h") || rest.includes("--help")) {
    return { action: "help" }
  }

  if (sub === "validate") {
    let json = false
    const positionals: Array<string> = []
    for (const arg of rest) {
      if (arg === "--json") {
        json = true
      } else if (arg.startsWith("-")) {
        return { action: "error", message: `Unknown option '${arg}' for 'plugin validate'.` }
      } else {
        positionals.push(arg)
      }
    }
    const targetPath = positionals[0]
    if (!targetPath) {
      return { action: "error", message: "Usage: psionic-code plugin validate <path> [--json]" }
    }
    if (positionals.length > 1) {
      return { action: "error", message: `Unexpected extra argument '${positionals[1]}' for 'plugin validate'.` }
    }
    return { action: "validate", targetPath, json }
  }

  if (sub === "list" || sub === "ls") {
    let scope: PluginInstallScope | undefined
    let enabledFilter: boolean | undefined
    let json = false
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === "--json") {
        json = true
      } else if (arg === "--enabled") {
        enabledFilter = true
      } else if (arg === "--disabled") {
        enabledFilter = false
      } else if (arg === "-s" || arg === "--scope") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedScope = normalizeScope(next)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${next}'. Expected user or project.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("--scope=")) {
        const raw = arg.slice("--scope=".length)
        const parsedScope = normalizeScope(raw)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${raw}'. Expected user or project.` }
        }
        scope = parsedScope
      } else {
        return { action: "error", message: `Unknown option '${arg}' for 'plugin list'.` }
      }
    }
    return {
      action: "list",
      ...(scope !== undefined ? { scope } : {}),
      ...(enabledFilter !== undefined ? { enabledFilter } : {}),
      json
    }
  }

  if (sub === "install" || sub === "add") {
    let scope: PluginInstallScope = "user"
    let marketplace: string | undefined
    let ref: string | undefined
    let subdir: string | undefined
    let force = false
    let json = false
    const positionals: Array<string> = []

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === "--json") {
        json = true
      } else if (arg === "-f" || arg === "--force") {
        force = true
      } else if (arg === "-s" || arg === "--scope") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedScope = normalizeScope(next)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${next}'. Expected user or project.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("--scope=")) {
        const raw = arg.slice("--scope=".length)
        const parsedScope = normalizeScope(raw)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${raw}'. Expected user or project.` }
        }
        scope = parsedScope
      } else if (arg === "-m" || arg === "--marketplace") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        marketplace = next.trim()
      } else if (arg.startsWith("--marketplace=")) {
        marketplace = arg.slice("--marketplace=".length).trim()
      } else if (arg === "--ref") {
        const next = rest[++i]
        if (!next) return { action: "error", message: "Missing value for --ref." }
        ref = next.trim()
      } else if (arg.startsWith("--ref=")) {
        ref = arg.slice("--ref=".length).trim()
      } else if (arg === "--subdir") {
        const next = rest[++i]
        if (!next) return { action: "error", message: "Missing value for --subdir." }
        subdir = next.trim()
      } else if (arg.startsWith("--subdir=")) {
        subdir = arg.slice("--subdir=".length).trim()
      } else if (arg.startsWith("-")) {
        return { action: "error", message: `Unknown option '${arg}' for 'plugin install'.` }
      } else {
        positionals.push(arg)
      }
    }

    const source = positionals[0]?.trim()
    if (!source) {
      return {
        action: "error",
        message: "Usage: psionic-code plugin install <source|name[@marketplace]> [--scope user|project] [--force]"
      }
    }
    if (positionals.length > 1) {
      return { action: "error", message: `Unexpected extra argument '${positionals[1]}' for 'plugin install'.` }
    }
    return {
      action: "install",
      source,
      scope,
      ...(marketplace ? { marketplace } : {}),
      ...(ref ? { ref } : {}),
      ...(subdir ? { subdir } : {}),
      force,
      json
    }
  }

  if (sub === "uninstall" || sub === "remove" || sub === "rm" || sub === "enable" || sub === "disable") {
    const canonicalAction: "uninstall" | "enable" | "disable" =
      sub === "enable" ? "enable" : sub === "disable" ? "disable" : "uninstall"
    let scope: PluginInstallScope | undefined
    let json = false
    const positionals: Array<string> = []

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === "--json") {
        json = true
      } else if (arg === "-s" || arg === "--scope") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedScope = normalizeScope(next)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${next}'. Expected user or project.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("--scope=")) {
        const raw = arg.slice("--scope=".length)
        const parsedScope = normalizeScope(raw)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${raw}'. Expected user or project.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("-")) {
        return { action: "error", message: `Unknown option '${arg}' for 'plugin ${canonicalAction}'.` }
      } else {
        positionals.push(arg)
      }
    }

    const name = positionals[0]?.trim()
    if (!name) {
      return {
        action: "error",
        message: `Usage: psionic-code plugin ${canonicalAction} <name> [--scope user|project]`
      }
    }
    if (positionals.length > 1) {
      return {
        action: "error",
        message: `Unexpected extra argument '${positionals[1]}' for 'plugin ${canonicalAction}'.`
      }
    }
    return {
      action: canonicalAction,
      name,
      ...(scope !== undefined ? { scope } : {}),
      json
    }
  }

  if (sub === "update" || sub === "upgrade") {
    let scope: PluginInstallScope | undefined
    let json = false
    const positionals: Array<string> = []
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === "--json") {
        json = true
      } else if (arg === "--all") {
        // Explicit update-all flag (same as omitting name)
      } else if (arg === "-s" || arg === "--scope") {
        const next = rest[++i]
        if (!next) return { action: "error", message: `Missing value for ${arg}.` }
        const parsedScope = normalizeScope(next)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${next}'. Expected user or project.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("--scope=")) {
        const raw = arg.slice("--scope=".length)
        const parsedScope = normalizeScope(raw)
        if (!parsedScope) {
          return { action: "error", message: `Invalid scope '${raw}'. Expected user or project.` }
        }
        scope = parsedScope
      } else if (arg.startsWith("-")) {
        return { action: "error", message: `Unknown option '${arg}' for 'plugin update'.` }
      } else {
        positionals.push(arg)
      }
    }
    if (positionals.length > 1) {
      return {
        action: "error",
        message: `Unexpected extra argument '${positionals[1]}' for 'plugin update'.`
      }
    }
    const name = positionals[0]?.trim()
    return {
      action: "update",
      ...(name ? { name } : {}),
      ...(scope !== undefined ? { scope } : {}),
      json
    }
  }

  if (sub === "marketplace" || sub === "marketplaces") {
    const mktSub = (rest[0] ?? "list").trim().toLowerCase()
    const mktRest = rest.slice(1)
    if (mktSub === "list" || mktSub === "ls") {
      let json = false
      for (const arg of mktRest) {
        if (arg === "--json") json = true
        else return { action: "error", message: `Unknown option '${arg}' for 'plugin marketplace list'.` }
      }
      return { action: "marketplace-list", json }
    }
    if (mktSub === "add") {
      let json = false
      let description: string | undefined
      const positionals: Array<string> = []
      for (let i = 0; i < mktRest.length; i += 1) {
        const arg = mktRest[i]!
        if (arg === "--json") {
          json = true
        } else if (arg === "--description") {
          const next = mktRest[++i]
          if (!next) return { action: "error", message: "Missing value for --description." }
          description = next
        } else if (arg.startsWith("--description=")) {
          description = arg.slice("--description=".length)
        } else if (arg.startsWith("-")) {
          return { action: "error", message: `Unknown option '${arg}' for 'plugin marketplace add'.` }
        } else {
          positionals.push(arg)
        }
      }
      const name = positionals[0]?.trim()
      const source = positionals[1]?.trim()
      if (!name || !source) {
        return {
          action: "error",
          message: "Usage: psionic-code plugin marketplace add <name> <source> [--json]"
        }
      }
      return {
        action: "marketplace-add",
        name,
        source,
        ...(description !== undefined ? { description } : {}),
        json
      }
    }
    if (mktSub === "remove" || mktSub === "rm") {
      let json = false
      const positionals: Array<string> = []
      for (const arg of mktRest) {
        if (arg === "--json") json = true
        else if (arg.startsWith("-")) {
          return { action: "error", message: `Unknown option '${arg}' for 'plugin marketplace remove'.` }
        } else positionals.push(arg)
      }
      const name = positionals[0]?.trim()
      if (!name) {
        return { action: "error", message: "Usage: psionic-code plugin marketplace remove <name>" }
      }
      return { action: "marketplace-remove", name, json }
    }
    if (mktSub === "search" || mktSub === "discover") {
      let json = false
      let marketplace: string | undefined
      const positionals: Array<string> = []
      for (let i = 0; i < mktRest.length; i += 1) {
        const arg = mktRest[i]!
        if (arg === "--json") {
          json = true
        } else if (arg === "-m" || arg === "--marketplace") {
          const next = mktRest[++i]
          if (!next) return { action: "error", message: `Missing value for ${arg}.` }
          marketplace = next.trim()
        } else if (arg.startsWith("--marketplace=")) {
          marketplace = arg.slice("--marketplace=".length).trim()
        } else if (arg.startsWith("-")) {
          return { action: "error", message: `Unknown option '${arg}' for 'plugin marketplace search'.` }
        } else {
          positionals.push(arg)
        }
      }
      const query = positionals.join(" ").trim()
      return {
        action: "marketplace-search",
        ...(query.length > 0 ? { query } : {}),
        ...(marketplace ? { marketplace } : {}),
        json
      }
    }
    return {
      action: "error",
      message: `Unknown plugin marketplace subcommand '${mktSub}'. Expected list, add, remove, or search.`
    }
  }

  return {
    action: "error",
    message: `Unknown plugin subcommand '${sub}'. Run 'psionic-code plugin --help' for usage.`
  }
}

export async function runPluginCli(
  argv: ReadonlyArray<string>,
  options: RunPluginCliOptions = {}
): Promise<number> {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const homeDir = path.resolve(options.homeDir ?? os.homedir())
  const writeStdout = options.writeStdout ?? ((s: string) => process.stdout.write(s))
  const writeStderr = options.writeStderr ?? ((s: string) => process.stderr.write(s))

  const parsed = parsePluginCliArgs(argv)
  if (parsed.action === "help") {
    writeStdout(`${formatPluginCliHelp()}\n`)
    return 0
  }
  if (parsed.action === "error") {
    writeStderr(`Error: ${parsed.message}\n`)
    return 2
  }

  if (parsed.action === "validate") {
    const resolvedTarget = path.isAbsolute(parsed.targetPath)
      ? parsed.targetPath
      : path.resolve(cwd, parsed.targetPath)
    const res = validatePluginDirectory(resolvedTarget)
    if (parsed.json) {
      writeStdout(`${JSON.stringify(res, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (res.ok) {
      const s = res.summary
      const counts = s
        ? `commands=${s.commands} skills=${s.skills} agents=${s.agents} hooks=${s.hooks} mcp=${s.mcpServers} lsp=${s.lspServers}`
        : ""
      writeStdout(
        `✓ Valid plugin '${res.canonicalName}' v${res.manifest?.version ?? "?"} (${res.manifestPath})${counts ? `\n  ${counts}` : ""}\n`
      )
      for (const w of res.warnings) {
        writeStdout(`  ⚠ [${w.code}] ${w.message}\n`)
      }
      return 0
    }
    writeStderr(`✗ Plugin validation failed (${res.manifestPath}):\n`)
    for (const err of res.errors) {
      writeStderr(`  • [${err.code}] ${err.message}\n`)
    }
    for (const w of res.warnings) {
      writeStderr(`  ⚠ [${w.code}] ${w.message}\n`)
    }
    return 1
  }

  if (parsed.action === "list") {
    const items = listInstalledPlugins({
      cwd,
      homeDir,
      scope: parsed.scope,
      enabledFilter: parsed.enabledFilter
    })
    if (parsed.json) {
      writeStdout(`${JSON.stringify(items, null, 2)}\n`)
      return 0
    }
    if (items.length === 0) {
      writeStdout("No plugins installed.\n")
      return 0
    }
    for (const item of items) {
      const status = item.enabled ? "enabled" : "disabled"
      const mkt = item.marketplace ? ` · @${item.marketplace}` : ""
      const validity = item.valid ? "" : " · INVALID"
      writeStdout(
        `  ${item.enabled ? "●" : "○"} ${item.name}@${item.version} [${item.scope} · ${status}${mkt}${validity}]${item.description ? ` — ${item.description}` : ""}\n`
      )
    }
    return 0
  }

  if (parsed.action === "install") {
    const res = await installPlugin(parsed.source, {
      cwd,
      homeDir,
      env: options.env,
      scope: parsed.scope,
      marketplace: parsed.marketplace,
      ref: parsed.ref,
      subdir: parsed.subdir,
      force: parsed.force,
      fetchImpl: options.fetchImpl,
      execFileImpl: options.execFileImpl
    })
    if (parsed.json) {
      writeStdout(`${JSON.stringify(res, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok || !res.record) {
      writeStderr(`Error: ${res.error ?? "Failed to install plugin."}\n`)
      return 1
    }
    writeStdout(
      `Installed plugin '${res.record.name}' v${res.record.version} (${res.record.scope}) -> ${res.record.installDir}\n`
    )
    return 0
  }

  if (parsed.action === "uninstall") {
    const res = uninstallPlugin(parsed.name, {
      cwd,
      homeDir,
      scope: parsed.scope
    })
    if (parsed.json) {
      writeStdout(`${JSON.stringify(res, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok) {
      writeStderr(`Error: ${res.error ?? "Failed to uninstall plugin."}\n`)
      return 1
    }
    writeStdout(`Uninstalled plugin '${res.name}' (${res.scope}).\n`)
    return 0
  }

  if (parsed.action === "enable" || parsed.action === "disable") {
    const res =
      parsed.action === "enable"
        ? enablePlugin(parsed.name, { cwd, homeDir, scope: parsed.scope })
        : disablePlugin(parsed.name, { cwd, homeDir, scope: parsed.scope })
    if (parsed.json) {
      writeStdout(`${JSON.stringify(res, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok) {
      writeStderr(`Error: ${res.error ?? `Failed to ${parsed.action} plugin.`}\n`)
      return 1
    }
    const verb = parsed.action === "enable" ? "Enabled" : "Disabled"
    const suffix = res.changed ? "" : " (already in that state)"
    writeStdout(`${verb} plugin '${res.name}' (${res.scope})${suffix}.\n`)
    return 0
  }

  if (parsed.action === "update") {
    const results = await updatePlugins(parsed.name, {
      cwd,
      homeDir,
      env: options.env,
      scope: parsed.scope,
      fetchImpl: options.fetchImpl,
      execFileImpl: options.execFileImpl
    })
    const allOk = results.every((r) => r.ok)
    if (parsed.json) {
      writeStdout(`${JSON.stringify(results, null, 2)}\n`)
      return allOk ? 0 : 1
    }
    if (results.length === 0) {
      writeStdout("No installed plugins to update.\n")
      return 0
    }
    for (const r of results) {
      if (!r.ok) {
        writeStderr(`✗ ${r.name} (${r.scope}): ${r.error ?? "update failed"}\n`)
      } else if (r.updated) {
        writeStdout(`✓ Updated '${r.name}' (${r.scope}): ${r.previousVersion} -> ${r.nextVersion}\n`)
      } else {
        writeStdout(`• '${r.name}' (${r.scope}) is up to date (v${r.nextVersion ?? r.previousVersion}).\n`)
      }
    }
    return allOk ? 0 : 1
  }

  if (parsed.action === "marketplace-list") {
    const marketplaces = listMarketplaces({ homeDir })
    if (parsed.json) {
      writeStdout(`${JSON.stringify(marketplaces, null, 2)}\n`)
      return 0
    }
    if (marketplaces.length === 0) {
      writeStdout("No plugin marketplaces configured.\n")
      return 0
    }
    for (const m of marketplaces) {
      writeStdout(`  • ${m.name} [${m.sourceType}] — ${m.source}\n`)
    }
    return 0
  }

  if (parsed.action === "marketplace-add") {
    const res = addMarketplace(parsed.name, parsed.source, {
      cwd,
      homeDir,
      description: parsed.description
    })
    if (parsed.json) {
      writeStdout(`${JSON.stringify(res, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok) {
      writeStderr(`Error: ${res.error}\n`)
      return 1
    }
    writeStdout(
      `Added marketplace '${res.marketplace.name}' (${res.marketplace.sourceType}): ${res.marketplace.source}\n`
    )
    return 0
  }

  if (parsed.action === "marketplace-remove") {
    const res = removeMarketplace(parsed.name, { homeDir })
    if (parsed.json) {
      writeStdout(`${JSON.stringify(res, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok) {
      writeStderr(`Error: ${res.error ?? "Failed to remove marketplace."}\n`)
      return 1
    }
    writeStdout(`Removed marketplace '${parsed.name}'.\n`)
    return 0
  }

  // marketplace-search
  const discovered = await discoverMarketplacePlugins({
    cwd,
    homeDir,
    env: options.env,
    marketplace: parsed.marketplace,
    query: parsed.query,
    fetchImpl: options.fetchImpl,
    execFileImpl: options.execFileImpl
  })
  if (parsed.json) {
    writeStdout(`${JSON.stringify(discovered, null, 2)}\n`)
    return discovered.errors.length > 0 && discovered.plugins.length === 0 ? 1 : 0
  }
  if (discovered.plugins.length === 0) {
    writeStdout("No marketplace plugins matched.\n")
  } else {
    for (const item of discovered.plugins) {
      const status = item.installed
        ? item.updateAvailable
          ? `installed v${item.installedVersion} · update available`
          : `installed v${item.installedVersion}`
        : "available"
      writeStdout(
        `  • ${item.entry.name}@${item.entry.version} [${item.marketplace} · ${status}]${item.entry.description ? ` — ${item.entry.description}` : ""}\n`
      )
    }
  }
  for (const err of discovered.errors) {
    writeStderr(`  ⚠ ${err.marketplace}: ${err.error}\n`)
  }
  return discovered.errors.length > 0 && discovered.plugins.length === 0 ? 1 : 0
}
