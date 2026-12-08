import { Html } from "effect/ui/html"
import type { UiSlot } from "@openagentsinc/ui"
import { Button, Dialog, Input } from "@openagentsinc/ui/primitives"
import type { AppEnvironmentsState } from "../environmentsState.ts"

export interface MobilePairingSheetHandlers<Msg> {
  readonly onClose: () => Msg
  readonly onChangeMode: (mode: "code" | "local") => Msg
  readonly onChangeCode: (value: string) => Msg
  readonly onSubmitCode: () => Msg
  readonly onChangeLocalOrigin: (value: string) => Msg
  readonly onChangeLocalToken: (value: string) => Msg
  readonly onSubmitLocalPair: () => Msg
  readonly onClearLocalPair: () => Msg
  readonly onScanQr?: (() => Msg) | undefined
}

/**
 * Dual-track machine pairing sheet (#14351):
 * - Code: approve a 6-digit Pro Fleet pairing code (`POST /api/desktop/pair/approve`).
 * - Direct: pair to a local LAN / Tailscale / `@coax/p2p` host (`setLocalPairedHost`).
 */
export const renderMobilePairingSheet = <Msg>(
  h: Html.H<Msg>,
  state: AppEnvironmentsState,
  handlers: MobilePairingSheetHandlers<Msg>
): UiSlot<Msg> => {
  const isLocal = state.pairMode === "local"
  return Dialog(h, {
    key: "app-env-pair-sheet",
    open: state.pairSheetOpen,
    onClose: handlers.onClose(),
    title: "Pair machine",
    description: isLocal ? "Direct LAN, Tailscale, or P2P host." : "Enter code from desktop.",
    size: "sm",
    testId: "app-env-pair-sheet",
    children: h.div.class("flex flex-col gap-3").children(
      h.div.class("flex items-center gap-2").children(
        Button(h, {
          size: "sm",
          variant: isLocal ? "ghost" : "outline",
          color: isLocal ? "secondary" : "primary",
          attrs: { "data-testid": "app-pair-mode-code" },
          onClick: handlers.onChangeMode("code"),
          children: "Code"
        }),
        Button(h, {
          size: "sm",
          variant: isLocal ? "outline" : "ghost",
          color: isLocal ? "primary" : "secondary",
          attrs: { "data-testid": "app-pair-mode-local" },
          onClick: handlers.onChangeMode("local"),
          children: "Direct"
        }),
        handlers.onScanQr
          ? Button(h, {
              size: "sm",
              variant: "outline",
              color: "secondary",
              disabled: state.busy,
              attrs: { "data-testid": "app-pair-scan-qr" },
              onClick: handlers.onScanQr(),
              children: "Scan QR"
            })
          : null
      ),
      isLocal
        ? h.div.class("flex flex-col gap-3").children(
            h.label.class("flex flex-col gap-1.5").children(
              h.span.class("text-xs text-secondary").children("Host"),
              Input(h, {
                value: state.pairLocalOriginInput,
                placeholder: "http://100.64.0.12:47110",
                size: "sm",
                ariaLabel: "Host",
                testId: "app-pair-local-origin",
                onInput: handlers.onChangeLocalOrigin
              })
            ),
            h.label.class("flex flex-col gap-1.5").children(
              h.span.class("text-xs text-secondary").children("Token"),
              Input(h, {
                value: state.pairLocalTokenInput,
                placeholder: "Optional",
                size: "sm",
                ariaLabel: "Token",
                testId: "app-pair-local-token",
                onInput: handlers.onChangeLocalToken
              })
            ),
            h.div.class("flex items-center justify-end gap-2").children(
              state.localPairedOrigin !== null
                ? Button(h, {
                    size: "sm",
                    variant: "ghost",
                    color: "danger",
                    disabled: state.busy,
                    loading: state.busy,
                    attrs: { "data-testid": "app-pair-local-clear" },
                    onClick: handlers.onClearLocalPair(),
                    children: "Unpair"
                  })
                : null,
              Button(h, {
                size: "sm",
                variant: "solid",
                color: "primary",
                disabled: state.busy,
                loading: state.busy,
                attrs: { "data-testid": "app-pair-local-submit" },
                onClick: handlers.onSubmitLocalPair(),
                children: "Pair"
              })
            )
          )
        : h.div.class("flex flex-col gap-3").children(
            h.label.class("flex flex-col gap-1.5").children(
              h.span.class("text-xs text-secondary").children("Code"),
              Input(h, {
                value: state.pairCodeInput,
                placeholder: "000-000",
                size: "sm",
                ariaLabel: "Code",
                testId: "app-pair-code-input",
                onInput: handlers.onChangeCode,
                onKeyDown: ({ key }) => (key === "Enter" ? handlers.onSubmitCode() : undefined)
              })
            ),
            h.div.class("flex items-center justify-end gap-2").children(
              Button(h, {
                size: "sm",
                variant: "solid",
                color: "primary",
                disabled: state.busy,
                loading: state.busy,
                attrs: { "data-testid": "app-pair-code-submit" },
                onClick: handlers.onSubmitCode(),
                children: "Approve"
              })
            )
          )
    )
  })
}
