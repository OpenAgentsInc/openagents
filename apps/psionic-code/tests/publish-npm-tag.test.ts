import { describe, expect, it } from "vitest"
import {
  STAGING_DIST_TAG,
  buildPublishPlan,
  formatPackageRegistryUrl,
  inferDefaultDistTag,
  isPackumentVersionReady,
  isPrereleaseVersion,
  parsePublishArgs,
  resolvePublishDistTag
} from "../scripts/publish-npm.ts"

describe("publish-npm zero-downtime staging & dist-tag safety", () => {
  it("detects prerelease versions and infers matching dist-tags", () => {
    expect(isPrereleaseVersion("0.2.0")).toBe(false)
    expect(isPrereleaseVersion("0.2.0-rc.1")).toBe(true)
    expect(isPrereleaseVersion("0.2.0-rc1")).toBe(true)

    expect(inferDefaultDistTag("0.2.0")).toBe("latest")
    expect(inferDefaultDistTag("0.2.0-rc.1")).toBe("rc")
    expect(inferDefaultDistTag("0.2.0-rc1")).toBe("rc")
    expect(inferDefaultDistTag("0.2.0-RC.2")).toBe("rc")
    expect(inferDefaultDistTag("0.2.0-beta.1")).toBe("beta")
    expect(inferDefaultDistTag("0.2.0-alpha.0")).toBe("alpha")
    expect(inferDefaultDistTag("0.2.0-canary.123")).toBe("canary")
    expect(inferDefaultDistTag("0.2.0-0")).toBe("next")
  })

  it("auto-selects prerelease dist-tag and blocks accidental publish to latest", () => {
    expect(resolvePublishDistTag("0.2.0", undefined)).toBe("latest")
    expect(resolvePublishDistTag("0.2.0-rc.1", undefined)).toBe("rc")
    expect(resolvePublishDistTag("0.2.0-rc.1", "rc")).toBe("rc")
    expect(resolvePublishDistTag("0.2.0-rc.1", "next")).toBe("next")

    expect(() => resolvePublishDistTag("0.2.0-rc.1", "latest")).toThrow(
      /Refusing to publish prerelease version '0\.2\.0-rc\.1' to dist-tag 'latest'/
    )
    expect(resolvePublishDistTag("0.2.0-rc.1", "latest", true)).toBe("latest")
  })

  it("stages under 'staging' and promotes bottom-up with unscoped psionic-code LAST", () => {
    const plan = buildPublishPlan(
      "0.2.0-rc.3",
      undefined,
      ["@openagentsinc/psionic-code-darwin-arm64", "@openagentsinc/psionic-code-linux-x64"],
      ["@openagentsinc/psionic-code", "psionic-code"]
    )
    expect(plan.targetTag).toBe("rc")
    expect(plan.uploadTag).toBe(STAGING_DIST_TAG)
    expect(plan.needsPromotion).toBe(true)
    expect(plan.promoteOrder).toEqual([
      "@openagentsinc/psionic-code-darwin-arm64",
      "@openagentsinc/psionic-code-linux-x64",
      "@openagentsinc/psionic-code",
      "psionic-code"
    ])
    expect(plan.promoteOrder[plan.promoteOrder.length - 1]).toBe("psionic-code")

    const directStaging = buildPublishPlan("0.2.0-rc.3", STAGING_DIST_TAG, [], ["psionic-code"])
    expect(directStaging.uploadTag).toBe(STAGING_DIST_TAG)
    expect(directStaging.needsPromotion).toBe(false)
    expect(directStaging.promoteOrder).toEqual([])
  })

  it("formats npm registry URLs and verifies abbreviated install packuments", () => {
    expect(formatPackageRegistryUrl("psionic-code")).toBe(
      "https://registry.npmjs.org/psionic-code"
    )
    expect(formatPackageRegistryUrl("@openagentsinc/psionic-code")).toBe(
      "https://registry.npmjs.org/@openagentsinc%2Fpsionic-code"
    )
    expect(
      isPackumentVersionReady({ versions: { "0.2.0-rc.1": {}, "0.2.0-rc.2": {} } }, "0.2.0-rc.2")
    ).toBe(true)
    expect(isPackumentVersionReady({ versions: { "0.2.0-rc.1": {} } }, "0.2.0-rc.2")).toBe(false)
    expect(isPackumentVersionReady(null, "0.2.0-rc.2")).toBe(false)
  })

  it("parses --tag, --tag=, --dry-run, --skip-smoke, and --allow-prerelease-latest", () => {
    expect(parsePublishArgs(["--tag", "rc", "--dry-run"])).toMatchObject({
      dryRun: true,
      explicitTag: "rc",
      allowPrereleaseLatest: false,
      skipSmoke: false
    })
    expect(parsePublishArgs(["--tag=beta", "--allow-prerelease-latest", "--skip-smoke"])).toMatchObject({
      dryRun: false,
      explicitTag: "beta",
      allowPrereleaseLatest: true,
      skipSmoke: true
    })
  })
})
