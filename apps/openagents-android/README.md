# OpenAgents Android (`com.openagents.app`)

Native Android host app sharing the unified Institute Noir `@effect/ui` mobile SPA (`web/dist/mobile/`) with iOS (`apps/openagents-ios/`), Electron Desktop (`apps/desktop/`), and Web (`openagents.com`).

## Parity Capabilities
- **Institute Noir OLED Shell:** Edge-to-edge `#09090a` WebView serving bundled `assets/WebUI/` zero-port from `https://appassets.androidplatform.net/` (zero `.wasm`, strict path-traversal rejection, `WindowInsetsCompat` system-bar + IME keyboard handling).
- **WorkOS AppAuth + Android Keystore Vault:** AES-256-GCM encrypted token vault (`MobileAuthManager.kt`) with WorkOS Magic Auth (email OTP), Custom Tabs OAuth PKCE (`S256`, `openagents://auth/callback`), single-flight token refresh, and Convex sync token minting. Tokens never enter WebView JS storage.
- **OpenAgents Cloud Sessions (`MobileCloudSessionBridge.kt`):** Live `/api/v2/conversations` + `/api/sessions/:id/{turn,stream,stop,approve,snapshot}` streaming against Cloud Run `oa-sandbox-bridge` (OpenCode v2 Effect engine + Gemini 4 Neon family models).
- **Full Desktop/iOS IDE Workbench (`MobileIdeBridge.ts`):** Files (tree/search/read/write), Review & Git (diff/branches/worktrees/commit), multi-tab interactive Cloud PTY terminal over bridged SSE, Context (Gemini 4 Neon family switcher, live token & USD usage, Compact/Fork/Revert/Copy Markdown, MCP status), Tool Approvals, `/btw` side question, Settings, Command Palette, native Share Sheet, haptics, and SpeechRecognizer + TTS voice.

## Build & Verify
```bash
apps/openagents-android/build.sh
```
Outputs `apps/openagents-android/app/build/outputs/apk/debug/app-debug.apk`.
