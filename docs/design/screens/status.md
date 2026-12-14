# Status

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Brand home | `landing-brand` | Returns to OpenAgents home (optional) | Public top navigation |
| Public top nav links | `landing-nav-*` | Navigates to Docs, Pricing, Download (optional) | Public top navigation |
| Log in | `landing-login` | Opens `/login` (optional) | Public top navigation |
| Visualization mode | `status-view-mode*` | Switches between 3D, Vector, and List views (optional) | Status header toolbar |
| Time window | `status-window*` | Switches telemetry window between Live, 15m, 1h, and 24h (optional) | Status header toolbar |
| Freeze / Resume | `status-freeze-toggle` | Freezes or resumes live SSE snapshot updates (optional) | Status header toolbar |
| Camera presets | `status-camera-*` | Moves 3D camera between Overview, Planes, Hotspots, and Flow bookmarks (optional) | Bottom bar of 3D stage |
| Vector topology node | `status-vector-node-*` | Selects a device unit in SVG DataflowGraph and opens Layer-1 inspector (optional) | Vector SVG stage |
| Vector surface node | `status-vector-surface-*` | Toggles surface conduit filter in SVG DataflowGraph (optional) | Vector SVG stage |
| Vector plane container | `status-vector-plane-*` | Selects primary device inside a compute plane container (optional) | Vector SVG stage |
| List stage device | `status-list-device-*` | Selects a device in List stage and opens Layer-1 inspector (optional) | List stage |
| Clear surface filter | `status-clear-surface-filter` | Clears active API/product conduit filter (optional) | Throughput section header |
| Surface throughput row | `status-surface-*` | Filters topology conduits by API or product surface (optional) | API and products list |
| Network usage chart metric | `usage-chart-metric-*` | Switches network usage chart between Tokens, Spend, and Requests (optional) | Network usage section |
| Network usage chart period | `usage-chart-period-*` | Switches network usage chart between 24h, 7d, 30d, and 90d (optional) | Network usage section |
| Network usage chart bar | `usage-chart-bar-*` | Focuses a single hour or day bucket in the network usage chart (optional) | Network usage section |
| Network usage timezone | `status-usage-tz-select` | Sets display and day-rollover timezone for network usage totals and charts (optional) | Network usage section |
| Pressure hotspot row | `status-hotspot-*` | Focuses an overwhelmed, under-provisioned, or degraded device (optional) | Pressure hotspots list |
| Device pressure filter | `status-device-filter*` | Filters device directory by All, Overwhelmed, Tight, Balanced, Standby, or Offline (optional) | Devices section header |
| Device directory row | `status-device-*` | Selects a device and opens Layer-1 inspector (optional) | Devices directory |
| Public footer links | `landing-footer-*` | Navigates to platform, docs, resources, or legal links (optional) | Public footer |

## Findings

- Added in `#14690`: Public `/status` Darklit v2 network observatory with `@openagentsinc/effect-3d` 3D grid, Darklit SVG topology fallback, accessible List view, live `tok/s` across API & products, and deterministic overwhelmed/under-provisioned diagnostics.
