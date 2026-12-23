import { describe, expect, it } from "vitest"
import { extractLocalhostPreviewTargets } from "../src/previewTrigger.ts"

describe("previewTrigger localhost URL detector (#15049)", () => {
  it("extracts deduplicated localhost / 127.0.0.1 / [::1] dev-server ports >= 1024 and ignores non-loopback or privileged ports", () => {
    const text = [
      "Started Vite dev server at http://localhost:5179/ and API mock on http://127.0.0.1:3000/app?tab=live.",
      "Duplicate mention http://localhost:5179/ plus IPv6 http://[::1]:4321/preview.",
      "Ignored privileged http://localhost:80/ and external http://192.168.1.50:3000/ or https://openagents.com."
    ].join("\n")

    const targets = extractLocalhostPreviewTargets(text)
    expect(targets).toEqual([
      {
        port: 5179,
        path: "/",
        rawUrl: "http://localhost:5179/",
        label: "Preview :5179"
      },
      {
        port: 3000,
        path: "/app?tab=live",
        rawUrl: "http://localhost:3000/app?tab=live",
        label: "Preview :3000"
      },
      {
        port: 4321,
        path: "/preview",
        rawUrl: "http://localhost:4321/preview",
        label: "Preview :4321"
      }
    ])
  })
})
