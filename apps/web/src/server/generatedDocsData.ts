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
curl -fsSL ${o}/oa-mcp.cjs   -o ~/.openagents/bin/oa-mcp   && chmod +x ~/.openagents/bin/oa-mcp
curl -fsSL ${o}/oa-chats.cjs -o ~/.openagents/bin/oa-chats && chmod +x ~/.openagents/bin/oa-chats
export PATH="$HOME/.openagents/bin:$PATH"
\`\`\`

## Quick verification

\`\`\`sh
psionic-code doctor
oa-mcp search --limit 10 --json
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
