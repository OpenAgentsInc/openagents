import http from "node:http"
import type net from "node:net"
import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import { PsionicMobileApp } from "../src/App.ts"

interface MemoryStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  clear(): void
}

function createMemoryStorage(): MemoryStorage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
    clear: () => {
      map.clear()
    }
  }
}

async function startMockPairHost(): Promise<{
  readonly origin: string
  readonly close: () => Promise<void>
}> {
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/"
    res.setHeader("content-type", "application/json")
    if (url.startsWith("/auth/connect/")) {
      res.writeHead(200)
      res.end(
        JSON.stringify({
          ok: true,
          hostName: "Studio\u202EMac",
          confirmationCode: "ZX9012"
        })
      )
      return
    }
    if (url === "/api/pair/redeem" && req.method === "POST") {
      res.writeHead(200)
      res.end(
        JSON.stringify({
          ok: true,
          serverId: "srv_studio_1",
          hostName: "Studio\u202EMac",
          deviceId: "dev_ios_1",
          sessionToken: "pss1.mock_token",
          expiresAt: "2028-01-01T00:00:00Z"
        })
      )
      return
    }
    if (url === "/api/health") {
      res.writeHead(200)
      res.end(JSON.stringify({ ok: true, id: "srv_studio_1" }))
      return
    }
    if (url === "/api/session") {
      res.writeHead(200)
      res.end(JSON.stringify({ sessions: [] }))
      return
    }
    if (url.startsWith("/api/catalog/session")) {
      res.writeHead(200)
      res.end(JSON.stringify({ sessions: [] }))
      return
    }
    res.writeHead(404)
    res.end(JSON.stringify({ message: "Not found" }))
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const port = (server.address() as net.AddressInfo).port
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")

afterEach(() => {
  if (origWindow) {
    Object.defineProperty(globalThis, "window", origWindow)
  } else {
    delete (globalThis as Record<string, unknown>)["window"]
  }
  if (origLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", origLocalStorage)
  } else {
    delete (globalThis as Record<string, unknown>)["localStorage"]
  }
})

describe("psionic-mobile 1-screen pairing gate", () => {
  it("renders quiet boot header without flashing the pairing gate before BootCompleted", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(PsionicMobileApp, {}))
    expect(html).toContain("Psionic Code")
    expect(html).toContain('data-testid="brand-mark"')
    expect(html).toContain('data-testid="status-ring"')
    expect(html).toContain('data-state="working"')
    expect(html).not.toContain("Pair your computer")
    expect(html).not.toContain('data-testid="mobile-nav"')
  })

  it("locks unpaired users onto the 1-screen Darklit v2 gate with a single solid button and working Coax ping", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {})
        yield* play.expect(Locator.testId("pairing-gate")).toHaveText(/Pair your computer/)
        yield* play.expect(Locator.testId("pair-cmd-block")).toHaveText(/psi pair/)
        yield* play.expect(Locator.testId("scan-qr-btn")).toHaveText("Scan QR")
        yield* play.expect(Locator.testId("scan-qr-btn")).toHaveAttribute("data-variant", "solid")
        yield* play.expect(Locator.testId("preview-pair-btn")).toHaveText("Connect")
        yield* play
          .expect(Locator.testId("preview-pair-btn"))
          .toHaveAttribute("data-variant", "ghost")
        yield* play
          .expect(Locator.testId("pair-uri-input"))
          .toHaveAttribute("placeholder", "Paste pair link")
        yield* play.expect(Locator.testId("mobile-nav")).toBeAbsent()
        yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText("Scan QR")

        yield* play.click(Locator.className("oa-advanced-trigger"))
        yield* play.click(Locator.testId("ping-coax-btn"))
        yield* play.expect(Locator.testId("coax-seq-value")).toHaveText("2")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("defaults to Arcade UI with ArcadeSpotlight, ArcadeFrame, ArcadeArwesButton, Protomolecule header accent, and live ThemeSwitcher", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {})
        yield* play
          .expect(Locator.testId("psionic-mobile-root"))
          .toHaveAttribute("data-color-theme", "arcade")
        yield* play.expect(Locator.testId("mobile-arcade-spotlight")).toExist()
        yield* play.expect(Locator.testId("pairing-gate-frame")).toExist()
        yield* play
          .expect(Locator.testId("scan-qr-btn"))
          .toHaveAttribute("class", /oa-arcade-arwes-btn/)
        yield* play
          .expect(Locator.testId("preview-pair-btn"))
          .toHaveAttribute("data-preset", "hud")
        yield* play.expect(Locator.attr("data-accent-font", "true")).toHaveText("Psionic Code")

        // Open Advanced and verify live ThemeSwitcher toggles Arcade -> Darklit -> Arcade
        yield* play.click(Locator.className("oa-advanced-trigger"))
        yield* play
          .expect(Locator.testId("mobile-theme-switcher"))
          .toHaveAttribute("data-active-theme", "arcade")
        yield* play.click(Locator.testId("mobile-theme-switcher-darklit"))
        yield* play
          .expect(Locator.testId("psionic-mobile-root"))
          .toHaveAttribute("data-color-theme", "darklit")
        yield* play.click(Locator.testId("mobile-theme-switcher-arcade"))
        yield* play
          .expect(Locator.testId("psionic-mobile-root"))
          .toHaveAttribute("data-color-theme", "arcade")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("swaps in-place to Confirm host, unlocks Inbox/Thread/Hosts after Pair host, and relocks when last host is removed", async () => {
    const mockHost = await startMockPairHost()
    try {
      const storage = createMemoryStorage()
      const pairUri = `psioniccode://pair?c=code777&cc=ZX9012&n=Studio%E2%80%AEMac&u=${encodeURIComponent(mockHost.origin)}`
      Object.defineProperty(globalThis, "localStorage", {
        value: storage,
        configurable: true
      })
      Object.defineProperty(globalThis, "window", {
        value: {
          location: { hash: "", origin: "http://127.0.0.1:5184" },
          __PSIONIC_MOBILE_INIT__: { pendingPairUri: pairUri }
        },
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, {})

          // In-place Confirm host inside the 1-screen gate (still locked: zero nav tabs, single solid button)
          yield* play.expect(Locator.testId("pair-confirm-card")).toHaveText(/Confirm host/)
          yield* play.expect(Locator.testId("pair-confirm-card")).toHaveText(/StudioMac/)
          yield* play.expect(Locator.testId("pair-confirm-card")).toHaveText(/ZX9012/)
          yield* play.expect(Locator.testId("confirm-pair-btn")).toHaveText("Pair host")
          yield* play
            .expect(Locator.testId("confirm-pair-btn"))
            .toHaveAttribute("data-variant", "solid")
          yield* play.expect(Locator.testId("cancel-pair-btn")).toHaveText("Cancel")
          yield* play.expect(Locator.testId("mobile-nav")).toBeAbsent()
          yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText("Pair host")

          // Redeem pair -> unlocks full Inbox / Thread / Hosts workspace on Inbox tab
          yield* play.click(Locator.testId("confirm-pair-btn"))
          yield* play.expect(Locator.testId("mobile-nav")).toHaveText(/Inbox/)
          yield* play.expect(Locator.testId("mobile-nav")).toHaveText(/Thread/)
          yield* play.expect(Locator.testId("mobile-nav")).toHaveText(/Hosts/)
          yield* play.expect(Locator.testId("inbox-pane")).toHaveText(/Live threads/)

          // Switch to Hosts and remove last paired host -> returns to 1-screen pairing gate
          yield* play.click("Hosts")
          yield* play.expect(Locator.testId("hosts-pane")).toHaveText(/Paired computers/)
          yield* play.click(Locator.testId("remove-host-btn"))
          yield* play.expect(Locator.testId("pairing-gate")).toHaveText(/Pair your computer/)
          yield* play.expect(Locator.testId("mobile-nav")).toBeAbsent()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await mockHost.close()
    }
  })
})
