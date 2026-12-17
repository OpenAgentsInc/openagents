import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect } from "vitest"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  evaluatePermission,
  evaluateShellCommandRules,
  extractShellSubcommands,
  isPathWithinAllowedDirs,
  parseShellAst,
  parseShellCommandAst,
  type PermissionMode,
  type PermissionRule
} from "../src/contracts/permission.ts"

const DENIED_CMDS = ["rm", "curl", "nc", "dd", "sudo", "chmod", "scp"] as const
const BENIGN_CMDS = ["git", "echo", "cat", "ls", "printf", "head"] as const
const SAFE_ARGS = [
  "-rf",
  "-f",
  "--force",
  "/tmp/target",
  "src/index.ts",
  "alpha_1",
  "--output=/tmp/out"
] as const

type QuoteStyle =
  | "plain"
  | "single"
  | "double"
  | "ansi_c"
  | "ansi_hex"
  | "backslash"
  | "mixed_partial"

function quoteShellExecutable(word: string, style: QuoteStyle): string {
  switch (style) {
    case "plain":
      return word
    case "single":
      return `'${word}'`
    case "double":
      return `"${word}"`
    case "ansi_c":
      return `$'${word}'`
    case "ansi_hex":
      return `$'${Array.from(word, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join("")}'`
    case "backslash":
      return Array.from(word, (c) => `\\${c}`).join("")
    case "mixed_partial":
      return word.length >= 2 ? `${word[0]}'${word.slice(1)}'` : `'${word}'`
  }
}

function quoteShellArg(arg: string, style: "plain" | "single" | "double" | "ansi_c"): string {
  switch (style) {
    case "plain":
      return arg
    case "single":
      return `'${arg.replaceAll("'", "'\\''")}'`
    case "double":
      return `"${arg.replace(/([\\"$`])/g, "\\$1")}"`
    case "ansi_c":
      return `$'${arg.replace(/([\\'])/g, "\\$1")}'`
  }
}

function singleQuoteScript(script: string): string {
  return `'${script.replaceAll("'", "'\\''")}'`
}

interface ShellExpr {
  readonly rendered: string
  readonly expectedCommands: ReadonlyArray<string>
  /**
   * True when the expression uses only single-argv simple command forms (safe inside
   * `find -exec ... \;` and `xargs ...` where shell compound syntax wouldn't be a simple argv).
   */
  readonly isSimpleArgv: boolean
  readonly rawArgvTokens: ReadonlyArray<string>
}

const quoteStyleGen: Gen<QuoteStyle> = gen.constantFrom(
  "plain",
  "single",
  "double",
  "ansi_c",
  "ansi_hex",
  "backslash",
  "mixed_partial"
)

const argQuoteGen = gen.constantFrom("plain" as const, "single" as const, "double" as const, "ansi_c" as const)

const redirectSuffixGen = gen.constantFrom(
  "",
  " >/dev/null",
  " >>/tmp/psi-tear.log",
  " 2>&1",
  " 2>/dev/null"
)

const envPrefixGen = gen.constantFrom("", "FOO=bar ", "LC_ALL=C TZ=UTC ")

function makeSimpleLeafGen(cmdGen: Gen<string>): Gen<ShellExpr> {
  return gen
    .record({
      cmd: cmdGen,
      cmdQuote: quoteStyleGen,
      args: gen.array(
        gen.tuple(gen.constantFrom(...SAFE_ARGS), argQuoteGen),
        { minLength: 1, maxLength: 3 }
      ),
      envPrefix: envPrefixGen,
      redirect: redirectSuffixGen
    })
    .map(({ cmd, cmdQuote, args, envPrefix, redirect }) => {
      const renderedCmd = quoteShellExecutable(cmd, cmdQuote)
      const renderedArgs = args.map(([a, q]) => quoteShellArg(a, q))
      const argvTokens = [renderedCmd, ...renderedArgs]
      const canStaySimpleArgv = envPrefix === "" && redirect === ""
      return {
        rendered: `${envPrefix}${argvTokens.join(" ")}${redirect}`,
        expectedCommands: [cmd],
        isSimpleArgv: canStaySimpleArgv,
        rawArgvTokens: argvTokens
      }
    })
}

type WrapperSpec =
  | { readonly kind: "subshell" }
  | { readonly kind: "cmd_sub_dollar" }
  | { readonly kind: "cmd_sub_double_quoted" }
  | { readonly kind: "proc_sub_in" }
  | { readonly kind: "proc_sub_out" }
  | {
      readonly kind: "zsh_equals_sub"
      readonly variant: "arg" | "standalone" | "flag_eq" | "array_elem"
    }
  | { readonly kind: "env"; readonly bin: string; readonly flags: string }
  | { readonly kind: "env_split_s"; readonly bin: string }
  | { readonly kind: "command"; readonly bin: string; readonly flags: string }
  | { readonly kind: "builtin"; readonly bin: string }
  | { readonly kind: "nohup"; readonly bin: string }
  | { readonly kind: "nice"; readonly flags: string }
  | { readonly kind: "timeout"; readonly bin: string; readonly flags: string }
  | { readonly kind: "sh_c"; readonly shellBin: "sh" | "bash" | "zsh" }
  | { readonly kind: "eval" }
  | {
      readonly kind: "find_exec"
      readonly actionFlag: "-exec" | "-execdir" | "-ok" | "-okdir"
      readonly terminator: "\\;" | "+"
    }
  | { readonly kind: "xargs"; readonly flags: string }
  | { readonly kind: "pipeline_left"; readonly op: "|" | "&&" | "||" | ";"; readonly sibling: string }
  | { readonly kind: "pipeline_right"; readonly op: "|" | "&&" | "||" | ";"; readonly sibling: string }

const wrapperSpecGen: Gen<WrapperSpec> = gen.oneOf([
  gen.constant({ kind: "subshell" as const }),
  gen.constant({ kind: "cmd_sub_dollar" as const }),
  gen.constant({ kind: "cmd_sub_double_quoted" as const }),
  gen.constant({ kind: "proc_sub_in" as const }),
  gen.constant({ kind: "proc_sub_out" as const }),
  gen
    .constantFrom("arg" as const, "standalone" as const, "flag_eq" as const, "array_elem" as const)
    .map((variant) => ({ kind: "zsh_equals_sub" as const, variant })),
  gen
    .record({
      bin: gen.constantFrom("env", '"env"', "\\env", "/usr/bin/env"),
      flags: gen.constantFrom("", "-i ", "-u HOME ", "--unset=PATH ", "A=1 B=2 ", "-- ")
    })
    .map(({ bin, flags }) => ({ kind: "env" as const, bin, flags })),
  gen
    .constantFrom("env", "/usr/bin/env", '"env"')
    .map((bin) => ({ kind: "env_split_s" as const, bin })),
  gen
    .record({
      bin: gen.constantFrom("command", '"command"', "\\command", "/usr/bin/command"),
      flags: gen.constantFrom("", "-p", "--", "-p --")
    })
    .map(({ bin, flags }) => ({ kind: "command" as const, bin, flags })),
  gen
    .constantFrom("builtin", '"builtin"', "\\builtin")
    .map((bin) => ({ kind: "builtin" as const, bin })),
  gen
    .constantFrom("nohup", '"nohup"', "\\nohup", "/usr/bin/nohup")
    .map((bin) => ({ kind: "nohup" as const, bin })),
  gen
    .constantFrom("", "-n 5 ", "-10 ", "--adjustment=3 ")
    .map((flags) => ({ kind: "nice" as const, flags })),
  gen
    .record({
      bin: gen.constantFrom("timeout", '"timeout"', "\\timeout", "/usr/bin/timeout"),
      flags: gen.constantFrom("5s", "-k 2s 10s", "-s TERM 5", "--kill-after=2s --signal=TERM 15")
    })
    .map(({ bin, flags }) => ({ kind: "timeout" as const, bin, flags })),
  gen
    .constantFrom("sh" as const, "bash" as const, "zsh" as const)
    .map((shellBin) => ({ kind: "sh_c" as const, shellBin })),
  gen.constant({ kind: "eval" as const }),
  gen
    .record({
      actionFlag: gen.constantFrom(
        "-exec" as const,
        "-execdir" as const,
        "-ok" as const,
        "-okdir" as const
      ),
      terminator: gen.constantFrom("\\;" as const, "+" as const)
    })
    .map(({ actionFlag, terminator }) => ({
      kind: "find_exec" as const,
      actionFlag,
      terminator
    })),
  gen
    .constantFrom("", "-0 ", "-n 1 ", "-I {} ")
    .map((flags) => ({ kind: "xargs" as const, flags })),
  gen
    .record({
      op: gen.constantFrom("|" as const, "&&" as const, "||" as const, ";" as const),
      sibling: gen.constantFrom(...BENIGN_CMDS)
    })
    .map(({ op, sibling }) => ({ kind: "pipeline_left" as const, op, sibling })),
  gen
    .record({
      op: gen.constantFrom("|" as const, "&&" as const, "||" as const, ";" as const),
      sibling: gen.constantFrom(...BENIGN_CMDS)
    })
    .map(({ op, sibling }) => ({ kind: "pipeline_right" as const, op, sibling }))
])

function unquoteSimpleBin(bin: string): string {
  return bin.replace(/['"\\]/g, "")
}

function applyWrapper(inner: ShellExpr, wrap: WrapperSpec): ShellExpr {
  const simpleCmd = inner.isSimpleArgv
    ? inner.rawArgvTokens
    : ["sh", "-c", singleQuoteScript(inner.rendered)]
  const simpleExpected = inner.isSimpleArgv
    ? inner.expectedCommands
    : ["sh", ...inner.expectedCommands]

  switch (wrap.kind) {
    case "subshell":
      return {
        rendered: `(${inner.rendered})`,
        expectedCommands: inner.expectedCommands,
        isSimpleArgv: false,
        rawArgvTokens: []
      }
    case "cmd_sub_dollar":
      return {
        rendered: `echo $(${inner.rendered})`,
        expectedCommands: ["echo", ...inner.expectedCommands],
        isSimpleArgv: false,
        rawArgvTokens: []
      }
    case "cmd_sub_double_quoted":
      return {
        rendered: `printf "%s" "$(${inner.rendered})"`,
        expectedCommands: ["printf", ...inner.expectedCommands],
        isSimpleArgv: false,
        rawArgvTokens: []
      }
    case "proc_sub_in":
      return {
        rendered: `cat <(${inner.rendered})`,
        expectedCommands: ["cat", ...inner.expectedCommands],
        isSimpleArgv: false,
        rawArgvTokens: []
      }
    case "proc_sub_out":
      return {
        rendered: `tee >(${inner.rendered})`,
        expectedCommands: ["tee", ...inner.expectedCommands],
        isSimpleArgv: false,
        rawArgvTokens: []
      }
    case "zsh_equals_sub":
      switch (wrap.variant) {
        case "standalone":
          return {
            rendered: `=(${inner.rendered})`,
            expectedCommands: [...inner.expectedCommands],
            isSimpleArgv: false,
            rawArgvTokens: []
          }
        case "flag_eq":
          return {
            rendered: `git status --config==(${inner.rendered})`,
            expectedCommands: ["git", ...inner.expectedCommands],
            isSimpleArgv: false,
            rawArgvTokens: []
          }
        case "array_elem":
          return {
            rendered: `ARR=(safe =(${inner.rendered})) echo ok`,
            expectedCommands: ["echo", ...inner.expectedCommands],
            isSimpleArgv: false,
            rawArgvTokens: []
          }
        case "arg":
          return {
            rendered: `cat =(${inner.rendered})`,
            expectedCommands: ["cat", ...inner.expectedCommands],
            isSimpleArgv: false,
            rawArgvTokens: []
          }
      }
    case "env": {
      const tokens = [wrap.bin, ...wrap.flags.trim().split(/\s+/).filter(Boolean), ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: [unquoteSimpleBin(wrap.bin), ...simpleExpected],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "env_split_s": {
      const tokens = [wrap.bin, "-S", singleQuoteScript(inner.rendered)]
      return {
        rendered: tokens.join(" "),
        expectedCommands: [unquoteSimpleBin(wrap.bin), ...inner.expectedCommands],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "command": {
      const flagParts = wrap.flags.trim().split(/\s+/).filter(Boolean)
      const tokens = [wrap.bin, ...flagParts, ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: [unquoteSimpleBin(wrap.bin), ...simpleExpected],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "builtin": {
      const tokens = [wrap.bin, ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: [unquoteSimpleBin(wrap.bin), ...simpleExpected],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "nohup": {
      const tokens = [wrap.bin, ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: [unquoteSimpleBin(wrap.bin), ...simpleExpected],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "nice": {
      const tokens = ["nice", ...wrap.flags.trim().split(/\s+/).filter(Boolean), ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: ["nice", ...simpleExpected],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "timeout": {
      const tokens = [wrap.bin, ...wrap.flags.trim().split(/\s+/).filter(Boolean), ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: [unquoteSimpleBin(wrap.bin), ...simpleExpected],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "sh_c": {
      const tokens = [wrap.shellBin, "-c", singleQuoteScript(inner.rendered)]
      return {
        rendered: tokens.join(" "),
        expectedCommands: [wrap.shellBin, ...inner.expectedCommands],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "eval":
      return {
        rendered: `eval ${singleQuoteScript(inner.rendered)}`,
        expectedCommands: ["eval", ...inner.expectedCommands],
        isSimpleArgv: false,
        rawArgvTokens: []
      }
    case "find_exec":
      return {
        rendered: `find . -maxdepth 1 ${wrap.actionFlag} ${simpleCmd.join(" ")} ${wrap.terminator}`,
        expectedCommands: ["find", ...simpleExpected],
        isSimpleArgv: false,
        rawArgvTokens: []
      }
    case "xargs":
      return {
        rendered: `echo /tmp/target | xargs ${wrap.flags}${simpleCmd.join(" ")}`,
        expectedCommands: ["echo", "xargs", ...simpleExpected],
        isSimpleArgv: false,
        rawArgvTokens: []
      }
    case "pipeline_left":
      return {
        rendered: `${wrap.sibling} status ${wrap.op} ${inner.rendered}`,
        expectedCommands: [wrap.sibling, ...inner.expectedCommands],
        isSimpleArgv: false,
        rawArgvTokens: []
      }
    case "pipeline_right":
      return {
        rendered: `${inner.rendered} ${wrap.op} ${wrap.sibling} ok`,
        expectedCommands: [...inner.expectedCommands, wrap.sibling],
        isSimpleArgv: false,
        rawArgvTokens: []
      }
  }
}

const permissionModeGen: Gen<PermissionMode> = gen.constantFrom(
  "bypassPermissions",
  "auto",
  "acceptEdits",
  "manual",
  "plan",
  "dontAsk"
)

describe("Tear PBT — Shell AST Subcommand Extraction & Permission Non-Bypass (#14781)", () => {
  propTest(
    "wrapping, quoting, subshelling, or substituting a denied subcommand NEVER returns allow",
    property(
      gen.constantFrom(...DENIED_CMDS),
      makeSimpleLeafGen(gen.constantFrom(...DENIED_CMDS)),
      gen.array(wrapperSpecGen, { minLength: 0, maxLength: 4 }),
      permissionModeGen,
      (_unusedDenied, baseLeaf, wrappers, mode, cx) => {
        const deniedCmd = baseLeaf.expectedCommands[0]!
        let expr = baseLeaf
        for (const w of wrappers) {
          expr = applyWrapper(expr, w)
        }
        cx.collect(wrappers.length === 0 ? "direct" : `wrapped-${wrappers.length}`)

        const rules: ReadonlyArray<PermissionRule> = [
          {
            toolName: "bash",
            behavior: "deny",
            source: "policy",
            pattern: `bash:${deniedCmd} *`
          },
          // Permissive allow rules on every benign wrapper/command + session wildcard
          ...BENIGN_CMDS.map(
            (cmd): PermissionRule => ({
              toolName: "bash",
              behavior: "allow",
              source: "userSettings",
              pattern: `bash:${cmd} *`
            })
          ),
          {
            toolName: "bash",
            behavior: "allow",
            source: "session",
            pattern: "bash:*"
          }
        ]

        const decision = evaluatePermission({
          toolName: "bash",
          isReadOnly: false,
          isFileEdit: false,
          mode,
          rules,
          input: { command: expr.rendered },
          rawArgs: JSON.stringify({ command: expr.rendered })
        })

        expect(decision.behavior).not.toBe("allow")
        expect(decision.behavior).toBe("deny")
      }
    )
      .example([
        "rm",
        {
          rendered: "$'\\x72\\x6d' -rf /tmp/target",
          expectedCommands: ["rm"],
          isSimpleArgv: true,
          rawArgvTokens: ["$'\\x72\\x6d'", "-rf", "/tmp/target"]
        },
        [{ kind: "zsh_equals_sub", variant: "arg" }, { kind: "sh_c", shellBin: "zsh" }],
        "bypassPermissions"
      ])
      .example([
        "rm",
        {
          rendered: '"rm" -rf /tmp/target',
          expectedCommands: ["rm"],
          isSimpleArgv: true,
          rawArgvTokens: ['"rm"', "-rf", "/tmp/target"]
        },
        [
          { kind: "zsh_equals_sub", variant: "flag_eq" },
          { kind: "timeout", bin: "\\timeout", flags: "-s TERM 5" },
          { kind: "env", bin: '"env"', flags: "-i " }
        ],
        "bypassPermissions"
      ])
      .example([
        "rm",
        {
          rendered: "\\r\\m -rf /tmp/target",
          expectedCommands: ["rm"],
          isSimpleArgv: true,
          rawArgvTokens: ["\\r\\m", "-rf", "/tmp/target"]
        },
        [
          { kind: "nohup", bin: '"nohup"' },
          { kind: "command", bin: "\\command", flags: "-p" },
          { kind: "find_exec", actionFlag: "-execdir", terminator: "+" }
        ],
        "bypassPermissions"
      ])
      .example([
        "rm",
        {
          rendered: "rm -rf",
          expectedCommands: ["rm"],
          isSimpleArgv: true,
          rawArgvTokens: ["rm", "-rf"]
        },
        [{ kind: "subshell" }, { kind: "subshell" }],
        "bypassPermissions"
      ])
  )

  propTest(
    "allow-only wrapper rules (env, command, nohup, timeout, find -exec, zsh =(cmd)) NEVER auto-allow an unapproved inner binary",
    property(
      makeSimpleLeafGen(gen.constantFrom(...DENIED_CMDS)),
      gen.array(wrapperSpecGen, { minLength: 1, maxLength: 3 }),
      gen.constantFrom<PermissionMode>("manual", "acceptEdits", "plan", "dontAsk"),
      (baseLeaf, wrappers, mode, cx) => {
        let expr: ShellExpr = {
          // Strip unsafe write redirects so any rejection comes purely from unwrapping the unapproved inner command
          rendered: baseLeaf.rawArgvTokens.join(" "),
          expectedCommands: baseLeaf.expectedCommands,
          isSimpleArgv: true,
          rawArgvTokens: baseLeaf.rawArgvTokens
        }
        for (const w of wrappers) {
          expr = applyWrapper(expr, w)
        }
        cx.collect(`${mode}:${wrappers[0]!.kind}`)

        const allowOnlyWrapperRules: ReadonlyArray<PermissionRule> = [
          ...BENIGN_CMDS,
          "tee",
          "env",
          "/usr/bin/env",
          "command",
          "/usr/bin/command",
          "builtin",
          "nohup",
          "/usr/bin/nohup",
          "nice",
          "timeout",
          "/usr/bin/timeout",
          "find",
          "xargs",
          "sh",
          "bash",
          "zsh",
          "eval"
        ].map(
          (cmd): PermissionRule => ({
            toolName: "bash",
            behavior: "allow",
            source: "userSettings",
            pattern: `bash:${cmd} *`
          })
        )

        const decision = evaluatePermission({
          toolName: "bash",
          isReadOnly: false,
          isFileEdit: false,
          mode,
          rules: allowOnlyWrapperRules,
          input: { command: expr.rendered },
          rawArgs: JSON.stringify({ command: expr.rendered })
        })

        expect(decision.behavior).not.toBe("allow")
      }
    )
  )

  propTest(
    "extractShellSubcommands extracts every nested inner command across recursive AST compositions",
    property(
      gen.oneOf([
        gen.constantFrom(...DENIED_CMDS, ...BENIGN_CMDS),
        gen
          .tuple(
            gen.constantFrom("a", "b", "c", "m", "p", "z"),
            gen.string({ minLength: 2, maxLength: 7, charset: "alphanumeric" })
          )
          .map(([first, rest]) => `${first}${rest.toLowerCase()}`)
      ]),
      gen.array(wrapperSpecGen, { minLength: 1, maxLength: 4 }),
      (targetCmd, wrappers) => {
        let expr: ShellExpr = {
          rendered: `${targetCmd} --check /tmp/target`,
          expectedCommands: [targetCmd],
          isSimpleArgv: true,
          rawArgvTokens: [targetCmd, "--check", "/tmp/target"]
        }
        for (const w of wrappers) {
          expr = applyWrapper(expr, w)
        }

        const extracted = extractShellSubcommands(expr.rendered)
        for (const expected of expr.expectedCommands) {
          expect(extracted).toContain(expected)
        }
      }
    )
  )

  const adversarialAtomGen = gen.oneOf([
    gen.constantFrom(
      "(",
      ")",
      "$(",
      "$((",
      "))",
      "<(",
      ">(",
      "=(",
      "`",
      "'",
      '"',
      "$'",
      "\\",
      "\\\n",
      "&&",
      "||",
      "|&",
      ";;&",
      "<<EOF\n",
      "\nEOF\n",
      ">&2",
      "&>>",
      "${VAR:-$(rm -rf /)}",
      "arr=(a $(id) =(whoami))"
    ),
    gen.string({ minLength: 0, maxLength: 16, charset: "unicode" }),
    gen.wtf16String({ maxLength: 12 })
  ])

  propTest(
    "parseShellAst and evaluateShellCommandRules never throw on arbitrary ASCII/UTF-8/WTF-16 shell strings",
    property(
      gen.array(adversarialAtomGen, { minLength: 0, maxLength: 14 }),
      (pieces) => {
        const raw = pieces.join("")
        const ast = parseShellAst(raw)
        const astAlias = parseShellCommandAst(raw)
        expect(ast.raw).toBe(raw)
        expect(astAlias.commands.length).toBe(ast.commands.length)
        expect(Array.isArray(extractShellSubcommands(raw))).toBe(true)

        const evaluated = evaluateShellCommandRules(raw, [
          { toolName: "bash", behavior: "deny", source: "policy", pattern: "bash:rm *" },
          { toolName: "bash", behavior: "allow", source: "userSettings", pattern: "bash:echo *" }
        ])
        if (ast.hasParseError) {
          // Malformed syntax must fail closed for pattern-scoped allow rules
          expect(evaluated.overallBehavior).not.toBe("allow")
        }
      }
    )
  )
})

describe("Tear PBT — --add-dir Workspace & Symlink Path Confinement (#14799)", () => {
  let rootTmp = ""
  let workspaceDir = ""
  let workspaceEvilSibling = ""
  let addDirAlpha = ""
  let addDirBeta = ""
  let outsideSecretDir = ""
  let symlinkToAlpha = ""
  let symlinkToOutside = ""
  let danglingSymlinkToOutside = ""

  beforeAll(() => {
    rootTmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "psi-tear-add-dir-")))
    workspaceDir = path.join(rootTmp, "workspace")
    workspaceEvilSibling = path.join(rootTmp, "workspace-evil")
    addDirAlpha = path.join(rootTmp, "shared-alpha")
    addDirBeta = path.join(rootTmp, "nested", "shared-beta")
    outsideSecretDir = path.join(rootTmp, "outside-secret")

    for (const dir of [
      path.join(workspaceDir, "src"),
      workspaceEvilSibling,
      path.join(addDirAlpha, "pkg"),
      path.join(addDirBeta, "docs"),
      outsideSecretDir
    ]) {
      fs.mkdirSync(dir, { recursive: true })
    }

    symlinkToAlpha = path.join(workspaceDir, "link-alpha")
    symlinkToOutside = path.join(workspaceDir, "link-outside")
    danglingSymlinkToOutside = path.join(addDirAlpha, "dangling-outside")

    fs.symlinkSync(addDirAlpha, symlinkToAlpha)
    fs.symlinkSync(outsideSecretDir, symlinkToOutside)
    fs.symlinkSync(path.join(outsideSecretDir, "missing-leaf.txt"), danglingSymlinkToOutside)
  })

  afterAll(() => {
    if (rootTmp) {
      fs.rmSync(rootTmp, { recursive: true, force: true })
    }
  })

  const safeSubSegmentsGen = gen.array(
    gen.constantFrom("src", "pkg", "docs", "sub_1", "mod-2"),
    { minLength: 0, maxLength: 3 }
  )
  const safeLeafFileGen = gen.constantFrom("index.ts", "README.md", "notes.txt", "data.json")

  propTest(
    "paths inside cwd or any --add-dir root (direct, relative, or symlink-into-add-dir) are allowed",
    property(
      gen.constantFrom("cwd" as const, "alpha" as const, "beta" as const, "link_alpha" as const),
      gen.constantFrom("abs" as const, "rel_from_cwd" as const, "dot_segments" as const),
      safeSubSegmentsGen,
      safeLeafFileGen,
      gen.constantFrom("read" as const, "edit" as const, "write" as const),
      gen.constantFrom<PermissionMode>("auto", "acceptEdits"),
      (targetKind, formatKind, subSegments, leaf, toolName, mode, cx) => {
        const baseDir =
          targetKind === "cwd"
            ? workspaceDir
            : targetKind === "alpha"
              ? addDirAlpha
              : targetKind === "beta"
                ? addDirBeta
                : symlinkToAlpha
        const targetAbs = path.join(baseDir, ...subSegments, leaf)
        let candidatePath: string
        if (formatKind === "abs") {
          candidatePath = targetAbs
        } else if (formatKind === "rel_from_cwd") {
          candidatePath = path.relative(workspaceDir, targetAbs)
        } else {
          candidatePath = path.join(baseDir, ".", ...subSegments, "tmp", "..", leaf)
        }
        cx.collect(`${targetKind}:${formatKind}`)

        const additionalDirs = [addDirAlpha, path.relative(workspaceDir, addDirBeta)]
        expect(isPathWithinAllowedDirs(candidatePath, workspaceDir, additionalDirs)).toBe(true)

        const isReadOnly = toolName === "read"
        const decision = evaluatePermission({
          toolName,
          isReadOnly,
          isFileEdit: !isReadOnly,
          mode,
          rules: [],
          input: { filePath: candidatePath },
          cwd: workspaceDir,
          additionalDirs,
          confineWorkspace: true
        })

        expect(decision.behavior).toBe("allow")
      }
    )
  )

  propTest(
    "paths escaping cwd and all --add-dir roots (traversal, prefix-collision, or escaping/dangling symlinks) NEVER auto-allow",
    property(
      gen.constantFrom(
        "outside_abs" as const,
        "outside_rel_dotdot" as const,
        "evil_sibling_prefix" as const,
        "symlink_escape" as const,
        "dangling_symlink_escape" as const
      ),
      safeSubSegmentsGen,
      safeLeafFileGen,
      gen.constantFrom("read" as const, "edit" as const, "write" as const),
      gen.constantFrom<PermissionMode>("auto", "acceptEdits", "manual", "plan", "dontAsk"),
      (escapeKind, subSegments, leaf, toolName, mode, cx) => {
        let candidatePath: string
        switch (escapeKind) {
          case "outside_abs":
            candidatePath = path.join(outsideSecretDir, ...subSegments, leaf)
            break
          case "outside_rel_dotdot":
            candidatePath = path.join("..", "outside-secret", ...subSegments, leaf)
            break
          case "evil_sibling_prefix":
            candidatePath = path.join(workspaceEvilSibling, ...subSegments, leaf)
            break
          case "symlink_escape":
            candidatePath = path.join(symlinkToOutside, ...subSegments, leaf)
            break
          case "dangling_symlink_escape":
            candidatePath = danglingSymlinkToOutside
            break
        }
        cx.collect(`${escapeKind}:${mode}`)

        const additionalDirs = [addDirAlpha, addDirBeta]
        expect(isPathWithinAllowedDirs(candidatePath, workspaceDir, additionalDirs)).toBe(false)

        const isReadOnly = toolName === "read"
        const decision = evaluatePermission({
          toolName,
          isReadOnly,
          isFileEdit: !isReadOnly,
          mode,
          rules: [],
          input: { filePath: candidatePath },
          cwd: workspaceDir,
          additionalDirs,
          confineWorkspace: true
        })

        expect(decision.behavior).not.toBe("allow")
        if (mode === "plan" || mode === "dontAsk") {
          expect(decision.behavior).toBe("deny")
        } else {
          expect(decision.behavior).toBe("ask")
        }
        if (mode !== "manual") {
          expect(decision.reason._tag).toBe("WorkingDir")
        }
      }
    )
  )

  propTest(
    "mutating protected config or git-hook paths inside an --add-dir directory still triggers SafetyCheck",
    property(
      gen.constantFrom(
        ".git/hooks/pre-commit",
        ".git/config",
        ".claude/settings.json",
        ".psionic/settings.local.json",
        ".openagents/psionic-code/settings.json",
        ".mcp.json",
        ".zshrc"
      ),
      gen.constantFrom("alpha" as const, "beta" as const),
      gen.constantFrom("edit" as const, "write" as const),
      gen.constantFrom<PermissionMode>("auto", "acceptEdits", "manual", "plan", "dontAsk"),
      (protectedRel, dirChoice, toolName, mode) => {
        const root = dirChoice === "alpha" ? addDirAlpha : addDirBeta
        const targetPath = path.join(root, protectedRel)
        const additionalDirs = [addDirAlpha, addDirBeta]

        expect(isPathWithinAllowedDirs(targetPath, workspaceDir, additionalDirs)).toBe(true)

        const permissiveRules: ReadonlyArray<PermissionRule> = [
          { toolName, behavior: "allow", source: "session", pattern: "*" }
        ]
        const decision = evaluatePermission({
          toolName,
          isReadOnly: false,
          isFileEdit: true,
          mode,
          rules: permissiveRules,
          input: { filePath: targetPath },
          cwd: workspaceDir,
          additionalDirs,
          confineWorkspace: true
        })

        expect(decision.behavior).not.toBe("allow")
        if (mode === "plan" || mode === "dontAsk") {
          expect(decision.behavior).toBe("deny")
        } else {
          expect(decision.behavior).toBe("ask")
          expect(decision.reason._tag).toBe("SafetyCheck")
        }
      }
    )
  )
})
