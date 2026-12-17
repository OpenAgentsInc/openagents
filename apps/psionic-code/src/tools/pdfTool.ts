/**
 * Layer 3 — Thin Psionic Code re-export over canonical `@openagentsinc/agent/tools/readPdf.ts` (#14780).
 *
 * Zero duplicate PDF tool or page-cap implementation: delegates 100% to
 * `@openagentsinc/agent/tools/readPdf.ts` while preserving all Psionic Code exports.
 */
export {
  createReadPdfWorkspaceTool,
  DEFAULT_PDF_INFO_MAX_PAGES,
  DEFAULT_PDF_TEXT_MAX_PAGES,
  EXPLICIT_PDF_TEXT_MAX_PAGES,
  formatReadPdfToolResultContent,
  isNonPdfProviderId,
  MAX_NATIVE_PDF_ATTACH_BYTES,
  READ_PDF_TOOL_NAME,
  type CreateReadPdfToolOptions,
  type ReadPdfToolInput
} from "@openagentsinc/agent/tools/readPdf.ts"
