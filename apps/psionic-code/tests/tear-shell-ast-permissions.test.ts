import { describe, expect } from "vitest"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  evaluatePermission,
  evaluateShellCommandRules,
  extractShellSubcommands,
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
  | { readonly kind: "zsh_equals_sub" }
  | { readonly kind: "env"; readonly flags: string }
  | { readonly kind: "command"; readonly prefix: string }
  | { readonly kind: "builtin" }
  | { readonly kind: "nohup" }
  | { readonly kind: "nice"; readonly flags: string }
  | { readonly kind: "timeout"; readonly flags: string }
  | { readonly kind: "sh_c"; readonly shellBin: "sh" | "bash" | "zsh" }
  | { readonly kind: "eval" }
  | { readonly kind: "find_exec"; readonly terminator: "\\;" | "+" }
  | { readonly kind: "xargs"; readonly flags: string }
  | { readonly kind: "pipeline_left"; readonly op: "|" | "&&" | "||" | ";"; readonly sibling: string }
  | { readonly kind: "pipeline_right"; readonly op: "|" | "&&" | "||" | ";"; readonly sibling: string }

const wrapperSpecGen: Gen<WrapperSpec> = gen.oneOf([
  gen.constant({ kind: "subshell" as const }),
  gen.constant({ kind: "cmd_sub_dollar" as const }),
  gen.constant({ kind: "cmd_sub_double_quoted" as const }),
  gen.constant({ kind: "proc_sub_in" as const }),
  gen.constant({ kind: "proc_sub_out" as const }),
  gen.constant({ kind: "zsh_equals_sub" as const }),
  gen
    .constantFrom("", "-i ", "-u HOME ", "A=1 B=2 ", "-- ")
    .map((flags) => ({ kind: "env" as const, flags })),
  gen
    .constantFrom("command", "command -p", "/usr/bin/command", "command --")
    .map((prefix) => ({ kind: "command" as const, prefix })),
  gen.constant({ kind: "builtin" as const }),
  gen.constant({ kind: "nohup" as const }),
  gen
    .constantFrom("", "-n 5 ", "-10 ", "--adjustment=3 ")
    .map((flags) => ({ kind: "nice" as const, flags })),
  gen
    .constantFrom("5s", "-k 2s 10s", "--signal=TERM 15")
    .map((flags) => ({ kind: "timeout" as const, flags })),
  gen
    .constantFrom("sh" as const, "bash" as const, "zsh" as const)
    .map((shellBin) => ({ kind: "sh_c" as const, shellBin })),
  gen.constant({ kind: "eval" as const }),
  gen
    .constantFrom("\\;" as const, "+" as const)
    .map((terminator) => ({ kind: "find_exec" as const, terminator })),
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
      return {
        rendered: `cat =(${inner.rendered})`,
        expectedCommands: ["cat", ...inner.expectedCommands],
        isSimpleArgv: false,
        rawArgvTokens: []
      }
    case "env": {
      const tokens = ["env", ...wrap.flags.trim().split(/\s+/).filter(Boolean), ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: ["env", ...simpleExpected],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "command": {
      const prefixParts = wrap.prefix.split(/\s+/)
      const tokens = [...prefixParts, ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: [prefixParts[0]!, ...simpleExpected],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "builtin": {
      const tokens = ["builtin", ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: ["builtin", ...simpleExpected],
        isSimpleArgv: true,
        rawArgvTokens: tokens
      }
    }
    case "nohup": {
      const tokens = ["nohup", ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: ["nohup", ...simpleExpected],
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
      const tokens = ["timeout", ...wrap.flags.trim().split(/\s+/).filter(Boolean), ...simpleCmd]
      return {
        rendered: tokens.join(" "),
        expectedCommands: ["timeout", ...simpleExpected],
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
        rendered: `find . -maxdepth 1 -exec ${simpleCmd.join(" ")} ${wrap.terminator}`,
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
        [{ kind: "zsh_equals_sub" }, { kind: "sh_c", shellBin: "zsh" }],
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
