/**
 * Thin compatibility re-export of `cloud-sync-client.ts` (`#15136`, `EC-M3b`).
 *
 * Contains zero `convex/*` or `@confect/*` imports so unowned smoke tests and callers
 * importing `src/sandbox/convex-client.ts` continue compiling cleanly until `EC-M5`.
 */
export * from "./cloud-sync-client.ts"
