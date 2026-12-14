import type fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import {
  admitSkillBundle,
  classifySkillSyncThreeWay,
  isValidSkillSlug,
  type SkillBundleFile,
  type SkillSyncForceMode
} from "@openagentsinc/shared/workspace-arch-skills.ts"
import { isRecord, parseJsonSafe } from "./env-utils.ts"

export type EnvMap = Readonly<Record<string, string | undefined>>
export type FetchLike = typeof fetch

export interface OaProRuntimeOptions {
  readonly env?: EnvMap | undefined
  readonly envFile?: string | undefined
  readonly cwd?: string | undefined
  readonly fetchImpl?: FetchLike | undefined
  readonly stdout?: ((text: string) => void) | undefined
  readonly stderr?: ((text: string) => void) | undefined
}

export interface ProAuthConfig {
  readonly origin: string
  readonly headers: Readonly<Record<string, string>>
}

export interface ParsedCliFlags {
  readonly bools: ReadonlySet<string>
  readonly positional: ReadonlyArray<string>
  readonly getOne: (key: string) => string | undefined
}

export interface ArchSkillsCliDeps {
  readonly parsed: ParsedCliFlags
  readonly opts: OaProRuntimeOptions
  readonly defaultCwd: string
  readonly defaultOrigin: string
  readonly httpTimeoutMs: number
  readonly fetchImpl: FetchLike
  readonly stdout: (text: string) => void
  readonly stderr: (text: string) => void
  readonly resolveProAuth: (
    explicitOrigin: string | undefined,
    opts: OaProRuntimeOptions
  ) => ProAuthConfig
  readonly mapRpcExitCode: (httpStatus: number) => number
}

const buildHeadersAndOrigin = (deps: ArchSkillsCliDeps): {
  readonly origin: string
  readonly headers: Record<string, string>
} => {
  const { parsed, opts, defaultOrigin, resolveProAuth } = deps
  const origin = (
    parsed.getOne("origin") ||
    opts.env?.["OA_CONTROL_PLANE_ORIGIN"] ||
    process.env["OA_CONTROL_PLANE_ORIGIN"] ||
    defaultOrigin
  )
    .trim()
    .replace(/\/+$/, "")

  const explicitToken = (parsed.getOne("token") ?? "").trim()
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/json"
  }
  if (explicitToken) {
    headers["authorization"] = `Bearer ${explicitToken}`
  } else {
    try {
      Object.assign(headers, resolveProAuth(origin, opts).headers)
    } catch {
      // Allow open-mode local control plane
    }
  }
  return { origin, headers }
}

export const runSyncSkillsCommand = async (deps: ArchSkillsCliDeps): Promise<number> => {
  const { parsed, defaultCwd, httpTimeoutMs, fetchImpl, stdout, stderr, mapRpcExitCode } = deps
  const verb = (parsed.positional[0] ?? "").trim()
  if (verb !== "skills") {
    stderr(
      "Usage: oa-pro sync skills [--dir .agents/skills] [--direction both|push|pull] [--dry-run] [--force-local|--force-remote]\n"
    )
    return 2
  }
  const skillsDir = path.resolve(defaultCwd, parsed.getOne("dir") ?? ".agents/skills")
  const direction = (parsed.getOne("direction") ?? "both").trim().toLowerCase()
  if (direction !== "both" && direction !== "push" && direction !== "pull") {
    stderr('oa-pro sync skills: --direction must be "both", "push", or "pull".\n')
    return 2
  }
  const forceMode: SkillSyncForceMode = parsed.bools.has("force-local")
    ? "force_local"
    : parsed.bools.has("force-remote")
      ? "force_remote"
      : "none"
  const dryRun = parsed.bools.has("dry-run")
  const scope = parsed.getOne("scope") ?? "account"
  const scopeId = parsed.getOne("scope-id") ?? "self"
  const { origin, headers } = buildHeadersAndOrigin(deps)

  const callAction = async (action: string, input: Record<string, unknown>) => {
    const res = await fetchImpl(`${origin}/api/v1/invoke`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action,
        scope,
        scope_id: scopeId,
        input,
        options: { version: 1 }
      }),
      signal: AbortSignal.timeout(httpTimeoutMs)
    })
    const json = (await res.json()) as Record<string, unknown>
    return { status: res.status, ok: res.ok, body: json }
  }

  const manifestPath = path.join(skillsDir, ".sync-manifest.json")
  const baseShas: Record<string, string> = {}
  const rawManifest = await fsp.readFile(manifestPath, "utf8").catch(() => null)
  if (rawManifest !== null) {
    const decoded = parseJsonSafe(rawManifest)
    if (decoded.ok && isRecord(decoded.value) && isRecord(decoded.value["skills"])) {
      for (const [k, v] of Object.entries(decoded.value["skills"])) {
        if (typeof v === "string") baseShas[k] = v
      }
    }
  }

  const localBundles = new Map<
    string,
    { readonly sha256: string; readonly files: ReadonlyArray<SkillBundleFile> }
  >()
  const rootEntries = await fsp.readdir(skillsDir, { withFileTypes: true }).catch(() => null)
  if (rootEntries !== null) {
    for (const entry of rootEntries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue
      const slug = entry.name
      if (!isValidSkillSlug(slug)) continue
      const slugRoot = path.join(skillsDir, slug)
      const files: Array<SkillBundleFile> = []
      let foundSymlink = false
      const walkRel = async (relDir: string): Promise<void> => {
        const absDir = relDir ? path.join(slugRoot, relDir) : slugRoot
        const subEntries = await fsp.readdir(absDir, { withFileTypes: true }).catch(
          (): Array<fs.Dirent> => []
        )
        for (const sub of subEntries) {
          if (sub.name.startsWith(".")) continue
          if (sub.isSymbolicLink()) {
            foundSymlink = true
            return
          }
          const relFile = relDir ? `${relDir}/${sub.name}` : sub.name
          if (sub.isDirectory()) {
            await walkRel(relFile)
          } else if (sub.isFile()) {
            files.push({
              path: relFile,
              content: await fsp.readFile(path.join(slugRoot, relFile), "utf8")
            })
          }
        }
      }
      await walkRel("")
      if (foundSymlink) {
        stderr(`oa-pro sync skills (${slug}) [skill_path_escape]: symlinks forbidden in skill bundle.\n`)
        return 2
      }
      if (files.length === 0) continue
      const admitted = admitSkillBundle(files)
      if (!admitted.ok) {
        stderr(`oa-pro sync skills (${slug}) [${admitted.code}]: ${admitted.message}\n`)
        return 2
      }
      localBundles.set(slug, {
        sha256: admitted.bundleSha256,
        files: admitted.normalizedFiles
      })
    }
  }

  const remResp = await callAction("openagents.skill.list_manifest", {})
  if (!remResp.ok) {
    stderr(`oa-pro sync skills: failed to list remote skills (${remResp.status}).\n`)
    return mapRpcExitCode(remResp.status)
  }
  const remoteMap = new Map<string, string>()
  const remResult = isRecord(remResp.body["result"]) ? remResp.body["result"] : {}
  const remSkills = Array.isArray(remResult["skills"]) ? remResult["skills"] : []
  for (const s of remSkills) {
    if (isRecord(s) && typeof s["slug"] === "string" && typeof s["bundle_sha256"] === "string") {
      remoteMap.set(s["slug"], s["bundle_sha256"])
    }
  }

  const allSlugs = Array.from(new Set([...localBundles.keys(), ...remoteMap.keys()])).sort()
  const pushed: Array<string> = []
  const pulled: Array<string> = []
  const inSync: Array<string> = []
  const conflicts: Array<string> = []

  for (const slug of allSlugs) {
    const local = localBundles.get(slug)
    const remoteSha = remoteMap.get(slug) ?? null
    const decision = classifySkillSyncThreeWay({
      baseSha256: baseShas[slug] ?? null,
      localSha256: local?.sha256 ?? null,
      remoteSha256: remoteSha,
      forceMode
    })
    if (decision === "in_sync" || decision === "noop") {
      if (local) baseShas[slug] = local.sha256
      inSync.push(slug)
      continue
    }
    if (decision === "conflict_diverged") {
      conflicts.push(slug)
      continue
    }
    if (decision === "push_local" && local && (direction === "both" || direction === "push")) {
      if (!dryRun) {
        const putRes = await callAction("openagents.skill.put_bundle", {
          slug,
          files: local.files,
          ...(remoteSha ? { expected_sha256: remoteSha } : {})
        })
        if (!putRes.ok) {
          stderr(`oa-pro sync skills: push '${slug}' failed (${putRes.status}).\n`)
          return mapRpcExitCode(putRes.status)
        }
        baseShas[slug] = local.sha256
      }
      pushed.push(slug)
    } else if (
      decision === "pull_remote" &&
      remoteSha &&
      (direction === "both" || direction === "pull")
    ) {
      if (!dryRun) {
        const getRes = await callAction("openagents.skill.get_bundle", { slug })
        if (!getRes.ok) {
          stderr(`oa-pro sync skills: pull '${slug}' failed (${getRes.status}).\n`)
          return mapRpcExitCode(getRes.status)
        }
        const getResult = isRecord(getRes.body["result"]) ? getRes.body["result"] : {}
        const fetchedFiles = Array.isArray(getResult["files"]) ? getResult["files"] : []
        const targetDir = path.join(skillsDir, slug)
        await fsp.mkdir(targetDir, { recursive: true })
        for (const f of fetchedFiles) {
          if (isRecord(f) && typeof f["path"] === "string" && typeof f["content"] === "string") {
            const dest = path.join(targetDir, f["path"])
            await fsp.mkdir(path.dirname(dest), { recursive: true })
            await fsp.writeFile(dest, f["content"], "utf8")
          }
        }
        baseShas[slug] =
          typeof getResult["bundle_sha256"] === "string" ? getResult["bundle_sha256"] : remoteSha
      }
      pulled.push(slug)
    }
  }

  if (!dryRun && (pushed.length > 0 || pulled.length > 0 || inSync.length > 0)) {
    await fsp.mkdir(skillsDir, { recursive: true })
    await fsp.writeFile(
      manifestPath,
      JSON.stringify({ version: 1, skills: baseShas }, null, 2),
      "utf8"
    )
  }

  const summary = {
    ok: conflicts.length === 0,
    dryRun,
    pushed,
    pulled,
    inSync,
    conflicts
  }
  stdout(`${JSON.stringify(summary, null, 2)}\n`)
  if (conflicts.length > 0) {
    stderr(
      `Three-way skill sync halted on divergent edits: ${conflicts.join(", ")}. Pass --force-local or --force-remote to resolve.\n`
    )
    return 5
  }
  return 0
}

export const runArchDescribeCommand = async (deps: ArchSkillsCliDeps): Promise<number> => {
  const { parsed, defaultCwd, httpTimeoutMs, fetchImpl, stdout, stderr, mapRpcExitCode } = deps
  const verb = (parsed.positional[0] ?? "").trim()
  if (verb !== "describe") {
    stderr(
      "Usage: oa-pro arch describe [--tag <tag>] [--svg <out.svg>] [--scope <s>] [--scope-id <id>]\n"
    )
    return 2
  }
  const tag = parsed.getOne("tag")
  const svgOut = parsed.getOne("svg")
  const scope = parsed.getOne("scope") ?? "account"
  const scopeId = parsed.getOne("scope-id") ?? "self"
  const { origin, headers } = buildHeadersAndOrigin(deps)

  const action = svgOut ? "openagents.arch.render_svg" : "openagents.arch.describe"
  const res = await fetchImpl(`${origin}/api/v1/invoke`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      action,
      scope,
      scope_id: scopeId,
      input: { ...(tag ? { tag } : {}) },
      options: { version: 1 }
    }),
    signal: AbortSignal.timeout(httpTimeoutMs)
  })
  const json = (await res.json()) as Record<string, unknown>
  if (!res.ok) {
    stderr(`oa-pro arch describe failed (${res.status}).\n`)
    return mapRpcExitCode(res.status)
  }
  const resultObj = isRecord(json["result"]) ? json["result"] : {}
  if (svgOut && typeof resultObj["svg"] === "string") {
    const targetSvg = path.resolve(defaultCwd, svgOut)
    await fsp.mkdir(path.dirname(targetSvg), { recursive: true })
    await fsp.writeFile(targetSvg, resultObj["svg"], "utf8")
  }
  stdout(`${JSON.stringify(resultObj, null, 2)}\n`)
  return 0
}
