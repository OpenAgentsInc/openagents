import actionBusData from "../generated/docs/action-bus.json" with { type: "json" }
import cliReferenceData from "../generated/docs/cli-reference.json" with { type: "json" }
import mcpToolsData from "../generated/docs/mcp-tools.json" with { type: "json" }
import modelsData from "../generated/docs/models.json" with { type: "json" }
import openApiRoutesData from "../generated/docs/openapi-routes.json" with { type: "json" }

export interface GeneratedCliCommand {
  readonly name: string
  readonly summary: string
}

export interface GeneratedCliEntry {
  readonly id: string
  readonly name: string
  readonly kind: string
  readonly source: string
  readonly install?: string | undefined
  readonly downloadPath?: string | undefined
  readonly docsPath: string
  readonly summary: string
  readonly commandCount?: number | undefined
  readonly commands?: ReadonlyArray<GeneratedCliCommand> | undefined
  readonly subcommands?: ReadonlyArray<string> | undefined
  readonly agentQActions?: ReadonlyArray<string> | undefined
  readonly rsiVerbs?: ReadonlyArray<string> | undefined
  readonly flags?: ReadonlyArray<string> | undefined
  readonly usage?: ReadonlyArray<string> | undefined
}

export interface GeneratedOpenApiRoute {
  readonly method: string
  readonly path: string
  readonly authScope: string
  readonly tag: string
  readonly summary: string
  readonly source: string
}

export interface GeneratedMcpTool {
  readonly name: string
  readonly group: string
  readonly surface: "control-plane" | "gateway"
  readonly description: string
  readonly readOnly: boolean
  readonly destructive: boolean
  readonly source: string
}

export interface GeneratedModelEntry {
  readonly id: string
  readonly upstreamModel: string
  readonly label: string
  readonly minTier: string
  readonly contextWindow: number
}

export interface GeneratedActionBusEntry {
  readonly name: string
  readonly namespace: string
  readonly version: number
  readonly effect: string
  readonly description: string
}

export const GENERATED_CLI_REFERENCE = cliReferenceData as {
  readonly clis: ReadonlyArray<GeneratedCliEntry>
}

export const GENERATED_OPENAPI_ROUTES = openApiRoutesData as {
  readonly routeCount: number
  readonly tags: ReadonlyArray<{ readonly name: string; readonly count: number }>
  readonly routes: ReadonlyArray<GeneratedOpenApiRoute>
}

export const GENERATED_MCP_TOOLS = mcpToolsData as {
  readonly toolCount: number
  readonly groups: ReadonlyArray<{ readonly name: string; readonly count: number }>
  readonly tools: ReadonlyArray<GeneratedMcpTool>
}

export const GENERATED_MODELS = modelsData as {
  readonly modelCount: number
  readonly models: ReadonlyArray<GeneratedModelEntry>
  readonly psionicQwen4Flags: ReadonlyArray<string>
}

export const GENERATED_ACTION_BUS = actionBusData as {
  readonly actionCount: number
  readonly namespaceCount: number
  readonly namespaces: ReadonlyArray<{ readonly name: string; readonly count: number }>
  readonly actions: ReadonlyArray<GeneratedActionBusEntry>
}

const escapePipe = (s: string): string => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim()

export const buildGeneratedControlPlaneMcpCardTools = (): ReadonlyArray<{
  readonly name: string
  readonly description: string
}> =>
  GENERATED_MCP_TOOLS.tools
    .filter((t) => t.surface === "control-plane")
    .map((t) => ({ name: t.name, description: t.description }))

const toCamelSegment = (seg: string): string =>
  seg
    .replace(/^\{(.+)\}$/, "By_$1")
    .replace(/[^a-zA-Z0-9]+(.)/g, (_, ch: string) => ch.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, "")
    .replace(/^./, (ch) => ch.toUpperCase())

const makeGeneratedOperationId = (method: string, openApiPath: string, used: Set<string>): string => {
  const parts = openApiPath
    .split("/")
    .filter(Boolean)
    .map(toCamelSegment)
  const base = `${method.toLowerCase()}${parts.join("")}`
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  let idx = 2
  while (used.has(`${base}${idx}`)) idx += 1
  const unique = `${base}${idx}`
  used.add(unique)
  return unique
}

export const mergeGeneratedOpenApiSpec = (input: {
  readonly handTags: ReadonlyArray<{ readonly name: string; readonly description: string }>
  readonly handPaths: Record<string, Record<string, unknown>>
  readonly standardRateHeaders: Record<string, unknown>
  readonly authErrors: Record<string, unknown>
  readonly problemResp: (description: string) => Record<string, unknown>
}): {
  readonly tags: Array<{ readonly name: string; readonly description: string }>
  readonly paths: Record<string, Record<string, unknown>>
} => {
  const tags = [...input.handTags]
  const tagNames = new Set(tags.map((t) => t.name))
  for (const genTag of GENERATED_OPENAPI_ROUTES.tags) {
    if (!tagNames.has(genTag.name)) {
      tagNames.add(genTag.name)
      tags.push({
        name: genTag.name,
        description: `Auto-generated OpenAgents ${genTag.name} routes (${genTag.count} endpoints).`
      })
    }
  }

  const paths: Record<string, Record<string, unknown>> = {}
  const usedOpIds = new Set<string>()
  for (const [p, ops] of Object.entries(input.handPaths)) {
    paths[p] = { ...ops }
    for (const op of Object.values(ops)) {
      if (op && typeof op === "object" && "operationId" in op && typeof op.operationId === "string") {
        usedOpIds.add(op.operationId)
      }
    }
  }

  for (const route of GENERATED_OPENAPI_ROUTES.routes) {
    const methodKey = route.method.toLowerCase()
    const pathObj = paths[route.path] ?? {}
    if (methodKey in pathObj) continue

    const pathParams = [...route.path.matchAll(/\{([^}]+)\}/g)].map((m) => ({
      name: m[1]!,
      in: "path",
      required: true,
      schema: { type: "string" }
    }))

    const isPublic = route.authScope === "public"
    const operation: Record<string, unknown> = {
      operationId: makeGeneratedOperationId(route.method, route.path, usedOpIds),
      tags: [route.tag],
      summary: route.summary,
      description: `${route.summary} (auth scope: ${route.authScope}; source: ${route.source}).`,
      security: isPublic ? [] : [{ BearerAuth: [] }],
      ...(pathParams.length > 0 ? { parameters: pathParams } : {}),
      responses: {
        "200": {
          description: "Successful JSON or stream response",
          headers: input.standardRateHeaders,
          content: {
            "application/json": {
              schema: { type: "object", additionalProperties: true }
            }
          }
        },
        ...(isPublic
          ? { "500": input.problemResp("Unexpected server error") }
          : input.authErrors)
      }
    }

    pathObj[methodKey] = operation
    paths[route.path] = pathObj
  }

  return { tags, paths }
}

export const renderCliOverviewMarkdown = (o: string): string => {
  const rows = GENERATED_CLI_REFERENCE.clis
    .map((cli) => {
      const install = cli.downloadPath
        ? `\`curl -fsSL ${o}${cli.downloadPath}\``
        : cli.install
          ? `\`${cli.install}\``
          : `\`${cli.source}\``
      const link = `[${cli.name}](${o}${cli.docsPath})`
      return `| ${link} | \`${cli.kind}\` | ${install} | ${escapePipe(cli.summary)} |`
    })
    .join("\n")

  return `# CLI Overview

OpenAgents ships **${GENERATED_CLI_REFERENCE.clis.length}** focused CLIs and daemons generated and verified directly from source.

## Which CLI should I use?

| Binary | Kind | Install / Source | Purpose |
| --- | --- | --- | --- |
${rows}

## Install standalone CLIs

Download any zero-dependency standalone CLI directly from \`${o}\`:

\`\`\`sh
mkdir -p ~/.openagents/bin
curl -fsSL ${o}/oa-desktop.cjs -o ~/.openagents/bin/oa-desktop && chmod +x ~/.openagents/bin/oa-desktop
curl -fsSL ${o}/oa-pro.cjs     -o ~/.openagents/bin/oa-pro     && chmod +x ~/.openagents/bin/oa-pro
curl -fsSL ${o}/oa-mcp.cjs     -o ~/.openagents/bin/oa-mcp     && chmod +x ~/.openagents/bin/oa-mcp
curl -fsSL ${o}/oa-chats.cjs   -o ~/.openagents/bin/oa-chats   && chmod +x ~/.openagents/bin/oa-chats
export PATH="$HOME/.openagents/bin:$PATH"
\`\`\`

## Quick verification

\`\`\`sh
oa-desktop doctor --json
oa-mcp search --limit 10 --json
oa-pro rsi status --json
\`\`\``
}

export const renderOpenAgentsCliMarkdown = (o: string): string => {
  const cli = GENERATED_CLI_REFERENCE.clis.find((c) => c.id === "openagents")
  const cmds = cli?.commands ?? []
  const rows = cmds
    .map((cmd) => `| \`openagents ${cmd.name}\` | ${escapePipe(cmd.summary)} |`)
    .join("\n")

  return `# openagents CLI

Native zero-dependency Coax CLI (\`apps/cli/main.coax\`) exposing **${cmds.length}** top-level commands for account identity, chats, projects, Action Bus RPC, SDK codegen, dictation, local models, Pylon, and Earn Mode.

## Build from source

\`\`\`sh
apps/cli/build.sh
apps/cli/build/openagents help
\`\`\`

## Invoke Workspace Action Bus actions

\`\`\`sh
openagents rpc openagents.billing.summarize_tag_usage \\
  --scope project --scope-id <PROJECT_ID> \\
  --input '{"tag":"default"}'
\`\`\`

## Complete command reference (${cmds.length} commands)

| Command | Summary |
| --- | --- |
${rows}

See [Workspace Action Bus](${o}/docs/api/actions) for all **${GENERATED_ACTION_BUS.actionCount}** actions invocable via \`openagents rpc\`.`
}

export const renderOaDesktopCliMarkdown = (o: string): string => {
  const cli = GENERATED_CLI_REFERENCE.clis.find((c) => c.id === "oa-desktop")
  const subs = (cli?.subcommands ?? []).map((s) => `\`${s}\``).join(", ")
  const aq = (cli?.agentQActions ?? []).map((s) => `\`${s}\``).join(", ")
  const usageLines = (cli?.usage ?? []).join("\n")

  return `# oa-desktop CLI

Standalone zero-dependency CLI for OpenAgents Desktop diagnostics, workstation pairing, remote \`exec\`, chat history, isolated per-thread git worktrees, local Agent Q steering, split GPU routing, and external delegation.

## Install

\`\`\`sh
mkdir -p ~/.openagents/bin
curl -fsSL ${o}/oa-desktop.cjs -o ~/.openagents/bin/oa-desktop && chmod +x ~/.openagents/bin/oa-desktop
export PATH="$HOME/.openagents/bin:$PATH"
\`\`\`

## Subcommands

- **Top-level**: ${subs}
- **\`oa-desktop agent-q\` actions**: ${aq}

## Generated usage reference

\`\`\`text
${usageLines}
\`\`\`

## Common examples

\`\`\`sh
oa-desktop doctor --json
oa-desktop hosts --json
oa-desktop chats list --source all --limit 10 --json
oa-desktop agent-q status --json
oa-desktop agent-q run "Inspect git status and run unit tests" --cwd "$PWD" --json
\`\`\``
}

export const renderOaProCliMarkdown = (o: string): string => {
  const cli = GENERATED_CLI_REFERENCE.clis.find((c) => c.id === "oa-pro")
  const subs = (cli?.subcommands ?? []).map((s) => `\`${s}\``).join(", ")
  const rsi = (cli?.rsiVerbs ?? []).map((s) => `\`${s}\``).join(", ")
  const usageLines = (cli?.usage ?? []).join("\n")

  return `# oa-pro CLI

Standalone CLI for OpenAgents Pro workflows, deterministic Workspace SDK codegen, Recursive Self-Improvement (RSI) loops, architecture schematics, three-way skill sync, and Action Bus RPC.

## Install

\`\`\`sh
mkdir -p ~/.openagents/bin
curl -fsSL ${o}/oa-pro.cjs -o ~/.openagents/bin/oa-pro && chmod +x ~/.openagents/bin/oa-pro
export PATH="$HOME/.openagents/bin:$PATH"
\`\`\`

## Subcommands

- **Top-level**: ${subs}
- **\`oa-pro rsi\` verbs**: ${rsi}

## Generated usage reference

\`\`\`text
${usageLines}
\`\`\`

## Common examples

\`\`\`sh
oa-pro rsi status --json
oa-pro sdk generate --lang ts --origin ${o} --out ./sdk/ts
oa-pro docs --query "rsi"
\`\`\``
}

export const renderOaMcpCliMarkdown = (o: string): string => {
  const cli = GENERATED_CLI_REFERENCE.clis.find((c) => c.id === "oa-mcp")
  const subs = (cli?.subcommands ?? []).map((s) => `\`${s}\``).join(", ")
  const flags = (cli?.flags ?? []).map((f) => `\`${f}\``).join(", ")
  const usageLines = (cli?.usage ?? []).join("\n")

  return `# oa-mcp CLI

Standalone CLI for the OpenAgents Progressive MCP Tool Gateway (\`POST ${o}/mcp/gateway\`), including AST code-mode composition and resumable approval/elicitation cards.

## Install

\`\`\`sh
mkdir -p ~/.openagents/bin
curl -fsSL ${o}/oa-mcp.cjs -o ~/.openagents/bin/oa-mcp && chmod +x ~/.openagents/bin/oa-mcp
export PATH="$HOME/.openagents/bin:$PATH"
\`\`\`

## Subcommands & flags

- **Subcommands**: ${subs}
- **Flags**: ${flags}

## Generated usage reference

\`\`\`text
${usageLines}
\`\`\`

## Common examples

\`\`\`sh
oa-mcp search "github" --limit 10 --json
oa-mcp describe control-plane/list_projects --json
oa-mcp resume req_123 --approve --json
\`\`\``
}

export const renderApiEndpointGroupsMarkdown = (o: string): string => {
  const rows = GENERATED_OPENAPI_ROUTES.tags
    .map((t) => `| ${escapePipe(t.name)} | ${t.count} |`)
    .join("\n")
  return `## Live endpoint groups (${GENERATED_OPENAPI_ROUTES.routeCount} developer routes)

Every non-internal route declared across \`apps/web/src/server/routes/\` is automatically exported into [\`/openapi.json\`](${o}/openapi.json):

| Domain tag | Endpoints |
| --- | --- |
${rows}`
}

export const renderActionBusCatalogMarkdown = (o: string): string => {
  const nsRows = GENERATED_ACTION_BUS.namespaces
    .map((ns) => `| \`${ns.name}\` | ${ns.count} |`)
    .join("\n")

  const byNs = new Map<string, Array<GeneratedActionBusEntry>>()
  for (const a of GENERATED_ACTION_BUS.actions) {
    const list = byNs.get(a.namespace) ?? []
    list.push(a)
    byNs.set(a.namespace, list)
  }

  const sections = [...byNs.entries()]
    .map(([ns, items]) => {
      const rows = items
        .map(
          (a) =>
            `| \`${a.name}\` | \`v${a.version}\` | \`${a.effect}\` | ${escapePipe(a.description)} |`
        )
        .join("\n")
      return `### \`${ns}\` (${items.length})\n\n| Action | Version | Effect | Description |\n| --- | --- | --- | --- |\n${rows}`
    })
    .join("\n\n")

  return `# Workspace Action Bus

OpenAgents exposes **${GENERATED_ACTION_BUS.actionCount}** typed, versioned workspace actions across **${GENERATED_ACTION_BUS.namespaceCount}** namespaces via \`POST ${o}/api/v1/invoke\` and \`GET ${o}/api/v1/catalog/export\`.

## Invoke any action

\`\`\`sh
curl -sS -X POST ${o}/api/v1/invoke \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "action": "openagents.memory.list_facts",
    "version": 1,
    "scope": "project",
    "scope_id": "<PROJECT_ID>",
    "input": {}
  }'
\`\`\`

Or invoke from the terminal via \`openagents rpc <action>\` or typed clients in [\`@openagentsinc/workspace-sdk\`](${o}/docs/sdk).

## Namespaces (${GENERATED_ACTION_BUS.namespaceCount})

| Namespace | Actions |
| --- | --- |
${nsRows}

## Complete action reference (${GENERATED_ACTION_BUS.actionCount} actions)

${sections}`
}

export const renderMcpToolCatalogMarkdown = (): string => {
  const cpTools = GENERATED_MCP_TOOLS.tools.filter((t) => t.surface === "control-plane")
  const byGroup = new Map<string, Array<GeneratedMcpTool>>()
  for (const t of cpTools) {
    const list = byGroup.get(t.group) ?? []
    list.push(t)
    byGroup.set(t.group, list)
  }

  const sections = [...byGroup.entries()]
    .map(([group, items]) => {
      const rows = items
        .map(
          (t) =>
            `| \`${t.name}\` | ${t.readOnly ? "read" : t.destructive ? "destructive" : "write"} | ${escapePipe(t.description)} |`
        )
        .join("\n")
      return `### ${group} (${items.length})\n\n| Tool | Mode | Description |\n| --- | --- | --- |\n${rows}`
    })
    .join("\n\n")

  return `## Control Plane tool catalog (${cpTools.length} tools)

Generated directly from \`Tool.make(...)\` definitions across \`apps/web/src/mcp/\`:

${sections}`
}

export const renderMeshModelsTableMarkdown = (): string => {
  const rows = GENERATED_MODELS.models
    .map(
      (m) =>
        `| \`${m.id}\` | ${escapePipe(m.label)} | \`${m.minTier}\` | ${m.contextWindow.toLocaleString("en-US")} tokens |`
    )
    .join("\n")
  return `## All supported model IDs (${GENERATED_MODELS.modelCount})

Generated directly from \`MESH_SUPPORTED_MODELS\` in \`apps/web/src/server/MeshService.ts\`:

| Model ID | Label | Minimum tier | Context window |
| --- | --- | --- | --- |
${rows}`
}
