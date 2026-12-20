const JS_RESERVED = new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "await"
])

export const toStoryExportName = (storyName: string, index: number): string => {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(storyName) && !JS_RESERVED.has(storyName)) {
    return storyName
  }
  const cleaned = storyName
    .replace(/[^A-Za-z0-9_$]+/g, "_")
    .replace(/^_+|_+$/g, "")
  if (cleaned === "" || /^[0-9]/.test(cleaned) || JS_RESERVED.has(cleaned)) {
    return `Story_${cleaned || index}`
  }
  return cleaned
}
