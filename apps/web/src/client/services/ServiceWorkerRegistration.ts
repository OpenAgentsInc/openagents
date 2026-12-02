/**
 * Registers the static-asset Service Worker on HTTPS origins so warm Electron
 * live-web launches and browser visits serve hashed JS/CSS/font bundles locally.
 * Intentionally skips `openagents://` offline fallback and `localhost` dev servers.
 */
export function registerStaticAssetServiceWorker(): void {
  if (typeof window === "undefined" || typeof navigator === "undefined") return
  if (!("serviceWorker" in navigator)) return
  if (window.location.protocol !== "https:") return
  if (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") return

  window.addEventListener(
    "load",
    () => {
      void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
        // ignore registration failures in restricted WebViews
      })
    },
    { once: true }
  )
}
