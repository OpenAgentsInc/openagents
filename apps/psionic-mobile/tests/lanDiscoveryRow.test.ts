import { afterEach, describe, expect, it } from "vitest"
import {
  discoverLanHosts,
  invokeMobileBridgeRpc,
  setBrowserLanDiscoveryProvider
} from "../src/bridge.ts"
import {
  buildLanDiscoveryConnectUrl,
  formatLanHostAuthority,
  normalizeLanPairCode
} from "../src/lanDiscoveryRow.ts"

describe("lanDiscoveryRow & hosts.discoverLan bridge (#15048)", () => {
  afterEach(() => {
    setBrowserLanDiscoveryProvider(undefined)
  })

  it("normalizes 6-char confirmation codes and rejects path traversal or empty codes", () => {
    expect(normalizeLanPairCode(" y2t-7wg ")).toBe("Y2T7WG")
    expect(normalizeLanPairCode("ABCDEF")).toBe("ABCDEF")
    expect(normalizeLanPairCode("short")).toBeUndefined()
    expect(normalizeLanPairCode("../etc")).toBeUndefined()
    expect(normalizeLanPairCode("AB12?x=1")).toBeUndefined()
    expect(normalizeLanPairCode("")).toBeUndefined()

    const url = buildLanDiscoveryConnectUrl(
      { url: "http://192.168.1.88:49375/" },
      "zx9-012"
    )
    expect(url).toBe("http://192.168.1.88:49375/auth/connect/ZX9012")
    expect(
      buildLanDiscoveryConnectUrl({ url: "http://user@192.168.1.88:49375" }, "ZX9012")
    ).toBeUndefined()
    expect(formatLanHostAuthority({ host: "192.168.1.88", port: 49375 })).toBe(
      "192.168.1.88:49375"
    )
  })

  it("sanitizes Bidi host labels in hosts.discoverLan", async () => {
    setBrowserLanDiscoveryProvider(async () => [
      {
        serverId: "srv_lan_1",
        hostName: "Studio\u202EMac",
        version: "0.6.0",
        host: "192.168.1.88",
        port: 49375,
        url: "http://192.168.1.88:49375"
      }
    ])

    const found = await discoverLanHosts(500)
    expect(found).toEqual([
      {
        serverId: "srv_lan_1",
        hostName: "StudioMac",
        version: "0.6.0",
        host: "192.168.1.88",
        port: 49375,
        url: "http://192.168.1.88:49375"
      }
    ])

    const rpcRes = await invokeMobileBridgeRpc("hosts.discoverLan", { timeoutMs: 400 })
    expect(rpcRes.discoveredHosts?.[0]?.hostName).toBe("StudioMac")
  })
})
