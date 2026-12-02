# OpenAgents iOS Integration

OpenAgents iOS runs **100% in OpenAgents Cloud mode**, presenting the shared **`effect/ui` mobile SPA** (`web/dist/mobile` → `Generated/WebUI/`) over a thin SwiftUI + `WKWebView` host (`Sources/` + `Sources/Platform/`).

| Layer | Files | Role |
| --- | --- | --- |
| `effect/ui` Mobile SPA | `web/` (`pnpm --dir web build:mobile`) | Unified mobile UI staged into `Generated/WebUI/` (zero `.wasm`) |
| Native Swift Host | `Sources/`, `Sources/Platform/` | `WKWebView`, `MobileBridgeHost`, `MobileCloudSessionBridge`, `ConvexSyncClient`, WorkOS AppAuth, Passkeys, Voice |
| Headless `#authority` Coax Bridge | `ios-app.coax`, `cloud-chat-bridge.{c,h}` | Cloud Chat v2 wire codec, Tier 1 Cloud Tools allowlist, placement, Full Auto, and Voice Duplex policies (`Generated/gallery.{c,h}`) |

## Verification

```sh
coax/bin/coax test apps/openagents-ios/ios-app.coax
apps/openagents-ios/build.sh
apps/openagents-ios/check.sh
pnpm --dir web check:native-bridges
```
