import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  AuthProviderService,
  HostedCatalogOverlay,
  HostedQuotaAndAbusePolicy,
  SandboxProvisionerService,
  SelfHostControlPlaneSeamsLive
} from "../server/hosted/HostedSeams.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"

describe("CONSOL-1 Self-Hosted Control Plane Seams & Public Boundary (#67)", () => {
  it.effect(
    "composes all open self-host seams cleanly with zero WorkOS or GCP env vars",
    () =>
      Effect.gen(function*() {
        const workos = yield* WorkOSService
        const authProvider = yield* AuthProviderService
        const provisioner = yield* SandboxProvisionerService
        const quota = yield* HostedQuotaAndAbusePolicy
        const catalog = yield* HostedCatalogOverlay

        expect(workos.enabled).toBe(false)
        expect(authProvider.supportsWorkOS).toBe(false)
        expect(authProvider.supportsNip98).toBe(true)
        expect(provisioner.canaryEnabled).toBe(false)
        expect(quota.tier).toBe("self_host")
        expect(catalog.mode).toBe("self_host")
        expect(catalog.hostedMarketingEnabled).toBe(false)

        const okAdmission = yield* quota.checkTurnAdmission({
          accountId: "acct_self_host",
          activeSessions: 1,
          requestsInLastMinute: 5
        })
        expect(okAdmission.allowed).toBe(true)

        const blockedAdmission = yield* quota.checkTurnAdmission({
          accountId: "acct_self_host",
          activeSessions: quota.maxConcurrentSessionsPerAccount,
          requestsInLastMinute: 5
        })
        expect(blockedAdmission.allowed).toBe(false)
        expect(blockedAdmission.retryAfterSeconds).toBe(5)
      }).pipe(Effect.provide(SelfHostControlPlaneSeamsLive))
  )

  it("supports explicit self-host env configuration without any GCP or WorkOS keys", () => {
    const auth = AuthProviderService.makeOpenSelfHost({
      oidcIssuerUrl: "https://auth.example.org",
      supportsDevLocal: false
    })
    expect(auth.kind).toBe("oidc")
    expect(auth.oidcIssuerUrl).toBe("https://auth.example.org")
    expect(auth.supportsWorkOS).toBe(false)
    expect(auth.supportsNip98).toBe(true)

    const provLocal = SandboxProvisionerService.makeOpenSelfHost({})
    expect(provLocal.kind).toBe("local")
    expect(provLocal.bridgeUrl).toBeNull()

    const provBridge = SandboxProvisionerService.makeOpenSelfHost({
      OA_SANDBOX_BRIDGE_URL: "https://sandbox.internal.example/",
      OA_DEFAULT_REPOS: "OpenAgentsInc/openagents"
    })
    expect(provBridge.kind).toBe("http_bridge")
    expect(provBridge.bridgeUrl).toBe("https://sandbox.internal.example")
    expect(provBridge.defaultRepos).toEqual(["OpenAgentsInc/openagents"])

    const catalog = HostedCatalogOverlay.makeSelfHost({
      OA_PUBLIC_ORIGIN: "https://ade.internal.example/",
      OA_BRAND_NAME: "Internal ADE"
    })
    expect(catalog.canonicalOrigin).toBe("https://ade.internal.example")
    expect(catalog.docsOrigin).toBe("https://ade.internal.example/docs")
    expect(catalog.brandName).toBe("Internal ADE")
  })

  it("keeps Dockerfile.sandbox free of private repo bundles and GCP identifiers", () => {
    const baseDockerfile = fs.readFileSync(
      path.join(process.cwd(), "Dockerfile.sandbox"),
      "utf8"
    )
    expect(baseDockerfile).not.toContain("openagents.com.bundle")
    expect(baseDockerfile).not.toContain("openagentsgemini")
    expect(baseDockerfile).not.toContain("gcloud-metadata-shim")
    expect(baseDockerfile).toContain("ARG OA_PREBAKE_REPOS=")
  })

  it("passes check:public-boundary with zero WorkOS SDK, GCP, or secret leaks in public-bound source", () => {
    const output = execFileSync(process.execPath, ["scripts/check-public-boundary.mjs"], {
      cwd: process.cwd(),
      encoding: "utf8"
    })
    expect(output).toContain("check:public-boundary passed")
  })
})
