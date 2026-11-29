#!/usr/bin/env node
// Firm reason: 6 (Effect v4 TypeScript interactive CLI entrypoint consuming OpenAgents MCP 2026-07-28 endpoints)
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { Effect } from "effect";
import {
  DEFAULT_MCP_URL,
  EffectMcpHttpClient,
  McpCliError,
  probeOpenAgentsEndpoint,
  runStdioSession,
} from "./client.ts";

export interface ParsedCliArgs {
  readonly command: string;
  readonly args: readonly string[];
  readonly url: string;
  readonly token: string;
  readonly requireCimd: boolean;
  readonly requireDpop: boolean;
  readonly legacy2025: boolean;
  readonly stdioCmd: readonly string[];
  readonly help: boolean;
}

export function parseCliArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): ParsedCliArgs {
  let url = env.OPENAGENTS_MCP_URL || DEFAULT_MCP_URL;
  let token = env.OPENAGENTS_API_TOKEN || "";
  let requireCimd = false;
  let requireDpop = false;
  let legacy2025 = false;
  let help = false;
  const positional: string[] = [];
  let stdioCmd: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      stdioCmd = argv.slice(i + 1);
      break;
    } else if (a === "--url" && i + 1 < argv.length) {
      url = argv[++i];
    } else if (a === "--token" && i + 1 < argv.length) {
      token = argv[++i];
    } else if (a === "--require-cimd") {
      requireCimd = true;
    } else if (a === "--require-dpop") {
      requireDpop = true;
    } else if (a === "--legacy-2025") {
      legacy2025 = true;
    } else if (a === "--help" || a === "-h") {
      help = true;
    } else {
      positional.push(a);
    }
  }

  return {
    command: positional[0] ?? "probe",
    args: positional.slice(1),
    url,
    token,
    requireCimd,
    requireDpop,
    legacy2025,
    stdioCmd,
    help,
  };
}

function printUsage(): void {
  console.log(`openagents-mcp-cli — Effect v4 TypeScript CLI for OpenAgents MCP 2026-07-28

Usage:
  openagents-mcp-cli probe [--url URL] [--require-cimd] [--require-dpop]
  openagents-mcp-cli discover [--url URL] [--token TOK]
  openagents-mcp-cli tools [--url URL] [--token TOK]
  openagents-mcp-cli call <tool> [jsonArgs] [--url URL] [--token TOK]
  openagents-mcp-cli resources [--url URL] [--token TOK]
  openagents-mcp-cli read <uri> [--url URL] [--token TOK]
  openagents-mcp-cli prompts [--url URL] [--token TOK]
  openagents-mcp-cli prompt <name> [jsonArgs] [--url URL] [--token TOK]
  openagents-mcp-cli repl [--url URL] [--token TOK]
  openagents-mcp-cli stdio [discover|call|read|prompt ...] [--legacy-2025] -- <cmd> [args...]`);
}

async function runRepl(client: EffectMcpHttpClient): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: "mcp> ",
  });
  let closed = false;
  rl.on("close", () => {
    closed = true;
  });
  const safePrompt = () => {
    if (!closed && process.stdin.isTTY) rl.prompt();
  };
  console.log("Interactive OpenAgents MCP REPL — commands: tools | call <name> [json] | resources | read <uri> | prompts | cache | quit");
  safePrompt();
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) {
      safePrompt();
      continue;
    }
    if (line === "quit" || line === "exit") break;
    const [sub, ...rest] = line.split(/\s+/);
    try {
      if (sub === "tools") {
        const r = await Effect.runPromise(client.rpc<{ tools?: { name: string; description?: string }[] }>("tools/list"));
        for (const t of r.tools ?? []) console.log(`  - ${t.name}: ${t.description ?? ""}`);
      } else if (sub === "call" && rest[0]) {
        const argsObj = rest.length > 1 ? (JSON.parse(rest.slice(1).join(" ")) as Record<string, unknown>) : {};
        const r = await Effect.runPromise(
          client.rpc<{ content?: { text?: string }[] }>("tools/call", { name: rest[0], arguments: argsObj }, rest[0]),
        );
        console.log(r.content?.[0]?.text ?? JSON.stringify(r, null, 2));
      } else if (sub === "resources") {
        const r = await Effect.runPromise(client.rpc<{ resources?: { uri: string; name: string }[] }>("resources/list"));
        for (const item of r.resources ?? []) console.log(`  - ${item.name} (${item.uri})`);
      } else if (sub === "read" && rest[0]) {
        const r = await Effect.runPromise(client.readResourceCached(rest[0]));
        console.log(`[cache=${r.cacheHit ? "HIT" : "MISS"} ttlMs=${r.ttlMs ?? 0}]\n${r.text}`);
      } else if (sub === "prompts") {
        const r = await Effect.runPromise(client.rpc<{ prompts?: { name: string }[] }>("prompts/list"));
        for (const p of r.prompts ?? []) console.log(`  - ${p.name}`);
      } else if (sub === "cache") {
        console.log(`cached_resources=${client.cacheSize()}`);
      } else {
        console.log("Unknown command. Try: tools, call, resources, read, prompts, cache, quit");
      }
    } catch (err) {
      console.error(`ERR: ${err instanceof Error ? err.message : String(err)}`);
    }
    safePrompt();
  }
  if (!closed) rl.close();
}

export const runCliProgram = (parsed: ParsedCliArgs) =>
  Effect.gen(function* () {
    if (parsed.help) {
      printUsage();
      return;
    }

    if (parsed.command === "probe") {
      const report = yield* probeOpenAgentsEndpoint({
        url: parsed.url,
        requireCimd: parsed.requireCimd,
        requireDpop: parsed.requireDpop,
      });
      console.log(`TARGET url=${report.url}`);
      for (const c of report.checks) {
        console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}: ${c.detail}`);
      }
      console.log("CLI_PROBE_OK");
      return;
    }

    if (parsed.command === "stdio") {
      const action = parsed.args[0] ?? "discover";
      const res = yield* runStdioSession({
        cmd: parsed.stdioCmd,
        action,
        arg1: parsed.args[1],
        arg2: parsed.args[2],
        legacy2025: parsed.legacy2025,
      });
      console.log(`CONNECTED mode=${res.mode} server=${res.serverName}/${res.serverVersion} tools=${res.tools.length}`);
      if (action !== "discover") {
        console.log(JSON.stringify(res.output, null, 2));
      }
      console.log("CLI_STDIO_OK");
      return;
    }

    const client = new EffectMcpHttpClient(parsed.url, parsed.token);
    const info = yield* client.discover();
    console.log(`CONNECTED mode=${info.mode} server=${info.serverName}/${info.serverVersion}`);

    switch (parsed.command) {
      case "discover": {
        console.log(JSON.stringify(info, null, 2));
        return;
      }
      case "tools": {
        const res = yield* client.rpc<{ tools?: { name: string; description?: string }[] }>("tools/list");
        console.log(`TOOLS count=${res.tools?.length ?? 0}`);
        for (const t of res.tools ?? []) console.log(`  - ${t.name}: ${t.description ?? ""}`);
        return;
      }
      case "call": {
        const name = parsed.args[0];
        if (!name) return yield* Effect.fail(new McpCliError({ message: "usage: call <tool> [jsonArgs]" }));
        const argsObj = parsed.args[1] ? (JSON.parse(parsed.args[1]) as Record<string, unknown>) : {};
        const res = yield* client.rpc<{ isError?: boolean; content?: { text?: string }[]; structuredContent?: unknown }>(
          "tools/call",
          { name, arguments: argsObj },
          name,
        );
        console.log(`TOOL_CALL name=${name} isError=${Boolean(res.isError)}`);
        console.log(res.content?.[0]?.text ?? JSON.stringify(res, null, 2));
        return;
      }
      case "resources": {
        const res = yield* client.rpc<{ resources?: { uri: string; name: string }[] }>("resources/list");
        console.log(`RESOURCES count=${res.resources?.length ?? 0}`);
        for (const r of res.resources ?? []) console.log(`  - ${r.name} (${r.uri})`);
        return;
      }
      case "read": {
        const uri = parsed.args[0];
        if (!uri) return yield* Effect.fail(new McpCliError({ message: "usage: read <uri>" }));
        const res = yield* client.readResourceCached(uri);
        console.log(`RESOURCE_READ uri=${uri} cache=${res.cacheHit ? "HIT" : "MISS"} bytes=${res.text.length}`);
        console.log(res.text);
        return;
      }
      case "prompts": {
        const res = yield* client.rpc<{ prompts?: { name: string; description?: string }[] }>("prompts/list");
        console.log(`PROMPTS count=${res.prompts?.length ?? 0}`);
        for (const p of res.prompts ?? []) console.log(`  - ${p.name}: ${p.description ?? ""}`);
        return;
      }
      case "prompt": {
        const name = parsed.args[0];
        if (!name) return yield* Effect.fail(new McpCliError({ message: "usage: prompt <name> [jsonArgs]" }));
        const argsObj = parsed.args[1] ? (JSON.parse(parsed.args[1]) as Record<string, string>) : {};
        const res = yield* client.rpc<{ messages?: unknown[] }>("prompts/get", { name, arguments: argsObj }, name);
        console.log(`PROMPT_GET name=${name} messages=${res.messages?.length ?? 0}`);
        console.log(JSON.stringify(res.messages ?? [], null, 2));
        return;
      }
      case "repl": {
        yield* Effect.tryPromise({
          try: () => runRepl(client),
          catch: (e) => new McpCliError({ message: `REPL error: ${String(e)}` }),
        });
        return;
      }
      default:
        return yield* Effect.fail(new McpCliError({ message: `Unknown command: ${parsed.command}` }));
    }
  });

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const parsed = parseCliArgs(process.argv.slice(2));
  Effect.runPromise(runCliProgram(parsed)).catch((err) => {
    console.error(`FAIL ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
