/**
 * React-free `@openagentsinc/server-core` Darklit v2 SSR view for `GET /declaude`.
 *
 * Strictly obeys `docs/design/DESIGN-BIBLE.md`:
 *   - `#000000` void ground, 1px hairlines, zero drop shadows, zero gradients, zero boxes inside boxes.
 *   - `Psionic Sans` (`PsionicSans-Variable.woff2`) for all UI chrome, headings, labels, and tables.
 *   - `Psionic Mono` (`PsionicMono-Variable.woff2`) strictly for copyable commands and code blocks.
 *   - Zero ALL-CAPS chrome headers/badges; `RingGlyph` for status; `"Log in"` (never `"Sign in"`);
 *     USD credits only (`$0 / $20 / $100 / $200`, `$5` Starter Credits).
 */
import type { Html } from "effect/ui/html"
import { EffusePage } from "@openagentsinc/server-core/server"
import { InlinePair, RingGlyph, type RingGlyphOptions } from "@openagentsinc/ui"
import {
  DECLAUDE_DOSSIER_URL,
  DECLAUDE_MASTER_PLAN_URL,
  DeclaudePagePropsSchema,
  type DeclaudePageProps,
  type DeclaudePhaseStatus
} from "./declaudeContent.ts"

const phaseRing = (status: DeclaudePhaseStatus): RingGlyphOptions =>
  status === "available"
    ? { state: "semantic", tone: "ok", size: 10, decorative: true }
    : { state: "semantic", tone: "info", size: 10, decorative: true }

const renderHeader = <Msg>(h: Html.H<Msg>, authenticated: boolean) =>
  h.header.class("dc-header").children(
    h.div.class("dc-header-inner").children(
      h.div.class("dc-brand-group").children(
        h.a.class("dc-brand").attrs({ href: "/" }).children(
          h.span.class("dc-mark").attrs({ "aria-hidden": "true" }).children(
            h.span.class("dc-mark-ring"),
            h.span.class("dc-mark-stem")
          ),
          h.span("OpenAgents"),
          h.span.class("dc-muted").children("Declaude")
        ),
        h.nav.class("dc-nav").attrs({ "aria-label": "Primary links" }).children(
          h.a.class("dc-nav-link").attrs({ href: "/docs" }).children("Docs"),
          h.a.class("dc-nav-link").attrs({ href: "/models/zealot" }).children("Zealot"),
          h.a.class("dc-nav-link").attrs({ href: "/declaude.md" }).children("Markdown")
        )
      ),
      h.div.class("dc-header-actions").children(
        authenticated
          ? h.a.class("dc-btn-ghost").attrs({ href: "/chat" }).children("Open workspace")
          : h.a
              .class("dc-btn-ghost")
              .attrs({ href: "/login?next=%2Fdeclaude", "data-testid": "declaude-header-login" })
              .children("Log in")
      )
    )
  )

const renderHero = <Msg>(h: Html.H<Msg>, props: DeclaudePageProps) =>
  h.section.class("dc-hero").attrs({ "data-testid": "declaude-hero" }).children(
    h.div.class("dc-hero-lead").children(
      h.div.class("dc-status-line").children(
        RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
        InlinePair(h, { primary: "DC-1 Available Now", muted: "DC-2..DC-4 Rolling Out" })
      ),
      h.h1.class("dc-display").children("Declaude in 60 seconds"),
      h.p.class("dc-subtitle").children(
        "Drop-in open-source replacements for the Anthropic stack — zero OAuth cutoffs, zero mid-stream research blocks, zero per-seat tax."
      )
    ),
    h.div.class("dc-cta-row").children(
      h.div.class("dc-cmd-bar").attrs({ "data-testid": "declaude-hero-command" }).children(
        h.code.class("dc-code-inline").children(props.heroCommand),
        h.button
          .class("dc-btn-primary")
          .attrs({
            type: "button",
            "data-copy-text": props.heroCommand,
            "data-testid": "declaude-copy-hero-cmd"
          })
          .children("Copy")
      ),
      h.div.class("dc-secondary-links").children(
        h.a
          .class("dc-btn-ghost")
          .attrs({
            href: "/login?next=%2Fdeclaude",
            "data-testid": "declaude-starter-login"
          })
          .children("Log in · $5 Starter"),
        h.a
          .class("dc-link-underline")
          .attrs({
            href: DECLAUDE_DOSSIER_URL,
            target: "_blank",
            rel: "noopener noreferrer"
          })
          .children("Read dossier")
      )
    )
  )

const renderEvidence = <Msg>(h: Html.H<Msg>, props: DeclaudePageProps) =>
  h.section.class("dc-section").attrs({ "data-testid": "declaude-evidence" }).children(
    h.div.class("dc-section-head").children(
      h.h2.class("dc-title").children("Why businesses Declaude"),
      h.span.class("dc-muted").children("Verified primary records")
    ),
    h.div.class("dc-evidence-grid").children(
      ...props.evidenceCards.map((card) =>
        h.article
          .key(card.id)
          .class("dc-evidence-card")
          .attrs({ "data-testid": `declaude-card-${card.id}` })
          .children(
            h.div.class("dc-evidence-top").children(
              h.span.class("dc-metric dc-num").children(card.metric),
              h.span.class("dc-micro dc-muted").children(card.sourceLabel)
            ),
            h.h3.class("dc-heading").children(card.title),
            h.p.class("dc-body").children(card.detail)
          )
      )
    )
  )

const renderMatrix = <Msg>(h: Html.H<Msg>, props: DeclaudePageProps) =>
  h.section.class("dc-section").attrs({ "data-testid": "declaude-matrix" }).children(
    h.div.class("dc-section-head").children(
      h.h2.class("dc-title").children("7-layer drop-in matrix"),
      h.span.class("dc-muted").children("One-way exit ramp off Anthropic")
    ),
    h.div.class("dc-table-wrap").children(
      h.table.class("dc-table").children(
        h.thead.children(
          h.tr.children(
            h.th.attrs({ scope: "col" }).children("Layer"),
            h.th.attrs({ scope: "col" }).children("OpenAgents replacement"),
            h.th.attrs({ scope: "col" }).children("Migration path"),
            h.th.attrs({ scope: "col" }).children("Status")
          )
        ),
        h.tbody.children(
          ...props.matrixRows.map((row) =>
            h.tr
              .key(String(row.layerNumber))
              .attrs({ "data-testid": `declaude-layer-${row.layerNumber}` })
              .children(
                h.td.class("dc-cell-layer").children(
                  h.span.class("dc-num dc-muted dc-layer-idx").children(`${row.layerNumber}.`),
                  h.span.class("dc-primary").children(row.anthropicLayer)
                ),
                h.td.class("dc-cell-body").children(row.openAgentsReplacement),
                h.td.class("dc-cell-muted").children(row.migrationPath),
                h.td.class("dc-cell-status").children(
                  h.span.class("dc-phase-cell").children(
                    RingGlyph(h, phaseRing(row.phaseStatus)),
                    h.span
                      .class(row.phaseStatus === "available" ? "dc-primary" : "dc-muted")
                      .children(row.phaseLabel)
                  )
                )
              )
          )
        )
      )
    )
  )

const renderQuickstart = <Msg>(h: Html.H<Msg>, props: DeclaudePageProps) =>
  h.section.class("dc-section").attrs({ "data-testid": "declaude-quickstart" }).children(
    h.div.class("dc-section-head").children(
      h.h2.class("dc-title").children("Start in 60 seconds"),
      h.span.class("dc-muted").children("Side-by-side, zero disruption")
    ),
    h.div.class("dc-code-block-wrap").children(
      h.div.class("dc-code-head").children(
        h.span.class("dc-micro dc-muted").children("Shell · non-destructive"),
        h.button
          .class("dc-btn-ghost dc-btn-compact")
          .attrs({
            type: "button",
            "data-copy-text": props.quickstartScript,
            "data-testid": "declaude-copy-quickstart"
          })
          .children("Copy")
      ),
      h.pre.class("dc-pre").children(h.code.class("dc-code-block").children(props.quickstartScript))
    ),
    h.div.class("dc-pricing-strip").attrs({ "data-testid": "declaude-ga-pricing" }).children(
      h.div.class("dc-section-head").children(
        h.h3.class("dc-heading").children("Published GA list rates"),
        h.span.class("dc-micro dc-muted").children(
          "USD credits ($0 / $20 / $100 / $200, $5 Starter) per 1M tokens"
        )
      ),
      h.div.class("dc-rate-list").children(
        ...props.gaRateRows.map((row) =>
          h.div.key(row.model).class("dc-rate-row dc-num").children(
            h.span.class("dc-primary").children(row.model),
            h.span.class("dc-muted").children(
              `${row.inputPerMillion} in, ${row.cachedPerMillion} cache, ${row.outputPerMillion} out`
            )
          )
        )
      )
    )
  )

const renderFooter = <Msg>(h: Html.H<Msg>) =>
  h.footer.class("dc-footer").attrs({ "data-testid": "declaude-footer" }).children(
    h.div.class("dc-footer-links").children(
      h.a.class("dc-footer-link").attrs({ href: "/docs" }).children("Docs"),
      h.a.class("dc-footer-link").attrs({ href: "/models/zealot" }).children("Zealot"),
      h.a
        .class("dc-footer-link")
        .attrs({ href: "https://effuse.openagents.com/", target: "_blank", rel: "noopener noreferrer" })
        .children("Effuse"),
      h.a
        .class("dc-footer-link")
        .attrs({
          href: "https://coalesce.openagents.com/",
          target: "_blank",
          rel: "noopener noreferrer"
        })
        .children("Coalesce"),
      h.a
        .class("dc-footer-link")
        .attrs({ href: DECLAUDE_MASTER_PLAN_URL, target: "_blank", rel: "noopener noreferrer" })
        .children("Master Plan")
    ),
    h.span.class("dc-micro dc-muted").children("OpenAgents · Effuse SSR")
  )

export function renderDeclaudePageView<Msg>(h: Html.H<Msg>, props: DeclaudePageProps) {
  return h.div.class("dc-shell").children(
    renderHeader(h, props.authenticated),
    h.main.class("dc-main").children(
      renderHero(h, props),
      renderEvidence(h, props),
      renderMatrix(h, props),
      renderQuickstart(h, props)
    ),
    renderFooter(h)
  )
}

export const DeclaudeLandingPage = EffusePage.define({
  component: "DeclaudeLanding",
  theme: "darklit",
  title: "Declaude — OpenAgents",
  propsSchema: DeclaudePagePropsSchema,
  render: (h, props) => renderDeclaudePageView(h, props)
})

export const DECLAUDE_DARKLIT_CSS = `
@font-face {
  font-family: "Psionic Sans";
  src: url("/fonts/PsionicSans-Variable.woff2") format("woff2");
  font-weight: 100 900;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Psionic Mono";
  src: url("/fonts/PsionicMono-Variable.woff2") format("woff2");
  font-weight: 100 900;
  font-style: normal;
  font-display: swap;
}
:root {
  --oa-void: rgb(0, 0, 0);
  --oa-surface-0: rgb(9, 9, 11);
  --oa-surface-1: rgb(14, 14, 17);
  --oa-surface-2: rgb(20, 20, 24);
  --oa-hairline-subtle: rgba(255, 255, 255, 0.05);
  --oa-hairline: rgba(255, 255, 255, 0.08);
  --oa-hairline-strong: rgba(255, 255, 255, 0.16);
  --oa-ink-primary: rgb(245, 245, 247);
  --oa-ink-body: rgb(161, 161, 166);
  --oa-ink-muted: rgb(120, 120, 126);
  --oa-ink-faint: rgb(72, 72, 77);
  --oa-ink-inverse: rgb(0, 0, 0);
  --oa-sem-ok: rgb(74, 222, 128);
  --oa-sem-info: rgb(122, 162, 196);
  --oa-sem-warn: rgb(245, 158, 11);
  --oa-sem-alert: rgb(240, 100, 88);
  --_ink-primary: var(--oa-ink-primary);
  --_ink-muted: var(--oa-ink-muted);
  --_ink-faint: var(--oa-ink-faint);
  --_sem-ok: var(--oa-sem-ok);
  --_sem-info: var(--oa-sem-info);
  --_sem-warn: var(--oa-sem-warn);
  --_sem-alert: var(--oa-sem-alert);
  --_radius-full: 9999px;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  background: var(--oa-void);
  color: var(--oa-ink-primary);
  font-family: "Psionic Sans", sans-serif;
  font-feature-settings: "kern" 1;
  -webkit-font-smoothing: antialiased;
}
a { color: inherit; text-decoration: none; }
.dc-num { font-variant-numeric: tabular-nums; }
.dc-primary { color: var(--oa-ink-primary); font-size: 13px; font-weight: 500; }
.dc-body { margin: 0; color: var(--oa-ink-body); font-size: 14px; line-height: 22px; font-weight: 400; }
.dc-muted { color: var(--oa-ink-muted); font-size: 13px; }
.dc-micro { font-size: 12px; line-height: 16px; }
.dc-shell { min-height: 100dvh; display: flex; flex-direction: column; background: var(--oa-void); }
.dc-header {
  border-bottom: 1px solid var(--oa-hairline);
  background: var(--oa-void);
  position: sticky; top: 0; z-index: 20;
}
.dc-header-inner {
  max-width: 1040px; margin: 0 auto; padding: 14px 24px;
  display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
}
.dc-brand-group { display: flex; align-items: center; gap: 24px; flex-wrap: wrap; }
.dc-brand { display: inline-flex; align-items: center; gap: 10px; font-size: 14px; font-weight: 500; }
.dc-mark {
  position: relative; width: 16px; height: 16px; display: inline-block; flex: none;
}
.dc-mark-ring {
  position: absolute; inset: 1px; border-radius: 9999px;
  border: 1.5px solid var(--oa-ink-primary);
  border-top-color: transparent;
}
.dc-mark-stem {
  position: absolute; left: 50%; top: 0; width: 1.5px; height: 8px;
  transform: translateX(-50%); background: var(--oa-ink-primary); border-radius: 9999px;
}
.dc-nav { display: inline-flex; align-items: center; gap: 4px; }
.dc-nav-link {
  padding: 6px 10px; border-radius: 8px; font-size: 13px; color: var(--oa-ink-muted);
  transition: color 140ms cubic-bezier(0.22,1,0.36,1), background 140ms cubic-bezier(0.22,1,0.36,1);
}
.dc-nav-link:hover { color: var(--oa-ink-primary); background: var(--oa-surface-2); }
.dc-header-actions { display: inline-flex; align-items: center; gap: 10px; }
.dc-main {
  width: 100%; max-width: 1040px; margin: 0 auto; padding: 48px 24px 64px;
  display: flex; flex-direction: column; gap: 56px; flex: 1;
}
.dc-hero { display: flex; flex-direction: column; gap: 24px; max-width: 720px; }
.dc-hero-lead { display: flex; flex-direction: column; gap: 12px; }
.dc-status-line { display: inline-flex; align-items: center; gap: 8px; }
.dc-display {
  margin: 0; font-size: 32px; line-height: 38px; font-weight: 500;
  color: var(--oa-ink-primary); letter-spacing: -0.015em;
}
.dc-subtitle {
  margin: 0; font-size: 14px; line-height: 22px; font-weight: 400; color: var(--oa-ink-body);
  max-width: 640px;
}
.dc-cta-row { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.dc-cmd-bar {
  display: inline-flex; align-items: center; gap: 12px;
  padding: 6px 6px 6px 14px; border-radius: 10px;
  background: var(--oa-surface-1); border: 1px solid var(--oa-hairline);
}
.dc-code-inline, .dc-code-block {
  font-family: "Psionic Mono", monospace;
  font-size: 12.5px; line-height: 20px; color: var(--oa-ink-primary);
}
.dc-btn-primary {
  background: var(--oa-ink-primary); color: var(--oa-ink-inverse);
  border: 1px solid var(--oa-ink-primary); border-radius: 8px;
  padding: 7px 14px; min-height: 36px; font-size: 13px; font-weight: 500;
  font-family: inherit; cursor: pointer;
  transition: opacity 140ms cubic-bezier(0.22,1,0.36,1);
}
.dc-btn-primary:hover { opacity: 0.88; }
.dc-btn-ghost {
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent; color: var(--oa-ink-body); border: 1px solid var(--oa-hairline);
  border-radius: 8px; padding: 7px 14px; min-height: 36px; font-size: 13px;
  font-family: inherit; cursor: pointer;
  transition: border-color 140ms cubic-bezier(0.22,1,0.36,1), color 140ms cubic-bezier(0.22,1,0.36,1);
}
.dc-btn-ghost:hover { border-color: var(--oa-hairline-strong); color: var(--oa-ink-primary); }
.dc-btn-compact { min-height: 32px; padding: 4px 10px; font-size: 12px; }
.dc-secondary-links { display: inline-flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.dc-link-underline {
  font-size: 13px; color: var(--oa-ink-primary);
  border-bottom: 1px solid var(--oa-hairline-strong); padding-bottom: 2px;
}
.dc-link-underline:hover { border-bottom-color: var(--oa-ink-primary); }
.dc-section { display: flex; flex-direction: column; gap: 16px; }
.dc-section-head {
  display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap;
}
.dc-title { margin: 0; font-size: 20px; line-height: 26px; font-weight: 500; color: var(--oa-ink-primary); }
.dc-heading { margin: 0; font-size: 15px; line-height: 21px; font-weight: 500; color: var(--oa-ink-primary); }
.dc-evidence-grid {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px;
}
.dc-evidence-card {
  background: var(--oa-surface-0); border: 1px solid var(--oa-hairline);
  border-radius: 12px; padding: 20px; display: flex; flex-direction: column; gap: 8px;
}
.dc-evidence-top { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.dc-metric { font-size: 20px; line-height: 26px; font-weight: 500; color: var(--oa-ink-primary); }
.dc-table-wrap { width: 100%; overflow-x: auto; border-top: 1px solid var(--oa-hairline); }
.dc-table { width: 100%; border-collapse: collapse; text-align: left; }
.dc-table th {
  padding: 12px 12px 12px 0; font-size: 12px; line-height: 16px; font-weight: 500;
  color: var(--oa-ink-muted); border-bottom: 1px solid var(--oa-hairline);
}
.dc-table td {
  padding: 14px 12px 14px 0; font-size: 13px; line-height: 20px; vertical-align: top;
  border-bottom: 1px solid var(--oa-hairline-subtle);
}
.dc-cell-layer { white-space: nowrap; min-width: 210px; }
.dc-layer-idx { margin-right: 8px; }
.dc-cell-body { color: var(--oa-ink-body); min-width: 240px; }
.dc-cell-muted { color: var(--oa-ink-muted); min-width: 210px; }
.dc-cell-status { white-space: nowrap; }
.dc-phase-cell { display: inline-flex; align-items: center; gap: 8px; }
.dc-code-block-wrap {
  background: var(--oa-surface-0); border: 1px solid var(--oa-hairline); border-radius: 12px;
  overflow: hidden;
}
.dc-code-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 14px; border-bottom: 1px solid var(--oa-hairline-subtle);
}
.dc-pre { margin: 0; padding: 16px; overflow-x: auto; }
.dc-pricing-strip {
  padding-top: 12px; display: flex; flex-direction: column; gap: 12px; max-width: 640px;
}
.dc-rate-list { border-top: 1px solid var(--oa-hairline-subtle); display: flex; flex-direction: column; }
.dc-rate-row {
  display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap;
  padding: 10px 0; border-bottom: 1px solid var(--oa-hairline-subtle);
}
.dc-footer {
  max-width: 1040px; width: 100%; margin: 0 auto; padding: 24px;
  border-top: 1px solid var(--oa-hairline-subtle);
  display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
}
.dc-footer-links { display: inline-flex; align-items: center; gap: 20px; flex-wrap: wrap; }
.dc-footer-link { font-size: 13px; color: var(--oa-ink-muted); }
.dc-footer-link:hover { color: var(--oa-ink-primary); }
/* @openagentsinc/ui Darklit v2 primitives */
.oa-inline-pair { display: inline-flex; align-items: baseline; gap: 8px; font-variant-numeric: tabular-nums; }
.oa-inline-pair-primary { color: var(--oa-ink-primary); font-size: 13px; font-weight: 500; }
.oa-inline-pair-muted { color: var(--oa-ink-muted); font-size: 12px; }
.oa-ring {
  --_ring-size: 10px; --_ring-stroke: 1.25px;
  position: relative; display: inline-block; flex: none; box-sizing: border-box;
  width: var(--_ring-size); height: var(--_ring-size);
  border: var(--_ring-stroke) solid var(--_ink-faint); border-radius: var(--_radius-full); vertical-align: middle;
}
.oa-ring[data-state="semantic"] { border-color: var(--_sem-ok); }
.oa-ring[data-state="semantic"][data-tone="info"] { border-color: var(--_sem-info); }
@media (max-width: 720px) {
  .dc-header { position: static; }
  .dc-header-inner { padding: 12px 20px; gap: 10px; }
  .dc-brand-group { gap: 12px; width: 100%; justify-content: space-between; }
  .dc-nav { gap: 2px; }
  .dc-nav-link { padding: 4px 8px; font-size: 12px; }
  .dc-main { padding: 28px 20px 48px; gap: 36px; }
  .dc-display { font-size: 26px; line-height: 32px; }
  .dc-evidence-grid { grid-template-columns: minmax(0, 1fr); }
  .dc-table-wrap { overflow-x: visible; }
  .dc-table thead { display: none; }
  .dc-table tbody { display: flex; flex-direction: column; }
  .dc-table tr {
    display: flex; flex-direction: column; gap: 6px;
    padding: 14px 0; border-bottom: 1px solid var(--oa-hairline-subtle);
  }
  .dc-table td { padding: 0; border-bottom: none; min-width: 0; white-space: normal; }
  .dc-cell-layer { white-space: normal; min-width: 0; }
  .dc-cell-body, .dc-cell-muted { min-width: 0; }
}
`

export const DECLAUDE_CLIENT_RUNTIME_JS = `
(function() {
  var buttons = document.querySelectorAll("[data-copy-text]");
  for (var i = 0; i < buttons.length; i++) {
    (function(btn) {
      btn.addEventListener("click", function() {
        var text = btn.getAttribute("data-copy-text") || "";
        if (!text) return;
        var finish = function() {
          var prev = btn.textContent;
          btn.textContent = "Copied";
          setTimeout(function() { btn.textContent = prev || "Copy"; }, 1400);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(finish).catch(finish);
        } else {
          finish();
        }
      });
    })(buttons[i]);
  }
})();
`
