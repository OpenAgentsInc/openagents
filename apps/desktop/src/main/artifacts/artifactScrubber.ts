// Firm reason: 6 (12-pass quote/entity-aware HTML tag scrubber, CSPRNG script-nonce stamper & secret-input MutationObserver for oa-artifact:// #14947).

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: " "
}

export const escapeArtifactHtml = (s: string): string =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const decodeHtmlEntitiesNormalized = (raw: string): string =>
  raw
    .replace(/&#(?:x([0-9a-fA-F]{1,6})|0*([0-9]{1,7}));?/g, (_m, hex?: string, dec?: string) => {
      const cp = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? "0", 10)
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return ""
      try {
        return String.fromCodePoint(cp)
      } catch {
        return ""
      }
    })
    .replace(/&([a-zA-Z]{2,12});?/g, (full, name: string) => {
      const mapped = NAMED_HTML_ENTITIES[name.toLowerCase()]
      return mapped !== undefined ? mapped : full
    })
    .replace(/[\x00-\x20]+/g, "")
    .toLowerCase()

const findTagBoundaryQuoteAware = (
  html: string,
  startAfterName: number
):
  | { readonly kind: "gt"; readonly index: number }
  | { readonly kind: "lt"; readonly index: number }
  | { readonly kind: "eof" } => {
  let quote: '"' | "'" | null = null
  for (let i = startAfterName; i < html.length; i++) {
    const ch = html[i]!
    if (quote !== null) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === "<") {
      return { kind: "lt", index: i }
    } else if (ch === ">") {
      return { kind: "gt", index: i }
    }
  }
  return { kind: "eof" }
}

const parseHtmlTagAttributes = (
  attrRegion: string
): ReadonlyArray<{ readonly name: string; readonly value: string; readonly rawSlice: string }> => {
  const attrs: Array<{ readonly name: string; readonly value: string; readonly rawSlice: string }> = []
  let i = 0
  const n = attrRegion.length
  while (i < n) {
    while (i < n && /[\s/]/.test(attrRegion[i]!)) i++
    if (i >= n) break
    const tokenStart = i
    while (i < n && !/[\s=/>]/.test(attrRegion[i]!)) i++
    const rawName = attrRegion.slice(tokenStart, i)
    while (i < n && /\s/.test(attrRegion[i]!)) i++
    let rawValue = ""
    if (i < n && attrRegion[i] === "=") {
      i++
      while (i < n && /\s/.test(attrRegion[i]!)) i++
      if (i < n && (attrRegion[i] === '"' || attrRegion[i] === "'")) {
        const q = attrRegion[i]!
        i++
        const valStart = i
        while (i < n && attrRegion[i] !== q) i++
        rawValue = attrRegion.slice(valStart, i)
        if (i < n && attrRegion[i] === q) i++
      } else {
        const valStart = i
        while (i < n && !/[\s>]/.test(attrRegion[i]!)) i++
        rawValue = attrRegion.slice(valStart, i)
      }
    }
    if (rawName.length > 0) {
      attrs.push({
        name: decodeHtmlEntitiesNormalized(rawName),
        value: decodeHtmlEntitiesNormalized(rawValue),
        rawSlice: attrRegion.slice(tokenStart, i)
      })
    }
  }
  return attrs
}

const findMatchingCloseTagEnd = (html: string, fromIdx: number, tagName: string): number => {
  let i = fromIdx
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) return html.length
    if (html[lt + 1] === "/") {
      let k = lt + 2
      while (k < html.length && /[A-Za-z0-9-]/.test(html[k]!)) k++
      if (html.slice(lt + 2, k).toLowerCase() === tagName) {
        const boundary = findTagBoundaryQuoteAware(html, k)
        return boundary.kind === "gt" ? boundary.index + 1 : html.length
      }
    }
    i = lt + 1
  }
  return html.length
}

const BLOCKED_CONTAINER_TAGS = new Set([
  "object",
  "embed",
  "applet",
  "iframe",
  "frame",
  "frameset"
])

const stripDangerousArtifactTagsPass = (html: string): string => {
  let out = ""
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) {
      out += html.slice(i)
      break
    }
    out += html.slice(i, lt)
    if (html.startsWith("<!--", lt)) {
      const closeComment = html.indexOf("-->", lt + 4)
      i = closeComment < 0 ? html.length : closeComment + 3
      continue
    }
    const nextCh = html[lt + 1]
    if (!nextCh || !/[!/A-Za-z?]/.test(nextCh)) {
      out += "<"
      i = lt + 1
      continue
    }
    if (nextCh === "!" || nextCh === "?") {
      const boundary = findTagBoundaryQuoteAware(html, lt + 2)
      if (boundary.kind === "lt") {
        out += "&lt;" + html.slice(lt + 1, boundary.index)
        i = boundary.index
        continue
      }
      if (/^!doctype\s+html\s*$/i.test(html.slice(lt + 1, boundary.kind === "gt" ? boundary.index : html.length))) {
        out += "<!DOCTYPE html>"
      }
      i = boundary.kind === "gt" ? boundary.index + 1 : html.length
      continue
    }
    const isClosing = nextCh === "/"
    const nameStart = isClosing ? lt + 2 : lt + 1
    let nameEnd = nameStart
    while (nameEnd < html.length && /[A-Za-z0-9-]/.test(html[nameEnd]!)) nameEnd++
    const tagName = html.slice(nameStart, nameEnd).toLowerCase()
    if (!tagName) {
      out += "<"
      i = lt + 1
      continue
    }
    const boundary = findTagBoundaryQuoteAware(html, nameEnd)
    if (boundary.kind === "lt") {
      out += "&lt;" + html.slice(lt + 1, boundary.index)
      i = boundary.index
      continue
    }
    const unclosedAtEof = boundary.kind === "eof"
    const tagEndExclusive = boundary.kind === "gt" ? boundary.index + 1 : html.length
    const attrSlice = html.slice(nameEnd, boundary.kind === "gt" ? boundary.index : html.length)
    if (tagName === "base" || tagName === "link") {
      i = tagEndExclusive
      continue
    }
    if (BLOCKED_CONTAINER_TAGS.has(tagName)) {
      i = isClosing
        ? tagEndExclusive
        : unclosedAtEof
          ? html.length
          : findMatchingCloseTagEnd(html, tagEndExclusive, tagName)
      continue
    }
    if (tagName === "meta") {
      if (isClosing || unclosedAtEof) {
        i = tagEndExclusive
        continue
      }
      const attrs = parseHtmlTagAttributes(attrSlice)
      if (attrs.some((a) => a.name === "http-equiv" || a.name.includes("http-equiv"))) {
        i = tagEndExclusive
        continue
      }
    }
    if ((tagName === "script" || tagName === "style") && !isClosing) {
      if (unclosedAtEof) {
        i = html.length
        continue
      }
      const closeRawEnd = findMatchingCloseTagEnd(html, tagEndExclusive, tagName)
      if (tagName === "script") {
        const attrs = parseHtmlTagAttributes(attrSlice)
        if (attrs.some((a) => a.name === "src" || a.name === "xlink:href")) {
          i = closeRawEnd
          continue
        }
      }
      out += html.slice(lt, closeRawEnd)
      i = closeRawEnd
      continue
    }
    out += html.slice(lt, tagEndExclusive)
    i = tagEndExclusive
  }
  return out
}

/**
 * 12-pass quote-, entity-, EOF-, and comment-aware fixed-point HTML scrubber matching
 * `mcpAppProtocol.ts` (`C5-10`, `C5-11`, `C5-12`).
 */
export const sanitizeUntrustedArtifactHtml = (rawHtml: string): string => {
  let current = String(rawHtml ?? "")
  for (let pass = 0; pass < 12; pass++) {
    const next = stripDangerousArtifactTagsPass(current)
    if (next === current) {
      return next
    }
    current = next
  }
  return escapeArtifactHtml(current)
}

/**
 * Quote-aware `<script>` nonce stamper: strips any pre-existing `nonce` attribute on
 * surviving inline `<script>` tags, injects `nonce="<token>"`, and skips `<script>` bodies.
 */
export const stampArtifactScriptNonces = (html: string, nonce: string): string => {
  const safeNonce = escapeArtifactHtml(nonce)
  let out = ""
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) {
      out += html.slice(i)
      break
    }
    out += html.slice(i, lt)
    const afterLt = html.slice(lt + 1)
    if (/^script(?=[\s/>]|$)/i.test(afterLt)) {
      const nameEnd = lt + 7
      const boundary = findTagBoundaryQuoteAware(html, nameEnd)
      if (boundary.kind !== "gt") {
        break
      }
      const attrSlice = html.slice(nameEnd, boundary.index)
      const selfClosing = attrSlice.trimEnd().endsWith("/")
      const keptAttrs = parseHtmlTagAttributes(attrSlice)
        .filter((a) => a.name !== "nonce")
        .map((a) => a.rawSlice)
      const attrText = keptAttrs.length > 0 ? ` ${keptAttrs.join(" ")}` : ""
      out += `<script nonce="${safeNonce}"${attrText}${selfClosing ? " /" : ""}>`
      if (selfClosing) {
        i = boundary.index + 1
      } else {
        const closeEnd = findMatchingCloseTagEnd(html, boundary.index + 1, "script")
        out += html.slice(boundary.index + 1, closeEnd)
        i = closeEnd
      }
      continue
    }
    out += "<"
    i = lt + 1
  }
  return out
}

export const ARTIFACT_TAINT_BOOTSTRAP_BODY = [
  "(function(){try{",
  'for(const k of["electron","OpenAgentsDesktop","process","require","global","Buffer"]){try{Object.defineProperty(window,k,{value:undefined,configurable:false,writable:false});}catch(_){}}',
  "let taintedSent=false;",
  "const SECRET_RE=/(?:password|passwd|passcode|api[-_]?key|secret|access[-_]?token|auth[-_]?token|private[-_]?key|client[-_]?secret|totp|2fa|otp|cvv|ssn)/i;",
  "const AUTO_RE=/(?:current-password|new-password|one-time-code|cc-number|cc-csc)/i;",
  'const isCred=(el)=>{if(!el||el.nodeType!==1||String(el.tagName||"").toLowerCase()!=="input")return false;const t=String(el.getAttribute("type")||"").trim().toLowerCase();if(t==="password")return true;if(AUTO_RE.test(String(el.getAttribute("autocomplete")||"")))return true;for(const a of["name","id","placeholder","aria-label"]){if(SECRET_RE.test(String(el.getAttribute(a)||"")))return true;}return false;};',
  'const taint=()=>{if(taintedSent)return;taintedSent=true;try{document.documentElement&&document.documentElement.setAttribute("data-oa-secret-input-taint","true");}catch(_){}try{(window.parent&&window.parent!==window?window.parent:window).postMessage({type:"oa:secret-input-taint",tainted:true},"*");}catch(_){}};',
  'const scan=(n)=>{if(taintedSent||!n)return;if(isCred(n)){taint();return;}if(typeof n.querySelectorAll==="function"){const list=n.querySelectorAll("input");for(let i=0;i<list.length;i++){if(isCred(list[i])){taint();return;}}}};',
  'if(typeof MutationObserver==="function"){const obs=new MutationObserver((recs)=>{for(let i=0;i<recs.length&&!taintedSent;i++){const r=recs[i];if(r.type==="attributes")scan(r.target);else if(r.addedNodes){for(let j=0;j<r.addedNodes.length&&!taintedSent;j++)scan(r.addedNodes[j]);}}if(taintedSent)obs.disconnect();});const mount=()=>{const root=document.documentElement||document;if(!root)return;scan(root);if(!taintedSent)obs.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:["type","name","id","autocomplete","placeholder","aria-label"]});};if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",mount,{once:true});mount();}',
  "}catch(_){}})();"
].join("")

export const buildArtifactBootstrapScript = (nonce: string): string =>
  `<script nonce="${escapeArtifactHtml(nonce)}">${ARTIFACT_TAINT_BOOTSTRAP_BODY}</script>`

export const buildArtifactWorkerHelpersJs = (): string =>
  String.raw`
const NAMED_HTML_ENTITIES = ${JSON.stringify(NAMED_HTML_ENTITIES)};
const BLOCKED_CONTAINER_TAGS = new Set(${JSON.stringify([...BLOCKED_CONTAINER_TAGS])});
const ARTIFACT_TAINT_BOOTSTRAP_BODY = ${JSON.stringify(ARTIFACT_TAINT_BOOTSTRAP_BODY)};
const decodeHtmlEntitiesNormalized = (raw) =>
  String(raw || "")
    .replace(/&#(?:x([0-9a-fA-F]{1,6})|0*([0-9]{1,7}));?/g, (_m, hex, dec) => {
      const cp = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec || "0", 10);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return "";
      try { return String.fromCodePoint(cp); } catch { return ""; }
    })
    .replace(/&([a-zA-Z]{2,12});?/g, (full, name) => {
      const mapped = NAMED_HTML_ENTITIES[String(name).toLowerCase()];
      return mapped !== undefined ? mapped : full;
    })
    .replace(/[\x00-\x20]+/g, "")
    .toLowerCase();
const findTagBoundaryQuoteAware = (html, startAfterName) => {
  let quote = null;
  for (let i = startAfterName; i < html.length; i++) {
    const ch = html[i];
    if (quote !== null) { if (ch === quote) quote = null; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "<") return { kind: "lt", index: i };
    else if (ch === ">") return { kind: "gt", index: i };
  }
  return { kind: "eof" };
};
const parseHtmlTagAttributes = (attrRegion) => {
  const attrs = [];
  let i = 0;
  const n = attrRegion.length;
  while (i < n) {
    while (i < n && /[\s/]/.test(attrRegion[i])) i++;
    if (i >= n) break;
    const tokenStart = i;
    while (i < n && !/[\s=/>]/.test(attrRegion[i])) i++;
    const rawName = attrRegion.slice(tokenStart, i);
    while (i < n && /\s/.test(attrRegion[i])) i++;
    let rawValue = "";
    if (i < n && attrRegion[i] === "=") {
      i++;
      while (i < n && /\s/.test(attrRegion[i])) i++;
      if (i < n && (attrRegion[i] === '"' || attrRegion[i] === "'")) {
        const q = attrRegion[i++];
        const valStart = i;
        while (i < n && attrRegion[i] !== q) i++;
        rawValue = attrRegion.slice(valStart, i);
        if (i < n && attrRegion[i] === q) i++;
      } else {
        const valStart = i;
        while (i < n && !/[\s>]/.test(attrRegion[i])) i++;
        rawValue = attrRegion.slice(valStart, i);
      }
    }
    if (rawName.length > 0) {
      attrs.push({
        name: decodeHtmlEntitiesNormalized(rawName),
        value: decodeHtmlEntitiesNormalized(rawValue),
        rawSlice: attrRegion.slice(tokenStart, i)
      });
    }
  }
  return attrs;
};
const findMatchingCloseTagEnd = (html, fromIdx, tagName) => {
  let i = fromIdx;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) return html.length;
    if (html[lt + 1] === "/") {
      let k = lt + 2;
      while (k < html.length && /[A-Za-z0-9-]/.test(html[k])) k++;
      if (html.slice(lt + 2, k).toLowerCase() === tagName) {
        const boundary = findTagBoundaryQuoteAware(html, k);
        return boundary.kind === "gt" ? boundary.index + 1 : html.length;
      }
    }
    i = lt + 1;
  }
  return html.length;
};
const stripDangerousArtifactTagsPass = (html) => {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    if (html.startsWith("<!--", lt)) {
      const closeComment = html.indexOf("-->", lt + 4);
      i = closeComment < 0 ? html.length : closeComment + 3;
      continue;
    }
    const nextCh = html[lt + 1];
    if (!nextCh || !/[!/A-Za-z?]/.test(nextCh)) { out += "<"; i = lt + 1; continue; }
    if (nextCh === "!" || nextCh === "?") {
      const boundary = findTagBoundaryQuoteAware(html, lt + 2);
      if (boundary.kind === "lt") { out += "&lt;" + html.slice(lt + 1, boundary.index); i = boundary.index; continue; }
      if (/^!doctype\s+html\s*$/i.test(html.slice(lt + 1, boundary.kind === "gt" ? boundary.index : html.length))) out += "<!DOCTYPE html>";
      i = boundary.kind === "gt" ? boundary.index + 1 : html.length;
      continue;
    }
    const isClosing = nextCh === "/";
    const nameStart = isClosing ? lt + 2 : lt + 1;
    let nameEnd = nameStart;
    while (nameEnd < html.length && /[A-Za-z0-9-]/.test(html[nameEnd])) nameEnd++;
    const tagName = html.slice(nameStart, nameEnd).toLowerCase();
    if (!tagName) { out += "<"; i = lt + 1; continue; }
    const boundary = findTagBoundaryQuoteAware(html, nameEnd);
    if (boundary.kind === "lt") { out += "&lt;" + html.slice(lt + 1, boundary.index); i = boundary.index; continue; }
    const unclosedAtEof = boundary.kind === "eof";
    const tagEndExclusive = boundary.kind === "gt" ? boundary.index + 1 : html.length;
    const attrSlice = html.slice(nameEnd, boundary.kind === "gt" ? boundary.index : html.length);
    if (tagName === "base" || tagName === "link") { i = tagEndExclusive; continue; }
    if (BLOCKED_CONTAINER_TAGS.has(tagName)) {
      i = isClosing ? tagEndExclusive : unclosedAtEof ? html.length : findMatchingCloseTagEnd(html, tagEndExclusive, tagName);
      continue;
    }
    if (tagName === "meta") {
      if (isClosing || unclosedAtEof) { i = tagEndExclusive; continue; }
      const attrs = parseHtmlTagAttributes(attrSlice);
      if (attrs.some((a) => a.name === "http-equiv" || a.name.includes("http-equiv"))) { i = tagEndExclusive; continue; }
    }
    if ((tagName === "script" || tagName === "style") && !isClosing) {
      if (unclosedAtEof) { i = html.length; continue; }
      const closeRawEnd = findMatchingCloseTagEnd(html, tagEndExclusive, tagName);
      if (tagName === "script") {
        const attrs = parseHtmlTagAttributes(attrSlice);
        if (attrs.some((a) => a.name === "src" || a.name === "xlink:href")) { i = closeRawEnd; continue; }
      }
      out += html.slice(lt, closeRawEnd);
      i = closeRawEnd;
      continue;
    }
    out += html.slice(lt, tagEndExclusive);
    i = tagEndExclusive;
  }
  return out;
};
function stripDangerousConstructsStreaming(rawHtml) {
  let current = String(rawHtml || "");
  for (let pass = 0; pass < 12; pass++) {
    const next = stripDangerousArtifactTagsPass(current);
    if (next === current) return next;
    current = next;
  }
  return escapeHtml(current);
}
function stampArtifactScriptNonces(html, nonce) {
  const safeNonce = escapeHtml(nonce);
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    if (/^script(?=[\s/>]|$)/i.test(html.slice(lt + 1))) {
      const nameEnd = lt + 7;
      const boundary = findTagBoundaryQuoteAware(html, nameEnd);
      if (boundary.kind !== "gt") break;
      const attrSlice = html.slice(nameEnd, boundary.index);
      const selfClosing = attrSlice.trimEnd().endsWith("/");
      const keptAttrs = parseHtmlTagAttributes(attrSlice).filter((a) => a.name !== "nonce").map((a) => a.rawSlice);
      const attrText = keptAttrs.length > 0 ? " " + keptAttrs.join(" ") : "";
      out += '<script nonce="' + safeNonce + '"' + attrText + (selfClosing ? " /" : "") + ">";
      if (selfClosing) { i = boundary.index + 1; }
      else {
        const closeEnd = findMatchingCloseTagEnd(html, boundary.index + 1, "script");
        out += html.slice(boundary.index + 1, closeEnd);
        i = closeEnd;
      }
      continue;
    }
    out += "<";
    i = lt + 1;
  }
  return out;
}
`
