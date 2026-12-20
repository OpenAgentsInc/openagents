import fs from "node:fs"
import fsPromises from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { loadCsf } from "storybook/internal/csf-tools"
import type { Indexer, IndexInput } from "storybook/internal/types"
import ts from "typescript"
import type { Plugin } from "vite"
import { toStoryExportName } from "./storyExportName.ts"

export interface ParsedDefineStoryEntry {
  readonly storyName: string
  readonly exportName: string
}

export interface ParsedDefineStoriesFile {
  readonly group: string
  readonly title: string
  readonly status: string
  readonly stories: ReadonlyArray<ParsedDefineStoryEntry>
  readonly exportDefaultStart: number
  readonly callStart: number
}

const readPropertyName = (name: ts.PropertyName): string | undefined => {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text
  }
  return undefined
}

export const parseDefineStoriesSource = (
  code: string,
  fileName = "story.stories.ts"
): ParsedDefineStoriesFile | undefined => {
  if (!code.includes("defineStories")) return undefined

  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)

  for (const stmt of sf.statements) {
    if (!ts.isExportAssignment(stmt) || stmt.isExportEquals) continue
    const expr = stmt.expression
    if (!ts.isCallExpression(expr)) continue
    const callee = expr.expression
    const isDefineStoriesCall =
      (ts.isIdentifier(callee) && callee.text === "defineStories") ||
      (ts.isPropertyAccessExpression(callee) && callee.name.text === "defineStories")
    if (!isDefineStoriesCall) continue

    const arg0 = expr.arguments[0]
    if (arg0 === undefined || !ts.isObjectLiteralExpression(arg0)) continue

    let group: string | undefined
    let title: string | undefined
    let status = "draft"
    const rawStoryNames: Array<string> = []

    for (const prop of arg0.properties) {
      if (!ts.isPropertyAssignment(prop)) continue
      const key = readPropertyName(prop.name)
      if (key === "group" && ts.isStringLiteralLike(prop.initializer)) {
        group = prop.initializer.text
      } else if (key === "title" && ts.isStringLiteralLike(prop.initializer)) {
        title = prop.initializer.text
      } else if (key === "status" && ts.isStringLiteralLike(prop.initializer)) {
        status = prop.initializer.text
      } else if (key === "stories" && ts.isObjectLiteralExpression(prop.initializer)) {
        for (const storyProp of prop.initializer.properties) {
          if (
            ts.isPropertyAssignment(storyProp) ||
            ts.isShorthandPropertyAssignment(storyProp) ||
            ts.isMethodDeclaration(storyProp)
          ) {
            const storyName = readPropertyName(storyProp.name)
            if (storyName !== undefined) {
              rawStoryNames.push(storyName)
            }
          }
        }
      }
    }

    if (group === undefined || title === undefined || rawStoryNames.length === 0) {
      continue
    }

    const usedExports = new Set<string>()
    const stories: Array<ParsedDefineStoryEntry> = rawStoryNames.map((storyName, index) => {
      let exportName = toStoryExportName(storyName, index)
      if (usedExports.has(exportName)) {
        exportName = `${exportName}_${index}`
      }
      usedExports.add(exportName)
      return { storyName, exportName }
    })

    return {
      group,
      title,
      status,
      stories,
      exportDefaultStart: stmt.getStart(sf),
      callStart: expr.getStart(sf)
    }
  }

  return undefined
}

export const transformDefineStoriesModule = (
  code: string,
  fileName = "story.stories.ts",
  runtimeSpecifier = "@openagentsinc/storybook-effect-ui/define-stories-runtime"
): string | undefined => {
  const parsed = parseDefineStoriesSource(code, fileName)
  if (parsed === undefined) return undefined

  const before = code.slice(0, parsed.exportDefaultStart)
  const fromCall = code.slice(parsed.callStart)

  const exportLines: Array<string> = [
    "",
    "const __oaCsf = __oaCreateCsf(__oaStoryFile)",
    "export default __oaCsf.meta",
    "export const __namedExportsOrder = __oaCsf.order"
  ]

  parsed.stories.forEach((entry, index) => {
    const localVar = `__oaStory_${index}`
    exportLines.push(
      `const ${localVar} = __oaCsf.stories[${JSON.stringify(entry.exportName)}]!`,
      `export { ${localVar} as ${entry.exportName} }`
    )
  })

  return [
    `import { createCsfFromStoryFile as __oaCreateCsf } from ${JSON.stringify(runtimeSpecifier)}`,
    `${before}const __oaStoryFile = ${fromCall}`,
    ...exportLines,
    ""
  ].join("\n")
}

const STORY_FILE_RE = /\.(stories|story)\.[cm]?[jt]sx?$/
const DEFAULT_RUNTIME_SPECIFIER = "@openagentsinc/storybook-effect-ui/define-stories-runtime"

declare const __dirname: string | undefined

const resolveDefaultRuntimePath = (): string => {
  const here =
    typeof __dirname === "string"
      ? __dirname
      : typeof import.meta.url === "string"
        ? path.dirname(fileURLToPath(import.meta.url))
        : process.cwd()
  const jsCandidate = path.resolve(here, "defineStoriesRuntime.js")
  if (fs.existsSync(jsCandidate)) return jsCandidate
  const tsCandidate = path.resolve(here, "defineStoriesRuntime.ts")
  if (fs.existsSync(tsCandidate)) return tsCandidate
  return jsCandidate
}

export const defineStoriesIndexer: Indexer = {
  test: STORY_FILE_RE,
  createIndex: async (fileName, options): Promise<Array<IndexInput>> => {
    const code = await fsPromises.readFile(fileName, "utf8")
    const parsed = parseDefineStoriesSource(code, fileName)
    if (parsed !== undefined) {
      const resolvedTitle = options.makeTitle(`${parsed.group}/${parsed.title}`)
      return parsed.stories.map(
        (entry): IndexInput => ({
          type: "story",
          importPath: fileName,
          exportName: entry.exportName,
          name: entry.storyName,
          title: resolvedTitle,
          tags: ["autodocs", `status:${parsed.status}`]
        })
      )
    }
    return loadCsf(code, { ...options, fileName }).parse().indexInputs
  }
}

export interface DefineStoriesVitePluginOptions {
  readonly runtimeSpecifier?: string | undefined
}

export const defineStoriesVitePlugin = (
  options: DefineStoriesVitePluginOptions = {}
): Plugin => {
  const runtimeSpecifier = options.runtimeSpecifier ?? DEFAULT_RUNTIME_SPECIFIER
  const resolvedDefaultRuntimePath = resolveDefaultRuntimePath()

  return {
    name: "openagents:define-stories-csf",
    enforce: "pre",
    resolveId(source) {
      if (source === DEFAULT_RUNTIME_SPECIFIER) {
        return resolvedDefaultRuntimePath
      }
      return null
    },
    transform(code, id) {
      const cleanId = id.split("?")[0] ?? id
      if (cleanId.includes("/node_modules/") || !STORY_FILE_RE.test(cleanId)) {
        return null
      }
      const transformed = transformDefineStoriesModule(code, cleanId, runtimeSpecifier)
      if (transformed === undefined) return null
      return {
        code: transformed,
        map: null
      }
    }
  }
}
