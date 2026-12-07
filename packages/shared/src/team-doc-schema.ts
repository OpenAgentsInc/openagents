/**
 * The document schema of team docs (docs/team-docs/README.md), shared by the
 * editor and by the server, which applies steps to the stored document.
 */
import { Node as ProseMirrorNode, Schema } from "prosemirror-model"
import { Step } from "prosemirror-transform"

export const teamDocSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      content: "inline*",
      group: "block",
      parseDOM: [{ tag: "p" }],
      toDOM: () => ["p", 0]
    },
    heading: {
      attrs: { level: { default: 1 } },
      content: "inline*",
      group: "block",
      defining: true,
      parseDOM: [
        { tag: "h1", attrs: { level: 1 } },
        { tag: "h2", attrs: { level: 2 } },
        { tag: "h3", attrs: { level: 3 } }
      ],
      toDOM: (node) => [`h${Math.min(3, Math.max(1, Number(node.attrs["level"]) || 1))}`, 0]
    },
    blockquote: {
      content: "block+",
      group: "block",
      defining: true,
      parseDOM: [{ tag: "blockquote" }],
      toDOM: () => ["blockquote", 0]
    },
    code_block: {
      content: "text*",
      marks: "",
      group: "block",
      code: true,
      defining: true,
      parseDOM: [{ tag: "pre", preserveWhitespace: "full" }],
      toDOM: () => ["pre", ["code", 0]]
    },
    horizontal_rule: {
      group: "block",
      parseDOM: [{ tag: "hr" }],
      toDOM: () => ["hr"]
    },
    bullet_list: {
      content: "list_item+",
      group: "block",
      parseDOM: [{ tag: "ul" }],
      toDOM: () => ["ul", 0]
    },
    ordered_list: {
      attrs: { order: { default: 1 } },
      content: "list_item+",
      group: "block",
      parseDOM: [{ tag: "ol" }],
      toDOM: () => ["ol", 0]
    },
    list_item: {
      content: "paragraph block*",
      defining: true,
      parseDOM: [{ tag: "li" }],
      toDOM: () => ["li", 0]
    },
    image: {
      attrs: { imageId: {}, alt: { default: "" }, caption: { default: "" } },
      group: "block",
      atom: true,
      draggable: true,
      parseDOM: [{
        tag: "figure[data-image-id]",
        getAttrs: (dom) => {
          const element = dom as HTMLElement
          return {
            imageId: element.getAttribute("data-image-id") ?? "",
            alt: element.getAttribute("data-alt") ?? "",
            caption: element.getAttribute("data-caption") ?? ""
          }
        }
      }],
      toDOM: (node) => ["figure", {
        "data-image-id": String(node.attrs["imageId"]),
        "data-alt": String(node.attrs["alt"]),
        "data-caption": String(node.attrs["caption"])
      }]
    },
    hard_break: {
      inline: true,
      group: "inline",
      selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"]
    },
    text: { group: "inline" }
  },
  marks: {
    strong: {
      parseDOM: [{ tag: "strong" }, { tag: "b" }],
      toDOM: () => ["strong", 0]
    },
    em: {
      parseDOM: [{ tag: "em" }, { tag: "i" }],
      toDOM: () => ["em", 0]
    },
    code: {
      parseDOM: [{ tag: "code" }],
      toDOM: () => ["code", 0]
    },
    link: {
      attrs: { href: {} },
      inclusive: false,
      parseDOM: [{
        tag: "a[href]",
        getAttrs: (dom) => ({ href: (dom as HTMLElement).getAttribute("href") ?? "" })
      }],
      toDOM: (node) => ["a", { href: String(node.attrs["href"]), rel: "noopener noreferrer", target: "_blank" }, 0]
    }
  }
})

/** Parses and checks a stored document. Throws when it does not fit the schema. */
export const parseTeamDocJson = (docJson: string): ProseMirrorNode => {
  const node = teamDocSchema.nodeFromJSON(JSON.parse(docJson))
  node.check()
  return node
}

export type ApplyTeamDocStepsResult =
  | { readonly ok: true; readonly docJson: string }
  | { readonly ok: false; readonly reason: string }

/** Applies steps in order. Refuses the whole batch when one step does not apply. */
export const applyTeamDocSteps = (docJson: string, stepJsons: ReadonlyArray<string>): ApplyTeamDocStepsResult => {
  try {
    let doc = parseTeamDocJson(docJson)
    for (const stepJson of stepJsons) {
      const result = Step.fromJSON(teamDocSchema, JSON.parse(stepJson)).apply(doc)
      if (result.doc === null || result.doc === undefined) {
        return { ok: false, reason: result.failed ?? "step did not apply" }
      }
      doc = result.doc
    }
    doc.check()
    return { ok: true, docJson: JSON.stringify(doc.toJSON()) }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "invalid step" }
  }
}

/** Every `imageId` used by a document. */
export const teamDocImageIds = (docJson: string): ReadonlyArray<string> => {
  const ids: Array<string> = []
  try {
    parseTeamDocJson(docJson).descendants((node) => {
      if (node.type.name === "image") ids.push(String(node.attrs["imageId"]))
    })
  } catch {
    return []
  }
  return ids
}
