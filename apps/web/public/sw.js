// Lightweight cache-first Service Worker for immutable hashed `/assets/*` bundles
// on HTTPS origins (enabling < 100ms warm Electron & browser launches with background updates).
const ASSET_CACHE = "oa-static-assets-v1"

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("oa-static-assets-") && k !== ASSET_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener("fetch", (event) => {
  const req = event.request
  if (req.method !== "GET") return
  let url
  try {
    url = new URL(req.url)
  } catch {
    return
  }
  if (url.origin !== self.location.origin) return
  // Cache-first only for content-hashed static bundles & fonts
  const isHashedAsset =
    url.pathname.startsWith("/assets/") &&
    /\.[a-zA-Z0-9_-]{8,}\.(js|css|woff2?|svg|png|wasm)$/.test(url.pathname)
  if (!isHashedAsset) return

  event.respondWith(
    caches.open(ASSET_CACHE).then((cache) =>
      cache.match(req).then((cached) => {
        if (cached) return cached
        return fetch(req).then((res) => {
          if (res && res.ok && res.type === "basic") {
            cache.put(req, res.clone())
          }
          return res
        })
      })
    )
  )
})
