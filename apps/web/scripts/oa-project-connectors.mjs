/**
 * Programmatic `oa-project connectors` subcommand parser & runner.
 */

export const parseConnectorsCommand = (positionals, flags, setFlags, origin, asJson) => {
  const sub = (positionals[1] || "").trim().toLowerCase()
  if (!sub) {
    throw new Error(
      "connectors requires a subcommand: auth | browse | mount | list | sync | files | override | unmount."
    )
  }
  if (sub === "auth") {
    const provider = (positionals[2] || "google_drive").trim().toLowerCase()
    return {
      kind: "connectors-auth",
      provider,
      ownerScope: setFlags.has("--owner-scope") ? String(flags["--owner-scope"]).trim() : undefined,
      ownerId: setFlags.has("--owner-id") ? String(flags["--owner-id"]).trim() : undefined,
      accessMode: setFlags.has("--access-mode") ? String(flags["--access-mode"]).trim() : "read_write",
      returnTo: setFlags.has("--return-to") ? String(flags["--return-to"]).trim() : undefined,
      origin,
      asJson
    }
  }
  if (sub === "browse") {
    const connectionId = (positionals[2] || "").trim()
    if (!connectionId) throw new Error("connectors browse requires <connectionId>.")
    return {
      kind: "connectors-browse",
      connectionId,
      parentId: setFlags.has("--parent-id") ? String(flags["--parent-id"]).trim() : undefined,
      driveId: setFlags.has("--drive-id") ? String(flags["--drive-id"]).trim() : undefined,
      query: setFlags.has("--query") ? String(flags["--query"]).trim() : undefined,
      origin,
      asJson
    }
  }
  if (sub === "mount") {
    const scope = setFlags.has("--scope") ? String(flags["--scope"]).trim().toLowerCase() : ""
    const scopeId = setFlags.has("--scope-id") ? String(flags["--scope-id"]).trim() : ""
    const connectionId = setFlags.has("--connection") ? String(flags["--connection"]).trim() : ""
    const provider = setFlags.has("--provider")
      ? String(flags["--provider"]).trim().toLowerCase()
      : "google_drive"
    const alias = setFlags.has("--alias") ? String(flags["--alias"]).trim() : ""
    const folderId = setFlags.has("--folder-id") ? String(flags["--folder-id"]).trim() : ""
    if (!scope || !scopeId || !connectionId || !alias || !folderId) {
      throw new Error(
        "connectors mount requires --scope, --scope-id, --connection, --alias, and --folder-id."
      )
    }
    return {
      kind: "connectors-mount",
      scope,
      scopeId,
      connectionId,
      provider,
      alias,
      folderId,
      folderName: setFlags.has("--folder-name") ? String(flags["--folder-name"]).trim() : alias,
      driveId: setFlags.has("--drive-id") ? String(flags["--drive-id"]).trim() : undefined,
      visibility: setFlags.has("--visibility")
        ? String(flags["--visibility"]).trim().toLowerCase()
        : undefined,
      accessMode: setFlags.has("--access-mode")
        ? String(flags["--access-mode"]).trim().toLowerCase()
        : "read_write",
      syncMode: setFlags.has("--sync-mode")
        ? String(flags["--sync-mode"]).trim().toLowerCase()
        : "bidirectional",
      origin,
      asJson
    }
  }
  if (sub === "list") {
    return {
      kind: "connectors-list",
      projectId: setFlags.has("--project") ? String(flags["--project"]).trim() : undefined,
      effective: flags["--effective"] === true,
      scope: setFlags.has("--scope") ? String(flags["--scope"]).trim().toLowerCase() : undefined,
      scopeId: setFlags.has("--scope-id") ? String(flags["--scope-id"]).trim() : undefined,
      origin,
      asJson
    }
  }
  if (sub === "sync") {
    const mountId = (positionals[2] || "").trim()
    if (!mountId) throw new Error("connectors sync requires <mountId>.")
    return { kind: "connectors-sync", mountId, origin, asJson }
  }
  if (sub === "files") {
    const mountId = (positionals[2] || "").trim()
    if (!mountId) throw new Error("connectors files requires <mountId>.")
    return {
      kind: "connectors-files",
      mountId,
      mode: setFlags.has("--mode") ? String(flags["--mode"]).trim().toLowerCase() : "live",
      folderId: setFlags.has("--folder-id") ? String(flags["--folder-id"]).trim() : undefined,
      query: setFlags.has("--query") ? String(flags["--query"]).trim() : undefined,
      origin,
      asJson
    }
  }
  if (sub === "override") {
    const projectId = setFlags.has("--project") ? String(flags["--project"]).trim() : ""
    const mountId = setFlags.has("--mount") ? String(flags["--mount"]).trim() : ""
    const enabled = flags["--disable"] === true ? false : true
    if (!projectId || !mountId) {
      throw new Error("connectors override requires --project <projectId> --mount <teamMountId>.")
    }
    return { kind: "connectors-override", projectId, mountId, enabled, origin, asJson }
  }
  if (sub === "unmount") {
    const scope = setFlags.has("--scope") ? String(flags["--scope"]).trim().toLowerCase() : ""
    const scopeId = setFlags.has("--scope-id") ? String(flags["--scope-id"]).trim() : ""
    const mountId = (positionals[2] || "").trim()
    if (!scope || !scopeId || !mountId) {
      throw new Error("connectors unmount requires --scope <scope> --scope-id <id> <mountId>.")
    }
    return { kind: "connectors-unmount", scope, scopeId, mountId, origin, asJson }
  }
  throw new Error(`Unknown connectors subcommand: "${sub}".`)
}

export const executeConnectorsCommand = async (
  parsed,
  { auth, fetchImpl, requestApi, formatApiError, stdout, stderr }
) => {
  if (parsed.kind === "connectors-auth") {
    const res = await requestApi(
      auth,
      "POST",
      `/api/oauth-connections/${encodeURIComponent(parsed.provider)}/start`,
      {
        ...(parsed.ownerScope ? { ownerScope: parsed.ownerScope } : {}),
        ...(parsed.ownerId ? { ownerId: parsed.ownerId } : {}),
        accessMode: parsed.accessMode,
        ...(parsed.returnTo ? { returnTo: parsed.returnTo } : {})
      },
      fetchImpl
    )
    if (!res.ok) {
      stderr(formatApiError("connectors auth", res, auth))
      return 1
    }
    stdout(
      parsed.asJson
        ? `${JSON.stringify(res.body, null, 2)}\n`
        : `Authorize ${parsed.provider}:\n  ${res.body?.authorizeUrl || ""}\n`
    )
    return 0
  }

  if (parsed.kind === "connectors-browse") {
    const qs = new URLSearchParams()
    if (parsed.parentId) qs.set("parentId", parsed.parentId)
    if (parsed.driveId) qs.set("driveId", parsed.driveId)
    if (parsed.query) qs.set("q", parsed.query)
    const qStr = qs.toString() ? `?${qs.toString()}` : ""
    const res = await requestApi(
      auth,
      "GET",
      `/api/oauth-connections/${encodeURIComponent(parsed.connectionId)}/browse${qStr}`,
      undefined,
      fetchImpl
    )
    if (!res.ok) {
      stderr(formatApiError("connectors browse", res, auth))
      return 1
    }
    if (parsed.asJson) {
      stdout(`${JSON.stringify(res.body, null, 2)}\n`)
    } else {
      const items = Array.isArray(res.body?.items) ? res.body.items : []
      for (const item of items) {
        stdout(`  [${item.kind}] ${item.name}  id=${item.id}${item.driveId ? `  drive=${item.driveId}` : ""}\n`)
      }
    }
    return 0
  }

  if (parsed.kind === "connectors-mount") {
    const res = await requestApi(
      auth,
      "POST",
      `/api/scopes/${encodeURIComponent(parsed.scope)}/${encodeURIComponent(parsed.scopeId)}/connectors`,
      {
        connectionId: parsed.connectionId,
        provider: parsed.provider,
        alias: parsed.alias,
        ...(parsed.visibility ? { visibility: parsed.visibility } : {}),
        accessMode: parsed.accessMode,
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: parsed.folderId,
          rootFolderName: parsed.folderName,
          ...(parsed.driveId ? { driveId: parsed.driveId } : {}),
          includeSubfolders: true,
          syncMode: parsed.syncMode
        }
      },
      fetchImpl
    )
    if (!res.ok) {
      stderr(formatApiError("connectors mount", res, auth))
      return 1
    }
    const mount = res.body?.mount ?? res.body
    stdout(
      parsed.asJson
        ? `${JSON.stringify({ mount }, null, 2)}\n`
        : `Mounted ${mount?.displayName || parsed.alias} (${mount?.mountId}) on ${parsed.scope}:${parsed.scopeId} [${mount?.visibility}/${mount?.accessMode}]\n`
    )
    return 0
  }

  if (parsed.kind === "connectors-list") {
    const path = parsed.projectId
      ? `/api/projects/${encodeURIComponent(parsed.projectId)}/effective-connectors`
      : `/api/scopes/${encodeURIComponent(parsed.scope || "account")}/${encodeURIComponent(parsed.scopeId || "me")}/connectors`
    const res = await requestApi(auth, "GET", path, undefined, fetchImpl)
    if (!res.ok) {
      stderr(formatApiError("connectors list", res, auth))
      return 1
    }
    if (parsed.asJson) {
      stdout(`${JSON.stringify(res.body, null, 2)}\n`)
    } else {
      const mounts = Array.isArray(res.body?.effectiveMounts)
        ? res.body.effectiveMounts
        : Array.isArray(res.body?.mounts)
          ? res.body.mounts
          : []
      if (mounts.length === 0) {
        stdout("No connector mounts configured.\n")
      } else {
        for (const m of mounts) {
          const inh = m.inheritedFromTeamName ? ` (inherited from ${m.inheritedFromTeamName})` : ""
          stdout(
            `  - ${m.alias} [${m.mountId}] provider=${m.provider} visibility=${m.visibility} access=${m.accessMode}${inh}\n`
          )
        }
      }
    }
    return 0
  }

  if (parsed.kind === "connectors-sync") {
    const res = await requestApi(
      auth,
      "POST",
      `/api/connector-mounts/${encodeURIComponent(parsed.mountId)}/sync`,
      {},
      fetchImpl
    )
    if (!res.ok) {
      stderr(formatApiError("connectors sync", res, auth))
      return 1
    }
    const s = res.body?.summary ?? res.body
    stdout(
      parsed.asJson
        ? `${JSON.stringify({ summary: s }, null, 2)}\n`
        : `Synced mount ${parsed.mountId}: ${s?.syncedCount ?? 0} files (+${s?.addedCount ?? 0} ~${s?.updatedCount ?? 0} -${s?.removedCount ?? 0})\n`
    )
    return 0
  }

  if (parsed.kind === "connectors-files") {
    const qs = new URLSearchParams({ mode: parsed.mode })
    if (parsed.folderId) qs.set("folderId", parsed.folderId)
    if (parsed.query) qs.set("q", parsed.query)
    const res = await requestApi(
      auth,
      "GET",
      `/api/connector-mounts/${encodeURIComponent(parsed.mountId)}/files?${qs.toString()}`,
      undefined,
      fetchImpl
    )
    if (!res.ok) {
      stderr(formatApiError("connectors files", res, auth))
      return 1
    }
    if (parsed.asJson) {
      stdout(`${JSON.stringify(res.body, null, 2)}\n`)
    } else {
      const files = Array.isArray(res.body?.files) ? res.body.files : []
      for (const f of files) {
        stdout(`  - ${f.name} (${f.mimeType}) id=${f.id || f.externalFileId}\n`)
      }
    }
    return 0
  }

  if (parsed.kind === "connectors-override") {
    const res = await requestApi(
      auth,
      "PUT",
      `/api/projects/${encodeURIComponent(parsed.projectId)}/connector-overrides/${encodeURIComponent(parsed.mountId)}`,
      { enabled: parsed.enabled },
      fetchImpl
    )
    if (!res.ok) {
      stderr(formatApiError("connectors override", res, auth))
      return 1
    }
    stdout(
      parsed.asJson
        ? `${JSON.stringify(res.body, null, 2)}\n`
        : `${parsed.enabled ? "Enabled" : "Disabled"} team mount ${parsed.mountId} for project ${parsed.projectId}.\n`
    )
    return 0
  }

  if (parsed.kind === "connectors-unmount") {
    const res = await requestApi(
      auth,
      "DELETE",
      `/api/scopes/${encodeURIComponent(parsed.scope)}/${encodeURIComponent(parsed.scopeId)}/connectors/${encodeURIComponent(parsed.mountId)}`,
      undefined,
      fetchImpl
    )
    if (!res.ok) {
      stderr(formatApiError("connectors unmount", res, auth))
      return 1
    }
    stdout(
      parsed.asJson
        ? `${JSON.stringify(res.body, null, 2)}\n`
        : `Unmounted ${parsed.mountId} from ${parsed.scope}:${parsed.scopeId}.\n`
    )
    return 0
  }

  return null
}
