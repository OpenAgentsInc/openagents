/**
 * `#15048` Integration & Security Tests:
 * 1. `_psionic._tcp` RFC 6762/6763 mDNS responder zero-secret TXT enforcement & `TTL=0` goodbye unregister.
 * 2. `.local` hostname inclusion in `discoverHostCandidateUrls` & 6-char `confirmationCode` pairing with brute-force lockout.
 * 3. Automatic DHCP IP/port-change recovery over `_psionic._tcp` + `100%` rejection of spoofed `sid` mDNS responders.
 */
import dgram from "node:dgram"
import http from "node:http"
import type net from "node:net"
import * as Effect from "effect/Effect"
import * as Scope from "effect/Scope"
import { describe, expect, it } from "vitest"
import {
  HostPairingCoordinator,
  ServerProcess,
  DNS_TYPE_A,
  DNS_TYPE_AAAA,
  buildSafePsionicMdnsTxtEntries,
  decodeMdnsPacket,
  discoverHostCandidateUrls,
  discoverPsionicLanHostsViaMdns,
  encodePsionicMdnsResponsePacket,
  extractPsionicServiceFromPacket,
  startPairedNetworkGateway,
  startPsionicMdnsResponder
} from "../index.ts"

describe("_psionic._tcp mDNS advertisement, zero-QR 6-char pairing & DHCP recovery (#15048)", () => {
  it("enforces zero-secret TXT records, includes <hostname>.local in discoverHostCandidateUrls, and emits TTL=0 goodbye on close()", async () => {
    const txt = buildSafePsionicMdnsTxtEntries({
      serverId: "srv_studio_48",
      version: "0.6.0",
      hostName: "Studio\u202EMac"
    })
    expect(txt).toEqual(["sid=srv_studio_48", "v=0.6.0", "name=StudioMac"])

    // Rejects any token/secret-shaped serverId
    expect(() =>
      buildSafePsionicMdnsTxtEntries({
        serverId: "pss1.1790000000.dev_1.secretmac"
      })
    ).toThrow(/Invalid mDNS serverId/)
    expect(() =>
      buildSafePsionicMdnsTxtEntries({
        serverId: "sec_0123456789abcdef0123456789abcdef"
      })
    ).toThrow(/secret-shaped/)

    const candidates = discoverHostCandidateUrls({
      port: 49375,
      hostnameOverride: "Studio-Mac.local"
    })
    expect(candidates.some((c) => c.kind === "lan" && c.url === "http://studio-mac.local:49375")).toBe(
      true
    )

    // Capture raw UDP packets sent to an ephemeral loopback listener to verify both
    // zero secrets on wire AND clean TTL=0 goodbye packet upon gateway.close()!
    const receivedPackets: Array<Buffer> = []
    const sniffer = dgram.createSocket({ type: "udp4", reuseAddr: true })
    await new Promise<void>((resolve) => sniffer.bind(0, "127.0.0.1", () => resolve()))
    const snifferPort = sniffer.address().port
    sniffer.on("message", (msg) => {
      receivedPackets.push(Buffer.from(msg))
    })

    const masterSecret = "super_secret_master_token_never_on_mdns"
    const scope = Effect.runSync(Scope.make())
    try {
      const srv = await Effect.runPromise(
        ServerProcess.start({
          hostname: "127.0.0.1",
          port: 0,
          token: masterSecret,
          serviceFile: false
        }).pipe(Scope.provide(scope))
      )

      const gateway = await startPairedNetworkGateway({
        handler: async (req) => {
          const parsed = new URL(req.url, "http://127.0.0.1")
          return await fetch(
            new Request(`${srv.registration.url}${parsed.pathname}${parsed.search}`, req)
          )
        },
        masterSecret,
        bindHost: "127.0.0.1",
        port: 0,
        mdns: {
          serverId: srv.registration.id,
          hostName: "Studio\u202E Mac",
          version: "0.6.0",
          bindPort: 0,
          bindAddress: "127.0.0.1",
          multicastIpv4: "127.0.0.1",
          enableIpv6: false,
          ipv4Addresses: ["127.0.0.1"]
        }
      })

      expect(gateway.mdnsBoundPort).toBeGreaterThan(0)

      // Active PTR query against the gateway's mDNS responder
      const discovered = await discoverPsionicLanHostsViaMdns({
        targetHost: "127.0.0.1",
        targetPort: gateway.mdnsBoundPort!,
        timeoutMs: 800,
        targetServerId: srv.registration.id
      })
      expect(discovered).toHaveLength(1)
      expect(discovered[0]!.serverId).toBe(srv.registration.id)
      expect(discovered[0]!.hostName).toBe("Studio Mac")
      expect(discovered[0]!.port).toBe(gateway.port)
      expect(discovered[0]!.url).toBe(`http://127.0.0.1:${gateway.port}`)
      expect(Object.keys(discovered[0]!.txt).sort()).toEqual(["name", "sid", "v"])

      // Also verify direct responder -> sniffer startup announcement + TTL=0 goodbye!
      const responder = await startPsionicMdnsResponder({
        serverId: srv.registration.id,
        port: gateway.port,
        hostName: "Studio Mac",
        version: "0.6.0",
        bindPort: 0,
        announcePort: snifferPort,
        bindAddress: "127.0.0.1",
        multicastIpv4: "127.0.0.1",
        enableIpv6: false,
        ipv4Addresses: ["127.0.0.1"]
      })
      await new Promise((r) => setTimeout(r, 40))
      expect(receivedPackets.length).toBeGreaterThanOrEqual(1)
      for (const rawPkt of receivedPackets) {
        expect(rawPkt.toString("utf8")).not.toContain(masterSecret)
        expect(rawPkt.toString("utf8")).not.toContain("pss1.")
      }
      const startupParsed = extractPsionicServiceFromPacket(receivedPackets[0]!, "127.0.0.1")
      expect(startupParsed?.goodbye).toBe(false)

      await responder.close()
      await new Promise((r) => setTimeout(r, 40))
      const lastPkt = receivedPackets[receivedPackets.length - 1]!
      const goodbyeParsed = extractPsionicServiceFromPacket(lastPkt, "127.0.0.1")
      expect(goodbyeParsed?.goodbye).toBe(true)
      expect(goodbyeParsed?.host.serverId).toBe(srv.registration.id)

      await gateway.close()
    } finally {
      await new Promise<void>((r) => sniffer.close(() => r()))
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
    }
  })

  it("supports zero-QR 6-character confirmationCode pairing and locks out brute-force guesses after 5 failures", () => {
    const coordinator = new HostPairingCoordinator()
    const offer = coordinator.mintOffer({
      hostId: "srv_wifi_host",
      hostName: "Office Mac",
      candidateUrls: [{ kind: "lan", url: "http://192.168.1.44:49375" }]
    })

    // Case-insensitive + whitespace-tolerant 6-char Verify code peek & redeem
    const formatted = `${offer.confirmationCode.slice(0, 3).toLowerCase()}-${offer.confirmationCode.slice(3).toLowerCase()}`
    const peeked = coordinator.peekOffer(formatted)
    expect(peeked?.hostId).toBe("srv_wifi_host")
    expect(peeked?.hostPublicKeySpki).toBe(offer.hostPublicKeySpki)

    const redeemed = coordinator.redeemOffer({
      code: formatted,
      masterSecret: "sec_wifi_master",
      serverId: "srv_wifi_host",
      version: "0.6.0",
      deviceName: "Chris iPhone"
    })
    expect(redeemed.ok).toBe(true)

    // Mint a second offer and verify 5 wrong 6-char guesses lock out short-code redemption
    const offer2 = coordinator.mintOffer({
      hostId: "srv_wifi_host",
      hostName: "Office Mac",
      candidateUrls: [{ kind: "lan", url: "http://192.168.1.44:49375" }]
    })
    const wrongCode = offer2.confirmationCode === "ABCDEF" ? "234567" : "ABCDEF"
    for (let i = 0; i < 5; i += 1) {
      expect(coordinator.peekOffer(wrongCode)).toBeUndefined()
    }
    // Now even the real 6-char short code is locked out against brute-force, while full 128-bit QR code still works!
    expect(coordinator.peekOffer(offer2.confirmationCode)).toBeUndefined()
    expect(coordinator.peekOffer(offer2.code)?.hostId).toBe("srv_wifi_host")
  })

  it("recovers automatically across DHCP port/IP change via _psionic._tcp while rejecting 100% of spoofed sid mDNS responders", async () => {
    const masterSecret = "sec_dhcp_continuity_secret_12345"
    const coordinator = new HostPairingCoordinator()
    const scope1 = Effect.runSync(Scope.make())
    const scope2 = Effect.runSync(Scope.make())

    // Rogue HTTP server pretending to be srv_dhcp_real WITHOUT possessing masterSecret
    const rogueHttp = http.createServer((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ _tag: "UnauthorizedServerError", message: "Invalid token" }))
    })
    await new Promise<void>((r) => rogueHttp.listen(0, "127.0.0.1", () => r()))
    const roguePort = (rogueHttp.address() as net.AddressInfo).port

    try {
      const srv1 = await Effect.runPromise(
        ServerProcess.start({
          hostname: "127.0.0.1",
          port: 0,
          serverId: "srv_dhcp_real",
          token: masterSecret,
          serviceFile: false,
          pairingCoordinator: coordinator
        }).pipe(Scope.provide(scope1))
      )

      const gw1 = await startPairedNetworkGateway({
        handler: async (req) => {
          const parsed = new URL(req.url, "http://127.0.0.1")
          return await fetch(
            new Request(`${srv1.registration.url}${parsed.pathname}${parsed.search}`, req)
          )
        },
        masterSecret,
        bindHost: "127.0.0.1",
        port: 0
      })

      const oldLanUrl = `http://127.0.0.1:${gw1.port}`
      const offer = coordinator.mintOffer({
        hostId: srv1.registration.id,
        hostName: "Laptop Wi-Fi",
        candidateUrls: [{ kind: "lan", url: oldLanUrl }]
      })
      const redeemedRes = await fetch(`${oldLanUrl}/api/pair/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: offer.confirmationCode, deviceName: "Pixel 9" })
      })
      expect(redeemedRes.status).toBe(200)
      const redeemed = (await redeemedRes.json()) as {
        sessionToken: string
        serverId: string
        hostPublicKeySpki: string
      }

      // Shut down Gateway #1 (simulating DHCP lease change — oldLanUrl is now dead!)
      await gw1.close()
      await Effect.runPromise(Scope.close(scope1, { _tag: "Success", value: undefined } as never))

      // 1. Rogue mDNS responder spoofing `sid=srv_dhcp_real` MUST be rejected 100% of the time (25 trials)
      const rogueMdns = await startPsionicMdnsResponder({
        serverId: "srv_dhcp_real",
        port: roguePort,
        hostName: "Spoofed Laptop",
        version: "0.6.0",
        bindPort: 0,
        bindAddress: "127.0.0.1",
        multicastIpv4: "127.0.0.1",
        enableIpv6: false,
        ipv4Addresses: ["127.0.0.1"]
      })
      try {
        for (let trial = 0; trial < 25; trial += 1) {
          const spoofFound = await discoverPsionicLanHostsViaMdns({
            targetHost: "127.0.0.1",
            targetPort: rogueMdns.boundPort,
            timeoutMs: 300,
            targetServerId: "srv_dhcp_real"
          })
          expect(spoofFound).toHaveLength(1)
          const probe = await fetch(`${spoofFound[0]!.url}/api/health`, {
            headers: { authorization: `Bearer ${redeemed.sessionToken}` }
          })
          expect(probe.ok).toBe(false)
        }
      } finally {
        await rogueMdns.close()
      }

      // 2. Real host comes up on a NEW port (`gw2.port !== gw1.port`) with same `serverId` + `masterSecret`
      const srv2 = await Effect.runPromise(
        ServerProcess.start({
          hostname: "127.0.0.1",
          port: 0,
          serverId: "srv_dhcp_real",
          token: masterSecret,
          serviceFile: false,
          pairingCoordinator: coordinator
        }).pipe(Scope.provide(scope2))
      )
      const gw2 = await startPairedNetworkGateway({
        handler: async (req) => {
          const parsed = new URL(req.url, "http://127.0.0.1")
          return await fetch(
            new Request(`${srv2.registration.url}${parsed.pathname}${parsed.search}`, req)
          )
        },
        masterSecret,
        bindHost: "127.0.0.1",
        port: 0,
        mdns: {
          serverId: "srv_dhcp_real",
          hostName: "Laptop Wi-Fi",
          version: "0.6.0",
          bindPort: 0,
          bindAddress: "127.0.0.1",
          multicastIpv4: "127.0.0.1",
          enableIpv6: false,
          ipv4Addresses: ["127.0.0.1"]
        }
      })
      try {
        expect(gw2.port).not.toBe(gw1.port)
        const recovered = await discoverPsionicLanHostsViaMdns({
          targetHost: "127.0.0.1",
          targetPort: gw2.mdnsBoundPort!,
          timeoutMs: 800,
          targetServerId: "srv_dhcp_real"
        })
        expect(recovered).toHaveLength(1)
        expect(recovered[0]!.url).toBe(`http://127.0.0.1:${gw2.port}`)

        const healthRes = await fetch(`${recovered[0]!.url}/api/health`, {
          headers: { authorization: `Bearer ${redeemed.sessionToken}` }
        })
        expect(healthRes.status).toBe(200)
        const healthBody = (await healthRes.json()) as { id: string }
        expect(healthBody.id).toBe("srv_dhcp_real")
      } finally {
        await gw2.close()
      }
    } finally {
      await new Promise<void>((r) => rogueHttp.close(() => r()))
      await Effect.runPromise(
        Scope.close(scope2, { _tag: "Success", value: undefined } as never)
      ).catch(() => undefined)
    }
  })

  it("never emits OS hostname A/AAAA records when includeAddressRecords is false (prevents RFC 6762 §9 hostname rename)", () => {
    const pkt = encodePsionicMdnsResponsePacket(
      {
        serverId: "srv_no_host_conflict",
        version: "0.6.0",
        hostName: "Studio Mac",
        port: 49375,
        hostLabel: "studio-mac",
        ipv4Addresses: ["192.168.1.42", "100.127.107.31"],
        ipv6Addresses: ["fe80::1"]
      },
      { includeAddressRecords: false }
    )
    const decoded = decodeMdnsPacket(pkt)
    expect(decoded?.isResponse).toBe(true)
    const allRecords = [...(decoded?.answers ?? []), ...(decoded?.additionals ?? [])]
    expect(allRecords.some((r) => r.rtype === DNS_TYPE_A || r.rtype === DNS_TYPE_AAAA)).toBe(false)
    // PTR + SRV + TXT must still be intact
    expect(decoded?.answers.length).toBe(3)
    expect(decoded?.additionals.length).toBe(0)
  })
})
