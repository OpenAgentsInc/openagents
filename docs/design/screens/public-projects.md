# Public Projects

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Brand home | `site-brand-home` | Returns to OpenAgents home (optional) | Public top navigation |
| Public nav & footer links | `site-link-*` | Navigates to Docs, Models, Status, API, Quickstart, Confidential cloud, AGENTS.md, skill.md, GitHub, Terms, or Privacy (optional) | Public top navigation and footer |
| Team breadcrumb | `public-team-back-link` | Navigates back to `/p` directory (optional) | Team page header |
| Project team breadcrumb | `public-project-team-link` | Navigates back to owning public team page (optional) | Project page header |
| Radial graph node | `public-projects-map*` | Selects a public project node in radial SplineGraph (optional) | Directory and team graph |
| Graph inspector link | `public-projects-open-*` | Opens selected public project detail page (optional) | Graph Layer-1 inspector |
| Directory project row | `public-project-link-*` | Opens a public follow-along project page (optional) | Directory and team project list |
| GitHub repo link | `public-project-github-link` | Opens linked GitHub repository (optional) | Project links bar |
| Companion repo link | `public-project-companion-*` | Opens companion GitHub repository such as `psionic` (optional) | Project links bar |
| Agent Markdown mirror | `public-project-index-md` | Opens agent-readable `index.md` progress mirror (optional) | Project links bar |
| Blueprint spec link | `public-project-blueprint-link` | Opens engineering blueprint Markdown on GitHub (optional) | Project links bar |
| Handbook link | `public-project-handbook-link` | Opens Psionic ML From Scratch GitBook (optional) | Project links bar |
| Uncensored book link | `public-project-uncensored-link` | Opens Pretraining Uncensored book on GitHub (optional) | Project links bar |
| Mid-training explorer switcher | `zealot-train-view*` | Switches `ZealotTrainingExplorer` between Dataflow, Curves, and Receipts (optional) | Mid-training explorer header |
| Mid-training dataflow unit | `zealot-train-df*` | Selects a unit, toggles Graph/List, or opens inspector link in Unit DataflowGraph (optional) | Mid-training dataflow stage |
| Dataflow inspector link | `zealot-df-link-*` | Opens linked GitHub issue or plan from DataflowGraph inspector (optional) | Mid-training dataflow inspector |
| Dataflow inspector details | `zealot-df-inspector-details*` | Toggles SHA-256 and geometry details fold in DataflowGraph inspector (optional) | Mid-training dataflow inspector |
| Curve stage switcher | `zealot-curve-scope*` | Switches loss curve between Mid-train 4K, Stage-1 1K, and Full 115B (optional) | Mid-training curves toolbar |
| Curve step preset | `zealot-step-preset-*` | Jumps loss cursor to key training step milestones (optional) | Mid-training curves toolbar |
| Curve step slider | `zealot-train-step-slider` | Scrubs logged training step across loss and LR curve (optional) | Mid-training curves panel |
| Checkpoint receipt row | `zealot-ckpt-*` | Selects a checkpoint receipt, toggles SHA-256 details, or opens linked issue (optional) | Mid-training receipts panel |
| Uncensored reference link | `zealot-uncensored-link-*` | Opens Episode 311 open-science or Tassadar reference (optional) | Mid-training receipts panel |
| Milestone issue link | `public-milestone-link-*` | Opens linked GitHub milestone tracking issue (optional) | Milestones list |
| Zealot view switcher | `zealot-wb-view*` | Switches `ZealotEvalWorkbench` between Trajectory, Thresholds, and Funnel (optional) | Zealot evaluation header |
| Zealot task selector | `zealot-task-*` | Selects an inspectable `tb41_dev` task trajectory (optional) | Trajectory toolbar |
| Zealot baseline arm | `zealot-arm*` | Switches baseline arm between `Alone` and `Nemotron` (optional) | Trajectory toolbar |
| Zealot round checkpoint | `zealot-round-*` | Selects a decision checkpoint to inspect in Layer-1 `InspectorCard` (optional) | Trajectory checkpoints list |
| Zealot cartridge attribution | `zealot-cartridge-*` | Selects a mounted cartridge attribution row in Darklit v2 `RowList` (optional) | Trajectory and thresholds cartridge list |
| Zealot threshold slider | `zealot-slider-*` | Adjusts Rung-0 counterfactual thresholds and temperature `T_cal` (optional) | Thresholds panel |
| Zealot probe preset | `zealot-preset-*` | Loads a sample shell command, secret URL, or narration stall into live probe (optional) | Thresholds probe panel |
| Zealot probe input | `zealot-probe-input` | Edits live shell command or `/earn` snippet for BIO span preview (optional) | Thresholds probe panel |
| Zealot save fixture | `zealot-save-fixture` | Appends probe digest to hard-negative evaluation fixture set (optional) | Thresholds probe panel |
| Zealot split firewall row | `zealot-split-*` | Inspects `tb41_dev` or sealed Ch 247 `tb41_confirm` / `tb41_vault` split (optional) | Funnel panel |
| Tracked issue link | `public-issue-link-*` | Opens synced GitHub issue in `openagents` or `psionic` (optional) | Issues list |
| Recent commit link | `public-commit-link-*` | Opens synced GitHub commit (optional) | Commits list |

## Findings

- Restored in `#15001`: Slim Darklit v2 public follow-along project progress surface (`/openagents`, `/openagents/:projectSlug`, `/p`, `/p/:teamSlug/:projectSlug`, `/p/zealots`) with multi-repo GitHub sync (`OpenAgentsInc/openagents` + `OpenAgentsInc/psionic`), `index.md` agent mirrors, and interactive `ZealotEvalWorkbench`.
