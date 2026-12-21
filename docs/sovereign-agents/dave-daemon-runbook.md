# Sovereign Agent #4 (Dave) Always-On Multi-Relay Daemon Runbook

Reference operational guide for hosting **Dave** (Sovereign Agent #4 — Autonomous ATIF-v2.0 Trace Broker, `kind:38000` `be538a5b4a...`) across OpenAgents' 6 independent public `NIP-65` Nostr relays so Psionic Code `/earn` users receive live `NIP-44 v2` trace quotes and zero-fee mainnet Bitcoin over Spark L2 settlements 24/7 (`#14984`).

## 1. Security Topology (`2-of-3` FROST Custody)

Never co-locate all three FROST shares on a single host in production:

| Share | Role | Host Isolation |
| --- | --- | --- |
| **Share 1 (`runner`)** | Runs `oa-sovereign dave-daemon` (`DaveSovereignBrokerDaemon`), receives seller `NIP-44 v2` trace descriptors, scores ATIF-v2.0 quotes, archives verified traces, requests FROST co-sign | Public-facing runner host (Cloud Run / systemd VM) |
| **Share 2 (`policy`)** | Runs `PolicyTreasurySigner` with `DavePolicyLedger.createCustomSpendValidator()` enforcing per-trace caps, daily global caps, zero-secret verification, and seller BIP-340 `kind:31920` signature checks | Separate restricted policy signer host |
| **Share 3 (`guardian`)** | Cold recovery / proactive reshare / sweep key | Offline hardware / owner Keychain |

For staging or local verification only, `--policy-share` may be passed to co-locate Share 1 + Share 2 in a single process.

## 2. Public `NIP-65` Relay Set (`DEFAULT_SOVEREIGN_RELAY_URLS`)

1. `wss://offchain.pub`
2. `wss://relay.primal.net`
3. `wss://nos.lol`
4. `wss://bitcoiner.social`
5. `wss://nostr.oxtr.dev`
6. `wss://purplepag.es`

## 3. Running `oa-sovereign dave-daemon`

```sh
OA_DAVE_GROUP_CREDENTIAL="<bfgroup1...>" \
OA_DAVE_RUNNER_SHARE="<bfshare1...>" \
node --experimental-strip-types packages/agent/bin/oa-sovereign.ts dave-daemon \
  --health-host 127.0.0.1 \
  --health-port 8794 \
  --archive-dir /var/lib/openagents/dave-archive \
  --max-per-trace-sats 250 \
  --max-daily-sats 25000
```

Verify health (zero secrets returned):

```sh
curl -s http://127.0.0.1:8794/healthz
```

Expected response:
```json
{
  "ok": true,
  "service": "oa-sovereign-dave-daemon",
  "npub": "npub1...",
  "agentPubkeyHex": "...",
  "relaysConfigured": ["wss://offchain.pub", "..."],
  "coLocatedPolicySigner": false,
  "uptimeSec": 12,
  "stats": {
    "activeQuotes": 0,
    "settledQuotes": 0,
    "purchasedTraces": 0,
    "dailyGlobalSatsToday": 0
  }
}
```

## 4. systemd Service Template (Production Runner)

```ini
[Unit]
Description=OpenAgents Sovereign Agent #4 (Dave) Multi-Relay Trace Broker
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=openagents
WorkingDirectory=/opt/openagents
EnvironmentFile=/etc/openagents/dave-runner.env
ExecStart=/usr/bin/node --experimental-strip-types packages/agent/bin/oa-sovereign.ts dave-daemon --health-host 127.0.0.1 --health-port 8794 --archive-dir /var/lib/openagents/dave-archive
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/openagents/dave-archive

[Install]
WantedBy=multi-user.target
```

## 5. Graceful Shutdown & Verification

- Send `SIGTERM` or `SIGINT` to close `/healthz`, Nostr relay subscriptions, and `MultiRelayPool` sockets cleanly with zero leaked handles.
- Smoke-test end-to-end from Psionic Code:
  ```sh
  psionic-code earn status
  psionic-code earn traces
  # Inside Psionic Code TUI:
  # /earn -> press [s] to scan & receive live NIP-44 v2 offer card from Dave
  ```
