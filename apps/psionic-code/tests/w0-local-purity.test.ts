import { describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cli.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { getPsionicFeatureFlags } from "../src/features.ts"
import { sanitizePreferencesForLocalProfile } from "../src/chat/preferences.ts"
import {
  CloudEndpointBlockedError,
  assertLocalPsionicEndpointUrl,
  createLocalInferenceFetch,
  isForbiddenCloudEndpointUrl
} from "../src/runtime/localInferenceGuard.ts"
import { isStrictLoopbackHost, isStrictLoopbackUrl } from "../src/runtime/loopback.ts"
import { CostLedger, isLocalPricingProvider } from "../src/telemetry/costLedger.ts"
import {
  createModalStackController,
  cycleModalTab,
  formatModalActionHints,
  type ModalOverlayDescriptor,
  type ModalTabSpec
} from "../src/tui/modalPrimitives.ts"

describe("W0 — Strict Loopback Validation", () => {
  it("accepts canonical IPv4/IPv6/localhost loopback hosts and http URLs", () => {
    expect(isStrictLoopbackHost("127.0.0.1")).toBe(true)
    expect(isStrictLoopbackHost("127.0.1.5")).toBe(true)
    expect(isStrictLoopbackHost("localhost")).toBe(true)
    expect(isStrictLoopbackHost("LOCALHOST")).toBe(true)
    expect(isStrictLoopbackHost("::1")).toBe(true)
    expect(isStrictLoopbackHost("[::1]")).toBe(true)
    expect(isStrictLoopbackHost("::ffff:127.0.0.1")).toBe(true)

    expect(isStrictLoopbackUrl("http://127.0.0.1:8093/v1")).toBe(true)
    expect(isStrictLoopbackUrl("http://localhost:8093/v1")).toBe(true)
    expect(isStrictLoopbackUrl("http://[::1]:8094/v1/systemone")).toBe(true)
    expect(isStrictLoopbackUrl("http://127.255.0.1:18794/v1")).toBe(true)
    expect(isStrictLoopbackUrl("http://[::ffff:127.0.0.1]:8093/v1")).toBe(true)
  })

  it("rejects 0.0.0.0, octal/hex/shorthand/integer IPs, userinfo, non-http, and remote hosts", () => {
    const rejected = [
      "http://0.0.0.0:8093/v1",
      "http://0177.0.0.1:8093/v1",
      "http://0x7f000001:8093/v1",
      "http://127.1:8093/v1",
      "http://2130706433:8093/v1",
      "http://user:pass@127.0.0.1:8093/v1",
      "http://127.0.0.1@evil.example/v1",
      "https://127.0.0.1:8093/v1",
      "ws://127.0.0.1:8093/v1",
      "https://api.openai.com/v1",
      "https://openagents.com/api/v1",
      "http://10.0.0.1:8093/v1",
      "http://169.254.169.254/latest/meta-data",
      "http://127.0.0.1.nip.io:8093/v1",
      ""
    ]
    for (const url of rejected) {
      expect(isStrictLoopbackUrl(url), `expected rejected: ${url}`).toBe(false)
    }
  })
})

describe("W0 — Local Inference Guard & Zero-Cloud Denylist", () => {
  it("assertLocalPsionicEndpointUrl throws CloudEndpointBlockedError on remote URLs when enforced", () => {
    expect(
      assertLocalPsionicEndpointUrl("http://127.0.0.1:8093/v1", { enforceLocalOnly: true })
    ).toBe("http://127.0.0.1:8093/v1")

    expect(() =>
      assertLocalPsionicEndpointUrl("https://api.openai.com/v1", {
        context: "test",
        enforceLocalOnly: true
      })
    ).toThrow(CloudEndpointBlockedError)
  })

  it("blocks known forbidden cloud LLM/auth/updater endpoints while allowing downloads & web tools", async () => {
    const blockedUrls = [
      "https://openagents.com/api/auth/refresh",
      "https://openagents.com/api/v1/models",
      "https://staging.openagents.com/api/v1/invoke",
      "https://api.openagents.com/v1/chat/completions",
      "https://api.workos.com/user_management/authorize",
      "https://releases.openagents.com/psionic-code/latest.json",
      "https://api.anthropic.com/v1/messages",
      "https://api.openai.com/v1/chat/completions",
      "https://openrouter.ai/api/v1/chat/completions",
      "https://api.fireworks.ai/inference/v1/chat/completions",
      "https://opencode.ai/inference/openai/v1/chat/completions"
    ]
    for (const url of blockedUrls) {
      expect(isForbiddenCloudEndpointUrl(url), `expected blocked: ${url}`).toBe(true)
    }

    const allowedUrls = [
      "http://127.0.0.1:8093/v1/chat/completions",
      "https://huggingface.co/OpenAgentsInc/pq4a/resolve/main/model.gguf",
      "https://pirateface.co/api/torrents",
      "https://nostrface.co/relays",
      "https://github.com/OpenAgentsInc/psionic/releases/download/v0.1.0/psionic.tar.gz",
      "https://api.exa.ai/search",
      "https://api.tavily.com/search",
      "https://example.com/docs/article",
      "https://mcp.internal.example.org/sse",
      "https://hooks.slack.example.org/services/T00/B00/XXX"
    ]
    for (const url of allowedUrls) {
      expect(isForbiddenCloudEndpointUrl(url), `expected allowed: ${url}`).toBe(false)
    }

    const seen: Array<string> = []
    const guardedFetch = createLocalInferenceFetch((async (input: string | URL | Request) => {
      seen.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      return new Response("ok", { status: 200 })
    }) as typeof fetch)

    await expect(guardedFetch("https://api.openai.com/v1/models")).rejects.toThrow(
      CloudEndpointBlockedError
    )
    expect(seen).toEqual([])

    const hfRes = await guardedFetch("https://huggingface.co/models")
    expect(hfRes.status).toBe(200)
    expect(seen).toEqual(["https://huggingface.co/models"])
  })
})

describe("W0 — Stale Preferences Coercion & Local Pricing Providers", () => {
  it("coerces stale v0.1.x cloud preferences cleanly to local Psionic defaults", () => {
    const coerced = sanitizePreferencesForLocalProfile({
      mode: "cloud",
      model: "google/gemini-4-neon",
      subagentModel: "neon",
      provider: "openagents",
      baseUrl: "https://openagents.com/api/v1",
      theme: "dark",
      reasoningEffort: "high"
    })
    expect(coerced.mode).toBe("local")
    expect(coerced.model).toBeUndefined()
    expect(coerced.subagentModel).toBe("inherit")
    expect(coerced.provider).toBeUndefined()
    expect(coerced.baseUrl).toBeUndefined()
    expect(coerced.theme).toBe("dark")
    expect(coerced.reasoningEffort).toBe("high")

    const preserved = sanitizePreferencesForLocalProfile({
      mode: "auto",
      model: "local/pq4a",
      subagentModel: "local/psionic-inkling-2-mini",
      provider: "psionic-pq4a",
      baseUrl: "http://127.0.0.1:8093/v1"
    })
    expect(preserved.mode).toBe("local")
    expect(preserved.model).toBe("local/pq4a")
    expect(preserved.subagentModel).toBe("local/psionic-inkling-2-mini")
    expect(preserved.provider).toBe("psionic-pq4a")
    expect(preserved.baseUrl).toBe("http://127.0.0.1:8093/v1")
  })

  it("treats all psionic-* providers as zero-USD local providers in CostLedger", () => {
    for (const provider of [
      "psionic",
      "psionic-pq4a",
      "psionic-qwen4",
      "psionic-inkling",
      "psionic-ergo",
      "psionic-serve",
      "psionic-pylon",
      "psionic-local",
      "psionic-custom-next"
    ]) {
      expect(isLocalPricingProvider(provider), provider).toBe(true)
      const ledger = new CostLedger()
      ledger.recordUsage({
        model: "qwen4-35b-a3b",
        provider,
        inputTokens: 500_000,
        cachedInputTokens: 400_000,
        outputTokens: 100_000
      })
      expect(ledger.getSnapshot().totalEstimatedUsd).toBe(0)
    }
  })
})

describe("W0 — Leaf Modal Primitives Contract", () => {
  it("orders overlays by priority, respects dismissible, and cycles tabs", () => {
    const stack = createModalStackController()
    const closedResults: Array<unknown> = []

    const sheet: ModalOverlayDescriptor<{ label: string }, string> = {
      id: "sheet-1",
      kind: "sheet",
      title: "Sheet",
      priority: "sheet",
      dismissible: true,
      getState: () => ({ label: "sheet" }),
      handleKey: (key) =>
        key.name === "return"
          ? { handled: true, close: true, result: "confirmed-sheet" }
          : { handled: false },
      onClose: (res) => closedResults.push(res)
    }

    const blocking: ModalOverlayDescriptor<{ label: string }, boolean> = {
      id: "trust-gate",
      kind: "trust",
      title: "Workspace Trust",
      priority: "blocking",
      dismissible: false,
      getState: () => ({ label: "trust" }),
      handleKey: (key) =>
        key.name === "y"
          ? { handled: true, close: true, result: true }
          : { handled: false },
      onClose: (res) => closedResults.push(res)
    }

    stack.push(sheet)
    stack.push(blocking)
    expect(stack.hasBlocking()).toBe(true)
    expect(stack.top()?.descriptor.id).toBe("trust-gate")

    // Esc cannot dismiss a non-dismissible blocking dialog
    const escBlocked = stack.dispatchKey({
      name: "escape",
      sequence: "\x1b",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(escBlocked.handled).toBe(false)
    expect(stack.top()?.descriptor.id).toBe("trust-gate")

    // 'y' closes blocking dialog and reveals sheet underneath
    const accepted = stack.dispatchKey({
      name: "y",
      sequence: "y",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(accepted).toEqual({ handled: true, close: true, result: true })
    expect(stack.hasBlocking()).toBe(false)
    expect(stack.top()?.descriptor.id).toBe("sheet-1")

    // Esc auto-dismisses dismissible sheet
    const escSheet = stack.dispatchKey({
      name: "escape",
      sequence: "\x1b",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(escSheet).toEqual({ handled: true, close: true, result: undefined })
    expect(stack.isOpen()).toBe(false)
    expect(closedResults).toEqual([true, undefined])

    const tabs: ReadonlyArray<ModalTabSpec<"status" | "config" | "usage">> = [
      { id: "status", label: "Status" },
      { id: "config", label: "Config", disabled: true },
      { id: "usage", label: "Usage" }
    ]
    expect(cycleModalTab(tabs, "status", 1)).toBe("usage")
    expect(cycleModalTab(tabs, "usage", 1)).toBe("status")
    expect(cycleModalTab(tabs, "status", -1)).toBe("usage")

    expect(
      formatModalActionHints([
        { key: "↑/↓", label: "move" },
        { key: "Enter", label: "apply" },
        { key: "Esc", label: "close" }
      ])
    ).toBe("↑/↓ move · Enter apply · Esc close")
  })
})

describe("W0 — Active Build Profile Contract", () => {
  it("enforces local-psionic CLI & command boundaries when cloud feature flag is disabled", () => {
    const flags = getPsionicFeatureFlags()
    const commandNames = new Set(BUILTIN_COMMANDS.map((c) => c.name))
    if (!flags.cloud) {
      expect(commandNames.has("login")).toBe(false)
      expect(commandNames.has("logout")).toBe(false)
      expect(commandNames.has("whoami")).toBe(false)
      expect(commandNames.has("provider")).toBe(false)
      expect(commandNames.has("remote-control")).toBe(false)
      expect(parseCliArgs(["login"]).mode).toBe("error")
      expect(parseCliArgs(["--cloud"]).mode).toBe("error")
      expect(parseCliArgs(["-p", "hi", "--base-url", "https://api.openai.com/v1"]).mode).toBe(
        "error"
      )
    } else {
      expect(commandNames.has("login")).toBe(true)
      expect(commandNames.has("provider")).toBe(true)
    }
    if (!flags.devTbench) {
      expect(commandNames.has("bench")).toBe(false)
    } else {
      expect(commandNames.has("bench")).toBe(true)
    }
    if (!flags.workspaceTrust) {
      expect(commandNames.has("trust")).toBe(false)
    } else {
      expect(commandNames.has("trust")).toBe(true)
    }
  })
})
