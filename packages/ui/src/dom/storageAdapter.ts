/**
 * Injectable key-value storage port for `@openagentsinc/ui` (`Theme`, `ModelPicker`).
 *
 * Avoids direct `localStorage` singleton coupling inside components so SSR,
 * sandboxed iframes, and tests can provide isolated storage adapters.
 */

export interface UiStoragePort {
  readonly getItem: (key: string) => string | null
  readonly setItem: (key: string, value: string) => void
  readonly removeItem?: ((key: string) => void) | undefined
}

let customStorage: UiStoragePort | null = null

export function setUiStoragePort(port: UiStoragePort | null): void {
  customStorage = port
}

export function resetUiStoragePortForTests(): void {
  customStorage = null
}

export function getUiStorage(): UiStoragePort | null {
  if (customStorage !== null) return customStorage
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage
    }
  } catch {
    // sandboxed or unavailable storage
  }
  return null
}
