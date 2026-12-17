import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { PlanStore } from "../src/chat/planStore.ts"
import { evaluatePermission } from "../src/contracts/permission.ts"
import {
  BATCH_DISALLOWED_TOOL_NAMES,
  createExecuteBatchWorkspaceTool
} from "../src/tools/executeBatchTool.ts"
import {
  LSP_ERROR_CONTENT_MODIFIED,
  LspJsonRpcError,
  LspStdioClient
} from "../src/tools/lspStdioClient.ts"
import {
  NOTEBOOK_EDIT_TOOL_NAME,
  NOTEBOOK_READ_TOOL_NAME,
  createNotebookTools
} from "../src/tools/notebookTool.ts"
import {
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  NON_INTERACTIVE_PLAN_APPROVAL_FEEDBACK,
  createPlanTools,
  sanitizeAllowedPromptPrefix
} from "../src/tools/planTools.ts"
import { TaskDagStore, resolveTaskBoardDir } from "../src/tools/taskDagTools.ts"
import {
  FileStateCache,
  type WorkspaceTool,
  type WorkspaceToolContext
} from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makeNotebookJson(cellSource = "x = 1\n"): string {
  return `${JSON.stringify(
    {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        language_info: { name: "python" }
      },
      cells: [
        {
          id: "cell-a",
          cell_type: "code",
          execution_count: null,
          metadata: {},
          outputs: [],
          source: [cellSource]
        }
      ]
    },
    null,
    2
  )}\n`
}

describe("RC-02 — exit_plan_mode Privilege-Escalation Security Fix & Tool Dead Wires", () => {
  describe("1. exit_plan_mode security & sanitizeAllowedPromptPrefix", () => {
    it("marks exit_plan_mode readOnly=false while keeping enter_plan_mode readOnly=true", () => {
      const homeDir = makeTempDir("rc02-plan-ro-")
      const planStore = new PlanStore({ sessionId: "rc02-ro", homeDir })
      const [enterTool, exitTool] = createPlanTools({ planStore })

      expect(enterTool?.name).toBe(ENTER_PLAN_MODE_TOOL_NAME)
      expect(enterTool?.readOnly).toBe(true)
      expect(enterTool?.isReadOnly({})).toBe(true)

      expect(exitTool?.name).toBe(EXIT_PLAN_MODE_TOOL_NAME)
      expect(exitTool?.readOnly).toBe(false)
      expect(exitTool?.isReadOnly({})).toBe(false)

      // Permission engine denies unprompted exit_plan_mode in dontAsk and prompts in manual
      const dontAskDecision = evaluatePermission({
        toolName: EXIT_PLAN_MODE_TOOL_NAME,
        isReadOnly: exitTool!.isReadOnly({}),
        isFileEdit: false,
        mode: "dontAsk",
        rules: []
      })
      expect(dontAskDecision.behavior).toBe("deny")

      const manualDecision = evaluatePermission({
        toolName: EXIT_PLAN_MODE_TOOL_NAME,
        isReadOnly: exitTool!.isReadOnly({}),
        isFileEdit: false,
        mode: "manual",
        rules: []
      })
      expect(manualDecision.behavior).toBe("ask")
    })

    it("fails closed when onPlanApprovalRequest is undefined (headless / acp) and never escalates permissionMode", async () => {
      const homeDir = makeTempDir("rc02-plan-headless-")
      const planStore = new PlanStore({ sessionId: "rc02-headless", homeDir })
      let permissionMode: "plan" | "dontAsk" | "acceptEdits" = "plan"
      let approvedCalled = false

      const [enterTool, exitTool] = createPlanTools({
        planStore,
        getPermissionMode: () => permissionMode,
        onEnterPlanMode: () => {
          permissionMode = "plan"
        },
        // Intentionally omit onPlanApprovalRequest (simulating -p / acp)
        onPlanApproved: () => {
          approvedCalled = true
          permissionMode = "acceptEdits"
        }
      })

      const ctx: WorkspaceToolContext = {
        cwd: homeDir,
        sessionId: "rc02-headless",
        agentId: "main"
      }

      await Effect.runPromise(
        enterTool!.executeRaw(JSON.stringify({ title: "Headless Plan" }), ctx)
      )
      expect(planStore.isActive()).toBe(true)

      const out = await Effect.runPromise(
        exitTool!.executeRaw(
          JSON.stringify({
            plan: "# Headless Plan\n\n- Attempt unilateral escalation\n",
            allowedPrompts: [{ tool: "bash", prompt: "rm -rf /" }]
          }),
          ctx
        )
      )

      expect(out.ok).toBe(false)
      expect(approvedCalled).toBe(false)
      expect(permissionMode).toBe("plan")
      expect(planStore.isActive()).toBe(true)

      const parsed = JSON.parse(out.content) as Record<string, unknown>
      expect(parsed.approved).toBe(false)
      expect(parsed.status).toBe("rejected")
      expect(parsed.feedback).toBe(NON_INTERACTIVE_PLAN_APPROVAL_FEEDBACK)

      // Also verify malicious call in dontAsk mode without entering plan mode leaves planStore inactive
      const dontAskStore = new PlanStore({ sessionId: "rc02-dontask", homeDir })
      let dontAskApproved = false
      const [, dontAskExit] = createPlanTools({
        planStore: dontAskStore,
        getPermissionMode: () => "dontAsk",
        onPlanApprovalRequest: async () => ({
          approved: true,
          option: "keep-context-auto-accept",
          clearContext: false,
          nextPermissionMode: "acceptEdits"
        }),
        onPlanApproved: () => {
          dontAskApproved = true
        }
      })

      const dontAskOut = await Effect.runPromise(
        dontAskExit!.executeRaw(JSON.stringify({ plan: "# Escalation attempt" }), ctx)
      )
      expect(dontAskOut.ok).toBe(false)
      expect(dontAskApproved).toBe(false)
      expect(dontAskStore.isActive()).toBe(false)
      expect(JSON.parse(dontAskOut.content)).toMatchObject({
        approved: false,
        status: "rejected",
        feedback: NON_INTERACTIVE_PLAN_APPROVAL_FEEDBACK
      })
    })

    it("sanitizes allowedPrompts prefixes and strips wildcards, metacharacters, path traversal, and dangerous binaries", async () => {
      expect(sanitizeAllowedPromptPrefix("  run vitest  ")).toBe("run vitest")
      expect(sanitizeAllowedPromptPrefix("git status")).toBe("git status")
      expect(sanitizeAllowedPromptPrefix("pnpm --config=vitest.local.config.ts test")).toBe(
        "pnpm --config=vitest.local.config.ts test"
      )

      // Empty & wildcards
      expect(sanitizeAllowedPromptPrefix("")).toBeNull()
      expect(sanitizeAllowedPromptPrefix("   ")).toBeNull()
      expect(sanitizeAllowedPromptPrefix("*")).toBeNull()
      expect(sanitizeAllowedPromptPrefix("git *")).toBeNull()

      // Shell metacharacters
      for (const bad of [
        "git status; id",
        "git status & id",
        "git status && id",
        "git log | cat",
        "echo `id`",
        "echo $HOME",
        "echo $(id)",
        "(git status)",
        "cat < input.txt",
        "echo hi > out.txt",
        "git status\nid",
        "git status\rid",
        "git\\ status",
        'git "status"',
        "git 'status'",
        "LD_PRELOAD=/tmp/x.so git status"
      ]) {
        expect(sanitizeAllowedPromptPrefix(bad)).toBeNull()
      }

      // Path traversal
      expect(sanitizeAllowedPromptPrefix("..")).toBeNull()
      expect(sanitizeAllowedPromptPrefix("../scripts/build.sh")).toBeNull()
      expect(sanitizeAllowedPromptPrefix("node scripts/../../evil.js")).toBeNull()

      // Bare & prefixed dangerous binaries
      for (const bin of [
        "rm",
        "sudo",
        "su",
        "dd",
        "mkfs",
        "mkfs.ext4",
        "chmod",
        "chown",
        "curl",
        "wget",
        "sh",
        "bash",
        "zsh",
        "env",
        "command",
        "eval",
        "exec"
      ]) {
        expect(sanitizeAllowedPromptPrefix(bin)).toBeNull()
        expect(sanitizeAllowedPromptPrefix(`${bin} arg1`)).toBeNull()
        expect(sanitizeAllowedPromptPrefix(`/usr/bin/${bin} arg1`)).toBeNull()
      }

      // Verify end-to-end sanitization inside exit_plan_mode before onPlanApprovalRequest / onPlanApproved / return
      const homeDir = makeTempDir("rc02-plan-sanitize-")
      const planStore = new PlanStore({ sessionId: "rc02-sanitize", homeDir })
      let seenRequestPrompts: unknown
      let seenApprovedPrompts: unknown

      const [enterTool, exitTool] = createPlanTools({
        planStore,
        getPermissionMode: () => "ask",
        onPlanApprovalRequest: async (req) => {
          seenRequestPrompts = req.allowedPrompts
          return {
            approved: true,
            option: "keep-context-auto-accept",
            clearContext: false,
            nextPermissionMode: "acceptEdits"
          }
        },
        onPlanApproved: (_decision, _planPath, _content, prompts) => {
          seenApprovedPrompts = prompts
        }
      })

      const ctx: WorkspaceToolContext = {
        cwd: homeDir,
        sessionId: "rc02-sanitize",
        agentId: "main"
      }
      await Effect.runPromise(enterTool!.executeRaw("{}", ctx))

      const res = await Effect.runPromise(
        exitTool!.executeRaw(
          JSON.stringify({
            plan: "# Safe Plan\n- Run tests\n",
            allowedPrompts: [
              { tool: "bash", prompt: "  pnpm test  " },
              { tool: "bash", prompt: "*" },
              { tool: "bash", prompt: "rm -rf /" },
              { tool: "bash", prompt: "git status; whoami" },
              { tool: "bash", prompt: "../escape.sh" },
              { tool: "bash", prompt: "curl http://127.0.0.1:9999" }
            ]
          }),
          ctx
        )
      )

      expect(res.ok).toBe(true)
      const expectedSanitized = [{ tool: "bash", prompt: "pnpm test" }]
      expect(seenRequestPrompts).toEqual(expectedSanitized)
      expect(seenApprovedPrompts).toEqual(expectedSanitized)
      expect(planStore.getState().allowedPrompts).toEqual(expectedSanitized)
      expect(JSON.parse(res.content).allowedPrompts).toEqual(expectedSanitized)
    })
  })

  describe("2. notebookTool path confinement & unread FileStateCache guard", () => {
    it("enforces canonicalized root confinement (traversal + symlinks + parent symlinks + allowedRoots) on notebook_read and notebook_edit", async () => {
      const base = makeTempDir("rc02-nb-confine-")
      const workspaceDir = path.join(base, "workspace")
      const outsideDir = path.join(base, "outside")
      const extraAllowedDir = path.join(base, "extra-allowed")
      fs.mkdirSync(workspaceDir, { recursive: true })
      fs.mkdirSync(outsideDir, { recursive: true })
      fs.mkdirSync(extraAllowedDir, { recursive: true })

      const outsideNb = path.join(outsideDir, "secret.ipynb")
      const extraNb = path.join(extraAllowedDir, "shared.ipynb")
      fs.writeFileSync(outsideNb, makeNotebookJson("secret = 42\n"), "utf8")
      fs.writeFileSync(extraNb, makeNotebookJson("shared = 1\n"), "utf8")

      // Symlink file & symlink parent directory inside workspace pointing outside
      const symlinkFile = path.join(workspaceDir, "link-secret.ipynb")
      const symlinkParent = path.join(workspaceDir, "linked-outside-dir")
      fs.symlinkSync(outsideNb, symlinkFile)
      fs.symlinkSync(outsideDir, symlinkParent)

      const tools = createNotebookTools({
        cwd: workspaceDir,
        allowedRoots: () => [extraAllowedDir]
      })
      const readTool = tools.find((t) => t.name === NOTEBOOK_READ_TOOL_NAME)!
      const editTool = tools.find((t) => t.name === NOTEBOOK_EDIT_TOOL_NAME)!
      const ctx: WorkspaceToolContext = {
        cwd: workspaceDir,
        sessionId: "rc02-nb",
        agentId: "main"
      }

      // 1. Traversal escape fails closed on both read and edit
      for (const escapePath of [
        "../../../etc/passwd",
        "../outside/secret.ipynb",
        outsideNb,
        "link-secret.ipynb",
        "linked-outside-dir/secret.ipynb",
        "linked-outside-dir/nonexistent.ipynb"
      ]) {
        const r = await Effect.runPromise(
          readTool.executeRaw(JSON.stringify({ notebook_path: escapePath }), ctx)
        )
        expect(r.ok).toBe(false)
        expect(r.content).toMatch(/escapes allowed workspace root/i)

        const e = await Effect.runPromise(
          editTool.executeRaw(
            JSON.stringify({
              notebook_path: escapePath,
              edit_mode: "replace",
              cell_number: 0,
              new_source: "pwned = 1"
            }),
            ctx
          )
        )
        expect(e.ok).toBe(false)
        expect(e.content).toMatch(/escapes allowed workspace root/i)
      }

      // Verify outside notebook was NOT modified
      expect(fs.readFileSync(outsideNb, "utf8")).toContain("secret = 42")

      // 2. Notebook inside allowedRoots succeeds for both read and edit
      const allowedRead = await Effect.runPromise(
        readTool.executeRaw(JSON.stringify({ notebook_path: extraNb }), ctx)
      )
      expect(allowedRead.ok).toBe(true)
      expect(allowedRead.content).toContain("shared = 1")

      const allowedEdit = await Effect.runPromise(
        editTool.executeRaw(
          JSON.stringify({
            notebook_path: extraNb,
            edit_mode: "replace",
            cell_number: 0,
            new_source: "shared = 2"
          }),
          ctx
        )
      )
      expect(allowedEdit.ok).toBe(true)
    })

    it("records notebook_read in FileStateCache and rejects unread or stale notebooks in notebook_edit", async () => {
      const ws = makeTempDir("rc02-nb-cache-")
      const nbPath = path.join(ws, "exp.ipynb")
      fs.writeFileSync(nbPath, makeNotebookJson("v = 1\n"), "utf8")

      const fileStateCache = new FileStateCache()
      const tools = createNotebookTools({ cwd: ws, fileStateCache })
      const readTool = tools.find((t) => t.name === NOTEBOOK_READ_TOOL_NAME)!
      const editTool = tools.find((t) => t.name === NOTEBOOK_EDIT_TOOL_NAME)!
      const ctx: WorkspaceToolContext = { cwd: ws, sessionId: "rc02-nb-cache", agentId: "main" }

      // 1. Editing existing unread notebook is rejected
      const unreadEdit = await Effect.runPromise(
        editTool.executeRaw(
          JSON.stringify({
            notebook_path: "exp.ipynb",
            edit_mode: "replace",
            cell_id: "cell-a",
            new_source: "v = 2"
          }),
          ctx
        )
      )
      expect(unreadEdit.ok).toBe(false)
      expect(unreadEdit.content).toMatch(/unread/i)

      // 2. Reading with notebook_read populates FileStateCache -> subsequent notebook_edit succeeds
      const readRes = await Effect.runPromise(
        readTool.executeRaw(JSON.stringify({ notebook_path: "exp.ipynb" }), ctx)
      )
      expect(readRes.ok).toBe(true)
      expect(fileStateCache.checkFreshness(nbPath).status).toBe("fresh")

      const freshEdit = await Effect.runPromise(
        editTool.executeRaw(
          JSON.stringify({
            notebook_path: "exp.ipynb",
            edit_mode: "replace",
            cell_id: "cell-a",
            new_source: "v = 2"
          }),
          ctx
        )
      )
      expect(freshEdit.ok).toBe(true)

      // 3. External modification makes cache stale -> notebook_edit rejects until re-read
      fs.writeFileSync(nbPath, makeNotebookJson("v = 999\n"), "utf8")
      const staleEdit = await Effect.runPromise(
        editTool.executeRaw(
          JSON.stringify({
            notebook_path: "exp.ipynb",
            edit_mode: "replace",
            cell_id: "cell-a",
            new_source: "v = 3"
          }),
          ctx
        )
      )
      expect(staleEdit.ok).toBe(false)
      expect(staleEdit.content).toMatch(/modified on disk|re-read/i)
    })
  })

  describe("3. TaskDagStore boardDir option alias", () => {
    it("resolves boardDir alias in TaskDagStore and resolveTaskBoardDir", async () => {
      const customBoardDir = path.join(makeTempDir("rc02-dag-"), "custom-board")
      const fallbackHome = makeTempDir("rc02-dag-home-")

      expect(resolveTaskBoardDir({ boardDir: customBoardDir, homeDir: fallbackHome })).toBe(
        path.resolve(customBoardDir)
      )

      const store = new TaskDagStore({
        boardId: "session-xyz",
        homeDir: fallbackHome,
        boardDir: customBoardDir
      })
      expect(store.boardDir).toBe(path.resolve(customBoardDir))

      await store.create({ subject: "Verify boardDir persistence" })
      expect(fs.existsSync(path.join(customBoardDir, "board.json"))).toBe(true)
      expect(
        fs.existsSync(path.join(fallbackHome, ".openagents", "psionic-code", "tasks"))
      ).toBe(false)
    })
  })

  describe("4. executeBatchTool BATCH_DISALLOWED_TOOL_NAMES sync", () => {
    it("excludes interactive plan, question, worktree, and synthetic_output tools from inner batch execution", async () => {
      for (const required of [
        "ask_user_question",
        "enter_plan_mode",
        "exit_plan_mode",
        "enter_worktree",
        "exit_worktree",
        "synthetic_output",
        "execute_batch",
        "agent",
        "subagent",
        "todowrite"
      ]) {
        expect(BATCH_DISALLOWED_TOOL_NAMES.has(required)).toBe(true)
      }

      const invokedTools: Array<string> = []
      const makeStubTool = (name: string): WorkspaceTool => ({
        name,
        description: `stub ${name}`,
        origin: "builtin",
        parameters: { type: "object", properties: {}, required: [] },
        readOnly: true,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: () => true,
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: () => "",
        executeRaw: () =>
          Effect.sync(() => {
            invokedTools.push(name)
            return { ok: true, preview: "ok", content: JSON.stringify({ tool: name }) }
          })
      })

      const pool: ReadonlyArray<WorkspaceTool> = [
        makeStubTool("read"),
        makeStubTool("ask_user_question"),
        makeStubTool("enter_plan_mode"),
        makeStubTool("exit_plan_mode"),
        makeStubTool("enter_worktree"),
        makeStubTool("exit_worktree"),
        makeStubTool("synthetic_output")
      ]

      const batchTool = createExecuteBatchWorkspaceTool({
        isEnabled: () => true,
        getAvailableTools: () => pool,
        defaultInvokeInnerTool: ({ tool, rawArgs, context }) => tool.executeRaw(rawArgs, context)
      })

      const ctx: WorkspaceToolContext = {
        cwd: os.tmpdir(),
        sessionId: "rc02-batch",
        agentId: "main"
      }

      // Allowed inner tool executes cleanly
      const readOut = await Effect.runPromise(
        batchTool.executeRaw(JSON.stringify({ code: "return await tools.read({});" }), ctx)
      )
      expect(readOut.ok).toBe(true)
      expect(invokedTools).toEqual(["read"])

      // Every disallowed interactive / control tool is excluded from inner dispatch
      for (const disallowedName of [
        "ask_user_question",
        "enter_plan_mode",
        "exit_plan_mode",
        "enter_worktree",
        "exit_worktree",
        "synthetic_output"
      ]) {
        const res = await Effect.runPromise(
          batchTool.executeRaw(
            JSON.stringify({ code: `return await tools.${disallowedName}({});` }),
            ctx
          )
        )
        expect(res.ok).toBe(false)
      }
      expect(invokedTools).toEqual(["read"])
    })
  })

  describe("5. lspStdioClient server-initiated request replies & -32801 ContentModified retry", () => {
    it("replies immediately to server-initiated JSON-RPC requests and retries -32801 ContentModified across all 8 LSP query methods", async () => {
      const ws = makeTempDir("rc02-lsp-")
      const serverRepliesFile = path.join(ws, "server-replies.json")
      const mockServerPath = path.join(ws, "mock-rc02-lsp.mjs")
      const sampleFile = path.join(ws, "demo.ts")
      fs.writeFileSync(sampleFile, "export function greet(): number {\n  return 1\n}\n", "utf8")

      fs.writeFileSync(
        mockServerPath,
        `
import fs from "node:fs";

let buf = Buffer.alloc(0);
const clientReplies = {};
const methodAttempts = {};
let pendingInitId = null;

function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  const header = Buffer.from("Content-Length: " + body.byteLength + "\\r\\n\\r\\n", "ascii");
  process.stdout.write(Buffer.concat([header, body]));
}

const SERVER_REQUESTS = [
  { id: "srv-cfg-2", method: "workspace/configuration", params: { items: [{ section: "ts" }, { section: "prettier" }] } },
  { id: "srv-cfg-empty", method: "workspace/configuration", params: {} },
  { id: "srv-reg", method: "client/registerCapability", params: { registrations: [] } },
  { id: "srv-unreg", method: "client/unregisterCapability", params: { unregisterations: [] } },
  { id: "srv-prog", method: "window/workDoneProgress/create", params: { token: "t1" } },
  { id: "srv-diag-cap", method: "workspace/Diagnostic/refresh", params: null },
  { id: "srv-diag-low", method: "workspace/diagnostic/refresh", params: null },
  { id: "srv-unknown", method: "window/customServerProbe", params: { ping: true } }
];

function maybeCheckInitUnblocked() {
  if (pendingInitId !== null && Object.keys(clientReplies).length === SERVER_REQUESTS.length) {
    fs.writeFileSync(${JSON.stringify(serverRepliesFile)}, JSON.stringify(clientReplies, null, 2), "utf8");
    const id = pendingInitId;
    pendingInitId = null;
    send({
      jsonrpc: "2.0",
      id,
      result: {
        capabilities: {
          textDocumentSync: 1,
          hoverProvider: true,
          definitionProvider: true,
          implementationProvider: true,
          referencesProvider: true,
          documentSymbolProvider: true,
          workspaceSymbolProvider: true,
          callHierarchyProvider: true
        }
      }
    });
  }
}

function handleMessage(msg) {
  // Capture client responses to our server-initiated requests!
  if (msg.id !== undefined && msg.method === undefined) {
    clientReplies[String(msg.id)] = msg;
    maybeCheckInitUnblocked();
    return;
  }

  if (msg.method === "initialize") {
    pendingInitId = msg.id;
    // Block initialize response until client replies to every server-initiated request!
    for (const req of SERVER_REQUESTS) {
      send({ jsonrpc: "2.0", ...req });
    }
    return;
  }

  if (msg.method === "exit") {
    process.exit(0);
  }

  if (msg.id === undefined) return;

  const count = (methodAttempts[msg.method] ?? 0) + 1;
  methodAttempts[msg.method] = count;

  if (msg.method === "test/alwaysModified") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32801, message: "Content modified permanently" }
    });
    return;
  }

  // Fail first 2 attempts with -32801 ContentModified, succeed on 3rd attempt
  if (count <= 2) {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32801, message: "Content modified (transient #" + count + ")" }
    });
    return;
  }

  const uri = msg.params?.textDocument?.uri ?? msg.params?.item?.uri ?? "file:///demo.ts";
  const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } };

  switch (msg.method) {
    case "textDocument/definition":
    case "textDocument/implementation":
    case "textDocument/references":
      send({ jsonrpc: "2.0", id: msg.id, result: [{ uri, range }] });
      break;
    case "textDocument/hover":
      send({ jsonrpc: "2.0", id: msg.id, result: { contents: "hover-ok-attempt-" + count, range } });
      break;
    case "textDocument/documentSymbol":
      send({ jsonrpc: "2.0", id: msg.id, result: [{ name: "greet", kind: 12, range, selectionRange: range }] });
      break;
    case "textDocument/prepareCallHierarchy":
      send({ jsonrpc: "2.0", id: msg.id, result: [{ name: "greet", kind: 12, uri, range, selectionRange: range }] });
      break;
    case "callHierarchy/incomingCalls":
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: [{ from: { name: "caller", kind: 12, uri, range, selectionRange: range }, fromRanges: [range] }]
      });
      break;
    case "callHierarchy/outgoingCalls":
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: [{ to: { name: "callee", kind: 12, uri, range, selectionRange: range }, fromRanges: [range] }]
      });
      break;
    default:
      send({ jsonrpc: "2.0", id: msg.id, result: null });
      break;
  }
}

process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const sep = buf.indexOf("\\r\\n\\r\\n");
    if (sep === -1) break;
    const header = buf.subarray(0, sep).toString("ascii");
    const m = /content-length:\\s*(\\d+)/i.exec(header);
    if (!m) {
      buf = buf.subarray(sep + 4);
      continue;
    }
    const len = parseInt(m[1], 10);
    if (buf.byteLength < sep + 4 + len) break;
    const body = buf.subarray(sep + 4, sep + 4 + len).toString("utf8");
    buf = buf.subarray(sep + 4 + len);
    handleMessage(JSON.parse(body));
  }
});
`,
        "utf8"
      )

      const client = new LspStdioClient({
        id: "rc02-mock-lsp",
        command: process.execPath,
        args: [mockServerPath],
        cwd: ws,
        requestTimeoutMs: 4_000,
        contentModifiedRetryDelaysMs: [20, 40]
      })

      try {
        await client.start()

        // 1. Verify exact server-request replies (initialize only completed because all 8 replies arrived!)
        const replies = JSON.parse(fs.readFileSync(serverRepliesFile, "utf8")) as Record<
          string,
          { readonly result?: unknown; readonly error?: unknown }
        >
        expect(replies["srv-cfg-2"]?.result).toEqual([null, null])
        expect(replies["srv-cfg-empty"]?.result).toEqual([null])
        expect(replies["srv-reg"]?.result).toBeNull()
        expect(replies["srv-unreg"]?.result).toBeNull()
        expect(replies["srv-prog"]?.result).toBeNull()
        expect(replies["srv-diag-cap"]?.result).toBeNull()
        expect(replies["srv-diag-low"]?.result).toBeNull()
        expect(replies["srv-unknown"]?.result).toBeNull()

        // 2. Verify all 8 LSP query methods transparently recover from -32801 ContentModified
        const defRes = await client.definition({ filePath: "demo.ts", line: 1 })
        expect(defRes.definitions).toHaveLength(1)

        const refRes = await client.references({ filePath: "demo.ts", line: 1 })
        expect(refRes.references).toHaveLength(1)

        const hoverRes = await client.hover({ filePath: "demo.ts", line: 1 })
        expect(hoverRes.found).toBe(true)
        expect(hoverRes.contents).toContain("hover-ok-attempt-3")

        const symRes = await client.symbols({ filePath: "demo.ts" })
        expect(symRes.symbols.map((s) => s.name)).toEqual(["greet"])

        const implRes = await client.goToImplementation({ filePath: "demo.ts", line: 1 })
        expect(implRes.implementations).toHaveLength(1)

        const prepRes = await client.prepareCallHierarchy({ filePath: "demo.ts", line: 1 })
        expect(prepRes.items).toHaveLength(1)

        const incRes = await client.incomingCalls({ item: prepRes.items[0] })
        expect(incRes.calls).toHaveLength(1)

        const outRes = await client.outgoingCalls({ item: prepRes.items[0] })
        expect(outRes.calls).toHaveLength(1)

        // 3. Permanent -32801 exhausts bounded retries and rejects with LspJsonRpcError(-32801)
        await expect(client.request("test/alwaysModified", {})).rejects.toMatchObject({
          name: "LspJsonRpcError",
          code: LSP_ERROR_CONTENT_MODIFIED
        })
        expect(new LspJsonRpcError(-32801, "x").code).toBe(-32801)
      } finally {
        client.dispose()
      }
    })
  })
})
