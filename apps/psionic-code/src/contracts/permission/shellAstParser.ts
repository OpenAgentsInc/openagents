import type {
  ParsedShellAst,
  ParsedShellCommand,
  ShellCommandOrigin,
  ShellOperator
} from "./schemasAndTypes.ts"
import {
  MAX_SHELL_PARSE_DEPTH,
  createMutableCommand,
  emitDerivedSubcommands,
  extractSubstitutionsFromArrayLiteral,
  extractSubstitutionsFromExpandableText,
  finalizeSimpleCommandWithWords,
  hasSeenCommandWordInPrefix,
  isWhitespaceChar,
  isWordBoundaryDelimiter,
  scanBacktick,
  scanBalancedParens,
  scanDoubleParenConstruct,
  setParseError,
  type MutableShellCommand,
  type PendingHeredoc,
  type ShellParseState
} from "./shellLexerAndDerived.ts"

export function parseShellSegment(
  src: string,
  origin: ShellCommandOrigin,
  state: ShellParseState,
  depth: number
): void {
  if (depth > MAX_SHELL_PARSE_DEPTH) {
    setParseError(state, "Maximum shell nesting depth exceeded")
    return
  }

  let i = 0
  let current: MutableShellCommand | undefined
  let nextPrecededBy: ShellOperator | undefined
  let caseDepth = 0
  const pendingHeredocs: Array<PendingHeredoc> = []

  const ensureCmd = (): MutableShellCommand => {
    if (!current) {
      current = createMutableCommand(origin, nextPrecededBy)
      nextPrecededBy = undefined
    }
    return current
  }

  const flushCmd = (): void => {
    if (!current) return
    if (
      current.words.length >= 3 &&
      current.words[0]!.unquoted === "case" &&
      current.words.some((w, idx) => idx >= 2 && w.unquoted === "in")
    ) {
      caseDepth += 1
    }
    const finalizedRes = finalizeSimpleCommandWithWords(current)
    if (finalizedRes) {
      state.commands.push(finalizedRes.finalized)
      emitDerivedSubcommands(
        finalizedRes.execWords,
        finalizedRes.finalized.origin,
        state,
        depth + 1,
        parseShellSegment
      )
    }
    current = undefined
  }

  const readSingleToken = (): {
    readonly raw: string
    readonly unquoted: string
    readonly hadQuotes: boolean
  } => {
    while (i < src.length && isWhitespaceChar(src[i])) {
      i += 1
    }
    let rawTok = ""
    let unquotedTok = ""
    let hadQuotes = false
    while (i < src.length && !isWordBoundaryDelimiter(src[i])) {
      const ch = src[i]!
      if (ch === "\\") {
        if (i + 1 >= src.length) {
          setParseError(state, "Trailing unescaped backslash")
          rawTok += ch
          unquotedTok += ch
          i += 1
          break
        }
        const next = src[i + 1]!
        if (next === "\n") {
          i += 2
          continue
        }
        hadQuotes = true
        rawTok += ch + next
        unquotedTok += next
        i += 2
        continue
      }
      if (ch === "'") {
        hadQuotes = true
        const close = src.indexOf("'", i + 1)
        if (close === -1) {
          setParseError(state, "Unterminated single quote")
          rawTok += src.slice(i)
          unquotedTok += src.slice(i + 1)
          i = src.length
          break
        }
        const inner = src.slice(i + 1, close)
        rawTok += `'${inner}'`
        unquotedTok += inner
        i = close + 1
        continue
      }
      if (ch === "$" && src[i + 1] === "'") {
        hadQuotes = true
        const start = i
        i += 2
        let closedAnsi = false
        let inner = ""
        while (i < src.length) {
          const ach = src[i]!
          if (ach === "\\") {
            if (i + 1 >= src.length) {
              i += 1
              break
            }
            const nxt = src[i + 1]!
            i += 2
            if (nxt === "a") inner += "\x07"
            else if (nxt === "b") inner += "\b"
            else if (nxt === "e" || nxt === "E") inner += "\x1b"
            else if (nxt === "f") inner += "\f"
            else if (nxt === "n") inner += "\n"
            else if (nxt === "r") inner += "\r"
            else if (nxt === "t") inner += "\t"
            else if (nxt === "v") inner += "\v"
            else if (nxt === "\\" || nxt === "'" || nxt === '"' || nxt === "?") inner += nxt
            else if (nxt === "x") {
              const hex = /^[0-9a-fA-F]{1,2}/.exec(src.slice(i))?.[0] ?? ""
              if (hex.length > 0) {
                inner += String.fromCodePoint(Number.parseInt(hex, 16))
                i += hex.length
              } else {
                inner += "x"
              }
            } else if (nxt === "u" || nxt === "U") {
              const maxHex = nxt === "u" ? 4 : 8
              const hex = new RegExp(`^[0-9a-fA-F]{1,${maxHex}}`).exec(src.slice(i))?.[0] ?? ""
              if (hex.length > 0) {
                const cp = Number.parseInt(hex, 16)
                inner += cp <= 0x10ffff ? String.fromCodePoint(cp) : "\ufffd"
                i += hex.length
              } else {
                inner += nxt
              }
            } else if (nxt >= "0" && nxt <= "7") {
              const restOct = /^[0-7]{0,2}/.exec(src.slice(i))?.[0] ?? ""
              inner += String.fromCodePoint(Number.parseInt(nxt + restOct, 8) & 0xff)
              i += restOct.length
            } else {
              inner += nxt
            }
            continue
          }
          if (ach === "'") {
            i += 1
            closedAnsi = true
            break
          }
          inner += ach
          i += 1
        }
        if (!closedAnsi) {
          setParseError(state, "Unterminated ANSI-C quote")
        }
        rawTok += src.slice(start, i)
        unquotedTok += inner
        continue
      }
      if (ch === '"') {
        hadQuotes = true
        const start = i
        i += 1
        let inner = ""
        let closedDq = false
        while (i < src.length) {
          const dch = src[i]!
          if (dch === "\\") {
            const nxt = src[i + 1]
            if (nxt === undefined) {
              setParseError(state, "Unterminated escape in double quote")
              i += 1
              break
            }
            if (nxt === "\n") {
              i += 2
              continue
            }
            inner += nxt
            i += 2
            continue
          }
          if (dch === "$" && src[i + 1] === "(") {
            if (src[i + 2] === "(") {
              const arithScan = scanDoubleParenConstruct(src, i + 3)
              if (arithScan.kind === "unterminated") {
                setParseError(state, "Unterminated arithmetic expansion $((...))")
                i = src.length
                break
              }
              if (arithScan.kind === "arithmetic") {
                const arithInner = src.slice(i + 3, arithScan.closeIndex)
                extractSubstitutionsFromExpandableText(
                  arithInner,
                  "substitution",
                  state,
                  depth + 1,
                  parseShellSegment
                )
                inner += src.slice(i, arithScan.closeIndex + 2)
                i = arithScan.closeIndex + 2
                continue
              }
            }
            const scanned = scanBalancedParens(src, i + 2)
            state.hasSubstitution = true
            if (!scanned.closed) {
              setParseError(state, "Unterminated command substitution $(...)")
              parseShellSegment(scanned.content, "substitution", state, depth + 1)
              i = scanned.nextIndex
              break
            }
            parseShellSegment(scanned.content, "substitution", state, depth + 1)
            inner += `$(${scanned.content})`
            i = scanned.nextIndex
            continue
          }
          if (dch === "`") {
            const scanned = scanBacktick(src, i + 1)
            state.hasSubstitution = true
            if (!scanned.closed) {
              setParseError(state, "Unterminated backtick command substitution")
              parseShellSegment(scanned.content, "substitution", state, depth + 1)
              i = scanned.nextIndex
              break
            }
            parseShellSegment(scanned.content, "substitution", state, depth + 1)
            inner += `\`${scanned.raw}\``
            i = scanned.nextIndex
            continue
          }
          if (dch === '"') {
            i += 1
            closedDq = true
            break
          }
          inner += dch
          i += 1
        }
        if (!closedDq) {
          setParseError(state, "Unterminated double quote")
        }
        rawTok += src.slice(start, i)
        unquotedTok += inner
        continue
      }
      if (ch === "$" && src[i + 1] === "(") {
        if (src[i + 2] === "(") {
          const arithScan = scanDoubleParenConstruct(src, i + 3)
          if (arithScan.kind === "unterminated") {
            setParseError(state, "Unterminated arithmetic expansion $((...))")
            rawTok += src.slice(i)
            unquotedTok += src.slice(i)
            i = src.length
            break
          }
          if (arithScan.kind === "arithmetic") {
            const arithInner = src.slice(i + 3, arithScan.closeIndex)
            extractSubstitutionsFromExpandableText(
              arithInner,
              "substitution",
              state,
              depth + 1,
              parseShellSegment
            )
            const slice = src.slice(i, arithScan.closeIndex + 2)
            rawTok += slice
            unquotedTok += slice
            i = arithScan.closeIndex + 2
            continue
          }
        }
        const scanned = scanBalancedParens(src, i + 2)
        state.hasSubstitution = true
        if (!scanned.closed) {
          setParseError(state, "Unterminated command substitution $(...)")
          parseShellSegment(scanned.content, "substitution", state, depth + 1)
          rawTok += src.slice(i)
          unquotedTok += src.slice(i)
          i = scanned.nextIndex
          break
        }
        parseShellSegment(scanned.content, "substitution", state, depth + 1)
        const slice = `$(${scanned.content})`
        rawTok += slice
        unquotedTok += slice
        i = scanned.nextIndex
        continue
      }
      if (ch === "`") {
        const scanned = scanBacktick(src, i + 1)
        state.hasSubstitution = true
        if (!scanned.closed) {
          setParseError(state, "Unterminated backtick command substitution")
          parseShellSegment(scanned.content, "substitution", state, depth + 1)
          rawTok += src.slice(i)
          unquotedTok += src.slice(i)
          i = scanned.nextIndex
          break
        }
        parseShellSegment(scanned.content, "substitution", state, depth + 1)
        const slice = `\`${scanned.raw}\``
        rawTok += slice
        unquotedTok += slice
        i = scanned.nextIndex
        continue
      }
      rawTok += ch
      unquotedTok += ch
      i += 1
    }
    return { raw: rawTok, unquoted: unquotedTok, hadQuotes }
  }

  const consumePendingHeredocs = (): void => {
    while (pendingHeredocs.length > 0) {
      const hd = pendingHeredocs.shift()!
      const bodyLines: Array<string> = []
      let closed = false
      while (i < src.length) {
        const nlIdx = src.indexOf("\n", i)
        const lineEnd = nlIdx === -1 ? src.length : nlIdx
        const rawLine = src.slice(i, lineEnd).replace(/\r$/, "")
        i = nlIdx === -1 ? src.length : nlIdx + 1
        const cmpLine = hd.stripTabs ? rawLine.replace(/^\t+/, "") : rawLine
        if (cmpLine === hd.delimiter) {
          closed = true
          break
        }
        bodyLines.push(rawLine)
      }
      if (!closed) {
        setParseError(state, `Unterminated heredoc <<${hd.delimiter}`)
      }
      const body = bodyLines.join("\n")
      hd.targetCmd.heredocs.push({
        delimiter: hd.delimiter,
        quoted: hd.quoted,
        stripTabs: hd.stripTabs,
        body
      })
      if (!hd.quoted && body.length > 0) {
        extractSubstitutionsFromExpandableText(body, "heredoc", state, depth + 1, parseShellSegment)
      }
    }
  }

  while (i < src.length) {
    const ch = src[i]!

    if (isWhitespaceChar(ch)) {
      if (current && current.rawParts.length > 0) {
        current.rawParts.push(" ")
      }
      i += 1
      continue
    }

    if (ch === "\\" && src[i + 1] === "\n") {
      i += 2
      continue
    }
    if (ch === "\\" && src[i + 1] === "\r" && src[i + 2] === "\n") {
      i += 3
      continue
    }

    if (ch === "\n") {
      flushCmd()
      i += 1
      if (pendingHeredocs.length > 0) {
        consumePendingHeredocs()
      }
      nextPrecededBy = "\n"
      continue
    }

    if (ch === "#") {
      const nl = src.indexOf("\n", i)
      i = nl === -1 ? src.length : nl
      continue
    }

    if ((ch === "<" || ch === ">") && src[i + 1] === "(") {
      const cmd = ensureCmd()
      const scanned = scanBalancedParens(src, i + 2)
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, `Unterminated process substitution ${ch}(...)`)
        parseShellSegment(scanned.content, "process-substitution", state, depth + 1)
        const tok = `${ch}(${scanned.content}`
        cmd.rawParts.push(tok)
        cmd.words.push({ raw: tok, unquoted: tok })
        i = scanned.nextIndex
        break
      }
      parseShellSegment(scanned.content, "process-substitution", state, depth + 1)
      const tok = `${ch}(${scanned.content})`
      cmd.rawParts.push(tok)
      cmd.words.push({ raw: tok, unquoted: tok })
      i = scanned.nextIndex
      continue
    }

    if (ch === "(") {
      if (src[i + 1] === "(") {
        const arithScan = scanDoubleParenConstruct(src, i + 2)
        if (arithScan.kind === "unterminated") {
          setParseError(state, "Unterminated arithmetic command ((...))")
          break
        }
        if (arithScan.kind === "arithmetic") {
          const arithInner = src.slice(i + 2, arithScan.closeIndex)
          extractSubstitutionsFromExpandableText(
            arithInner,
            "substitution",
            state,
            depth + 1,
            parseShellSegment
          )
          const cmd = ensureCmd()
          const tok = src.slice(i, arithScan.closeIndex + 2)
          cmd.rawParts.push(tok)
          cmd.words.push({ raw: tok, unquoted: tok })
          i = arithScan.closeIndex + 2
          continue
        }
      }
      flushCmd()
      const scanned = scanBalancedParens(src, i + 1)
      state.hasSubshell = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated subshell (...)")
        parseShellSegment(scanned.content, "subshell", state, depth + 1)
        i = scanned.nextIndex
        break
      }
      parseShellSegment(scanned.content, "subshell", state, depth + 1)
      i = scanned.nextIndex
      continue
    }

    if (ch === ")") {
      const inCaseHeader =
        current !== undefined &&
        current.words.length >= 3 &&
        current.words[0]!.unquoted === "case" &&
        current.words.some((w, idx) => idx >= 2 && w.unquoted === "in")
      if (inCaseHeader) {
        caseDepth += 1
        current = undefined
        i += 1
        continue
      }
      if (caseDepth > 0) {
        current = undefined
        i += 1
        continue
      }
      setParseError(state, "Unexpected closing parenthesis ')'")
      i += 1
      continue
    }

    if (ch === "&" && src[i + 1] === "&") {
      flushCmd()
      nextPrecededBy = "&&"
      i += 2
      continue
    }
    if (ch === "|" && src[i + 1] === "|") {
      flushCmd()
      nextPrecededBy = "||"
      i += 2
      continue
    }
    if (ch === "|" && src[i + 1] === "&") {
      flushCmd()
      nextPrecededBy = "|&"
      i += 2
      continue
    }
    if (ch === ";") {
      flushCmd()
      if (src[i + 1] === ";" && src[i + 2] === "&") {
        i += 3
      } else if (src[i + 1] === ";" || src[i + 1] === "&") {
        i += 2
      } else {
        i += 1
      }
      nextPrecededBy = ";"
      continue
    }
    if (ch === "|") {
      flushCmd()
      nextPrecededBy = "|"
      i += 1
      continue
    }
    if (ch === "&" && src[i + 1] !== ">") {
      flushCmd()
      nextPrecededBy = "&"
      i += 1
      continue
    }

    const fdMatch = /^(\d+)(<<-|<<<|<<|>>|>\||<>|>&|<&|>|<)/.exec(src.slice(i))
    const bareRedirMatch =
      !fdMatch ? /^(<<-|<<<|<<|&>>|&>|>>|>\||<>|>&|<&|>|<)/.exec(src.slice(i)) : null
    if (fdMatch || bareRedirMatch) {
      const cmd = ensureCmd()
      const fd = fdMatch ? fdMatch[1] : undefined
      const op = fdMatch ? fdMatch[2]! : bareRedirMatch![1]!
      const opLen = (fd?.length ?? 0) + op.length
      i += opLen

      if (op === "<<" || op === "<<-") {
        const delimTok = readSingleToken()
        const delimiter = delimTok.unquoted
        if (delimiter.length === 0) {
          setParseError(state, `Missing heredoc delimiter after ${op}`)
        } else {
          state.hasHeredoc = true
          pendingHeredocs.push({
            delimiter,
            quoted: delimTok.hadQuotes,
            stripTabs: op === "<<-",
            targetCmd: cmd
          })
        }
        cmd.rawParts.push(`${fd ?? ""}${op}${delimTok.raw}`)
        continue
      }

      const targetTok = readSingleToken()
      const target = targetTok.unquoted
      if (target.length === 0) {
        setParseError(state, `Missing redirect target after ${fd ?? ""}${op}`)
      }
      const isFdDup =
        (op === ">&" || op === "<&") &&
        (target === "-" || /^\d+$/.test(target))
      const isWrite =
        !isFdDup &&
        (op === ">" ||
          op === ">>" ||
          op === ">|" ||
          op === "<>" ||
          op === "&>" ||
          op === "&>>" ||
          op === ">&")
      state.hasRedirects = true
      cmd.redirects.push({
        ...(fd !== undefined ? { fd } : {}),
        operator: op,
        target,
        isWrite
      })
      cmd.rawParts.push(`${fd ?? ""}${op}${targetTok.raw.length > 0 ? ` ${targetTok.raw}` : ""}`)
      continue
    }

    if (ch === "{" && isWordBoundaryDelimiter(src[i + 1]) && (!current || current.words.length === 0)) {
      i += 1
      continue
    }
    if (ch === "}" && isWordBoundaryDelimiter(src[i + 1]) && (!current || current.words.length === 0)) {
      flushCmd()
      i += 1
      continue
    }

    const cmd = ensureCmd()
    const token = readSingleToken()
    if (token.raw.endsWith("=") && src[i] === "(") {
      const isLeadingArrayAssignment =
        /^[A-Za-z_][A-Za-z0-9_]*=$/.test(token.raw) && !hasSeenCommandWordInPrefix(cmd.words)
      const scanned = scanBalancedParens(src, i + 1)
      if (isLeadingArrayAssignment) {
        if (!scanned.closed) {
          setParseError(state, "Unterminated array literal (...)")
        }
        extractSubstitutionsFromArrayLiteral(scanned.content, state, depth + 1, parseShellSegment)
        const fullRaw = scanned.closed
          ? `${token.raw}(${scanned.content})`
          : `${token.raw}(${scanned.content}`
        const fullUnquoted = scanned.closed
          ? `${token.unquoted}(${scanned.content})`
          : `${token.unquoted}(${scanned.content}`
        cmd.rawParts.push(fullRaw)
        cmd.words.push({ raw: fullRaw, unquoted: fullUnquoted })
        i = scanned.nextIndex
        if (!scanned.closed) break
        continue
      }
      state.hasSubstitution = true
      if (!scanned.closed) {
        setParseError(state, "Unterminated process substitution =(...)")
      }
      parseShellSegment(scanned.content, "process-substitution", state, depth + 1)
      const fullRaw = scanned.closed
        ? `${token.raw}(${scanned.content})`
        : `${token.raw}(${scanned.content}`
      const fullUnquoted = scanned.closed
        ? `${token.unquoted}(${scanned.content})`
        : `${token.unquoted}(${scanned.content}`
      cmd.rawParts.push(fullRaw)
      cmd.words.push({ raw: fullRaw, unquoted: fullUnquoted })
      i = scanned.nextIndex
      if (!scanned.closed) break
      continue
    }
    if (token.raw.length > 0) {
      if (token.unquoted === "esac" && caseDepth > 0 && (!current || current.words.length === 0)) {
        caseDepth -= 1
      }
      cmd.rawParts.push(token.raw)
      cmd.words.push({ raw: token.raw, unquoted: token.unquoted })
    } else {
      i += 1
    }
  }

  flushCmd()
  if (pendingHeredocs.length > 0) {
    consumePendingHeredocs()
  }
}

export function parseShellCommandAst(command: string): ParsedShellAst {
  const state: ShellParseState = {
    commands: [],
    hasSubshell: false,
    hasSubstitution: false,
    hasRedirects: false,
    hasHeredoc: false,
    hasParseError: false
  }
  parseShellSegment(command, "top-level", state, 0)
  const isCompound =
    state.commands.length > 1 ||
    state.hasSubshell ||
    state.hasSubstitution ||
    state.commands.some((c) => c.origin !== "top-level")
  return {
    raw: command,
    commands: state.commands,
    isCompound,
    hasSubshell: state.hasSubshell,
    hasSubstitution: state.hasSubstitution,
    hasRedirects: state.hasRedirects,
    hasHeredoc: state.hasHeredoc,
    hasParseError: state.hasParseError,
    ...(state.parseError !== undefined ? { parseError: state.parseError } : {})
  }
}

export function splitShellCommands(command: string): ReadonlyArray<ParsedShellCommand> {
  return parseShellCommandAst(command).commands
}

export const parseShellAst = parseShellCommandAst

export function extractShellSubcommands(command: string): ReadonlyArray<string> {
  const ast = parseShellCommandAst(command)
  const names: Array<string> = []
  for (const sub of ast.commands) {
    const exe = sub.argv[0]?.trim()
    if (exe && exe.length > 0) {
      names.push(exe)
    }
  }
  return names
}
