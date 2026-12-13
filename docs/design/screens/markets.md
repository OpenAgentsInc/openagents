# Markets

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Brand home | `landing-brand` | Returns to OpenAgents home (optional) | Public top navigation |
| Public top nav links | `landing-nav-*` | Navigates to Docs, Pricing, Download (optional) | Public top navigation |
| Log in | `landing-login` | Opens `/login` (optional) | Public top navigation |
| Markets meta links | `markets-link-*` | Opens live Catalog JSON, OpenAPI 3.1, Claude Code guide, or llms-full.txt (optional) | Markets hero row |
| Model filter | `markets-filter*` | Filters live catalog by All, Confidential, or Reasoning (optional) | Markets filter toolbar |
| Model pricing row | `markets-row-*` | Selects a model to open the Layer-1 pricing and attestation inspector (optional) | Markets pricing list |
| Public footer links | `landing-footer-*` | Navigates to platform, docs, resources, or legal links (optional) | Public footer |

## Findings

- Added in `#14709` (GW-05): Darklit v2 `/markets` live pricing comparison page displaying live USD per 1M token rates, reference list rates, savings %, Confidential ZDR attestation, and Layer-1 `Advanced` Merkle root + pricing version inspector.
