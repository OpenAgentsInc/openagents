# Explorer

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Brand home | `site-brand-home` | Returns to OpenAgents home (optional) | Public top navigation |
| Public nav & footer links | `site-link-*` | Navigates to Docs, Models, Status, API, Quickstart, Confidential cloud, AGENTS.md, skill.md, GitHub, Terms, or Privacy (optional) | Public top navigation and footer |
| Explorer view mode | `explorer-overview-mode*` | Switches `/explorer` stage between Dataflow, Topology, and List (optional) | Explorer header toolbar |
| Search transactions | `explorer-overview-search` | Filters transactions by `npub`, `txId`, anchor, or module slug (optional) | Explorer filter bar |
| Transaction family tab | `tab-*` | Filters transactions across All, Peers, Agents, Earn, Royalties, and Cloud (optional) | Explorer filter bar |
| Unit DataflowGraph stage | `explorer-overview-dataflow*` | Selects a Unit MIMO node, toggles Graph/List, opens actor link, or expands Advanced receipt metadata (optional) | Explorer Dataflow stage |
| Peer SplineGraph stage | `explorer-overview-topology*` | Selects a peer node in radial topology or expands Advanced node metadata (optional) | Explorer Topology stage |
| Transaction feed link | `explorer-overview-tx-link-*` | Opens multi-leg conservation detail page `/explorer/tx/:txId` (optional) | Transactions feed |
| Transaction feed row | `explorer-overview-tx-*` | Focuses a settled or unconfirmed transaction row (optional) | Transactions feed |
| Redacted party mask | `explorer-overview-redacted-*` | Masks `L2_public_redacted` counterparty identity in Darklit tokens (optional) | Transactions feed |
| Load more transactions | `explorer-overview-load-more` | Loads next cursor page of itemized transactions (optional) | Explorer feed footer |
| Overview Markdown mirror | `explorer-overview-markdown-link` | Opens agent-readable `/explorer.md` ledger mirror (optional) | Explorer feed footer |
| Explorer back breadcrumb | `explorer-back-link` | Navigates from detail page back to `/explorer` (optional) | Detail page breadcrumb |
| Detail Markdown mirror | `explorer-markdown-link` | Opens `.md` mirror for transaction, actor, or artifact (optional) | Detail page breadcrumb |
| Transaction detail controls | `explorer-tx-detail*` | Copies tx/proof IDs, switches Dataflow/List, inspects Unit nodes, navigates to actor/artifact, or toggles Advanced JSON (optional) | `/explorer/tx/:txId` detail surface |
| Actor detail controls | `explorer-actor*` | Copies actor `npub`/ID, inspects Unit ego-pipeline, navigates to counterparties/artifacts, or toggles Advanced metadata (optional) | `/explorer/actor/:actorId` detail surface |
| Artifact detail controls | `explorer-artifact*` | Copies artifact ID, inspects LOCO attribution Unit graph, navigates to contributors, or toggles Advanced JSON (optional) | `/explorer/artifact/:artifactKey` detail surface |

## Findings

- Added in `#15024` (`EX-07`): Public `/explorer*` Transaction Explorer combining Darklit v2 (`#000000` void, `Psionic Sans` `tabular-nums`, `Psionic Mono` copyable IDs, `RingGlyph`, `BentoGrid`, `RowList`, `RedactedText`) with Unit-ported 2D MIMO `DataflowGraph` (`"no receipt, no light"`), radial `SplineGraph`, and `L0`–`L3` graduated privacy/rollup disclosure.
