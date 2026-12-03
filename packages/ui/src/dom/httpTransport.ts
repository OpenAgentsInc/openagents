/**
 * Injectable HTTP transport port for `@openagentsinc/ui`.
 *
 * Keeps network access isolated to a single pluggable seam so hosts and tests
 * can inject custom Effect/IPC/mock fetch implementations without hardcoding
 * `fetch()` inside UI components.
 */

export type UiFetchFn = typeof fetch

let customTransport: UiFetchFn | null = null

export function setUiHttpTransport(fn: UiFetchFn | null): void {
  customTransport = fn
}

export function resetUiHttpTransportForTests(): void {
  customTransport = null
}

export function uiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const impl = customTransport ?? globalThis.fetch
  return impl(input, init)
}
