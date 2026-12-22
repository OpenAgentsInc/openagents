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
