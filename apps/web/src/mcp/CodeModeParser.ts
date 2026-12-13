import {
  makeDiagError,
  UNSUPPORTED_KEYWORDS,
  type SourceLocation,
  type Token
} from "./CodeModeTokenizer.ts"
// ---- AST Types ----

export type Pattern =
  | { readonly type: "IdentPat"; readonly name: string; readonly loc: SourceLocation }
  | { readonly type: "DefaultPat"; readonly target: Pattern; readonly fallback: Expr; readonly loc: SourceLocation }
  | { readonly type: "ArrayPat"; readonly elements: ReadonlyArray<Pattern | null>; readonly rest?: Pattern | undefined; readonly loc: SourceLocation }
  | {
      readonly type: "ObjectPat"
      readonly properties: ReadonlyArray<{ readonly key: string; readonly target: Pattern; readonly loc: SourceLocation }>
      readonly rest?: Pattern | undefined
      readonly loc: SourceLocation
    }

export type Stmt =
  | { readonly type: "Block"; readonly body: ReadonlyArray<Stmt>; readonly loc: SourceLocation }
  | {
      readonly type: "VarDecl"
      readonly kind: "const" | "let" | "var"
      readonly decls: ReadonlyArray<{ readonly pattern: Pattern; readonly init?: Expr | undefined; readonly loc: SourceLocation }>
      readonly loc: SourceLocation
    }
  | { readonly type: "ExprStmt"; readonly expr: Expr; readonly loc: SourceLocation }
  | { readonly type: "Empty"; readonly loc: SourceLocation }
  | { readonly type: "Return"; readonly argument?: Expr | undefined; readonly loc: SourceLocation }
  | { readonly type: "Throw"; readonly argument: Expr; readonly loc: SourceLocation }
  | { readonly type: "Break"; readonly loc: SourceLocation }
  | { readonly type: "Continue"; readonly loc: SourceLocation }
  | { readonly type: "If"; readonly test: Expr; readonly consequent: Stmt; readonly alternate?: Stmt | undefined; readonly loc: SourceLocation }
  | { readonly type: "While"; readonly test: Expr; readonly body: Stmt; readonly loc: SourceLocation }
  | { readonly type: "DoWhile"; readonly body: Stmt; readonly test: Expr; readonly loc: SourceLocation }
  | {
      readonly type: "For"
      readonly init?: Stmt | Expr | undefined
      readonly test?: Expr | undefined
      readonly update?: Expr | undefined
      readonly body: Stmt
      readonly loc: SourceLocation
    }
  | {
      readonly type: "ForOfIn"
      readonly mode: "of" | "in"
      readonly declKind?: "const" | "let" | "var" | undefined
      readonly target: Pattern
      readonly iterable: Expr
      readonly body: Stmt
      readonly loc: SourceLocation
    }
  | {
      readonly type: "Switch"
      readonly discriminant: Expr
      readonly cases: ReadonlyArray<{ readonly test?: Expr | undefined; readonly consequent: ReadonlyArray<Stmt> }>
      readonly loc: SourceLocation
    }
  | {
      readonly type: "Try"
      readonly block: Stmt
      readonly catchParam?: Pattern | undefined
      readonly handler?: Stmt | undefined
      readonly finalizer?: Stmt | undefined
      readonly loc: SourceLocation
    }
  | {
      readonly type: "FnDecl"
      readonly name: string
      readonly async: boolean
      readonly params: ReadonlyArray<Pattern>
      readonly restParam?: Pattern | undefined
      readonly body: ReadonlyArray<Stmt>
      readonly loc: SourceLocation
    }

export type Expr =
  | { readonly type: "Literal"; readonly value: string | number | boolean | null | undefined; readonly loc: SourceLocation }
  | { readonly type: "Regex"; readonly pattern: string; readonly flags: string; readonly loc: SourceLocation }
  | { readonly type: "Ident"; readonly name: string; readonly loc: SourceLocation }
  | { readonly type: "Template"; readonly quasis: ReadonlyArray<string>; readonly exprs: ReadonlyArray<Expr>; readonly loc: SourceLocation }
  | {
      readonly type: "ArrayExpr"
      readonly elements: ReadonlyArray<{ readonly spread: boolean; readonly expr: Expr }>
      readonly loc: SourceLocation
    }
  | {
      readonly type: "ObjectExpr"
      readonly properties: ReadonlyArray<
        | { readonly kind: "spread"; readonly expr: Expr; readonly loc: SourceLocation }
        | { readonly kind: "prop"; readonly key: Expr | string; readonly computed: boolean; readonly value: Expr; readonly loc: SourceLocation }
      >
      readonly loc: SourceLocation
    }
  | {
      readonly type: "FnExpr"
      readonly name?: string | undefined
      readonly async: boolean
      readonly params: ReadonlyArray<Pattern>
      readonly restParam?: Pattern | undefined
      readonly body: ReadonlyArray<Stmt> | Expr
      readonly loc: SourceLocation
    }
  | { readonly type: "Unary"; readonly op: string; readonly arg: Expr; readonly loc: SourceLocation }
  | { readonly type: "Await"; readonly arg: Expr; readonly loc: SourceLocation }
  | { readonly type: "Update"; readonly op: "++" | "--"; readonly prefix: boolean; readonly arg: Expr; readonly loc: SourceLocation }
  | { readonly type: "Binary"; readonly op: string; readonly left: Expr; readonly right: Expr; readonly loc: SourceLocation }
  | { readonly type: "Logical"; readonly op: "&&" | "||" | "??"; readonly left: Expr; readonly right: Expr; readonly loc: SourceLocation }
  | { readonly type: "Conditional"; readonly test: Expr; readonly consequent: Expr; readonly alternate: Expr; readonly loc: SourceLocation }
  | { readonly type: "Assign"; readonly op: string; readonly left: Expr; readonly right: Expr; readonly loc: SourceLocation }
  | { readonly type: "Sequence"; readonly exprs: ReadonlyArray<Expr>; readonly loc: SourceLocation }
  | {
      readonly type: "Member"
      readonly object: Expr
      readonly property: Expr | string
      readonly computed: boolean
      readonly optional: boolean
      readonly loc: SourceLocation
    }
  | {
      readonly type: "Call"
      readonly callee: Expr
      readonly args: ReadonlyArray<{ readonly spread: boolean; readonly expr: Expr }>
      readonly optional: boolean
      readonly isNew: boolean
      readonly loc: SourceLocation
    }

// ---- Recursive-Descent Parser ----

export class Parser {
  private readonly tokens: ReadonlyArray<Token>
  private pos = 0

  constructor(tokens: ReadonlyArray<Token>) {
    this.tokens = tokens
  }

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!
  }

  private loc(tok = this.peek()): SourceLocation {
    return { line: tok.line, column: tok.column }
  }

  private next(): Token {
    const tok = this.peek()
    if (this.pos < this.tokens.length - 1) this.pos += 1
    return tok
  }

  private isPunct(val: string, offset = 0): boolean {
    const t = this.peek(offset)
    return t.kind === "punct" && t.value === val
  }

  private isIdent(val: string, offset = 0): boolean {
    const t = this.peek(offset)
    return t.kind === "ident" && t.value === val
  }

  private expectPunct(val: string): Token {
    const t = this.peek()
    if (t.kind === "punct" && t.value === val) return this.next()
    throw makeDiagError("ParseError", "parse_error", `Expected '${val}' but found '${t.value || "EOF"}'`, this.loc(t))
  }

  private consumeSemicolon(): void {
    if (this.isPunct(";")) this.next()
  }

  parseProgram(): ReadonlyArray<Stmt> {
    const stmts: Array<Stmt> = []
    while (this.peek().kind !== "eof") {
      stmts.push(this.parseStatement())
    }
    return stmts
  }

  private parseStatement(): Stmt {
    const tok = this.peek()
    if (tok.kind === "ident" && UNSUPPORTED_KEYWORDS.has(tok.value)) {
      throw makeDiagError(
        "UnsupportedSyntax",
        "unsupported_syntax",
        `Unsupported syntax '${tok.value}' in Code-Mode`,
        this.loc(tok)
      )
    }
    if (this.isPunct(";")) {
      this.next()
      return { type: "Empty", loc: this.loc(tok) }
    }
    if (this.isPunct("{")) return this.parseBlock()
    if (this.isIdent("const") || this.isIdent("let") || this.isIdent("var")) {
      return this.parseVarDecl(true)
    }
    if (this.isIdent("return")) {
      this.next()
      if (this.isPunct(";") || this.isPunct("}") || this.peek().kind === "eof" || this.peek().line > tok.line) {
        this.consumeSemicolon()
        return { type: "Return", loc: this.loc(tok) }
      }
      const argument = this.parseExpression()
      this.consumeSemicolon()
      return { type: "Return", argument, loc: this.loc(tok) }
    }
    if (this.isIdent("throw")) {
      this.next()
      const argument = this.parseExpression()
      this.consumeSemicolon()
      return { type: "Throw", argument, loc: this.loc(tok) }
    }
    if (this.isIdent("break")) {
      this.next()
      this.consumeSemicolon()
      return { type: "Break", loc: this.loc(tok) }
    }
    if (this.isIdent("continue")) {
      this.next()
      this.consumeSemicolon()
      return { type: "Continue", loc: this.loc(tok) }
    }
    if (this.isIdent("if")) return this.parseIf()
    if (this.isIdent("while")) return this.parseWhile()
    if (this.isIdent("do")) return this.parseDoWhile()
    if (this.isIdent("for")) return this.parseFor()
    if (this.isIdent("switch")) return this.parseSwitch()
    if (this.isIdent("try")) return this.parseTry()
    if (this.isIdent("function") || (this.isIdent("async") && this.isIdent("function", 1))) {
      return this.parseFnDecl()
    }
    const expr = this.parseExpression()
    this.consumeSemicolon()
    return { type: "ExprStmt", expr, loc: this.loc(tok) }
  }

  private parseBlock(): Stmt {
    const start = this.expectPunct("{")
    const body: Array<Stmt> = []
    while (!this.isPunct("}") && this.peek().kind !== "eof") {
      body.push(this.parseStatement())
    }
    this.expectPunct("}")
    return { type: "Block", body, loc: this.loc(start) }
  }

  private parseVarDecl(expectSemi: boolean): Stmt {
    const kindTok = this.next()
    const kind = kindTok.value as "const" | "let" | "var"
    const decls: Array<{ readonly pattern: Pattern; readonly init?: Expr | undefined; readonly loc: SourceLocation }> = []
    do {
      const pLoc = this.loc()
      const pattern = this.parsePattern()
      let init: Expr | undefined
      if (this.isPunct("=")) {
        this.next()
        init = this.parseAssignment()
      } else if (kind === "const") {
        throw makeDiagError("ParseError", "parse_error", "Missing initializer in const declaration", pLoc)
      }
      decls.push({ pattern, ...(init ? { init } : {}), loc: pLoc })
    } while (this.isPunct(",") && (this.next(), true))
    if (expectSemi) this.consumeSemicolon()
    return { type: "VarDecl", kind, decls, loc: this.loc(kindTok) }
  }

  private parseIf(): Stmt {
    const start = this.next()
    this.expectPunct("(")
    const test = this.parseExpression()
    this.expectPunct(")")
    const consequent = this.parseStatement()
    let alternate: Stmt | undefined
    if (this.isIdent("else")) {
      this.next()
      alternate = this.parseStatement()
    }
    return { type: "If", test, consequent, ...(alternate ? { alternate } : {}), loc: this.loc(start) }
  }

  private parseWhile(): Stmt {
    const start = this.next()
    this.expectPunct("(")
    const test = this.parseExpression()
    this.expectPunct(")")
    const body = this.parseStatement()
    return { type: "While", test, body, loc: this.loc(start) }
  }

  private parseDoWhile(): Stmt {
    const start = this.next()
    const body = this.parseStatement()
    if (!this.isIdent("while")) {
      throw makeDiagError("ParseError", "parse_error", "Expected 'while' after 'do' body", this.loc())
    }
    this.next()
    this.expectPunct("(")
    const test = this.parseExpression()
    this.expectPunct(")")
    this.consumeSemicolon()
    return { type: "DoWhile", body, test, loc: this.loc(start) }
  }

  private parseFor(): Stmt {
    const start = this.next()
    this.expectPunct("(")
    if (this.isIdent("const") || this.isIdent("let") || this.isIdent("var")) {
      const savedPos = this.pos
      const kind = this.next().value as "const" | "let" | "var"
      const pat = this.parsePattern()
      if (this.isIdent("of") || this.isIdent("in")) {
        const mode = this.next().value as "of" | "in"
        const iterable = this.parseExpression()
        this.expectPunct(")")
        const body = this.parseStatement()
        return { type: "ForOfIn", mode, declKind: kind, target: pat, iterable, body, loc: this.loc(start) }
      }
      this.pos = savedPos
      const init = this.parseVarDecl(false)
      this.expectPunct(";")
      const test = this.isPunct(";") ? undefined : this.parseExpression()
      this.expectPunct(";")
      const update = this.isPunct(")") ? undefined : this.parseExpression()
      this.expectPunct(")")
      const body = this.parseStatement()
      return {
        type: "For",
        init,
        ...(test ? { test } : {}),
        ...(update ? { update } : {}),
        body,
        loc: this.loc(start)
      }
    }
    let init: Expr | undefined
    if (!this.isPunct(";")) {
      const savedPos = this.pos
      try {
        const pat = this.parsePattern()
        if (this.isIdent("of") || this.isIdent("in")) {
          const mode = this.next().value as "of" | "in"
          const iterable = this.parseExpression()
          this.expectPunct(")")
          const body = this.parseStatement()
          return { type: "ForOfIn", mode, target: pat, iterable, body, loc: this.loc(start) }
        }
      } catch {
        // Fall through to standard C-style for loop
      }
      this.pos = savedPos
      init = this.parseExpression()
    }
    this.expectPunct(";")
    const test = this.isPunct(";") ? undefined : this.parseExpression()
    this.expectPunct(";")
    const update = this.isPunct(")") ? undefined : this.parseExpression()
    this.expectPunct(")")
    const body = this.parseStatement()
    return {
      type: "For",
      ...(init ? { init } : {}),
      ...(test ? { test } : {}),
      ...(update ? { update } : {}),
      body,
      loc: this.loc(start)
    }
  }

  private parseSwitch(): Stmt {
    const start = this.next()
    this.expectPunct("(")
    const discriminant = this.parseExpression()
    this.expectPunct(")")
    this.expectPunct("{")
    const cases: Array<{ readonly test?: Expr | undefined; readonly consequent: ReadonlyArray<Stmt> }> = []
    while (!this.isPunct("}") && this.peek().kind !== "eof") {
      let test: Expr | undefined
      if (this.isIdent("case")) {
        this.next()
        test = this.parseExpression()
        this.expectPunct(":")
      } else if (this.isIdent("default")) {
        this.next()
        this.expectPunct(":")
      } else {
        throw makeDiagError("ParseError", "parse_error", "Expected 'case' or 'default' in switch", this.loc())
      }
      const consequent: Array<Stmt> = []
      while (
        !this.isIdent("case") &&
        !this.isIdent("default") &&
        !this.isPunct("}") &&
        this.peek().kind !== "eof"
      ) {
        consequent.push(this.parseStatement())
      }
      cases.push({ ...(test ? { test } : {}), consequent })
    }
    this.expectPunct("}")
    return { type: "Switch", discriminant, cases, loc: this.loc(start) }
  }

  private parseTry(): Stmt {
    const start = this.next()
    const block = this.parseBlock()
    let catchParam: Pattern | undefined
    let handler: Stmt | undefined
    let finalizer: Stmt | undefined
    if (this.isIdent("catch")) {
      this.next()
      if (this.isPunct("(")) {
        this.next()
        catchParam = this.parsePattern()
        this.expectPunct(")")
      }
      handler = this.parseBlock()
    }
    if (this.isIdent("finally")) {
      this.next()
      finalizer = this.parseBlock()
    }
    if (!handler && !finalizer) {
      throw makeDiagError("ParseError", "parse_error", "Missing catch or finally after try", this.loc(start))
    }
    return {
      type: "Try",
      block,
      ...(catchParam ? { catchParam } : {}),
      ...(handler ? { handler } : {}),
      ...(finalizer ? { finalizer } : {}),
      loc: this.loc(start)
    }
  }

  private parseFnDecl(): Stmt {
    const start = this.peek()
    let isAsync = false
    if (this.isIdent("async")) {
      isAsync = true
      this.next()
    }
    this.next() // function
    if (this.isPunct("*")) {
      throw makeDiagError("UnsupportedSyntax", "unsupported_syntax", "Generator functions are unsupported in Code-Mode", this.loc())
    }
    const nameTok = this.next()
    if (nameTok.kind !== "ident") {
      throw makeDiagError("ParseError", "parse_error", "Expected function name", this.loc(nameTok))
    }
    const { params, restParam } = this.parseParamList()
    const block = this.parseBlock()
    const body = block.type === "Block" ? block.body : []
    return {
      type: "FnDecl",
      name: nameTok.value,
      async: isAsync,
      params,
      ...(restParam ? { restParam } : {}),
      body,
      loc: this.loc(start)
    }
  }

  private parseParamList(): { readonly params: ReadonlyArray<Pattern>; readonly restParam?: Pattern | undefined } {
    this.expectPunct("(")
    const params: Array<Pattern> = []
    let restParam: Pattern | undefined
    while (!this.isPunct(")") && this.peek().kind !== "eof") {
      if (this.isPunct("...")) {
        this.next()
        restParam = this.parsePattern()
        if (this.isPunct(",")) this.next()
        break
      }
      let pat = this.parsePattern()
      if (this.isPunct("=")) {
        const dLoc = this.loc()
        this.next()
        const fallback = this.parseAssignment()
        pat = { type: "DefaultPat", target: pat, fallback, loc: dLoc }
      }
      params.push(pat)
      if (!this.isPunct(",")) break
      this.next()
    }
    this.expectPunct(")")
    return { params, ...(restParam ? { restParam } : {}) }
  }

  private parsePattern(): Pattern {
    const tok = this.peek()
    if (tok.kind === "ident") {
      this.next()
      return { type: "IdentPat", name: tok.value, loc: this.loc(tok) }
    }
    if (this.isPunct("[")) {
      const start = this.next()
      const elements: Array<Pattern | null> = []
      let rest: Pattern | undefined
      while (!this.isPunct("]") && this.peek().kind !== "eof") {
        if (this.isPunct(",")) {
          elements.push(null)
          this.next()
          continue
        }
        if (this.isPunct("...")) {
          this.next()
          rest = this.parsePattern()
          if (this.isPunct(",")) this.next()
          break
        }
        let elem = this.parsePattern()
        if (this.isPunct("=")) {
          const dLoc = this.loc()
          this.next()
          elem = { type: "DefaultPat", target: elem, fallback: this.parseAssignment(), loc: dLoc }
        }
        elements.push(elem)
        if (!this.isPunct(",")) break
        this.next()
      }
      this.expectPunct("]")
      return { type: "ArrayPat", elements, ...(rest ? { rest } : {}), loc: this.loc(start) }
    }
    if (this.isPunct("{")) {
      const start = this.next()
      const properties: Array<{ readonly key: string; readonly target: Pattern; readonly loc: SourceLocation }> = []
      let rest: Pattern | undefined
      while (!this.isPunct("}") && this.peek().kind !== "eof") {
        if (this.isPunct("...")) {
          this.next()
          rest = this.parsePattern()
          if (this.isPunct(",")) this.next()
          break
        }
        const keyTok = this.next()
        if (keyTok.kind !== "ident" && keyTok.kind !== "string" && keyTok.kind !== "number") {
          throw makeDiagError("ParseError", "parse_error", "Expected property name in destructuring pattern", this.loc(keyTok))
        }
        const key = keyTok.value
        let target: Pattern
        if (this.isPunct(":")) {
          this.next()
          target = this.parsePattern()
        } else {
          if (keyTok.kind !== "ident") {
            throw makeDiagError("ParseError", "parse_error", "Expected ':' after literal property key", this.loc(keyTok))
          }
          target = { type: "IdentPat", name: key, loc: this.loc(keyTok) }
        }
        if (this.isPunct("=")) {
          const dLoc = this.loc()
          this.next()
          target = { type: "DefaultPat", target, fallback: this.parseAssignment(), loc: dLoc }
        }
        properties.push({ key, target, loc: this.loc(keyTok) })
        if (!this.isPunct(",")) break
        this.next()
      }
      this.expectPunct("}")
      return { type: "ObjectPat", properties, ...(rest ? { rest } : {}), loc: this.loc(start) }
    }
    throw makeDiagError("ParseError", "parse_error", `Unexpected token '${tok.value || "EOF"}' in binding pattern`, this.loc(tok))
  }

  private parseExpression(): Expr {
    const first = this.parseAssignment()
    if (!this.isPunct(",")) return first
    const exprs: Array<Expr> = [first]
    while (this.isPunct(",")) {
      this.next()
      exprs.push(this.parseAssignment())
    }
    return { type: "Sequence", exprs, loc: first.loc }
  }

  private tryParseArrow(): Expr | undefined {
    const saved = this.pos
    const startLoc = this.loc()
    let isAsync = false
    if (this.isIdent("async")) {
      isAsync = true
      this.next()
    }
    let params: ReadonlyArray<Pattern>
    let restParam: Pattern | undefined
    if (this.peek().kind === "ident" && this.isPunct("=>", 1)) {
      const id = this.next()
      params = [{ type: "IdentPat", name: id.value, loc: this.loc(id) }]
    } else if (this.isPunct("(")) {
      try {
        const parsed = this.parseParamList()
        params = parsed.params
        restParam = parsed.restParam
      } catch {
        this.pos = saved
        return undefined
      }
      if (!this.isPunct("=>")) {
        this.pos = saved
        return undefined
      }
    } else {
      this.pos = saved
      return undefined
    }
    this.expectPunct("=>")
    if (this.isPunct("{")) {
      const block = this.parseBlock()
      return {
        type: "FnExpr",
        async: isAsync,
        params,
        ...(restParam ? { restParam } : {}),
        body: block.type === "Block" ? block.body : [],
        loc: startLoc
      }
    }
    const body = this.parseAssignment()
    return {
      type: "FnExpr",
      async: isAsync,
      params,
      ...(restParam ? { restParam } : {}),
      body,
      loc: startLoc
    }
  }

  private parseAssignment(): Expr {
    const arrow = this.tryParseArrow()
    if (arrow) return arrow
    const left = this.parseConditional()
    const opTok = this.peek()
    if (
      opTok.kind === "punct" &&
      (opTok.value === "=" ||
        opTok.value === "+=" ||
        opTok.value === "-=" ||
        opTok.value === "*=" ||
        opTok.value === "/=" ||
        opTok.value === "%=" ||
        opTok.value === "**=" ||
        opTok.value === "&&=" ||
        opTok.value === "||=" ||
        opTok.value === "??=")
    ) {
      this.next()
      const right = this.parseAssignment()
      return { type: "Assign", op: opTok.value, left, right, loc: this.loc(opTok) }
    }
    return left
  }

  private parseConditional(): Expr {
    const test = this.parseNullishOr()
    if (!this.isPunct("?")) return test
    this.next()
    const consequent = this.parseAssignment()
    this.expectPunct(":")
    const alternate = this.parseAssignment()
    return { type: "Conditional", test, consequent, alternate, loc: test.loc }
  }

  private parseNullishOr(): Expr {
    let left = this.parseLogicalAnd()
    while (this.isPunct("||") || this.isPunct("??")) {
      const op = this.next().value as "||" | "??"
      const right = this.parseLogicalAnd()
      left = { type: "Logical", op, left, right, loc: left.loc }
    }
    return left
  }

  private parseLogicalAnd(): Expr {
    let left = this.parseBitwiseOr()
    while (this.isPunct("&&")) {
      this.next()
      const right = this.parseBitwiseOr()
      left = { type: "Logical", op: "&&", left, right, loc: left.loc }
    }
    return left
  }

  private parseBitwiseOr(): Expr {
    let left = this.parseBitwiseXor()
    while (this.isPunct("|")) {
      this.next()
      left = { type: "Binary", op: "|", left, right: this.parseBitwiseXor(), loc: left.loc }
    }
    return left
  }

  private parseBitwiseXor(): Expr {
    let left = this.parseBitwiseAnd()
    while (this.isPunct("^")) {
      this.next()
      left = { type: "Binary", op: "^", left, right: this.parseBitwiseAnd(), loc: left.loc }
    }
    return left
  }

  private parseBitwiseAnd(): Expr {
    let left = this.parseEquality()
    while (this.isPunct("&")) {
      this.next()
      left = { type: "Binary", op: "&", left, right: this.parseEquality(), loc: left.loc }
    }
    return left
  }

  private parseEquality(): Expr {
    let left = this.parseRelational()
    while (this.isPunct("===") || this.isPunct("!==") || this.isPunct("==") || this.isPunct("!=")) {
      const op = this.next().value
      left = { type: "Binary", op, left, right: this.parseRelational(), loc: left.loc }
    }
    return left
  }

  private parseRelational(): Expr {
    let left = this.parseShift()
    while (
      this.isPunct("<") ||
      this.isPunct("<=") ||
      this.isPunct(">") ||
      this.isPunct(">=") ||
      this.isIdent("in") ||
      this.isIdent("instanceof")
    ) {
      const op = this.next().value
      left = { type: "Binary", op, left, right: this.parseShift(), loc: left.loc }
    }
    return left
  }

  private parseShift(): Expr {
    let left = this.parseAdditive()
    while (this.isPunct("<<") || this.isPunct(">>") || this.isPunct(">>>")) {
      const op = this.next().value
      left = { type: "Binary", op, left, right: this.parseAdditive(), loc: left.loc }
    }
    return left
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative()
    while (this.isPunct("+") || this.isPunct("-")) {
      const op = this.next().value
      left = { type: "Binary", op, left, right: this.parseMultiplicative(), loc: left.loc }
    }
    return left
  }

  private parseMultiplicative(): Expr {
    let left = this.parseExponent()
    while (this.isPunct("*") || this.isPunct("/") || this.isPunct("%")) {
      const op = this.next().value
      left = { type: "Binary", op, left, right: this.parseExponent(), loc: left.loc }
    }
    return left
  }

  private parseExponent(): Expr {
    const left = this.parseUnary()
    if (this.isPunct("**")) {
      this.next()
      return { type: "Binary", op: "**", left, right: this.parseExponent(), loc: left.loc }
    }
    return left
  }

  private parseUnary(): Expr {
    const tok = this.peek()
    if (this.isIdent("await")) {
      this.next()
      return { type: "Await", arg: this.parseUnary(), loc: this.loc(tok) }
    }
    if (this.isPunct("++") || this.isPunct("--")) {
      const op = this.next().value as "++" | "--"
      return { type: "Update", op, prefix: true, arg: this.parseUnary(), loc: this.loc(tok) }
    }
    if (
      this.isPunct("!") ||
      this.isPunct("-") ||
      this.isPunct("+") ||
      this.isPunct("~") ||
      this.isIdent("typeof") ||
      this.isIdent("void")
    ) {
      const op = this.next().value
      return { type: "Unary", op, arg: this.parseUnary(), loc: this.loc(tok) }
    }
    return this.parsePostfix()
  }

  private parsePostfix(): Expr {
    let expr = this.parseCallMember()
    if (this.isPunct("++") || this.isPunct("--")) {
      const opTok = this.next()
      expr = { type: "Update", op: opTok.value as "++" | "--", prefix: false, arg: expr, loc: this.loc(opTok) }
    }
    return expr
  }

  private parseCallMember(): Expr {
    let expr: Expr
    if (this.isIdent("new")) {
      const start = this.next()
      const callee = this.parseNewTarget()
      const args = this.isPunct("(") ? this.parseCallArgs() : []
      expr = { type: "Call", callee, args, optional: false, isNew: true, loc: this.loc(start) }
    } else {
      expr = this.parsePrimary()
    }

    while (true) {
      if (this.isPunct(".") || this.isPunct("?.")) {
        const optional = this.next().value === "?."
        if (optional && this.isPunct("[")) {
          this.next()
          const prop = this.parseExpression()
          this.expectPunct("]")
          expr = { type: "Member", object: expr, property: prop, computed: true, optional: true, loc: expr.loc }
          continue
        }
        if (optional && this.isPunct("(")) {
          const args = this.parseCallArgs()
          expr = { type: "Call", callee: expr, args, optional: true, isNew: false, loc: expr.loc }
          continue
        }
        const propTok = this.next()
        if (propTok.kind !== "ident") {
          throw makeDiagError("ParseError", "parse_error", "Expected property name after '.'", this.loc(propTok))
        }
        expr = { type: "Member", object: expr, property: propTok.value, computed: false, optional, loc: this.loc(propTok) }
        continue
      }
      if (this.isPunct("[")) {
        const br = this.next()
        const prop = this.parseExpression()
        this.expectPunct("]")
        expr = { type: "Member", object: expr, property: prop, computed: true, optional: false, loc: this.loc(br) }
        continue
      }
      if (this.isPunct("(")) {
        const callLoc = this.loc()
        const args = this.parseCallArgs()
        expr = { type: "Call", callee: expr, args, optional: false, isNew: false, loc: callLoc }
        continue
      }
      break
    }
    return expr
  }

  private parseNewTarget(): Expr {
    let expr = this.parsePrimary()
    while (this.isPunct(".") || this.isPunct("[")) {
      if (this.isPunct(".")) {
        this.next()
        const propTok = this.next()
        if (propTok.kind !== "ident") {
          throw makeDiagError("ParseError", "parse_error", "Expected property name after '.'", this.loc(propTok))
        }
        expr = { type: "Member", object: expr, property: propTok.value, computed: false, optional: false, loc: this.loc(propTok) }
      } else {
        const br = this.next()
        const prop = this.parseExpression()
        this.expectPunct("]")
        expr = { type: "Member", object: expr, property: prop, computed: true, optional: false, loc: this.loc(br) }
      }
    }
    return expr
  }

  private parseCallArgs(): ReadonlyArray<{ readonly spread: boolean; readonly expr: Expr }> {
    this.expectPunct("(")
    const args: Array<{ readonly spread: boolean; readonly expr: Expr }> = []
    while (!this.isPunct(")") && this.peek().kind !== "eof") {
      const spread = this.isPunct("...")
      if (spread) this.next()
      args.push({ spread, expr: this.parseAssignment() })
      if (!this.isPunct(",")) break
      this.next()
    }
    this.expectPunct(")")
    return args
  }

  private parsePrimary(): Expr {
    const tok = this.peek()
    if (tok.kind === "ident" && UNSUPPORTED_KEYWORDS.has(tok.value)) {
      throw makeDiagError(
        "UnsupportedSyntax",
        "unsupported_syntax",
        `Unsupported syntax '${tok.value}' in Code-Mode`,
        this.loc(tok)
      )
    }
    if (tok.kind === "number") {
      this.next()
      return { type: "Literal", value: Number(tok.value), loc: this.loc(tok) }
    }
    if (tok.kind === "string") {
      this.next()
      return { type: "Literal", value: tok.value, loc: this.loc(tok) }
    }
    if (tok.kind === "regex") {
      this.next()
      return { type: "Regex", pattern: tok.value, flags: tok.regexFlags ?? "", loc: this.loc(tok) }
    }
    if (tok.kind === "tpl_nosub") {
      this.next()
      return { type: "Literal", value: tok.value, loc: this.loc(tok) }
    }
    if (tok.kind === "tpl_head") {
      this.next()
      const quasis: Array<string> = [tok.value]
      const exprs: Array<Expr> = []
      while (true) {
        exprs.push(this.parseExpression())
        const nextTok = this.next()
        if (nextTok.kind === "tpl_mid") {
          quasis.push(nextTok.value)
        } else if (nextTok.kind === "tpl_tail") {
          quasis.push(nextTok.value)
          break
        } else {
          throw makeDiagError("ParseError", "parse_error", "Malformed template literal", this.loc(nextTok))
        }
      }
      return { type: "Template", quasis, exprs, loc: this.loc(tok) }
    }
    if (this.isIdent("true")) {
      this.next()
      return { type: "Literal", value: true, loc: this.loc(tok) }
    }
    if (this.isIdent("false")) {
      this.next()
      return { type: "Literal", value: false, loc: this.loc(tok) }
    }
    if (this.isIdent("null")) {
      this.next()
      return { type: "Literal", value: null, loc: this.loc(tok) }
    }
    if (this.isIdent("undefined")) {
      this.next()
      return { type: "Literal", value: undefined, loc: this.loc(tok) }
    }
    if (this.isIdent("function") || (this.isIdent("async") && this.isIdent("function", 1))) {
      let isAsync = false
      if (this.isIdent("async")) {
        isAsync = true
        this.next()
      }
      this.next() // function
      if (this.isPunct("*")) {
        throw makeDiagError("UnsupportedSyntax", "unsupported_syntax", "Generator functions are unsupported in Code-Mode", this.loc())
      }
      let name: string | undefined
      if (this.peek().kind === "ident") {
        name = this.next().value
      }
      const { params, restParam } = this.parseParamList()
      const block = this.parseBlock()
      return {
        type: "FnExpr",
        ...(name ? { name } : {}),
        async: isAsync,
        params,
        ...(restParam ? { restParam } : {}),
        body: block.type === "Block" ? block.body : [],
        loc: this.loc(tok)
      }
    }
    if (this.isPunct("(")) {
      this.next()
      const expr = this.parseExpression()
      this.expectPunct(")")
      return expr
    }
    if (this.isPunct("[")) {
      const start = this.next()
      const elements: Array<{ readonly spread: boolean; readonly expr: Expr }> = []
      while (!this.isPunct("]") && this.peek().kind !== "eof") {
        const spread = this.isPunct("...")
        if (spread) this.next()
        elements.push({ spread, expr: this.parseAssignment() })
        if (!this.isPunct(",")) break
        this.next()
      }
      this.expectPunct("]")
      return { type: "ArrayExpr", elements, loc: this.loc(start) }
    }
    if (this.isPunct("{")) {
      const start = this.next()
      const properties: Array<
        | { readonly kind: "spread"; readonly expr: Expr; readonly loc: SourceLocation }
        | { readonly kind: "prop"; readonly key: Expr | string; readonly computed: boolean; readonly value: Expr; readonly loc: SourceLocation }
      > = []
      while (!this.isPunct("}") && this.peek().kind !== "eof") {
        if (this.isPunct("...")) {
          const spLoc = this.loc()
          this.next()
          properties.push({ kind: "spread", expr: this.parseAssignment(), loc: spLoc })
        } else if (this.isPunct("[")) {
          const kLoc = this.loc()
          this.next()
          const keyExpr = this.parseAssignment()
          this.expectPunct("]")
          this.expectPunct(":")
          const value = this.parseAssignment()
          properties.push({ kind: "prop", key: keyExpr, computed: true, value, loc: kLoc })
        } else {
          const keyTok = this.next()
          if (keyTok.kind !== "ident" && keyTok.kind !== "string" && keyTok.kind !== "number") {
            throw makeDiagError("ParseError", "parse_error", "Expected object property key", this.loc(keyTok))
          }
          if (this.isPunct(":")) {
            this.next()
            const value = this.parseAssignment()
            properties.push({ kind: "prop", key: keyTok.value, computed: false, value, loc: this.loc(keyTok) })
          } else if (keyTok.kind === "ident") {
            properties.push({
              kind: "prop",
              key: keyTok.value,
              computed: false,
              value: { type: "Ident", name: keyTok.value, loc: this.loc(keyTok) },
              loc: this.loc(keyTok)
            })
          } else {
            throw makeDiagError("ParseError", "parse_error", "Expected ':' after literal property name", this.loc(keyTok))
          }
        }
        if (!this.isPunct(",")) break
        this.next()
      }
      this.expectPunct("}")
      return { type: "ObjectExpr", properties, loc: this.loc(start) }
    }
    if (tok.kind === "ident") {
      this.next()
      return { type: "Ident", name: tok.value, loc: this.loc(tok) }
    }
    throw makeDiagError("ParseError", "parse_error", `Unexpected token '${tok.value || "EOF"}'`, this.loc(tok))
  }
}

