---
name: pdf-reader
description: Read PDF documents, page ranges, tables of contents, and page counts with read_pdf (mode text or info, 1-indexed pages up to 20 pages per call).
---

# Bounded PDF Document Reader (`read_pdf`)

Use `psionic/oa-pdf` whenever extracting text or metadata from `.pdf` documents:

1. **Metadata First (`mode: "info"`)**: Inspect `pageCount` and document metadata on large `.pdf` manuals before requesting targeted page slices.
2. **Bounded 1-Indexed Page Ranges (`pages`)**: Pass `pages: "1-5"` or `pages: "2,4,7"` (up to `20` pages per call) over an opaque `fsHandleId` so large PDFs never blow out context.
