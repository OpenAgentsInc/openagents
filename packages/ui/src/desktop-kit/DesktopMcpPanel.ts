import type { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import { DesktopButton, DesktopSwitch } from "./DesktopPrimitives.ts"
import { primitiveInput, primitiveSelect } from "../primitives/ControlPrimitives.ts"

export type DesktopMcpTransport = "stdio" | "sse"

export interface DesktopMcpServerItem {
  readonly id: string
  readonly name: string
  readonly transport: DesktopMcpTransport
  readonly target: string
  readonly enabled: boolean
  readonly status: "connected" | "disabled" | "error"
  readonly tools: ReadonlyArray<string>
}

export interface DesktopMcpDraft {
  readonly name: string
  readonly transport: DesktopMcpTransport
  readonly target: string
}

export interface DesktopMcpPanelOptions<Msg> {
  readonly servers: ReadonlyArray<DesktopMcpServerItem>
  readonly showAddForm: boolean
  readonly draft: DesktopMcpDraft
  readonly onToggleServer: (id: string) => Msg
  readonly onRemoveServer: (id: string) => Msg
  readonly onToggleAddForm: () => Msg
  readonly onChangeDraftName: (name: string) => Msg
  readonly onChangeDraftTransport: (transport: DesktopMcpTransport) => Msg
  readonly onChangeDraftTarget: (target: string) => Msg
  readonly onSubmitDraft: () => Msg
}

export const DesktopMcpPanel = <Msg>(
  h: Html.H<Msg>,
  options: DesktopMcpPanelOptions<Msg>
) => {
  const connectedCount = options.servers.filter((s) => s.enabled && s.status === "connected").length

  return h.section.class("flex flex-col gap-3").attrs({ "data-testid": "dk-mcp-panel" }).children(
    h.div.class("flex flex-wrap items-center justify-between gap-2").children(
      h.div.class("flex items-center gap-2").children(
        h.span.class("text-sm font-semibold").children("Local & Remote MCP Servers"),
        h.span.class("dk-badge dk-badge--success").attrs({ "data-testid": "dk-mcp-count" }).children(
          `${connectedCount} / ${options.servers.length} active`
        )
      ),
      DesktopButton(h, {
        variant: "primary",
        size: "sm",
        testId: "dk-mcp-add-toggle",
        onClick: options.onToggleAddForm,
        children: [
          Icon(h, { name: options.showAddForm ? "x" : "plus", size: 13 }),
          h.span(options.showAddForm ? "Cancel" : "Add Server")
        ]
      })
    ),

    options.showAddForm
      ? h.div
          .key("mcp-add-form")
          .class("dk-surface-card flex flex-col gap-3")
          .attrs({ "data-testid": "dk-mcp-add-form" })
          .children(
            h.div.class("grid gap-2.5 sm:grid-cols-3").children(
              h.div.class("flex flex-col gap-1").children(
                h.label.class("text-[11px] font-medium opacity-75").children("Server Name"),
                primitiveInput(h)
                  .class("dk-input-field dk-focus-ring")
                  .attrs({
                    type: "text",
                    placeholder: "e.g. linear-workspace",
                    "data-testid": "dk-mcp-draft-name"
                  })
                  .value(options.draft.name)
                  .on("input", ({ value }) => options.onChangeDraftName(value))
              ),
              h.div.class("flex flex-col gap-1").children(
                h.label.class("text-[11px] font-medium opacity-75").children("Transport"),
                primitiveSelect(h)
                  .class("dk-input-field dk-focus-ring")
                  .attrs({ "data-testid": "dk-mcp-draft-transport" })
                  .value(options.draft.transport)
                  .on("change", ({ value }) =>
                    value === "sse" || value === "stdio"
                      ? options.onChangeDraftTransport(value)
                      : undefined
                  )
                  .children(
                    h.option.attrs({ value: "stdio" }).children("stdio"),
                    h.option.attrs({ value: "sse" }).children("sse")
                  )
              ),
              h.div.class("flex flex-col gap-1").children(
                h.label.class("text-[11px] font-medium opacity-75").children(
                  options.draft.transport === "stdio" ? "Command" : "Endpoint URL"
                ),
                primitiveInput(h)
                  .class("dk-input-field dk-focus-ring")
                  .attrs({
                    type: "text",
                    placeholder:
                      options.draft.transport === "stdio"
                        ? "npx -y @modelcontextprotocol/server-filesystem"
                        : "https://mcp.internal.dev/sse",
                    "data-testid": "dk-mcp-draft-target"
                  })
                  .value(options.draft.target)
                  .on("input", ({ value }) => options.onChangeDraftTarget(value))
              )
            ),
            h.div.class("flex justify-end").children(
              DesktopButton(h, {
                variant: "primary",
                size: "sm",
                disabled:
                  options.draft.name.trim().length === 0 || options.draft.target.trim().length === 0,
                testId: "dk-mcp-draft-submit",
                onClick: options.onSubmitDraft,
                children: [Icon(h, { name: "plus", size: 12 }), h.span("Connect Server")]
              })
            )
          )
      : null,

    h.div.key("mcp-grid").class("grid gap-3 md:grid-cols-2").children(
      options.servers.map((server) =>
        h.article
          .key(`mcp-${server.id}`)
          .class("dk-surface-card flex flex-col gap-2.5")
          .attrs({ "data-testid": `dk-mcp-card-${server.id}` })
          .children(
            h.div.class("flex items-center justify-between gap-2").children(
              h.div.class("flex items-center gap-2 min-w-0").children(
                h.span.class(
                  server.enabled && server.status === "connected"
                    ? "dk-status-dot dk-status-dot--ok"
                    : server.status === "error"
                      ? "dk-status-dot dk-status-dot--err"
                      : "dk-status-dot dk-status-dot--off"
                ),
                h.span.class("text-xs font-semibold truncate").children(server.name),
                h.span.class("dk-badge").children(server.transport)
              ),
              h.div.class("flex items-center gap-2 shrink-0").children(
                DesktopSwitch(h, {
                  checked: server.enabled,
                  testId: `dk-mcp-toggle-${server.id}`,
                  onToggle: () => options.onToggleServer(server.id)
                }),
                DesktopButton(h, {
                  variant: "ghost",
                  size: "sm",
                  iconOnly: true,
                  ariaLabel: `Remove ${server.name}`,
                  testId: `dk-mcp-remove-${server.id}`,
                  onClick: () => options.onRemoveServer(server.id),
                  children: Icon(h, { name: "trash", size: 12 })
                })
              )
            ),
            h.div.class("text-[11px] font-mono opacity-70 truncate").children(server.target),
            h.div.class("flex flex-wrap gap-1.5").children(
              server.tools.map((tool) =>
                h.span.key(`tool-${server.id}-${tool}`).class("dk-mcp-tool-chip").children(tool)
              )
            )
          )
      )
    )
  )
}
