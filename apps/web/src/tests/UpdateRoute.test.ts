import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import {
  makeUpdateRoutes,
  resetUpdateManifestCachesForTests
} from "../server/routes/updateRoutes.ts"
import {
  type AppUpdateManifest,
  type AppUpdateState,
  evaluateAppUpdate,
  formatAppVersionLabel,
  normalizeCommitSha,
  parseSemVer
} from "@openagentsinc/shared/app-update.ts"
import { startWebUpdateWatcher } from "../client/services/WebUpdateWatcher.ts"

const makeHandler = (opts: {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetchImpl: typeof fetch
}) => {
  const router = Layer.mergeAll(
    makeUpdateRoutes({ env: opts.env ?? {}, fetchImpl: opts.fetchImpl }),
    HttpServer.layerServices
  )
  return HttpRouter.toWebHandler(router)
}

afterEach(() => {
  resetUpdateManifestCachesForTests()
})

describe("Unified auto-updater decision core & GET /api/updates/manifest (#14189)", () => {
  it("evaluates dev builds strictly on main commit SHAs and production strictly on SemVer/build bumps", () => {
    expect(normalizeCommitSha(" 795D93C0F8 ")).toBe("795d93c0f8")
    expect(normalizeCommitSha("123456")).toBeNull()
    expect(parseSemVer("v1.2.3-rc.1+meta")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: "rc.1"
    })

    // Dev channel: commit change triggers update even when version is identical
    expect(
      evaluateAppUpdate({
        channel: "dev",
        currentVersion: "1.0.0",
        currentBuild: 100,
        currentCommit: "795d93c0f8",
        remoteVersion: "1.0.0",
        remoteBuild: 100,
        remoteCommit: "2cdf6db58ec59219ea2997fd0b45db0e8e51f6d1"
      })
    ).toBe("available")

    // Dev channel: matching prefix is up_to_date
    expect(
      evaluateAppUpdate({
        channel: "dev",
        currentVersion: "1.0.0",
        currentBuild: 100,
        currentCommit: "795d93c0f8",
        remoteVersion: "1.0.0",
        remoteBuild: 200,
        remoteCommit: "795d93c0f8c109a7cb53ede34ec2f07ea45c94b5"
      })
    ).toBe("up_to_date")

    // Production channel: commit push WITHOUT version bump does NOT trigger update
    expect(
      evaluateAppUpdate({
        channel: "production",
        currentVersion: "1.0.0",
        currentBuild: 100,
        currentCommit: "795d93c0f8",
        remoteVersion: "1.0.0",
        remoteBuild: 100,
        remoteCommit: "2cdf6db58ec59219ea2997fd0b45db0e8e51f6d1"
      })
    ).toBe("up_to_date")

    // Production channel: SemVer bump or build bump triggers update; downgrade rejected
    expect(
      evaluateAppUpdate({
        channel: "production",
        currentVersion: "1.0.0",
        currentBuild: 100,
        currentCommit: "795d93c0f8",
        remoteVersion: "1.0.1",
        remoteBuild: 100,
        remoteCommit: "795d93c0f8"
      })
    ).toBe("available")
    expect(
      evaluateAppUpdate({
        channel: "production",
        currentVersion: "1.0.0",
        currentBuild: 100,
        currentCommit: "795d93c0f8",
        remoteVersion: "1.0.0",
        remoteBuild: 101,
        remoteCommit: "795d93c0f8"
      })
    ).toBe("available")
    expect(
      evaluateAppUpdate({
        channel: "production",
        currentVersion: "1.2.0",
        currentBuild: 100,
        currentCommit: "795d93c0f8",
        remoteVersion: "1.1.9",
        remoteBuild: 999,
        remoteCommit: "2cdf6db58e"
      })
    ).toBe("up_to_date")
  })

  it("serves dev channel main commit + dev-latest Windows artifact metadata with ETag caching", async () => {
    const sha = "2cdf6db58ec59219ea2997fd0b45db0e8e51f6d1"
    const digest = "a".repeat(64)
    let commitFetches = 0
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes("/repos/OpenAgentsInc/openagents/commits/main")) {
        commitFetches += 1
        return new Response(
          JSON.stringify({
            sha,
            commit: {
              message: "feat(updater): live main push\n\nbody",
              committer: { date: "2026-11-30T06:15:00Z" }
            }
          }),
          { status: 200, headers: { "content-type": "application/json", etag: '"etag-1"' } }
        )
      }
      if (url.includes("dev-manifest.json")) {
        return new Response(
          JSON.stringify({
            commit: sha,
            version: "1.0.0",
            build: 35121,
            publishedAt: "2026-11-30T06:15:30Z",
            assets: {
              "windows-x64": {
                url: "https://github.com/OpenAgentsInc/openagents/releases/download/dev-latest/OpenAgents-windows-x64.zip",
                sha256: digest,
                size: 1450000,
                format: "zip"
              }
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const { handler, dispose } = makeHandler({ fetchImpl: fetchMock })
    try {
      const res1 = await handler(
        new Request(
          "https://openagents.com/api/updates/manifest?app=desktop-bare&channel=dev&platform=windows&arch=x64"
        )
      )
      expect(res1.status).toBe(200)
      const body = (await res1.json()) as AppUpdateManifest
      expect(body.schema).toBe("openagents.update.v2")
      expect(body.channel).toBe("dev")
      expect(body.latest.commit).toBe(sha)
      expect(body.latest.shortCommit).toBe("2cdf6db58e")
      expect(body.latest.summary).toBe("feat(updater): live main push")
      expect(body.artifact?.url).toContain("OpenAgents-windows-x64.zip")
      expect(body.artifact?.sha256).toBe(digest)
      expect(body.strategy).toBe("download_or_rebuild")

      // Second call hits 30s server cache
      const res2 = await handler(
        new Request(
          "https://openagents.com/api/updates/manifest?app=desktop-bare&channel=dev&platform=windows&arch=x64"
        )
      )
      expect(res2.status).toBe(200)
      expect(commitFetches).toBe(1)
    } finally {
      await dispose()
    }
  })

  it("serves production channel tagged SemVer releases without pulling untagged main commits", async () => {
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes("/releases/latest")) {
        return new Response(
          JSON.stringify({
            tag_name: "v1.2.0",
            name: "OpenAgents 1.2.0",
            published_at: "2026-11-30T07:00:00Z",
            assets: [
              {
                name: "openagents-desktop-update.json",
                browser_download_url:
                  "https://github.com/OpenAgentsInc/openagents/releases/download/v1.2.0/openagents-desktop-update.json",
                size: 1024
              },
              {
                name: "OpenAgents-windows-x64-1.2.0.zip",
                browser_download_url:
                  "https://github.com/OpenAgentsInc/openagents/releases/download/v1.2.0/OpenAgents-windows-x64-1.2.0.zip",
                size: 1600000,
                digest: `sha256:${"b".repeat(64)}`
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      throw new Error(`Unexpected upstream URL: ${url}`)
    }

    const { handler, dispose } = makeHandler({ fetchImpl: fetchMock })
    try {
      const res = await handler(
        new Request(
          "https://openagents.com/api/updates/manifest?app=desktop-bare&channel=production&platform=windows&arch=x64"
        )
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as AppUpdateManifest
      expect(body.channel).toBe("production")
      expect(body.latest.version).toBe("1.2.0")
      expect(body.latest.source).toBe("github_release")
      expect(body.artifact?.url).toContain("OpenAgents-windows-x64-1.2.0.zip")
      expect(body.artifact?.sha256).toBe("b".repeat(64))
      expect(body.artifact?.signedEnvelopeUrl).toContain("openagents-desktop-update.json")
      expect(body.strategy).toBe("download")
    } finally {
      await dispose()
    }
  })

  it("falls back to public OpenAgentsInc/openagents main when web repo is private (404)", async () => {
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes("/repos/OpenAgentsInc/openagents.com/commits/main")) {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 })
      }
      if (url.includes("/repos/OpenAgentsInc/openagents/commits/main")) {
        return new Response(
          JSON.stringify({
            sha: "fedcba9876543210fedcba9876543210fedcba98",
            commit: {
              message: "feat(web): live fallback commit",
              committer: { date: "2026-11-30T07:20:00Z" }
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      throw new Error(`Unexpected upstream URL: ${url}`)
    }
    const { handler, dispose } = makeHandler({ fetchImpl: fetchMock })
    try {
      const res = await handler(
        new Request("https://openagents.com/api/updates/manifest?app=web&channel=dev&platform=web")
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as AppUpdateManifest
      expect(body.app).toBe("web")
      expect(body.latest.commit).toBe("fedcba9876543210fedcba9876543210fedcba98")
      expect(body.latest.source).toBe("github_main")
      expect(body.strategy).toBe("reload")
    } finally {
      await dispose()
    }
  })

  it("WebUpdateWatcher captures baseline and emits reload update on dev push or prod bump", async () => {
    const received: Array<AppUpdateState> = []
    let commit = "1111111111111111111111111111111111111111"
    const devWatcher = startWebUpdateWatcher(
      (s) => {
        received.push(s)
      },
      {
        channel: "dev",
        initialDelayMs: -1,
        pollIntervalMs: 600_000,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              schema: "openagents.update.v2",
              app: "web",
              channel: "dev",
              platform: "web",
              arch: "noarch",
              checkedAt: "2026-11-30T07:00:00Z",
              latest: {
                version: "1.0.0",
                build: 100,
                commit,
                shortCommit: commit.slice(0, 10),
                summary: "feat: next main commit",
                publishedAt: "2026-11-30T07:00:00Z",
                source: "github_main"
              },
              artifact: null,
              strategy: "reload",
              pollIntervalSec: 60
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
      }
    )
    try {
      const first = await devWatcher.checkNow()
      expect(first?.status).toBe("up_to_date")
      expect(received).toHaveLength(0)

      // Remote push to main arrives -> watcher notifies with reload mode
      commit = "2222222222222222222222222222222222222222"
      const second = await devWatcher.checkNow()
      expect(second?.status).toBe("available")
      expect(second?.autoApplyMode).toBe("reload")
      expect(received).toHaveLength(1)
      expect(received[0]?.latestCommit).toBe("2222222222")
    } finally {
      devWatcher.stop()
    }

    // Production watcher ignores same version and notifies on SemVer bump
    const prodReceived: Array<AppUpdateState> = []
    let version = "1.0.0"
    const prodWatcher = startWebUpdateWatcher(
      (s) => {
        prodReceived.push(s)
      },
      {
        channel: "production",
        baseline: { channel: "production", version: "1.0.0", build: 10, commit: "1111111111" },
        initialDelayMs: -1,
        pollIntervalMs: 600_000,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              schema: "openagents.update.v2",
              app: "web",
              channel: "production",
              platform: "web",
              arch: "noarch",
              checkedAt: "2026-11-30T07:00:00Z",
              latest: {
                version,
                build: 11,
                commit: "3333333333333333333333333333333333333333",
                shortCommit: "3333333333",
                summary: "v1.1.0",
                publishedAt: "2026-11-30T07:00:00Z",
                source: "github_release"
              },
              artifact: null,
              strategy: "reload",
              pollIntervalSec: 300
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
      }
    )
    try {
      const same = await prodWatcher.checkNow()
      // Same version with higher build (11 > 10) -> update available!
      expect(same?.status).toBe("available")
      version = "1.1.0"
      const bumped = await prodWatcher.checkNow()
      expect(bumped?.status).toBe("available")
      expect(prodReceived.length).toBe(2)
    } finally {
      prodWatcher.stop()
    }
  })

  it("formats release builds as v<version> only and dev builds as v<version>-dev.<shortHash>", () => {
    // Release builds show v<version> and nothing else (no commit hash, no prefix label).
    expect(
      formatAppVersionLabel({
        version: "1.0.0-rc5",
        channel: "production",
        commit: "68d411734ab44eb692342ab033e8a205c84b0261"
      })
    ).toBe("v1.0.0-rc5")
    expect(
      formatAppVersionLabel({
        version: "v1.0.0-rc5",
        channel: "prod",
        commit: "68d411734a"
      })
    ).toBe("v1.0.0-rc5")
    expect(
      formatAppVersionLabel({
        version: "1.0.0",
        channel: "production",
        commit: "abcdef123456"
      })
    ).toBe("v1.0.0")

    // Dev builds append -dev.<7-char-commit> cleanly without duplicating -dev.
    expect(
      formatAppVersionLabel({
        version: "1.0.0-rc5",
        channel: "dev",
        commit: "74efe1639f01ee235a8ec6fc6b515ace85c4e49f"
      })
    ).toBe("v1.0.0-rc5-dev.74efe16")
    expect(
      formatAppVersionLabel({
        version: "1.0.0-rc5",
        channel: "local",
        commit: "74efe1639f"
      })
    ).toBe("v1.0.0-rc5-dev.74efe16")
    expect(
      formatAppVersionLabel({
        version: "1.0.0-rc5",
        channel: "production",
        commit: "74efe1639f",
        isDevBuild: true
      })
    ).toBe("v1.0.0-rc5-dev.74efe16")
    expect(
      formatAppVersionLabel({
        version: "1.0.0-rc5",
        channel: "dev",
        commit: ""
      })
    ).toBe("v1.0.0-rc5-dev")
    expect(
      formatAppVersionLabel({
        version: "1.0.0-rc5-dev.74efe16",
        channel: "dev",
        commit: "74efe1639f"
      })
    ).toBe("v1.0.0-rc5-dev.74efe16")
    expect(
      formatAppVersionLabel({
        version: "1.0.0-rc5-dev",
        channel: "dev",
        commit: "74efe1639f"
      })
    ).toBe("v1.0.0-rc5-dev.74efe16")

    // Generic placeholders are ignored.
    expect(formatAppVersionLabel({ version: "web" })).toBeNull()
    expect(formatAppVersionLabel({ version: "ssr" })).toBeNull()
    expect(formatAppVersionLabel({ version: "desktop" })).toBeNull()
    expect(formatAppVersionLabel({ version: "", channel: "dev", commit: "74efe1639f" })).toBe(
      "dev.74efe16"
    )
  })
})
