import { ConfigProvider, Effect, Option, Redacted } from "effect"
import { describe, expect, it } from "vitest"
import {
  loadPsionicProviderEnvConfig,
  loadTBenchRuntimeEnvConfig,
  psionicProviderEnvConfig,
  tbenchRuntimeEnvConfig
} from "../src/agentEnvConfig.ts"

describe("Agent Effect Config & Config.Redacted env parsers (#14544)", () => {
  it("injects PsionicProviderEnvConfig via ConfigProvider.fromEnv({ env }) without mutating process.env and masks secrets", () => {
    const defaults = loadPsionicProviderEnvConfig({})
    expect(Option.isNone(defaults.qwen4Url)).toBe(true)
    expect(Option.isNone(defaults.ergoLocalUrl)).toBe(true)
    expect(Option.isNone(defaults.ergoUrl)).toBe(true)
    expect(Option.isNone(defaults.ergoApiKey)).toBe(true)
    expect(defaults.deterministic).toBe(false)

    const env = {
      OA_PSIONIC_QWEN4_URL: "http://127.0.0.1:8093/v1",
      OA_PSIONIC_ERGO_LOCAL_URL: "http://127.0.0.1:8094/v1",
      OA_PSIONIC_ERGO_URL: "https://ergo.example.com/v1",
      OA_PSIONIC_ERGO_API_KEY: "ergo-secret-key-999",
      OA_PSIONIC_DETERMINISTIC: "1"
    }
    const viaProvider = Effect.runSync(
      psionicProviderEnvConfig.parse(ConfigProvider.fromEnv({ env }))
    )
    expect(Option.getOrUndefined(viaProvider.qwen4Url)).toBe("http://127.0.0.1:8093/v1")
    expect(Option.getOrUndefined(viaProvider.ergoLocalUrl)).toBe("http://127.0.0.1:8094/v1")
    expect(Option.getOrUndefined(viaProvider.ergoUrl)).toBe("https://ergo.example.com/v1")
    expect(viaProvider.deterministic).toBe(true)

    const secret = Option.getOrThrow(viaProvider.ergoApiKey)
    expect(String(secret)).toBe("<redacted>")
    expect(JSON.stringify(viaProvider)).not.toContain("ergo-secret-key-999")
    expect(JSON.stringify(viaProvider)).toContain("<redacted>")
    expect(Redacted.value(secret)).toBe("ergo-secret-key-999")
    expect(process.env["OA_PSIONIC_ERGO_API_KEY"]).not.toBe("ergo-secret-key-999")
  })

  it("injects TBenchRuntimeEnvConfig via ConfigProvider.fromEnv({ env })", () => {
    const defaults = loadTBenchRuntimeEnvConfig({})
    expect(defaults.path).toBe("")
    expect(Option.isNone(defaults.dockerHost)).toBe(true)
    expect(Option.isNone(defaults.xdgRuntimeDir)).toBe(true)

    const parsed = Effect.runSync(
      tbenchRuntimeEnvConfig.parse(
        ConfigProvider.fromEnv({
          env: {
            PATH: "/custom/bin:/usr/bin",
            DOCKER_HOST: "unix:///tmp/custom-docker.sock",
            XDG_RUNTIME_DIR: "/run/user/1000"
          }
        })
      )
    )
    expect(parsed.path).toBe("/custom/bin:/usr/bin")
    expect(Option.getOrUndefined(parsed.dockerHost)).toBe("unix:///tmp/custom-docker.sock")
    expect(Option.getOrUndefined(parsed.xdgRuntimeDir)).toBe("/run/user/1000")
  })
})
