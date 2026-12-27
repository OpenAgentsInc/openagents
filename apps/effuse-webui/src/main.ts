import { readEmbeddedEffusePage } from "@openagentsinc/effuse/page"
import { Effect, Layer, Option, Result, Schema } from "effect"
import { BrowserHost } from "effect/ui/html"
import { EffuseWebuiApp } from "./App.ts"
import {
  EffuseWebuiPagePropsSchema,
  parsePathnameToView,
  WORKSPACE_MODELS,
  type EffuseWebuiPageProps
} from "./shared/schemas.ts"
import "./styles.css"

function readInitialProps(): EffuseWebuiPageProps {
  const envelopeOpt = readEmbeddedEffusePage(document)
  if (Option.isSome(envelopeOpt)) {
    const decoded = Schema.decodeUnknownResult(EffuseWebuiPagePropsSchema)(envelopeOpt.value.props)
    if (Result.isSuccess(decoded)) {
      return decoded.success
    }
  }
  const parsed = parsePathnameToView(window.location.pathname)
  return {
    view: parsed.view,
    activeChatId: parsed.chatId,
    chats: [],
    messages: [],
    knowledgeDocs: [],
    memories: [],
    artifacts: [],
    automations: [],
    session: {
      sessionId: null,
      authenticated: false,
      bound: false,
      deviceKeyFingerprint: null,
      rotationCount: 0,
      status: "unbound",
      lastRotatedAtIso: null,
      replayBlockedCount: 0,
      secureCookieActive: false
    },
    models: [...WORKSPACE_MODELS],
    defaultModelId: "local/workspace-sim",
    permissionMode: "allow-all",
    cloudConfigured: false,
    creditBalanceFormatted: "$10.00",
    wsPath: "/_effuse/ws"
  }
}

const rootEl = document.getElementById("app")
if (!rootEl) {
  throw new Error("Missing #app root element")
}

const initialProps = readInitialProps()
rootEl.replaceChildren()

Layer.launch(
  BrowserHost.mount(EffuseWebuiApp, initialProps, rootEl, { head: false })
).pipe(Effect.runFork)
