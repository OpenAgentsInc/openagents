# NIP-POL — Policy

`draft` `optional` — v1, 2026-09-21 (confidential scavenging tier invariants, 4-principal RSI non-collusion & dead-end memory updated 2026-12-14). The [shared contracts](contracts.md)
are normative. This NIP makes host decisions inspectable across clients. It
does not turn a Nostr signature, a model judgment, or an agent-owner attestation
into an operating-system grant. [NIP-CAP](NIP-CAP.md) remains the binding and
enforcement contract.

All artifacts include `v`, `requires`, and optional inert `meta`. They travel
locally, in admitted CJ/RUN references, or in the private `3188` envelope.
No public grant catalog or universal executable policy language is defined.

Test-time capabilities: route receipts and `openagents.route-usage.v1` are the time-and-cost side of the [judgment budget](../../docs/essays/2026-09-29-test-time-capabilities.md#5-judgment-budget); [Optimization authority and adoption](#optimization-authority-and-adoption) keeps [capability adoption](../../docs/essays/2026-09-29-test-time-capabilities.md#9-capability-adoption) an operator decision with active runs keeping their lock; and a route's `purpose` says whether a run was an evaluation arena or operational use ([mapping](../../docs/essays/2026-09-29-test-time-capabilities.md#how-the-protocol-carries-test-time-capabilities)).

## Recipients and disclosure

A recipient artifact has `v: "openagents.recipient.v1"`, `host` (pubkey),
`service` (opaque configured ID), `location` (`local` or `remote`),
`principal` (exact remote worker pubkey or null for a non-Nostr service),
`origin` (exact normalized HTTPS origin, admitted WebSocket relay origin, or
null for local use), `account_scope` (opaque ID), `model` (ArtifactRef or null),
and `policy` (ArtifactRef). Host configuration supplies actual connection and
credential material and binds this identity to it. A display provider/model
name is insufficient. Redirects, fallback services, and reviewers are separately
admitted recipients. No credential or reusable cache token belongs in the artifact.

A disclosure policy artifact has `v: "openagents.disclosure-policy.v1"`,
`issuer` (pubkey), `revision`, `valid_until`, and `rules`. Each rule contains
`classification` (exact host classification ID), `recipients` (recipient
ArtifactRefs), `purposes` (distinct `decision`, `generation`, `review`,
`execution`, `indexing`, `evaluation`, or `publication`), and `allow` (boolean).
Unmatched or conflicting rules deny; a deny takes precedence. The host must
independently trust the issuer for that scope. These are upper bounds on
disclosure, not permission to read a source or spend money. Empty recipient
sets authorize no recipients. Derived evidence retains applicable restrictions
unless a separately authorized declassification operation records its evidence.

Hosts classify actual inputs before sending them and constrain what an executor
can read next. Predicted likelihood of touching sensitive files can inform a
route but cannot enforce it. If read/network confinement is unavailable, refuse
or choose an explicitly admitted trusted executor contract; do not claim
host-enforced isolation. Endpoint geography and organizational exclusions are
explicit operator policy inputs, never assumptions from provider nationality.

### Encryption-tier & confidential-inference egress enforcement (`RFC-001` / `RFC-002`)

In OpenAgents' active Coax/Effect architecture, disclosure policy enforcement
operates across two `#authority` fail-closed egress gates:

1. **Storage & Sync Tier Transition Gate (`RFC-001`, `runtime/convex-sync/sync-egress-gate.coax`):**
   - Strictly separates local/zero-knowledge post-quantum workspaces (`e2ee_pq`,
     `OA3E`) from server-processed Pro Cloud workspaces (`pro_cloud_cmek`,
     `oa_v2:` Cloud KMS / BYOK CMEK) and attested enclave compute (`pro_tee`).
   - Promoting an `e2ee_pq` thread or workspace to a cloud-processed tier
     requires explicit, recorded user consent (`cxs_admit_tier_transition`,
     `EncryptionTierConsentModal`); silent downgrade or plaintext fallback
     refuses fail-closed.
2. **4-Tier Confidential Inference Routing Gate (`RFC-002`, `runtime/agent/q_split_routing.coax`):**
   - Disclosure rules for remote inference specify a minimum verified
     [NIP-ATT](NIP-ATT.md) tier (`min_tier`: `open` < `hardened-os` <
     `measured-bare-metal` < `tee` < `tee-gpu` < `tee-cloud`), verified
     locally by the client (`@coax/att` or zero-`.wasm` `att-verifier.ts`)
     **before** sealing the prompt under `OA3E` (`OACI v1`).
   - Unverified, expired, forged, or lower-tier endpoints fail closed
     (`REFUSE_TIER_MISMATCH`); a disclosure policy requiring `measured-bare-metal`
     or `tee-gpu` MUST NEVER silently route to `open` or `hardened-os`.

## Instruction sets and scoped activation

An instruction set has `v: "openagents.instructions.v1"`, `task` (common ID),
`revision` (task-frame revision), `resolver` (DefinitionRef), `precedence` (ArtifactRef),
`snapshot` (ArtifactRef), and `entries`. Precedence is a pinned host-supported
policy artifact; unknown precedence semantics refuse.

Task and revision must match the enclosing task frame. This logical back-reference
avoids a circular content digest; the frame pins this exact instruction artifact.
Entries have:

| Field | Contract |
| --- | --- |
| `id`, `body` | Stable slug and exact content ArtifactRef. |
| `source` | Authenticated source ArtifactRef, including repository/source version where applicable. |
| `authority` | `host`, `user`, `scope`, `repository`, or `optional`; determined by the host's provenance rules. `scope` covers an independently trusted organization, project, account, or collection policy; `repository` is the coding-specific source. |
| `scope` | `{task, resources, operations}`: task ID or null and exact host resource/operation IDs. Empty resource/operation lists mean all within the parent grant, never wider. |
| `mandatory` | Boolean fixed by host resolution, not by relevance ranking. |
| `lifetime` | `operation`, `task`, or `session`. |
| `activation` | `{kind, evidence}`: `mechanical`, `explicit`, or `semantic`, with receipt/source ArtifactRefs. |
| `expires_at` | Unix seconds or null; task/session closure still expires its entries. |

Host, user, and admitted scope-policy resolution precedes optional relevance.
Repository ancestry is one scope mechanism; account, document-collection, and
organization membership use their own trusted adapters. Canonical resource
identity, configuration, membership, and source revisions are host facts.
The host establishes the policy issuer's authority over that scope independently;
neither document content nor an organization name establishes it. The protocol
does not standardize every repository's filename convention or organization hierarchy.
Semantic activation applies only to optional entries. Mandatory instructions
remain in the task frame across compaction, routing, restart, and delegation.
An unsatisfied mandatory instruction blocks the affected operation. Preserve
both conflicting instructions for explanation; resolve by the pinned precedence
policy or refuse. A retrieved manual cannot appoint itself higher authority.

Skills and hooks use EXT definitions and bounded lifetimes. Activation records
name exact releases and supported events. Deactivation, cancellation, closure,
or changed applicable scope removes future activation. A session hook cannot
persist into another session by copying a context summary. Conditional style
guidance does not silently become an execution permission.

## Learned preferences and governed activation

Explicit instructions, learned preferences, retrieved evidence, and client
presentation settings are different records. CAP `30181` ranks admissible
bindings; external AE stores mutable private memory. Neither supplies the
following learning, review, and activation lifecycle. KB supplies shareable
knowledge, not permission to mine private history or change a user's policy.

A preference candidate has `v: "openagents.preference-candidate.v1"`,
`requires: []`, optional inert `meta`, and these fields:

| Field | Contract |
| --- | --- |
| `preference` | Common ID for the proposed preference lineage. |
| `owner`, `proposer` | Pubkeys; the proposer must be attributable, but does not gain the owner's authority. |
| `scope` | One of `{kind: "explicit", tasks, resources, operations}` with explicit permitted IDs, or `{kind: "policy", policy}` with an ArtifactRef to an independently admitted, supported scope selector. Empty explicit lists select none. Policy mode has no explicit lists and cannot infer a wildcard from their absence. |
| `body` | ArtifactRef containing the proposed guidance. |
| `sources`, `counterevidence` | Lists of shared evidence descriptor ArtifactRefs. Private source scopes and retention restrictions carry into derivatives. |
| `derivation` | Exact producing DefinitionRef and execution receipt ArtifactRef, as `{operation, receipt}`. |
| `assessment` | ArtifactRef to an attributed confidence/quality assessment, or null. A score requires its meaning and method; it is not evidence of calibrated correctness. |
| `data_use` | ArtifactRef to the owner's independently admitted source, recipient, purpose, and retention authorization. |
| `previous` | Prior candidate ArtifactRef or null, with the same owner and preference lineage. A correction preserves the earlier record. |
| `valid_until` | Unix-second expiry; not a guarantee that the preference remains suitable until then. |

The candidate's authenticated signer is its proposer. Either scope variant
is intersected with the owner's independently admitted learning and current
application grants. Unsupported selector semantics refuse. A candidate's
empty explicit scope MUST NOT be translated into the instruction resolver's
empty-list convention, which means all resources or operations within its
parent grant. Emit no applicable instruction for an empty selection; for a
nonempty selection, retain the exact resolved intersection and its provenance.

The owner or its separately admitted policy controller exposes CAP operations
over CJ to propose a candidate, decide activation, inspect a generation, and
record application. Local use follows the same admission rules. Learning has
its own bounded job and recipient policy. Permission to read a conversation
for the current task does not authorize preference mining, training, public
KB publication, or sale of its traces. User correction and Git history are
possible evidence, not implicit opt-in or universal instructions.

An activation decision has `v: "openagents.preference-decision.v1"`, the
common fields, `request` (common ID), `candidate` (ArtifactRef), `controller`
(pubkey), `expected_generation` (integer), `action` (`activate`, `reject`,
`suspend`, `supersede`, or `withdraw`), `replaces` (active candidate ArtifactRef
or null), `policy` (ArtifactRef), `evidence` (ArtifactRefs), and `expires_at`.
The trusted controller validates the exact signed issuer, candidate owner,
source rights, current generation, scope, and policy. A proposer cannot
self-activate unless the owner has explicitly admitted a bounded automatic
activation policy for that exact scope. The decision signer must equal the
currently admitted controller; untrusted requests to that controller are
proposals, not activation decisions. Automatic activation cannot change the
policy that admitted it.

The controller atomically consumes `(owner, request)`, binding the whole input
digest, and advances its durable owner-scoped preference generation by one on
acceptance. Generations and predecessor results cannot cross owners.
An exact retry returns the retained original result; conflicting input refuses.
Racing decisions with the same expected generation do not both apply. An
accepted result has `v: "openagents.preference-result.v1"`, common fields,
`decision` (ArtifactRef), `generation`, `previous` (previous accepted result
ArtifactRef or null at generation one), `active` (ordered candidate
ArtifactRefs), and `record` (ArtifactRef to the retained RUN record). The
result signer is that owner's currently admitted controller. The RUN record
binds the decision and its admitted transition, not the future result artifact,
so the references are acyclic. Original signed provenance is retained. Refusals use the CJ
typed refusal contract and create no accepted generation.

`activate` adds an inactive candidate only if its lineage has no active
candidate. At most one candidate per owner/preference lineage is active.
`supersede` requires `replaces` to be currently active in that same lineage
and atomically replaces it with its successor. `suspend` and `withdraw` require
an active candidate and remove it; `reject` records a decision about an
inactive candidate. Other actions require `replaces: null`. Suspension
permits a later newly admitted activation; withdrawal requires a new candidate
before reuse. Expiry removes eligibility even if no new generation is yet
published. The host must recheck validity at application, not rely on a cached
head. Unsupported scope-policy semantics, unresolved sources, or conflicting
authority refuse activation.

An application record has `v: "openagents.preference-application.v1"`, common
fields, `task_frame`, `generation` (accepted result ArtifactRef), `candidate`,
`instruction_set`, `context` (ArtifactRefs), and `disposition` (`applied`,
`inapplicable`, `conflicting`, `expired`, or `unavailable`). Applicable guidance
enters the instruction resolver as optional, with authenticated provenance;
it cannot override current user corrections or mandatory instructions.
Record which source and generation influenced a choice so a client can explain
it. Later outcomes may support new candidates, not silently strengthen an old
candidate's authority or overwrite its evidence.

In governed RSI loops (`docs/rsi/MASTER_SPEC.md`), failed candidate trials also
produce structured **negative-evidence dead-end records** (`falsified_dead_ends`
and lease-fenced `lessons.md` entries keyed by `F1–F10` failure taxonomy and
`dead_signature`). Before admitting a new optimization claim, the host checks
retained dead-end signatures (`vendor/coax/coax/lib/nostr/pol/approve.coax`) and
refuses duplicate falsified hypotheses unless the underlying benchmark suite,
model family, or task frame revision changed.

Learning and preferences MUST NOT grant tools, widen resource or recipient
scope, spend funds, publish, change acceptance criteria, weaken enforcement,
or approve an action. A separately authorized owner may change policy through
its normal path; a high-confidence learned rule cannot do so. Instruction
activation, package installation, and preference activation remain distinct.
Revocation stops future application and invalidates affected pending contexts;
it does not erase already supplied context or remote copies. Deletion records
retention limits and surviving provenance rather than claiming global erasure.

Conformance includes forged owners, self-activation, private-history opt-in,
concurrent generation updates, lost acknowledgments, source withdrawal,
expired candidates, changed resources, user corrections overriding learned
guidance, and attempts to promote a preference into execution authority.
These artifacts are specifications; the existing mutable-memory and knowledge
implementations do not by themselves implement this lifecycle.

## Action review and approvals

An action artifact has `v: "openagents.action.v1"`, `task_frame`, `snapshot`,
`operation` (DefinitionRef), `binding` (ArtifactRef), `input`, `context`
(ArtifactRefs), `effects`, `bounds`, `recipient` (ArtifactRef or null),
`preconditions` (ArtifactRef), and `nonce` (random common ID). Its exact digest
is the approval subject. Script review binds interpreter, executable/script,
argument-file, working-directory, and relevant configuration identities in the
binding/preconditions. Mutable executable bytes invalidate prior review.
For non-code actions, bind the exact target account/resource, recipient,
typed payload, provider revision, and domain limits instead. Authorizing a
draft, analysis, or proposed mutation does not authorize sending or applying it.
One approval covers the named action only; threshold/multi-party approvals
need a separate supported policy and are not implied by a list of signatures.

[SOV's guardian policy](NIP-SOV.md#guardians-and-exact-action-approval) specifies
one optional policy for that purpose: exact members, a threshold, operation
scope, expiry, denials, and atomic action-level consumption. It is a Designed
profile requiring separate host support, not a default for POL approvals or
a threshold key-custody protocol.

An approval request has `v: "openagents.approval-request.v1"`, `request`,
`action` (ArtifactRef), `requester`, `approver` (pubkeys), `expires_at`, and
`reviews` (receipt ArtifactRefs). An approval decision has
`v: "openagents.approval-decision.v1"`, `request` (ArtifactRef), `action`
(the same ArtifactRef), `approver`, `decision` (`approve` or `deny`),
`expires_at`, and `reason` (bounded inert text).

Remote decisions require an exact signed private envelope authored by the
named approver. Local UI decisions require a durable host-authenticated record.
[NIP-CTRL](NIP-CTRL.md) pairing or task-control rights do not appoint an
approver; the host separately establishes authority for the exact POL action.
The host must already recognize that approver for this request and scope;
neither artifact can nominate an authoritative stranger. Decision expiry cannot
exceed request expiry. Bind requester, task revision, recipient, and all action
bytes. Approvals are single-use admissions consumed atomically by the host,
not transferable bearer grants. Exact replay may retrieve the same admission
receipt but MUST NOT dispatch again. Conflicting decisions deny pending use
until explicitly resolved; a later denial cancels still-unconsumed approval.

Approval does not bypass hard limits, source freshness, release revocation,
or actual binding enforcement. Recheck immediately before dispatch. A semantic
review can recommend an outcome under an operator's auto-approval policy;
its probability cannot itself authorize work. Changed conditions require a new
action and admission. Revoking consumed permission requests cancellation and
reconciliation; it does not prove an effect stopped.

Rust callers use `nostr::policy::{parse, validate, verify}` for closed actions,
effect and bound shapes, and exact artifact bytes. This checker accepts bodies
up to 1 MiB and at most 64 bounds. Approval requests and decisions use the same
pinned format as the custody profile. Hosts separately enforce current approver
authority, source freshness, single-use consumption, and actual dispatch.

## Routing and observed cost

A route receipt has `v: "openagents.route.v1"`, `task_frame`, `context_request`,
`policy` (ArtifactRefs), `purpose`, `candidates`, `selected`, and `decisions`.
Purpose is `decision`,
`generation`, `review`, `execution`, or `evaluation` (a route taken inside
an evaluation arena under an evaluation grant, never operational use).
Selected is a candidate slug or null
for abstention. Decisions are the exact semantic decision receipts, possibly
empty for deterministic or explicit selection.

Each candidate contains `id`, `recipient` (ArtifactRef), `admissible` (boolean),
`reason` (common refusal code or null), `context` (ArtifactRef or null),
`estimate`, and `cache` (plus optional `priority_class` in `route.v2`:
`P0_interactive`, `P1_foreground_agent`, `P2_async_workflow`, or
`P3_offline_eval_rsi`). A false admissible value requires a reason and cannot
be selected. Estimation occurs only after mechanical eligibility filtering;
do not disclose the task to an ineligible candidate to estimate its quality.
Background evaluation and RSI routes (`P3_offline_eval_rsi`) MAY scavenge idle
capacity across local enrolled hosts (`Plane 0`), confidential TEEs (`Plane 1`),
and cloud accelerators (`Plane 2`/`Plane 3`), but **MUST NEVER downgrade the
disclosure policy's required `min_tier` attestation**
(`vendor/coax/coax/lib/nostr/pol/approve.coax`): a workload requiring `tee-gpu`,
`tee-cloud`, or `local-only` refuses non-TEE `Plane 2` TPU or external `Plane 3`
candidates rather than spilling over under queue pressure.

Estimate is `{currency, price, cost_microunits, latency_ms, quality, basis}`.
Price and basis are ArtifactRefs to dated price/configuration and workload
evidence. Numeric estimates may be null; quality is a workload evaluation
ArtifactRef or null. Estimate complete remaining work, including context
rebuild, decision overhead, retries, and escalation; an unknown cost is not
zero. Operator preferences for speed, quality, or spend are pinned in policy,
not a universal protocol scoring formula. Estimates never reserve actual funds.

Cache is `{prefix, tokenizer, eligible, observation}`. Prefix is the exact
serialized prefix ArtifactRef or null; tokenizer is an ArtifactRef or null;
eligible is `yes`, `no`, or `unknown`; observation is a usage receipt ArtifactRef
or null. Matching context/prefix digests indicate compatible input only. Provider
account/model/configuration, cache lifetime, and actual hit accounting remain
provider-specific. Never publish cache credentials or count an estimated hit as
observed savings. Fresh mandatory constraints take precedence over preserving
a cached prefix.

A usage artifact has `v: "openagents.route-usage.v1"`, `route` (ArtifactRef),
`attempts` (execution/decision receipt ArtifactRefs), `input_tokens`,
`cached_input_tokens`, `output_tokens`, `latency_ms`, `cost_microunits`,
`currency`, and `basis` (`observed`, `estimated`, or `unknown`). Unknown numeric
values are null; units and provider definitions must be retained in referenced
receipts. Mixed estimates and observations require separate artifacts. Failed
routes and escalation attempts remain in totals. Accounting and trajectory receipts may supply observations through pinned
artifact schemas.
RUN links later usage artifacts back to the immutable route receipt; the route
does not contain a circular reference to its future actual usage. A route
with `purpose: decision` MUST produce its own usage artifact, linked from
the decision result's `receipt`, so a judgment's latency and cost have a
record beside the decision it made.

## Optimization authority and adoption

An [OPT](NIP-OPT.md) study declares which implementation choices can vary.
Host admission separately authorizes evaluation, reflection, prompt/example
optimization, weight training, data export, and deployment. One permission
does not imply another, even when no model weights change.

Semantic routing, relevance, and escalation recommendations can be optimized
within a fixed authority envelope. Mandatory instructions, credential scope,
recipient eligibility, exact approval consumption, protected verification,
and hard bounds MUST remain outside that search space. A candidate confidence
score cannot grant an effect or lower its own acceptance rule.

The host admits the student, proposer/reflector, and judge recipients
separately and accounts for their total work. In autonomous RSI loops
([NIP-SOV](NIP-SOV.md#governed-recursive-self-improvement-and-sovereign-weights)),
the host enforces four non-colluding principals (`explorer`, `proposer`, `judge`,
`refinery`): `explorer` and `proposer` carry explicit `forbid` rules (`403`) on
protected `Confirm`/`Vault` holdouts and `forbidden_path_globs` (scorers, split
manifests, `#authority` gates, and billing ceilings), while `refinery` enforces
Two-Hop Release Refinery separation (`reviewer != author`, cross-model-family
diff review, and zero repository push credentials on candidate worker VMs).
Changing a provider, model, adapter, or inference strategy requires identity
validation and evaluation for the intended scope. A signature match does not
establish calibration, privacy equivalence, or task quality.

EVAL admission can support an operator's adoption decision for an exact
implementation. The installed pin changes atomically under that policy;
active runs keep their original lock. Shadow traffic, canary execution, and
rollback are separately admitted actions with their own data scope and
budgets. Publication, a high score, or a background finding cannot activate
a candidate by itself.

## Conformance and boundaries

Fixtures must cover mandatory instruction retention, authority spoofing,
unknown precedence, source changes after approval, conflicting/replayed
approvals, atomic consumption, fallback disclosure, selector/reviewer leakage,
cache uncertainty, and total cost with failed escalation. Relays enforce private
envelopes; hosts enforce policy and effects. Advertise `nip-pol-v1` for the
configured validation/exchange or host role actually tested. This specification
does not deploy a policy engine, credential manager, sandbox, or calibrated
permission classifier.
