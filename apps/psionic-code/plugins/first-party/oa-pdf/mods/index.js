// Sandboxed Tier-2 mod entry for psionic/oa-pdf (opaque fsHandleId PDF extraction, 0 raw host paths).
export default function activate($) {
  const MAX_EXPLICIT_PAGES = 20;
  const DEFAULT_TEXT_PAGES = 10;

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function parsePageSelection(spec, totalPages) {
    if (spec === undefined || spec === null || String(spec).trim() === "") {
      const cap = Math.min(totalPages, DEFAULT_TEXT_PAGES);
      const out = [];
      for (let p = 1; p <= cap; p += 1) out.push(p);
      return out;
    }
    const clean = String(spec).trim();
    const chosen = new Set();
    for (const part of clean.split(",")) {
      const seg = part.trim();
      if (!seg) continue;
      const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(seg);
      if (rangeMatch) {
        const start = Number.parseInt(rangeMatch[1], 10);
        const end = Number.parseInt(rangeMatch[2], 10);
        if (start < 1 || end < start) {
          throw new Error("Invalid PDF page range '" + seg + "' (pages are 1-indexed).");
        }
        if (end - start + 1 > MAX_EXPLICIT_PAGES) {
          throw new Error("PDF page range '" + seg + "' exceeds the 20-page per-call limit.");
        }
        for (let p = start; p <= Math.min(end, totalPages); p += 1) chosen.add(p);
      } else if (/^\d+$/.test(seg)) {
        const pageNum = Number.parseInt(seg, 10);
        if (pageNum < 1) throw new Error("PDF page numbers are 1-indexed.");
        if (pageNum <= totalPages) chosen.add(pageNum);
      } else {
        throw new Error("Invalid PDF pages selector: '" + seg + "'.");
      }
    }
    if (chosen.size > MAX_EXPLICIT_PAGES) {
      throw new Error("Requested " + String(chosen.size) + " PDF pages (limit is 20 pages per read_pdf call).");
    }
    return Array.from(chosen).sort((a, b) => a - b);
  }

  $.registerTool({
    name: "read_pdf",
    description:
      "Extract bounded page text or metadata from a PDF document via opaque fsHandleId (mode: text|info, 1-indexed pages up to 20 pages/call).",
    execute: async (args) => {
      if (!isPlain(args)) {
        throw new Error("read_pdf expects a JSON object argument.");
      }
      const mode = args.mode === undefined ? "text" : args.mode;
      if (mode !== "text" && mode !== "info" && mode !== "search" && mode !== "visual") {
        throw new Error("read_pdf 'mode' must be 'text', 'info', 'search', or 'visual'.");
      }
      if (typeof args.path === "string") {
        const trimmed = args.path.trim();
        if (!trimmed || trimmed.startsWith("/") || trimmed.includes("\\") || trimmed.split("/").includes("..")) {
          throw new Error("read_pdf rejects empty, absolute, or '..' traversal paths.");
        }
      }

      const handleId =
        typeof args.fsHandleId === "string" && args.fsHandleId.trim()
          ? args.fsHandleId.trim()
          : typeof args.handleId === "string" && args.handleId.trim()
            ? args.handleId.trim()
            : "";

      if (handleId && $.tools.psionic_host && typeof $.tools.psionic_host.extract_pdf === "function") {
        return await $.tools.psionic_host.extract_pdf({
          fsHandleId: handleId,
          mode,
          ...(args.pages !== undefined ? { pages: String(args.pages) } : {}),
          ...(typeof args.query === "string" ? { query: args.query } : {}),
          ...(typeof args.dpi === "number" ? { dpi: args.dpi } : {}),
          ...(typeof args.maxChars === "number" ? { maxChars: args.maxChars } : {})
        });
      }

      if (Array.isArray(args.inlinePagesText) && args.inlinePagesText.length > 0) {
        const allPages = args.inlinePagesText.map((x) => String(x));
        if (mode === "info") {
          parsePageSelection(args.pages, allPages.length);
          return {
            ok: true,
            mode: "info",
            pageCount: allPages.length,
            title: typeof args.title === "string" ? args.title : "Document.pdf"
          };
        }
        const selected = parsePageSelection(args.pages, allPages.length);
        const formatted = selected
          .map((p) => "--- Page " + String(p) + " / " + String(allPages.length) + " ---\n" + allPages[p - 1])
          .join("\n\n");
        return {
          ok: true,
          mode: "text",
          pageCount: allPages.length,
          selectedPages: selected,
          formatted
        };
      }

      throw new Error("read_pdf requires an opaque 'fsHandleId' (with host PDF extractor) or 'inlinePagesText'.");
    }
  });
}
