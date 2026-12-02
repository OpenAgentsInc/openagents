# OpenAgents iOS

Native iOS & iPadOS app running **100% in OpenAgents Cloud mode**, presenting the shared **`effect/ui` static SPA** (`WebUI/`, built directly from in-repo `web/` via `pnpm --dir web build:mobile`) inside a pure-black OLED `WKWebView` (`openagents://app/` + `MobileBridgeHost`, `#14168`). Legacy Coax/Metal GPU UI (`gpu-page.coax`, `OA_IOS_LEGACY_GPU_UI`) and Spark wallet UI were retired in `#14260`.

## Architecture

- **`effect/ui` Mobile SPA (`WebUI/`):** Unified WorkOS Login Gate, Cloud Chat, Projects, Environments, Settings, and USD Credits rendered directly from `web/dist/mobile`.
- **Thin Native iOS Host (`Sources/` + `Sources/Platform/`):** `WKWebView` scheme handler (`openagents://app/`), `MobileBridgeHost`, `MobileCloudSessionBridge`, `ConvexSyncClient`, WorkOS AppAuth + Passkeys, Keychain tokens, and Voice Dictation.
- **Headless `#authority` C Bridge (`ios-app.coax` → `Generated/gallery.{c,h}`):** Cloud Chat v2 wire codec, Tier 1 Cloud Tools allowlist, placement policy, Full Auto, and Voice Duplex policies — zero Coax UI, zero Metal shaders, zero `.wasm`.

## Build & Verify

```sh
apps/openagents-ios/build.sh
apps/openagents-ios/check.sh
```
