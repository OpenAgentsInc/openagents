// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone oa-desktop CLI, #14322).
/**
 * OpenAgents Cloud-to-Desktop & Desktop-to-Desktop CLI helper (`oa-desktop`).
 *
 * Works seamlessly across:
 *   1. Direct Sandbox Env (`OA_SANDBOX_BASE_URL` + `OA_SANDBOX_SESSION_SECRET`)
 *   2. Cloud Run Sandbox (`OA_DESKTOP_AUTH_FILE` set)
 *   3. Direct Reactive Convex (`CONVEX_URL` / `OA_CONVEX_URL` + `CONVEX_DEPLOY_KEY` or `OA_SYNC_TOKEN`)
 *   4. Direct Mac/Linux Desktop or CLI (`OA_DESKTOP_TOKEN` or `~/.openagents/desktop-bridge/bridge.env`)
 */
import { isRecord } from "./env-utils.ts"
import {
  buildActingAsIdentity,
  buildConvexAuthHeader,
  convexHttpCall,
  execConvex,
  listHostsConvex,
  mapConvexSummariesToCliHosts,
  readTransport,
  requestJson,
  selectHost,
  watchExecReactive
} from "./oa-desktop/convex.ts"
import {
  agentQCliUsageText,
  resolveLocalDesktopControlEndpoint,
  runAgentQSubcommand
} from "./oa-desktop/agent-q.ts"
import {
  collectDesktopDoctorReport,
  doctorCliUsageText,
  runDoctorSubcommand
} from "./oa-desktop/doctor.ts"
import {
  pairCliUsageText,
  parsePairArgs,
  runPairSubcommand,
  writePairedBridgeEnvFile
} from "./oa-desktop/pair.ts"
import {
  DESKTOP_CHATS_CAPABILITY,
  DESKTOP_CHATS_COMMAND_PREFIX,
  DESKTOP_WORKTREE_CAPABILITY,
  DESKTOP_WORKTREE_COMMAND_PREFIX,
  formatChatsOutput,
  formatWorktreeOutput,
  hostHasWorktreeIso,
  parseChatsArgs,
  parseWorktreeArgs,
  runChatsCommand,
  runWorktreeCommand,
  selectChatsHost,
  selectWorktreeHost
} from "./oa-desktop/subcommands.ts"

export {
  DESKTOP_CHATS_COMMAND_PREFIX,
  DESKTOP_CHATS_CAPABILITY,
  DESKTOP_WORKTREE_COMMAND_PREFIX,
  DESKTOP_WORKTREE_CAPABILITY,
  buildActingAsIdentity,
  buildConvexAuthHeader,
  readTransport,
  convexHttpCall,
  mapConvexSummariesToCliHosts,
  selectHost,
  selectChatsHost,
  parseChatsArgs,
  runChatsCommand,
  formatChatsOutput,
  hostHasWorktreeIso,
  selectWorktreeHost,
  parseWorktreeArgs,
  runWorktreeCommand,
  formatWorktreeOutput,
  watchExecReactive,
  listHostsConvex,
  execConvex,
  resolveLocalDesktopControlEndpoint,
  runAgentQSubcommand,
  collectDesktopDoctorReport,
  runDoctorSubcommand,
  parsePairArgs,
  runPairSubcommand,
  writePairedBridgeEnvFile
}

const usageText = (): string =>
  "Usage:\n" +
  doctorCliUsageText() +
  pairCliUsageText() +
  "  oa-desktop hosts [--json] [--http-only]\n" +
  "  oa-desktop exec [--host LABEL_OR_ID] [--grant ID] [--epoch N] [--cwd PATH] [--timeout MS] [--json] [--http-only] -- <command>\n" +
  "  oa-desktop chats list [--host LABEL_OR_ID] [--source all|antigravity|openagents] [--limit N] [--json] [--http-only]\n" +
  "  oa-desktop chats search <query> [--host LABEL_OR_ID] [--source all|antigravity|openagents] [--limit N] [--json] [--http-only]\n" +
  "  oa-desktop chats read <chatId> [--host LABEL_OR_ID] [--source antigravity|openagents] [--tail N] [--max-chars N] [--json] [--http-only]\n" +
  "  oa-desktop worktree ensure --repo OWNER/REPO --branch BRANCH --thread ID [--base-ref REF] [--host LABEL_OR_ID] [--json] [--http-only]\n" +
  "  oa-desktop worktree list [--thread ID] [--host LABEL_OR_ID] [--json] [--http-only]\n" +
  "  oa-desktop worktree status --thread ID [--repo OWNER/REPO] [--host LABEL_OR_ID] [--json] [--http-only]\n" +
  "  oa-desktop worktree remove --thread ID [--repo OWNER/REPO] [--host LABEL_OR_ID] [--json] [--http-only]\n" +
  agentQCliUsageText()

const bodyErrorText = (body: Record<string, unknown>): string =>
  typeof body["error"] === "string" && body["error"].length > 0
    ? body["error"]
    : JSON.stringify(body)

export const runCli = async (argv: ReadonlyArray<string>): Promise<number> => {
  const sub = argv[0]
  if (!sub || sub === "-h" || sub === "--help") {
    process.stderr.write(usageText())
    return 0
  }

  if (sub === "doctor") {
    return await runDoctorSubcommand(argv.slice(1))
  }

  if (sub === "pair") {
    return await runPairSubcommand(argv.slice(1))
  }

  if (sub === "agent-q") {
    return await runAgentQSubcommand(argv.slice(1))
  }

  const httpOnly = argv.includes("--http-only")
  const transport = readTransport({ httpOnly })

  if (sub === "hosts") {
    const asJson = argv.includes("--json")
    let res
    if (transport.mode === "convex") {
      res = await listHostsConvex(transport)
      if (!res.ok && transport.httpFallback) {
        res = await requestJson(transport.httpFallback, "GET", transport.httpFallback.hostsPath)
      }
    } else {
      res = await requestJson(transport, "GET", transport.hostsPath)
    }
    const { ok, status, body } = res
    if (!ok) {
      process.stderr.write(`oa-desktop hosts failed (${status}): ${bodyErrorText(body)}\n`)
      return 1
    }
    if (asJson) {
      process.stdout.write(`${JSON.stringify(body, null, 2)}\n`)
      return 0
    }
    const hosts = Array.isArray(body["hosts"]) ? body["hosts"] : []
    if (hosts.length === 0) {
      process.stdout.write("No connected desktop hosts found for this account.\n")
      return 0
    }
    for (const h of hosts) {
      if (!isRecord(h)) continue
      const state = h["online"] ? "ONLINE" : "offline"
      const roots = Array.isArray(h["workspaceRoots"])
        ? h["workspaceRoots"].map(String).join(", ")
        : ""
      const grants = Array.isArray(h["activeGrants"]) ? h["activeGrants"].filter(isRecord) : []
      const grantSummary =
        grants.length > 0
          ? grants
              .map((g) => {
                const rights = Array.isArray(g["rights"]) ? g["rights"].map(String).join(",") : ""
                return `${String(g["id"] ?? "")} [${rights}]`
              })
              .join("; ")
          : "no active grant"
      process.stdout.write(
        `${state}  host=${String(h["id"] ?? "")}  label="${String(h["label"] || h["hostname"] || "")}"  platform=${String(h["platform"] ?? "")}/${String(h["arch"] ?? "")}  epoch=${String(h["epoch"] ?? 0)}\n` +
          `  workspaces: ${roots}\n` +
          `  grants:     ${grantSummary}\n`
      )
    }
    return 0
  }

  if (sub === "exec") {
    let hostId: string | undefined = undefined
    let grantId: string | undefined = undefined
    let epoch: number | undefined = undefined
    let cwd: string | undefined = undefined
    let timeoutMs: number | undefined = undefined
    let asJson = false
    const cmdParts: Array<string> = []
    let afterDashDash = false

    for (let i = 1; i < argv.length; i++) {
      const tok = argv[i]
      if (tok === undefined) continue
      if (afterDashDash) {
        cmdParts.push(tok)
        continue
      }
      if (tok === "--") {
        afterDashDash = true
        continue
      }
      if (tok === "--json") {
        asJson = true
        continue
      }
      if (tok === "--http-only") {
        continue
      }
      if (tok === "--host" && i + 1 < argv.length) {
        hostId = argv[++i]
        continue
      }
      if (tok === "--grant" && i + 1 < argv.length) {
        grantId = argv[++i]
        continue
      }
      if (tok === "--epoch" && i + 1 < argv.length) {
        epoch = Number(argv[++i])
        continue
      }
      if (tok === "--cwd" && i + 1 < argv.length) {
        cwd = argv[++i]
        continue
      }
      if (tok === "--timeout" && i + 1 < argv.length) {
        timeoutMs = Number(argv[++i])
        continue
      }
      cmdParts.push(tok)
    }

    const command = cmdParts.join(" ").trim()
    if (!command) {
      process.stderr.write("oa-desktop exec requires a command.\n")
      process.stderr.write(usageText())
      return 2
    }

    const payload = {
      command,
      ...(hostId ? { hostId } : {}),
      ...(grantId ? { grantId } : {}),
      ...(typeof epoch === "number" && Number.isFinite(epoch) ? { epoch } : {}),
      ...(cwd ? { cwd } : {}),
      ...(typeof timeoutMs === "number" && Number.isFinite(timeoutMs) ? { timeoutMs } : {})
    }

    const { ok, status, body } =
      transport.mode === "convex"
        ? await execConvex(transport, payload)
        : await requestJson(
            transport,
            "POST",
            transport.execPath,
            transport.accountId ? { ...payload, accountId: transport.accountId } : payload
          )

    const exitCodeNum = typeof body["exitCode"] === "number" ? body["exitCode"] : undefined
    if (asJson) {
      process.stdout.write(`${JSON.stringify(body, null, 2)}\n`)
      return ok && exitCodeNum === 0 ? 0 : (exitCodeNum ?? 1)
    }
    if (!ok) {
      const code = typeof body["code"] === "string" && body["code"] ? ` [${body["code"]}]` : ""
      process.stderr.write(`oa-desktop exec refused (${status})${code}: ${bodyErrorText(body)}\n`)
      return 1
    }
    if (typeof body["stdout"] === "string" && body["stdout"]) process.stdout.write(body["stdout"])
    if (typeof body["stderr"] === "string" && body["stderr"]) process.stderr.write(body["stderr"])
    if (body["truncated"]) {
      process.stderr.write("\n[oa-desktop: output truncated at 256 KiB]\n")
    }
    return exitCodeNum ?? (body["status"] === "completed" ? 0 : 1)
  }

  if (sub === "chats") {
    const parsed = parseChatsArgs(argv.slice(1))
    if (!parsed.ok) {
      process.stderr.write(`oa-desktop chats error: ${parsed.error}\n`)
      process.stderr.write(usageText())
      return 2
    }
    const res = await runChatsCommand(transport, parsed)
    if (parsed.asJson) {
      process.stdout.write(`${JSON.stringify(res.body, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok) {
      const code =
        typeof res.body["code"] === "string" && res.body["code"] ? ` [${res.body["code"]}]` : ""
      process.stderr.write(
        `oa-desktop chats failed (${res.status})${code}: ${bodyErrorText(res.body)}\n`
      )
      return 1
    }
    process.stdout.write(formatChatsOutput(res.body, res.host?.label || "desktop"))
    return 0
  }

  if (sub === "worktree") {
    const parsed = parseWorktreeArgs(argv.slice(1))
    if (!parsed.ok) {
      process.stderr.write(`oa-desktop worktree error: ${parsed.error}\n`)
      process.stderr.write(usageText())
      return 2
    }
    const res = await runWorktreeCommand(transport, parsed)
    if (parsed.asJson) {
      process.stdout.write(`${JSON.stringify(res.body, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok) {
      const code =
        typeof res.body["code"] === "string" && res.body["code"] ? ` [${res.body["code"]}]` : ""
      process.stderr.write(
        `oa-desktop worktree failed (${res.status})${code}: ${bodyErrorText(res.body)}\n`
      )
      return 1
    }
    process.stdout.write(formatWorktreeOutput(res.body, res.host?.label || "desktop"))
    return 0
  }

  process.stderr.write(`Unknown subcommand: ${sub}\n`)
  process.stderr.write(usageText())
  return 2
}
