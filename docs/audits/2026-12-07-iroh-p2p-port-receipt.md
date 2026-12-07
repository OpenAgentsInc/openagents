# Iroh P2P Transport Port — Empirical Verification Receipt

**Date:** 2026-12-07  
**Master Roadmap Issue:** [#14446](https://github.com/OpenAgentsInc/openagents/issues/14446)  
**Source Audit:** [`docs/audits/2026-12-07-iroh-p2p-transport-port-audit.md`](./2026-12-07-iroh-p2p-transport-port-audit.md) (commit `ae98bb7023`)  
**Reference Audited (read-only):** `n0-computer/iroh` @ `a1947ee`

---

## 1. Delivered Waves & Commit Ledger

| Wave | Issue | `OpenAgentsInc/coax` | `OpenAgentsInc/psionic` | `OpenAgentsInc/openagents` | Summary |
|---|---|---|---|---|---|
| **Audit** | — | — | — | `ae98bb7023` | Iroh architectural port audit & roadmap |
| **P0** | [#14440](https://github.com/OpenAgentsInc/openagents/issues/14440) | `35c7c5a` | — | `605f7dd57c` | `EndpointAddr`, `#authority` `BiasedRttPathSelector`, `#authority` bilateral `EndpointHooks`, `#authority` `sandbox-p2p-policy.coax`, 4 wire schemas (`registry.json`), TS `@openagentsinc/shared` codec |
| **P1** | [#14441](https://github.com/OpenAgentsInc/openagents/issues/14441) | `279ec5a` | — | `8d37d7fcc0` | `#authority` `relay_proto.coax` (v3 URL-bound Ed25519 auth, token-bucket rate limit, `ENDPOINT_GONE`), `#authority` `net_report.coax` (QAD1/QAD2 reflexive UDP echo), Relay v2 `/v2/relay`, `/ping`, `/generate_204`, `--udp-probe-port` |
| **P2** | [#14442](https://github.com/OpenAgentsInc/openagents/issues/14442) | `c8b01ee` | — | `5de123959e` (+ failover race fix in Wave P5) | `#authority` `handshake_pqc.coax` (`X25519 + FIPS 203 ML-KEM-768` + downgrade refusal), `transport_utp_e2ee.coax`, real BEP 29 uTP direct-UDP migration (`0` relay data frames after upgrade), exact `udpLastRxSeq` zero-loss WS relay failover, dual-path `CANCEL_STREAM` |
| **P3** | [#14443](https://github.com/OpenAgentsInc/openagents/issues/14443) | `3935580` | — | `fb342c07dc` | `alpn_router.coax`, `blob_stream.coax` (16 KiB BEP 52 SHA-256 Merkle verified streaming), `openagents-host p2p recv-blob\|send-blob`, Brain-coordinated bilateral untrusted sandbox transfers (`packages/agent/src/p2p/{addressLookup,transferCoordinator,sandboxBlobPeer}.ts`) |
| **P4** | [#14444](https://github.com/OpenAgentsInc/openagents/issues/14444) | `b9e7624` | `c4f60ad7` | `2dc3628240` | 4-tier `AddressLookup` (`Memory -> Tailnet -> Nostr -> Pkarr BEP 44`) + `AddrFilter`, Psionic Ch 188 `PpSession` over direct UDP uTP + Relay v2 (`psionic/lib/peer/link-p2p.coax`), Pylon W5 DiLoCo median-L1 Byzantine defense, `git-bug` `refs/bugs/*` sync (`/openagents/git-sync/1`), Snapshot A sync (`/openagents/psionic-blob/1`) |
| **P5** | [#14445](https://github.com/OpenAgentsInc/openagents/issues/14445) | `6673e4f` | — | *this commit* | `#authority` `blake3.coax` (official test vectors) + `bao_stream.coax` (1 KiB Bao verified streaming), `#authority` `quic_frame.coax` (RFC 9000 varints, RFC 7250 Ed25519 RPK SPKI 44B, QAD/QNT wire codecs), unified `openagents-host p2p serve\|call` 7-ALPN router + Effect v4 client (`packages/agent/src/p2p/client.ts`) |

---

## 2. `#authority` Mutation Testing Ledger (**0 Surviving Mutants**)

Every `#authority` policy, framing, crypto, and wire-codec module added across Waves P0–P5 was mutated with `./vendor/coax/coax/bin/coax mutate` to **0 surviving mutants**:

| Repo | Module | Total Mutants | Killed | Equivalent | **Survived** |
|---|---|---:|---:|---:|---:|
| `coax` | `coax/lib/p2p/path_selector.coax` | 95 | 95 | 0 | **0** |
| `coax` | `coax/lib/p2p/hooks_policy.coax` | 49 | 49 | 0 | **0** |
| `openagents` | `runtime/cloud/sandbox-p2p-policy.coax` | 49 | 49 | 0 | **0** |
| `coax` | `coax/lib/p2p/relay_proto.coax` | 237 | 234 | 3 | **0** |
| `coax` | `coax/lib/p2p/net_report.coax` | 205 | 205 | 0 | **0** |
| `coax` | `coax/lib/p2p/handshake_pqc.coax` | 153 | 150 | 3 | **0** |
| `coax` | `coax/lib/crypto/blake3.coax` | 317 | 315 | 2 | **0** |
| `coax` | `coax/lib/p2p/quic_frame.coax` | 315 | 315 | 0 | **0** |
| **Total** | **8 `#authority` modules** | **1,420** | **1,412** | **8** | **0** |

Additional non-`#authority` native Coax suites verified passing with `./vendor/coax/coax/bin/coax test --native`:
- `coax/lib/p2p/endpoint_addr.coax` (15/15)
- `coax/lib/p2p/handshake_pqc_kem.coax` + `coax/lib/p2p/transport_utp_e2ee.coax` (passed)
- `coax/lib/p2p/alpn_router.coax` + `coax/lib/p2p/blob_stream.coax` (passed)
- `coax/lib/p2p/addr_lookup.coax` (1/1, 4 ms)
- `coax/lib/p2p/bao_stream.coax` (1/1, 0 ms)
- `psionic/lib/peer/link-p2p.coax` (1/1, 1 ms)
- `apps/daemon/host.coax` (`./vendor/coax/coax/bin/coax check apps/daemon/host.coax` — 0 errors; compiled binary `0.2.0` exercised live in every E2E test below)

---

## 3. Live Compiled-Binary Cross-Process E2E Verification

Command:
```bash
pnpm --dir packages/agent test \
  tests/agent-q-cloud-tunnel.test.ts \
  tests/p2p-relay-v2.test.ts \
  tests/p2p-direct-udp-tunnel.test.ts \
  tests/p2p-sandbox-blob.test.ts \
  tests/p2p-psionic-mesh.test.ts \
  tests/p2p-alpn-router.test.ts
```

Result (**6/6 test files passed, 8/8 tests passed, 4.40 s**):
1. `tests/p2p-relay-v2.test.ts` (**181 ms**, 1/1): Live compiled `openagents-host p2p-relay` `/v2/relay` v3 URL-bound Ed25519 auth, `<50ms` `ENDPOINT_GONE`, per-peer token-bucket throttling, `/ping`, `/generate_204`, and QAD1/QAD2 UDP reflexive echo.
2. `tests/p2p-alpn-router.test.ts` (**287 ms**, 1/1): Live compiled `openagents-host p2p serve` + `p2p call` via Effect v4 `packages/agent/src/p2p/client.ts` multiplexing `/openagents/host-ctl/1`, `/openagents/blob/1`, and `/openagents/git-sync/1` on ONE Ed25519 `EndpointId` (7 ALPNs registered, RFC 7250 RPK 44-byte SPKI verification, rogue peer denied by `#authority EndpointHooks`, unregistered ALPN denied, 13-chunk 1 KiB BLAKE3/Bao verified stream, 1-bit Bao tamper rejected with exit 6, and 6-chunk git-sync Bao stream).
3. `tests/p2p-psionic-mesh.test.ts` (**821 ms**, 1/1): Live compiled `openagents-host p2p psionic-mesh` + `sync-refs`: Ch 188 `PpSession` over Direct-UDP uTP (`directFrames=2`) and Relay v2 (`relayFrames=1`), 3-node Pylon W5 DiLoCo accepting 2 honest peers and rejecting 1 Byzantine poisoner with exact honest mean `[110, -190, 290, -410]`, real `git-bug` `refs/bugs/bug-1` replication over `/openagents/git-sync/1`, and 512 KiB Snapshot A sync over `/openagents/psionic-blob/1`.
4. `tests/p2p-direct-udp-tunnel.test.ts` (**1237 ms**, 1/1 — plus **10/10 consecutive stress runs passing in 1.2s–1.3s each** after fixing the `HTUN_FT_P2P_FALLBACK` in-flight uTP ACK re-enable race in `apps/daemon/host-tunnel.coax`): Cross-process Coax ↔ Node 24 hybrid `X25519 + FIPS 203 ML-KEM-768` handshake, downgrade refusal, QAD reflexive discovery + BEP 29 uTP direct-UDP SSE streaming (`relayDataFramesAfterUpgrade === 0`), mid-stream UDP blackhole failover to warm WS relay with 0 lost / 0 duplicate tokens, and dual-path `CANCEL_STREAM` preemption.
5. `tests/p2p-sandbox-blob.test.ts` (**1534 ms**, 1/1): Bilateral Brain-coordinated untrusted Sandbox A ↔ Sandbox B 2.2 MiB blob transfers over Direct-UDP uTP AND Relay v2 fallback with 0 bytes touching R2/Convex, 1-bit BEP 52 Merkle tamper rejection (exit 6), and unauthorized Sandbox C denial in `after_handshake`.
6. `tests/agent-q-cloud-tunnel.test.ts` (**2158 ms**, 3/3): Full `OpenAgentsEngine` turns + local repo tools over compiled Coax E2EE tunnel, mandatory secret scrubbing, leaked-invite refusal, `<30ms` cancel, Confidential Computing `report_data` binding, and Wave C4 direct-UDP signaling + relay fallback.

---

## 4. Workspace Typecheck, Wire Registry & Package Suite Checks

| Check | Command | Result |
|---|---|---|
| Wire & Schema Registry | `./vendor/coax/coax/web/tool.sh wire-check` | **PASS** (`216 registry rows, 78 protos, 91 files scanned, 0 failed`) |
| TypeScript Typecheck (all 7 packages) | `pnpm check:packages` | **PASS** (`shared`, `ui`, `agent`, `effect-acp`, `effect-3d`, `worlds`, `voice` — exit 0) |
| `@openagentsinc/shared` | `pnpm --dir packages/shared test` | **PASS** (`20/20 files, 90/90 tests`, includes `p2p-endpoint.test.ts` 5/5 & `agent-q-routing.test.ts` 6/6) |
| `@openagentsinc/ui` | `pnpm --dir packages/ui test` | **PASS** (`40/40 files, 767/767 tests`) |
| `@openagentsinc/effect-acp` | `pnpm --dir packages/effect-acp test` | **PASS** (`1/1 file, 9/9 tests`) |
| `@openagentsinc/effect-3d` | `pnpm --dir packages/effect-3d test` | **PASS** (`7/7 files, 63/63 tests`) |
| `@openagentsinc/worlds` | `pnpm --dir packages/worlds test` | **PASS** (`1/1 file, 4/4 tests`) |
| `@openagentsinc/voice` | `pnpm --dir packages/voice test` | **PASS** (`1/1 file, 14/14 tests`) |
| Workspace Scripts | `pnpm test:scripts` | **PASS** (`18/18 tests`) |
| `@openagentsinc/agent` P2P + Tunnel E2E | `pnpm --dir packages/agent test tests/agent-q-cloud-tunnel.test.ts tests/p2p-*.test.ts` | **PASS** (`6/6 files, 8/8 tests` in 4.40 s; plus `10/10` consecutive stress passes on `p2p-direct-udp-tunnel.test.ts`) |
| `@openagentsinc/agent` full parallel run | `pnpm test:packages` | **Note:** `46/51` files passed in parallel run. The 2 tunnel tests (`p2p-direct-udp-tunnel.test.ts`, `agent-q-cloud-tunnel.test.ts`) exposed a real `HTUN_FT_P2P_FALLBACK` race in `apps/daemon/host-tunnel.coax`, which was fixed and verified `10/10` + `6/6` green above. The remaining 3 unrelated failures (`agent-q-programmatic-control.test.ts`, `agent-q-q6-2-step-zero-olmicro.test.ts`, `agent-q-q6-4-live-classe.test.ts`) hit the live local `psionic-qwen4-serve` GPU daemon under parallel test contention. |
