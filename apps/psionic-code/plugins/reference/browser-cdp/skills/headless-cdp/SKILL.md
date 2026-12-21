---
name: headless-cdp
description: Inspect, navigate, snapshot ARIA accessibility trees, and drive headless Chrome DevTools Protocol sessions on demand with zero Turn-0 token overhead.
---

# On-Demand Headless Browser CDP

Use `openagents/browser-cdp` when inspecting live rendered web UIs via Chrome DevTools Protocol without loading Playwright or Puppeteer into core:

1. **Zero Turn-0 Overhead**: Tools remain deferred until shortlisted by `Jev` / `select_tools`.
2. **SSRF & Scheme Confinement**: `cdp_navigate` and `cdp_ax_snapshot` block `file://`, `chrome://`, credentialed URLs, and cloud metadata IPs (`169.254.169.254`).
3. **Hard Anti-Bot Gate**: `cdp_act` refuses CAPTCHA / Turnstile / human-verification challenges (`captcha_gate_blocked`).
