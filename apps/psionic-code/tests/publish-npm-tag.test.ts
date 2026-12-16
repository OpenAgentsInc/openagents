import { describe, expect, it } from "vitest"
import {
  inferDefaultDistTag,
  isPrereleaseVersion,
  parsePublishArgs,
  resolvePublishDistTag
} from "../scripts/publish-npm.ts"

describe("publish-npm prerelease & dist-tag safety", () => {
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

  it("parses --tag, --tag=, --dry-run, and --allow-prerelease-latest", () => {
    expect(parsePublishArgs(["--tag", "rc", "--dry-run"])).toMatchObject({
      dryRun: true,
      explicitTag: "rc",
      allowPrereleaseLatest: false
    })
    expect(parsePublishArgs(["--tag=beta", "--allow-prerelease-latest"])).toMatchObject({
      dryRun: false,
      explicitTag: "beta",
      allowPrereleaseLatest: true
    })
  })
})
