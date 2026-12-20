// Sandboxed Tier-2 mod entry for psionic/oa-notebooks (0 raw host paths, 0 host fs/net/env).
export default function activate($) {
  const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function stripAnsi(s) {
    return String(s).replace(ANSI_RE, "");
  }

  function normSource(src) {
    if (typeof src === "string") return src;
    if (Array.isArray(src)) return src.map((x) => String(x)).join("");
    return "";
  }

  function splitSourceLines(src) {
    if (src.length === 0) return [];
    const parts = src.split("\n");
    const out = [];
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i];
      const isLast = i === parts.length - 1;
      if (isLast && p.length === 0) continue;
      out.push(isLast ? p : p + "\n");
    }
    return out;
  }

  function formatOutput(output, maxChars) {
    const otype = output && typeof output.output_type === "string" ? output.output_type : "unknown";
    if (otype === "stream") {
      const txt = stripAnsi(normSource(output.text)).trimEnd();
      const label = output.name === "stderr" ? "[stderr]" : "[stdout]";
      const clipped = txt.length > maxChars ? txt.slice(0, maxChars) + "\n… (" + String(txt.length - maxChars) + " chars truncated)" : txt;
      return label + "\n" + clipped;
    }
    if (otype === "execute_result" || otype === "display_data") {
      const prefix = otype === "execute_result" && typeof output.execution_count === "number" ? "Out[" + String(output.execution_count) + "]: " : "";
      const data = isPlain(output.data) ? output.data : {};
      const parts = [];
      for (const mime of ["text/plain", "text/markdown", "application/json", "text/html", "text/latex"]) {
        if (!(mime in data)) continue;
        const val = data[mime];
        const raw = typeof val === "string" ? val : Array.isArray(val) ? val.map(String).join("") : JSON.stringify(val, null, 2);
        const clean = stripAnsi(raw).trimEnd();
        if (clean.length > 0) {
          const clipped = clean.length > maxChars ? clean.slice(0, maxChars) + "\n… (" + String(clean.length - maxChars) + " chars truncated)" : clean;
          parts.push(mime === "text/plain" ? clipped : "[" + mime + "]\n" + clipped);
          if (mime === "text/plain") break;
        }
      }
      for (const [mime, val] of Object.entries(data)) {
        if (!mime.startsWith("image/") && mime !== "application/pdf") continue;
        const rawLen = typeof val === "string" ? val.length : Array.isArray(val) ? val.reduce((a, b) => a + String(b).length, 0) : 0;
        parts.push("[" + mime + ": ~" + String(Math.max(0, Math.floor((rawLen * 3) / 4))) + " bytes]");
      }
      return parts.length > 0 ? prefix + parts.join("\n") : prefix + "(empty output)";
    }
    if (otype === "error") {
      const ename = typeof output.ename === "string" ? output.ename : "Error";
      const evalue = typeof output.evalue === "string" ? output.evalue : "";
      const tb = Array.isArray(output.traceback) ? output.traceback.map((l) => stripAnsi(l)).join("\n") : "";
      const body = tb.trim().length > 0 ? tb.trimEnd() : ename + ": " + evalue;
      const clipped = body.length > maxChars ? body.slice(0, maxChars) + "\n… (" + String(body.length - maxChars) + " chars truncated)" : body;
      return "[error " + ename + "]\n" + clipped;
    }
    return "[" + otype + "]";
  }

  function parseNb(rawJson) {
    const parsed = JSON.parse(rawJson);
    if (!isPlain(parsed)) throw new Error("Invalid .ipynb document: root JSON value must be an object.");
    const nbformat = typeof parsed.nbformat === "number" ? parsed.nbformat : 4;
    const nbformatMinor = typeof parsed.nbformat_minor === "number" ? parsed.nbformat_minor : 5;
    const metadata = isPlain(parsed.metadata) ? parsed.metadata : {};
    let rawCells;
    if (Array.isArray(parsed.cells)) {
      rawCells = parsed.cells;
    } else if (nbformat === 3 && Array.isArray(parsed.worksheets) && parsed.worksheets.length > 0 && isPlain(parsed.worksheets[0]) && Array.isArray(parsed.worksheets[0].cells)) {
      rawCells = parsed.worksheets[0].cells;
    } else {
      throw new Error("Invalid .ipynb document: missing `cells` array.");
    }
    const cells = rawCells.map((rc, idx) => {
      if (!isPlain(rc)) throw new Error("Invalid .ipynb cell at index " + String(idx));
      const rt = rc.cell_type;
      const cellType = rt === "code" || rt === "markdown" || rt === "raw" ? rt : rt === "heading" ? "markdown" : "code";
      const rawSrc = rc.source !== undefined ? rc.source : rc.input !== undefined ? rc.input : "";
      const source = typeof rawSrc === "string" || Array.isArray(rawSrc) ? rawSrc : "";
      const base = { ...rc, cell_type: cellType, metadata: isPlain(rc.metadata) ? rc.metadata : {}, source };
      if (cellType === "code") {
        if (!("execution_count" in base)) base.execution_count = typeof rc.prompt_number === "number" ? rc.prompt_number : null;
        if (!Array.isArray(base.outputs)) base.outputs = [];
      }
      return base;
    });
    return { ...parsed, nbformat, nbformat_minor: nbformatMinor, metadata, cells };
  }

  function detectIndent(raw) {
    const m = raw.match(/\n( +)"/);
    return m && m[1] ? Math.min(4, Math.max(1, m[1].length)) : 1;
  }

  function resolveHandleId(args) {
    if (typeof args.fsHandleId === "string" && args.fsHandleId.trim()) return args.fsHandleId.trim();
    if (typeof args.handleId === "string" && args.handleId.trim()) return args.handleId.trim();
    return "";
  }

  async function loadRawNotebookText(args, toolLabel) {
    const handleId = resolveHandleId(args);
    if (handleId) {
      return await $.handles.readText(handleId);
    }
    if (typeof args.inlineNotebookJson === "string" && args.inlineNotebookJson.trim()) {
      return args.inlineNotebookJson;
    }
    throw new Error(toolLabel + " requires an opaque 'fsHandleId' or 'inlineNotebookJson'.");
  }

  $.registerTool({
    name: "notebook_read",
    description:
      "Read a Jupyter .ipynb notebook via opaque fs handle, rendering nbformat v4/v3 markdown, code cells, execution counts, and summarized MIME outputs.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("notebook_read expects a JSON object argument.");
      const rawJson = await loadRawNotebookText(args, "notebook_read");
      const nb = parseNb(rawJson);
      const langInfo = isPlain(nb.metadata.language_info) ? nb.metadata.language_info : undefined;
      const kspec = isPlain(nb.metadata.kernelspec) ? nb.metadata.kernelspec : undefined;
      const language =
        (langInfo && typeof langInfo.name === "string" && langInfo.name) ||
        (kspec && typeof kspec.language === "string" && kspec.language) ||
        "python";
      const kernelName = kspec && typeof kspec.display_name === "string" ? kspec.display_name : undefined;
      const includeOutputs = args.include_outputs !== false;
      const maxOutputChars = typeof args.max_output_chars === "number" ? Math.max(128, args.max_output_chars) : 4000;
      const start = Math.max(0, typeof args.cell_start === "number" ? Math.floor(args.cell_start) : 0);
      const end = Math.min(nb.cells.length, typeof args.cell_end === "number" ? Math.floor(args.cell_end) : nb.cells.length);
      const logicalLabel = typeof args.logicalPath === "string" && args.logicalPath.trim() ? args.logicalPath.trim() : "";

      const header = [
        logicalLabel ? "Notebook: " + logicalLabel : "Jupyter Notebook",
        "nbformat " + String(nb.nbformat) + "." + String(nb.nbformat_minor),
        "language: " + language,
        ...(kernelName ? ["kernel: " + kernelName] : []),
        "cells: " + String(nb.cells.length)
      ].join(" | ");

      const lines = [header, ""];
      if (nb.cells.length === 0) {
        lines.push("(empty notebook — 0 cells)");
      } else {
        for (let i = start; i < end; i += 1) {
          const cell = nb.cells[i];
          const idTag = typeof cell.id === "string" && cell.id ? " id=" + cell.id : "";
          const execTag =
            cell.cell_type === "code"
              ? " In[" + (cell.execution_count === null || cell.execution_count === undefined ? " " : String(cell.execution_count)) + "]"
              : "";
          lines.push("--- Cell " + String(i) + " [" + cell.cell_type + idTag + execTag + "] ---");
          const src = normSource(cell.source);
          if (cell.cell_type === "code") {
            lines.push("```" + language, src, "```");
          } else {
            lines.push(src);
          }
          if (includeOutputs && cell.cell_type === "code" && Array.isArray(cell.outputs) && cell.outputs.length > 0) {
            lines.push("Outputs:");
            for (const o of cell.outputs) {
              lines.push(formatOutput(o, maxOutputChars));
            }
          }
          lines.push("");
        }
      }

      return {
        ok: true,
        nbformat: nb.nbformat,
        nbformatMinor: nb.nbformat_minor,
        language,
        cellCount: nb.cells.length,
        formatted: lines.join("\n").trimEnd()
      };
    }
  });

  $.registerTool({
    name: "notebook_edit",
    description:
      "Edit a Jupyter .ipynb cell by cell_id or 0-based cell_number (replace, insert, delete) via opaque fs handle while preserving valid nbformat JSON.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("notebook_edit expects a JSON object argument.");
      const rawJson = await loadRawNotebookText(args, "notebook_edit");
      const indent = detectIndent(rawJson);
      const trailingNl = rawJson.endsWith("\n") ? "\n" : "";
      const nb = parseNb(rawJson);
      const editMode = args.edit_mode || args.editMode || "replace";
      if (editMode !== "replace" && editMode !== "insert" && editMode !== "delete") {
        throw new Error("Invalid edit_mode: " + String(editMode));
      }
      const cellIdArg = typeof (args.cell_id ?? args.cellId) === "string" ? (args.cell_id ?? args.cellId).trim() : undefined;
      const cellNumRaw = args.cell_number ?? args.cellNumber ?? args.cell_index;
      const cellNumber = typeof cellNumRaw === "number" ? cellNumRaw : undefined;
      const newSource = args.new_source !== undefined ? args.new_source : args.newSource;
      const requestedType = args.cell_type || args.cellType;

      const cells = [...nb.cells];
      const cellCountBefore = cells.length;
      const needsId = nb.nbformat > 4 || (nb.nbformat === 4 && nb.nbformat_minor >= 5);
      const existingIds = new Set(cells.map((c) => c.id).filter((x) => typeof x === "string" && x.length > 0));
      const mintId = () => {
        for (let k = 0; k < 64; k += 1) {
          const cand = "nbcell" + String(cells.length + k + 1).padStart(2, "0");
          if (!existingIds.has(cand)) return cand;
        }
        return "nbcell99";
      };

      let targetIndex = 0;
      if (cellIdArg) {
        const idx = cells.findIndex((c) => c.id === cellIdArg);
        if (idx >= 0) {
          targetIndex = editMode === "insert" ? idx + 1 : idx;
        } else {
          const m = /^cell-(\d+)$/i.exec(cellIdArg);
          const parsedIdx = m ? Number.parseInt(m[1], 10) : -1;
          if (parsedIdx >= 0 && parsedIdx < cells.length) {
            targetIndex = editMode === "insert" ? parsedIdx + 1 : parsedIdx;
          } else {
            throw new Error('Cell with id "' + cellIdArg + '" not found in notebook.');
          }
        }
      } else if (cellNumber !== undefined) {
        if (!Number.isInteger(cellNumber) || cellNumber < 0) {
          throw new Error("Invalid cell_number " + String(cellNumber) + ": must be a non-negative integer.");
        }
        if (editMode === "insert") {
          if (cellNumber > cells.length) throw new Error("Invalid insert cell_number " + String(cellNumber));
          targetIndex = cellNumber;
        } else {
          if (cellNumber >= cells.length) throw new Error("Invalid cell_number " + String(cellNumber));
          targetIndex = cellNumber;
        }
      } else if (editMode !== "insert") {
        throw new Error('Either `cell_id` or 0-based `cell_number` is required for edit_mode="' + editMode + '".');
      }

      let cellIdOut;
      let cellTypeOut;
      if (editMode === "delete") {
        const removed = cells[targetIndex];
        cellIdOut = removed.id;
        cellTypeOut = removed.cell_type;
        cells.splice(targetIndex, 1);
      } else {
        if (typeof newSource !== "string") {
          throw new Error('`new_source` is required for edit_mode="' + editMode + '".');
        }
        const srcLines = splitSourceLines(newSource);
        if (editMode === "insert") {
          cellTypeOut = requestedType === "markdown" ? "markdown" : "code";
          cellIdOut = needsId ? mintId() : undefined;
          const inserted =
            cellTypeOut === "code"
              ? { ...(cellIdOut ? { id: cellIdOut } : {}), cell_type: "code", execution_count: null, metadata: {}, outputs: [], source: srcLines }
              : { ...(cellIdOut ? { id: cellIdOut } : {}), cell_type: "markdown", metadata: {}, source: srcLines };
          cells.splice(targetIndex, 0, inserted);
        } else {
          const cur = cells[targetIndex];
          cellTypeOut = requestedType === "markdown" || requestedType === "code" ? requestedType : cur.cell_type;
          cellIdOut = cur.id || (needsId ? mintId() : undefined);
          if (cellTypeOut === "code") {
            cells[targetIndex] = {
              ...(cellIdOut ? { id: cellIdOut } : {}),
              cell_type: "code",
              execution_count: cur.cell_type === "code" ? (cur.execution_count ?? null) : null,
              metadata: cur.metadata || {},
              outputs: cur.cell_type === "code" && Array.isArray(cur.outputs) ? cur.outputs : [],
              source: srcLines
            };
          } else {
            const { execution_count: _ec, outputs: _out, ...rest } = cur;
            cells[targetIndex] = {
              ...rest,
              ...(cellIdOut ? { id: cellIdOut } : {}),
              cell_type: cellTypeOut,
              metadata: cur.metadata || {},
              source: srcLines
            };
          }
        }
      }

      const updatedDoc = { ...nb, cells };
      const updatedRawJson = JSON.stringify(updatedDoc, null, indent) + trailingNl;
      const handleId = resolveHandleId(args);
      if (handleId) {
        await $.handles.writeText(handleId, updatedRawJson);
      }

      return {
        ok: true,
        editMode,
        cellIndex: targetIndex,
        ...(cellIdOut ? { cellId: cellIdOut } : {}),
        cellType: cellTypeOut,
        cellCountBefore,
        cellCountAfter: cells.length,
        previousRawJson: rawJson,
        ...(handleId ? {} : { updatedRawJson })
      };
    },
    compensate: async (args, fwdResult) => {
      const handleId = resolveHandleId(args || {});
      if (handleId && fwdResult && typeof fwdResult.previousRawJson === "string") {
        await $.handles.writeText(handleId, fwdResult.previousRawJson);
      }
      return { rolledBack: true };
    }
  });
}
