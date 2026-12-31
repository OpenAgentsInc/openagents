/**
 * `@openagentsinc/coalesce/testing` — Layer-2 Deterministic Test Harness Atop `@openagentsinc/server-core/testing`.
 *
 * Re-exports all `*TestLayer` fakes (`DbTestLayer`, `QueueTestLayer`, `WorkflowTestLayer`,
 * `MailTestLayer`, `NotificationTestLayer`, `StorageTestLayer`, `CacheTestLayer`, `EventTestLayer`,
 * `BroadcastTestLayer`, `HttpClientTestLayer`, `AiTestLayer`, `VirtualClock`, `VirtualClockLayer`)
 * plus Coalesce's `CoalesceTearTestLayer` and Coax-synchronized `SimClock` (`makeSimClock`, `SimClockLayer`).
 */
export * from "@openagentsinc/server-core/testing"
export * from "./CoalesceTearTestLayer.js"
export * from "./simClock.js"
export {
  createPsionicAiFake,
  type PsionicAiFake,
  type PsionicAiFakeOptions
} from "../ai/index.js"
