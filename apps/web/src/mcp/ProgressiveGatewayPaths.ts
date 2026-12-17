/**
 * Canonical Executor-style dotted path mapping and namespaces for built-in OpenAgents MCP tools.
 */
export const OPENAGENTS_TOOL_PATHS: Readonly<Record<string, string>> = {
  // Conversations
  list_conversations: "openagents.conversations.list",
  create_conversation: "openagents.conversations.create",
  send_message: "openagents.conversations.send_message",
  get_conversation: "openagents.conversations.get",
  steer_or_stop: "openagents.conversations.steer_or_stop",
  // Desktop Hosts
  list_desktop_hosts: "openagents.desktop.list_hosts",
  desktop_exec: "openagents.desktop.exec",
  revoke_desktop_host: "openagents.desktop.revoke_host",
  // Teams & Traces
  list_teams: "openagents.traces.list_teams",
  list_traces: "openagents.traces.list",
  search_traces: "openagents.traces.search",
  get_trace: "openagents.traces.get",
  get_trace_steps: "openagents.traces.get_steps",
  trace_stats: "openagents.traces.stats",
  delete_trace: "openagents.traces.delete",
  import_trace_conversation: "openagents.traces.import_conversation",
  import_conversations_batch: "openagents.traces.import_batch",
  ingest_trace: "openagents.traces.ingest",
  // Live App Previews & Inline Visual Replies (#35)
  preview_discover_servers: "openagents.preview.discover_servers",
  preview_navigate: "openagents.preview.navigate",
  preview_screenshot: "openagents.preview.screenshot",
  preview_click: "openagents.preview.click",
  preview_type: "openagents.preview.type",
  preview_console: "openagents.preview.console",
  preview_pick: "openagents.preview.pick",
  preview_control: "openagents.preview.control",
  html_render: "openagents.preview.html_render",
  // Conversational Agent Runtimes & Official ACP Registry (#45 / ACP-4)
  runtimes_search_registry: "openagents.runtimes.search_registry",
  runtimes_list: "openagents.runtimes.list",
  runtimes_probe_host: "openagents.runtimes.probe_host",
  runtimes_register: "openagents.runtimes.register",
  runtimes_install: "openagents.runtimes.install",
  runtimes_authenticate: "openagents.runtimes.authenticate",
  runtimes_health_check: "openagents.runtimes.health_check",
  runtimes_disconnect: "openagents.runtimes.disconnect",
  runtimes_import_sessions: "openagents.runtimes.import_sessions",
  runtimes_configure_offload: "openagents.runtimes.configure_offload",
  runtimes_attach_model_endpoint: "openagents.runtimes.attach_model_endpoint",
  runtimes_registry_whats_new: "openagents.runtimes.registry_whats_new",
  // Authenticated Browser Session Vault (#50 / ADE-2)
  browser_open_signin: "openagents.browser.open_signin",
  browser_sessions_list: "openagents.browser.sessions_list",
  browser_revoke_session: "openagents.browser.revoke_session",
  browser_navigate: "openagents.browser.navigate",
  browser_act: "openagents.browser.act",
  // Metered Web Search & URL/PDF Reader (#49 / ADE-1)
  web_search: "openagents.web.search",
  web_fetch: "openagents.web.fetch",
  reader_ingest_url: "openagents.reader.ingest_url"
}

export const OPENAGENTS_NAMESPACES = [
  "openagents.conversations",
  "openagents.desktop",
  "openagents.traces",
  "openagents.preview",
  "openagents.runtimes",
  "openagents.browser",
  "openagents.web",
  "openagents.reader"
] as const
