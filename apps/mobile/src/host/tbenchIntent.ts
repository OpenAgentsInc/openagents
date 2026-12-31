import type { PsionicHostCapabilities } from "./hostClient.ts";

export const TBENCH_PLUGIN_ID = "psionic/oa-tbench";

/**
 * Returns true when the Terminal-Bench workbench plugin (`psionic/oa-tbench`)
 * is enabled on the connected Psionic Code daemon.
 */
export function isTBenchPluginEnabled(
  capabilities: PsionicHostCapabilities | null | undefined,
): boolean {
  const pluginsSnap = capabilities?.plugins;
  if (!pluginsSnap) return false;
  if (pluginsSnap.enabledPluginIds.includes(TBENCH_PLUGIN_ID)) return true;
  return pluginsSnap.plugins.some((p) => p.pluginId === TBENCH_PLUGIN_ID && p.enabled);
}

export interface RewrittenTBenchIntent {
  readonly slashCommand: string;
  readonly openPicker: boolean;
}

/**
 * Detects natural-language Terminal-Bench / `tbench` requests when the Terminal-Bench
 * plugin is enabled, mapping them cleanly to the daemon's `/tbench` pre-turn handler so
 * the model never misinterprets "tbench" as MySQL `mysql-tbench` or runs `which tbench`.
 */
export function detectNaturalTBenchIntent(
  rawPrompt: string,
  tbenchEnabled: boolean,
): RewrittenTBenchIntent | null {
  if (!tbenchEnabled) return null;
  const trimmed = rawPrompt.trim();
  if (!trimmed) return null;

  // Already an explicit slash command handled natively by daemon pre-turn.
  if (/^\/(?:tbench|bench)(?:\s|$)/i.test(trimmed)) {
    const isBarePicker = /^\/(?:tbench|bench)(?:\s+(?:pick|picker|menu))?\s*$/i.test(trimmed);
    return { slashCommand: trimmed, openPicker: isBarePicker };
  }

  // Only match messages explicitly referencing Terminal-Bench or tbench.
  const mentionsTBench = /\b(?:terminal[\s-]?bench|tbench)\b/i.test(trimmed);
  if (!mentionsTBench) return null;

  // Explicit subcommands phrased naturally ("verify tbench", "stop tbench", "prewarm tbench")
  if (/\b(?:verify|verifier|check|grade)\b/i.test(trimmed) && trimmed.length <= 80) {
    return { slashCommand: "/tbench verify", openPicker: false };
  }
  if (/\b(?:stop|close|kill|end|teardown)\b/i.test(trimmed) && trimmed.length <= 80) {
    return { slashCommand: "/tbench stop", openPicker: false };
  }
  if (/\b(?:prewarm|pre-warm|warm\s+up)\b/i.test(trimmed) && trimmed.length <= 80) {
    return { slashCommand: "/tbench prewarm", openPicker: false };
  }

  // Specific slug request: e.g. "run tbench interleaved-vigenere" or "tbench uefi-bootkit"
  const slugMatch = trimmed.match(
    /\b(?:tbench|terminal[\s-]?bench)\s+(?:task\s+)?([a-z0-9]+-[a-z0-9-]+)\b/i,
  );
  if (slugMatch?.[1]) {
    return { slashCommand: `/tbench ${slugMatch[1].toLowerCase()}`, openPicker: false };
  }

  // Natural-language ask to do/start/list a Terminal-Bench task or invoke the tbench command
  // (e.g. "Can you do a terminal bench task", "No, tbench command", "show terminal bench tasks").
  const looksLikeTaskRequest =
    trimmed.length <= 120 &&
    /\b(?:do|run|start|load|open|try|pick|list|show|command|task|tasks|workbench|picker)\b/i.test(
      trimmed,
    );
  const isShortClarification = trimmed.length <= 36;

  if (looksLikeTaskRequest || isShortClarification) {
    return { slashCommand: "/tbench", openPicker: true };
  }

  return null;
}
