import type { ContextChipRecord, FileAttachmentRef } from "@openagentsinc/shared/wire.ts"

/** The prompt text with each attached file and context chip appended as its own block. */
export const formatRichAttachmentsAndChips = (
  prompt: string,
  fileAttachments?: ReadonlyArray<FileAttachmentRef> | undefined,
  chips?: ReadonlyArray<ContextChipRecord> | undefined
): string => {
  const blocks: Array<string> = []
  if (prompt.length > 0) blocks.push(prompt)
  if (fileAttachments && fileAttachments.length > 0) {
    for (const file of fileAttachments) {
      const snippet = file.extractedText?.trim()
      if (snippet && snippet.length > 0) {
        blocks.push(`[Attached file: ${file.name}]\n${snippet}`)
      } else {
        blocks.push(`[Attached file: ${file.name} (${file.mimeType})]`)
      }
    }
  }
  if (chips && chips.length > 0) {
    for (const chip of chips) {
      const detail = chip.detail?.trim()
      if (detail && detail.length > 0) {
        blocks.push(`[Context: ${chip.label}]\n${detail}`)
      } else if (chip.label.trim().length > 0) {
        blocks.push(`[Context: ${chip.label.trim()}]`)
      }
    }
  }
  return blocks.join("\n\n").trim()
}
