import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  NOTEBOOK_EDIT_TOOL_NAME,
  NOTEBOOK_READ_TOOL_NAME,
  applyNotebookEditContent,
  createNotebookTools,
  editNotebookCell,
  parseNotebook,
  readNotebookContent,
  type NotebookEditOperation
} from "../plugins/first-party/oa-notebooks/src/index.ts"
import type { WorkspaceTool, WorkspaceToolContext } from "../src/tools/workspaceTools.ts"

function readNotebookFile(filePath: string) {
  return readNotebookContent(fs.readFileSync(filePath, "utf8"), filePath)
}

function applyNotebookEdit(filePath: string, op: NotebookEditOperation) {
  const { outcome, serialized } = applyNotebookEditContent(fs.readFileSync(filePath, "utf8"), op)
  fs.writeFileSync(filePath, serialized, "utf8")
  return outcome
}

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeSampleNotebookJson(): string {
  return `${JSON.stringify(
    {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        kernelspec: {
          display_name: "Python 3",
          language: "python",
          name: "python3"
        },
        language_info: {
          name: "python",
          version: "3.11.0"
        }
      },
      cells: [
        {
          id: "intro-md",
          cell_type: "markdown",
          metadata: {},
          source: ["# Analysis\n", "Summary of experiment."]
        },
        {
          id: "calc-py",
          cell_type: "code",
          execution_count: 1,
          metadata: {},
          source: ["x = 6 * 7\n", "print(x)\n"],
          outputs: [
            {
              output_type: "stream",
              name: "stdout",
              text: ["42\n"]
            },
            {
              output_type: "display_data",
              metadata: {},
              data: {
                "text/plain": ["<Figure size 640x480>"],
                "image/png": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"
              }
            }
          ]
        },
        {
          id: "err-py",
          cell_type: "code",
          execution_count: 2,
          metadata: {},
          source: ["1 / 0"],
          outputs: [
            {
              output_type: "error",
              ename: "ZeroDivisionError",
              evalue: "division by zero",
              traceback: ["\u001b[31mZeroDivisionError\u001b[0m: division by zero"]
            }
          ]
        }
      ]
    },
    null,
    2
  )}\n`
}

function runTool(tool: WorkspaceTool, args: Record<string, unknown>, cwd: string) {
  const ctx: WorkspaceToolContext = { cwd, sessionId: "test-session", agentId: "lead-agent" }
  return Effect.runPromise(tool.executeRaw(JSON.stringify(args), ctx))
}

describe("Wave 3H — Jupyter Notebook Reading & Editing (.ipynb)", () => {
  it("parses and formats markdown, code, stream, display_data image summaries, and ANSI-stripped errors", async () => {
    const dir = makeTempDir("oa-w3h-nb-")
    const nbPath = path.join(dir, "demo.ipynb")
    fs.writeFileSync(nbPath, makeSampleNotebookJson(), "utf8")

    const { summary, formatted } = readNotebookFile(nbPath)
    expect(summary.nbformat).toBe(4)
    expect(summary.nbformatMinor).toBe(5)
    expect(summary.language).toBe("python")
    expect(summary.cellCount).toBe(3)

    expect(formatted).toContain("Cell 0 [markdown id=intro-md]")
    expect(formatted).toContain("# Analysis")
    expect(formatted).toContain("Cell 1 [code id=calc-py In[1]]")
    expect(formatted).toContain("[stdout]\n42")
    expect(formatted).toContain("[image/png: ~")
    expect(formatted).toContain("[error ZeroDivisionError]")
    expect(formatted).toContain("ZeroDivisionError: division by zero")
    expect(formatted).not.toContain("\u001b[31m")

    const tools = createNotebookTools()
    const readTool = tools.find((t) => t.name === NOTEBOOK_READ_TOOL_NAME)!
    const res = await runTool(readTool, { notebook_path: "demo.ipynb" }, dir)
    expect(res.ok).toBe(true)
    expect(res.content).toContain("Cell 1 [code id=calc-py In[1]]")
  })

  it("supports replace, insert, and delete by cell_id and 0-based index while preserving nbformat", async () => {
    const dir = makeTempDir("oa-w3h-nb-edit-")
    const nbPath = path.join(dir, "work.ipynb")
    fs.writeFileSync(nbPath, makeSampleNotebookJson(), "utf8")

    const tools = createNotebookTools()
    const editTool = tools.find((t) => t.name === NOTEBOOK_EDIT_TOOL_NAME)!

    // 1. Replace by cell_id
    const replaceRes = await runTool(
      editTool,
      {
        notebook_path: "work.ipynb",
        edit_mode: "replace",
        cell_id: "calc-py",
        new_source: "x = 100\nprint(x)"
      },
      dir
    )
    expect(replaceRes.ok).toBe(true)
    const afterReplace = parseNotebook(fs.readFileSync(nbPath, "utf8"))
    expect(afterReplace.cells).toHaveLength(3)
    expect(afterReplace.cells[1]?.id).toBe("calc-py")
    expect(afterReplace.cells[1]?.source).toEqual(["x = 100\n", "print(x)"])
    expect(afterReplace.metadata["kernelspec"]).toBeTruthy()

    // 2. Insert markdown cell immediately after cell_id "intro-md" (lands at index 1)
    const insertRes = await runTool(
      editTool,
      {
        notebook_path: "work.ipynb",
        edit_mode: "insert",
        cell_id: "intro-md",
        cell_type: "markdown",
        new_source: "## Section 2\nAdded note."
      },
      dir
    )
    expect(insertRes.ok).toBe(true)
    const afterInsert = parseNotebook(fs.readFileSync(nbPath, "utf8"))
    expect(afterInsert.cells).toHaveLength(4)
    expect(afterInsert.cells[1]?.cell_type).toBe("markdown")
    expect(afterInsert.cells[1]?.id).toBeTruthy()
    expect("outputs" in afterInsert.cells[1]!).toBe(false)
    expect("execution_count" in afterInsert.cells[1]!).toBe(false)

    // 3. Convert code cell to markdown via 0-based cell_number
    const convertOutcome = applyNotebookEdit(nbPath, {
      editMode: "replace",
      cellNumber: 3,
      cellType: "markdown",
      newSource: "Removed division error cell."
    })
    expect(convertOutcome.cellType).toBe("markdown")
    const afterConvert = parseNotebook(fs.readFileSync(nbPath, "utf8"))
    expect(afterConvert.cells[3]?.cell_type).toBe("markdown")
    expect("outputs" in afterConvert.cells[3]!).toBe(false)

    // 4. Delete cell by 0-based cell_number
    const deleteRes = await runTool(
      editTool,
      {
        notebook_path: "work.ipynb",
        edit_mode: "delete",
        cell_number: 3
      },
      dir
    )
    expect(deleteRes.ok).toBe(true)
    const afterDelete = parseNotebook(fs.readFileSync(nbPath, "utf8"))
    expect(afterDelete.cells).toHaveLength(3)

    // 5. Out-of-bounds & unknown cell_id errors
    expect(() =>
      editNotebookCell(afterDelete, { editMode: "delete", cellId: "missing-id" })
    ).toThrow(/not found/)
    expect(() =>
      editNotebookCell(afterDelete, { editMode: "replace", cellNumber: 99, newSource: "x" })
    ).toThrow(/Invalid cell_number/)
  })
})
