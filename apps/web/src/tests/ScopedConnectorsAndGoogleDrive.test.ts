import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { validateConnectorMountPolicy } from "@openagentsinc/shared/scoped-connectors.ts"
import { ScopedConnectorService } from "../server/connectors/ScopedConnectorService.ts"
// @ts-expect-error untyped ESM CLI script
import { runOaProjectCli } from "../../scripts/oa-project.mjs"

const makeMockDriveFetch = () => {
  const files = new Map<
    string,
    {
      id: string
      name: string
      mimeType: string
      parents: Array<string>
      content: string
      modifiedTime: string
      trashed?: boolean
    }
  >([
    [
      "folder_grotto_docs",
      {
        id: "folder_grotto_docs",
        name: "Graphene Grotto Docs",
        mimeType: "application/vnd.google-apps.folder",
        parents: ["root"],
        content: "",
        modifiedTime: "2026-12-03T10:00:00Z"
      }
    ],
    [
      "folder_nested_specs",
      {
        id: "folder_nested_specs",
        name: "Specs",
        mimeType: "application/vnd.google-apps.folder",
        parents: ["folder_grotto_docs"],
        content: "",
        modifiedTime: "2026-12-03T10:01:00Z"
      }
    ],
    [
      "file_inside_doc",
      {
        id: "file_inside_doc",
        name: "Architecture.gdoc",
        mimeType: "application/vnd.google-apps.document",
        parents: ["folder_nested_specs"],
        content: "# Graphene Grotto Architecture\n\nAll projects share this doc.",
        modifiedTime: "2026-12-03T10:05:00Z"
      }
    ],
    [
      "file_outside_secret",
      {
        id: "file_outside_secret",
        name: "Personal Taxes.pdf",
        mimeType: "application/pdf",
        parents: ["root"],
        content: "TOP SECRET",
        modifiedTime: "2026-12-03T09:00:00Z"
      }
    ]
  ])

  let createdSeq = 1
  const mockFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === "string" ? input : input.toString()
    const url = new URL(urlStr)
    const method = (init?.method ?? "GET").toUpperCase()

    // OAuth token exchange
    if (urlStr.startsWith("https://oauth2.googleapis.com/token")) {
      return new Response(
        JSON.stringify({
          access_token: "ya29.mock_access_token",
          refresh_token: "1//mock_refresh_token",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/drive openid email"
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    if (urlStr.startsWith("https://www.googleapis.com/oauth2/v2/userinfo")) {
      return new Response(JSON.stringify({ email: "chris@graphenegrotto.org" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    if (urlStr.startsWith("https://oauth2.googleapis.com/revoke")) {
      return new Response("", { status: 200 })
    }

    // Shared drives list
    if (url.pathname === "/drive/v3/drives") {
      return new Response(JSON.stringify({ drives: [] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    // startPageToken
    if (url.pathname === "/drive/v3/changes/startPageToken") {
      return new Response(JSON.stringify({ startPageToken: "cursor_v1" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    // changes.list
    if (url.pathname === "/drive/v3/changes") {
      return new Response(
        JSON.stringify({
          newStartPageToken: "cursor_v2",
          changes: [
            {
              fileId: "file_inside_doc",
              removed: false,
              file: files.get("file_inside_doc")
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    // Multipart upload create
    if (url.pathname === "/upload/drive/v3/files" && method === "POST") {
      const id = `file_created_${createdSeq++}`
      const rawBody = String(init?.body ?? "")
      const metaMatch = rawBody.match(/Content-Type: application\/json[^\r\n]*\r\n\r\n([^\r\n]+)/)
      const meta = metaMatch ? (JSON.parse(metaMatch[1]!) as { name: string; mimeType: string; parents: Array<string> }) : { name: "New.md", mimeType: "text/markdown", parents: ["folder_grotto_docs"] }
      const parts = rawBody.split("\r\n\r\n")
      const content = (parts[2] ?? "").split("\r\n--")[0] ?? ""
      const entry = {
        id,
        name: meta.name,
        mimeType: meta.mimeType,
        parents: meta.parents,
        content,
        modifiedTime: "2026-12-03T12:00:00Z"
      }
      files.set(id, entry)
      return new Response(JSON.stringify(entry), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    // List files
    if (url.pathname === "/drive/v3/files" && method === "GET") {
      const q = url.searchParams.get("q") ?? ""
      const parentMatch = q.match(/'([^']+)' in parents/)
      const parentId = parentMatch?.[1]
      const list = Array.from(files.values()).filter((f) => {
        if (f.trashed) return false
        if (parentId && !f.parents.includes(parentId)) return false
        if (q.includes("application/vnd.google-apps.folder") && f.mimeType !== "application/vnd.google-apps.folder") {
          return false
        }
        return true
      })
      return new Response(JSON.stringify({ files: list }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    // Export Google Doc
    const exportMatch = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)\/export$/)
    if (exportMatch) {
      const file = files.get(decodeURIComponent(exportMatch[1]!))
      if (!file) return new Response("Not found", { status: 404 })
      return new Response(file.content, {
        status: 200,
        headers: { "content-type": "text/markdown; charset=utf-8" }
      })
    }

    // Single file metadata / media / trash
    const fileMatch = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/)
    if (fileMatch) {
      const fid = decodeURIComponent(fileMatch[1]!)
      const file = files.get(fid)
      if (!file) return new Response("Not found", { status: 404 })
      if (method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { trashed?: boolean }
        if (body.trashed) file.trashed = true
        return new Response(JSON.stringify(file), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.searchParams.get("alt") === "media") {
        return new Response(file.content, {
          status: 200,
          headers: { "content-type": `${file.mimeType}; charset=utf-8` }
        })
      }
      return new Response(JSON.stringify(file), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    return new Response(`Unhandled mock URL: ${method} ${urlStr}`, { status: 404 })
  }

  return { mockFetch, files }
}

describe("Scoped OAuth Connectors & Google Drive Integration", () => {
  it("enforces public read-only and explicit folder jail policy invariants", () => {
    expect(
      validateConnectorMountPolicy({
        targetScope: "team",
        visibility: "public",
        accessMode: "read_write",
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: "folder_123",
          rootFolderName: "Docs",
          includeSubfolders: true,
          syncMode: "bidirectional"
        }
      }).ok
    ).toBe(false)

    expect(
      validateConnectorMountPolicy({
        targetScope: "team",
        visibility: "team",
        accessMode: "read_write",
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: "root",
          rootFolderName: "My Drive",
          includeSubfolders: true,
          syncMode: "bidirectional"
        }
      }).ok
    ).toBe(false)

    expect(
      validateConnectorMountPolicy({
        targetScope: "team",
        visibility: "team",
        accessMode: "read_write",
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: "folder_grotto_docs",
          rootFolderName: "Graphene Grotto Docs",
          includeSubfolders: true,
          syncMode: "bidirectional"
        }
      }).ok
    ).toBe(true)
  })

  it("supports OAuth PKCE, team-to-project inheritance, folder jail, read-write, sync, and revocation cascade", async () => {
    const { mockFetch } = makeMockDriveFetch()
    const svc = ScopedConnectorService.makeMemory({ fetchFn: mockFetch })

    // 1. Start & complete Google Drive OAuth PKCE
    const started = await Effect.runPromise(
      svc.startOAuth("acct_chris", "google_drive", {
        ownerScope: "account",
        accessMode: "read_write",
        returnTo: "/teams"
      })
    )
    expect(started.authorizeUrl).toContain("code_challenge_method=S256")
    expect(started.scopes).toContain("https://www.googleapis.com/auth/drive")

    const completed = await Effect.runPromise(
      svc.completeOAuth({ state: started.state, code: "auth_code_123" })
    )
    expect(completed.connection.status).toBe("connected")
    expect(completed.connection.accountLabel).toBe("chris@graphenegrotto.org")
    expect(JSON.stringify(completed.connection)).not.toContain("ya29.mock_access_token")

    // Replaying single-use state fails closed
    await expect(
      Effect.runPromise(svc.completeOAuth({ state: started.state, code: "auth_code_123" }))
    ).rejects.toBeDefined()

    // 2. Browse folders and mount Graphene Grotto Docs to the Graphene Grotto team
    const folders = await Effect.runPromise(
      svc.browseResources("acct_chris", completed.connection.connectionId)
    )
    expect(folders.some((f) => f.id === "folder_grotto_docs")).toBe(true)

    const teamMount = await Effect.runPromise(
      svc.upsertMount("acct_chris", "team", "team_graphene_grotto", {
        connectionId: completed.connection.connectionId,
        provider: "google_drive",
        alias: "grotto-docs",
        visibility: "team",
        accessMode: "read_write",
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: "folder_grotto_docs",
          rootFolderName: "Graphene Grotto Docs",
          includeSubfolders: true,
          syncMode: "bidirectional"
        }
      })
    )
    expect(teamMount.liveToolsMounted).toBe(true)

    // 3. Both projects in Graphene Grotto inherit the team mount automatically
    const effA = await Effect.runPromise(
      svc.resolveEffectiveProjectConnectors({
        callerAccountId: "acct_teammate",
        projectId: "proj_alpha",
        teamId: "team_graphene_grotto",
        teamName: "Graphene Grotto",
        isTeamMember: true
      })
    )
    expect(effA.inheritedTeamMounts).toHaveLength(1)
    expect(effA.effectiveMounts[0]?.mountId).toBe(teamMount.mountId)
    expect(effA.effectiveMounts[0]?.inheritedFromTeamName).toBe("Graphene Grotto")

    // Project B disables the inherited mount without affecting Project A
    await Effect.runPromise(
      svc.setProjectOverride("acct_chris", "proj_beta", teamMount.mountId, false)
    )
    const effB = await Effect.runPromise(
      svc.resolveEffectiveProjectConnectors({
        callerAccountId: "acct_chris",
        projectId: "proj_beta",
        teamId: "team_graphene_grotto",
        teamName: "Graphene Grotto",
        isTeamMember: true
      })
    )
    expect(effB.effectiveMounts).toHaveLength(0)

    // 4. Read a nested Google Doc inside the mounted folder -> succeeds & exports Markdown
    const readInside = await Effect.runPromise(
      svc.driveReadFile("acct_teammate", teamMount.mountId, "file_inside_doc")
    )
    expect(readInside.content).toContain("Graphene Grotto Architecture")

    // Reading a sibling file outside the mounted folder -> FAILS CLOSED (403 forbidden_outside_mount)
    const outsideErr = await Effect.runPromise(
      svc.driveReadFile("acct_teammate", teamMount.mountId, "file_outside_secret").pipe(
        Effect.flip
      )
    )
    expect(outsideErr.status).toBe(403)
    expect(outsideErr.code).toBe("forbidden_outside_mount")

    // 5. Bidirectional sync + read-write create + recoverable trash
    const sync1 = await Effect.runPromise(svc.driveSyncNow("acct_chris", teamMount.mountId))
    expect(sync1.syncedCount).toBe(1)
    expect(sync1.cursor).toBe("cursor_v1")

    const created = await Effect.runPromise(
      svc.driveCreateOrUpdateFile("acct_teammate", teamMount.mountId, {
        name: "Roadmap.md",
        content: "# Q1 Roadmap\n- Ship Google Drive team mount"
      })
    )
    expect(created.name).toBe("Roadmap.md")

    const syncedFiles = await Effect.runPromise(svc.listSyncedFiles(teamMount.mountId))
    expect(syncedFiles.some((f) => f.externalFileId === created.id)).toBe(true)

    const trashed = await Effect.runPromise(
      svc.driveTrashFile("acct_teammate", teamMount.mountId, created.id)
    )
    expect(trashed.trashed).toBe(true)
    const afterTrash = await Effect.runPromise(svc.listSyncedFiles(teamMount.mountId))
    expect(afterTrash.some((f) => f.externalFileId === created.id)).toBe(false)

    // 6. Revoking connection cascades and disables dependent team mount
    const rev = await Effect.runPromise(
      svc.revokeConnection("acct_chris", completed.connection.connectionId)
    )
    expect(rev.revoked).toBe(true)
    expect(rev.disabledMountCount).toBe(1)

    const effAfterRevoke = await Effect.runPromise(
      svc.resolveEffectiveProjectConnectors({
        callerAccountId: "acct_teammate",
        projectId: "proj_alpha",
        teamId: "team_graphene_grotto",
        teamName: "Graphene Grotto",
        isTeamMember: true
      })
    )
    expect(effAfterRevoke.effectiveMounts).toHaveLength(0)
  })

  it("supports programmatic oa-project connectors CLI mount & list commands", async () => {
    const out: Array<string> = []
    const err: Array<string> = []
    const mockFetch = async (url: string, init?: RequestInit) => {
      if (url.includes("/api/scopes/team/team_graphene_grotto/connectors") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            mount: {
              mountId: "mnt_cli_1",
              alias: "grotto-docs",
              displayName: "Google Drive — Graphene Grotto Docs",
              visibility: "team",
              accessMode: "read_write"
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 })
    }

    const exitCode = await runOaProjectCli(
      [
        "connectors",
        "mount",
        "--scope",
        "team",
        "--scope-id",
        "team_graphene_grotto",
        "--connection",
        "conn_1",
        "--provider",
        "google_drive",
        "--alias",
        "grotto-docs",
        "--folder-id",
        "folder_grotto_docs",
        "--visibility",
        "team",
        "--access-mode",
        "read_write",
        "--origin",
        "https://openagents.com"
      ],
      {
        env: { OA_DESKTOP_TOKEN: "tok_test_123456" },
        fetchImpl: mockFetch as typeof fetch,
        stdout: (s: string) => out.push(s),
        stderr: (s: string) => err.push(s)
      }
    )
    expect(exitCode).toBe(0)
    expect(err.join("")).toBe("")
    expect(out.join("")).toContain("mnt_cli_1")
  })
})
