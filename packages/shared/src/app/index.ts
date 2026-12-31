/**
 * `@openagentsinc/shared` — Pure TypeScript domain helpers, model grouping/filtering,
 * rich Markdown AST parser, SSE transcript parser, and structured agent cards shared
 * by both OpenAgents Mobile (Nitro UI) and OpenAgents Desktop (Electron).
 *
 * Zero React, zero DOM, zero Nitro/Electron runtime imports.
 */
export * from "./shared.ts";
export * from "./agyModels.ts";
export * from "./richMarkdown.ts";
export * from "./streamingMarkdown.ts";
export * from "./transcriptParser.ts";
export * from "./agentCards.ts";
export * from "./qrMatrix.ts";
export * from "./secretMasking.ts";
export * from "./secretRequest.ts";
export * from "./routinePresets.ts";
export * from "./routineOffer.ts";
export * from "./syntaxHighlight.ts";
export * from "./hostSecurity.ts";
export * from "./hostClient.ts";
export * from "./executorAuth.ts";
export * from "./executorClient.ts";
export { type OnboardingRole } from "./connectors.ts";
export * from "./connectors.ts";
